/// <reference lib="webworker" />
/**
 * Dedicated Web Worker for hardware-accelerated Mediabunny + WebCodecs video
 * probing and buffered GPU transcoding.
 *
 * Strictly requires hardware GPU acceleration (`prefer-hardware`) — never silently
 * falls back to slow browser CPU software H.264. The encode watchdog cancels once
 * finishing would take longer than the upload time it saves, so the uploader sends
 * the original and the server compresses it in the background.
 */

import { createEncodeWatchdog, type EncodeWatchdog } from "#/lib/encode-watchdog";
import {
  computeTargetDimensions,
  getVideoNormalizationReasons,
  isDurationWithinLimit,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";

export type OptimizerWorkerRequest =
  | {
      type: "probe";
      id: string;
      file: File;
    }
  | {
      type: "optimize";
      id: string;
      file: File;
      purpose: VideoUploadPurpose;
      /** Current upload speed, used to work out the compression break-even. */
      uplinkBps?: number | null;
      /** Post the output as `chunk` messages while encoding instead of one buffer at the end. */
      stream?: boolean;
    }
  | {
      type: "cancel";
      id: string;
    }
  | {
      /** Workers get no `visibilitychange`, so the page forwards it. */
      type: "visibility";
      hidden: boolean;
    };

export type OptimizerWorkerResponse =
  | {
      type: "probe_result";
      id: string;
      meta: {
        durationSec: number | null;
        width: number | null;
        height: number | null;
        fps: number | null;
        codec: string | null;
      };
    }
  | {
      type: "progress";
      id: string;
      pct: number;
    }
  | {
      type: "chunk";
      id: string;
      position: number;
      data: ArrayBuffer;
    }
  | {
      type: "done";
      id: string;
      reason:
        | "optimized"
        | "already_compact"
        | "unsupported"
        | "skipped"
        | "too_slow"
        | "not_smaller"
        | "fallback";
      durationSec: number | null;
      totalSize?: number;
      buffer?: ArrayBuffer;
    }
  | {
      type: "duration_exceeded";
      id: string;
      durationSec: number;
    };

const activeCancels = new Map<string, () => void>();
const activeWatchdogs = new Set<EncodeWatchdog>();
let pageHidden = false;

function post(msg: OptimizerWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(msg, transfer);
  } else {
    self.postMessage(msg);
  }
}

async function handleProbe(id: string, file: File): Promise<void> {
  let input: import("mediabunny").Input | null = null;
  try {
    const mb = await import("mediabunny");
    input = new mb.Input({
      formats: mb.ALL_FORMATS,
      source: new mb.BlobSource(file),
    });

    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      post({
        type: "probe_result",
        id,
        meta: { durationSec: null, width: null, height: null, fps: null, codec: null },
      });
      return;
    }

    const [width, height, codec, metaDuration, fpsMetrics] = await Promise.all([
      videoTrack.getDisplayWidth().catch(() => null),
      videoTrack.getDisplayHeight().catch(() => null),
      videoTrack.getCodec().catch(() => null),
      input.getDurationFromMetadata().catch(() => null),
      videoTrack.computeFrameRateMetrics({ targetPacketCount: 60 }).catch(() => null),
    ]);

    const durationSec =
      metaDuration && Number.isFinite(metaDuration) && metaDuration > 0
        ? metaDuration
        : await input.computeDuration().catch(() => null);
    const fps =
      fpsMetrics?.bestGuessFrameRate && Number.isFinite(fpsMetrics.bestGuessFrameRate)
        ? fpsMetrics.bestGuessFrameRate
        : null;

    post({
      type: "probe_result",
      id,
      meta: {
        durationSec: durationSec && Number.isFinite(durationSec) ? durationSec : null,
        width: width && width > 0 ? width : null,
        height: height && height > 0 ? height : null,
        fps,
        codec: codec ?? null,
      },
    });
  } catch {
    post({
      type: "probe_result",
      id,
      meta: { durationSec: null, width: null, height: null, fps: null, codec: null },
    });
  } finally {
    try {
      input?.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
}

async function handleOptimize(
  id: string,
  file: File,
  purpose: VideoUploadPurpose,
  uplinkBps?: number | null,
  stream = false,
): Promise<void> {
  let cancelled = false;
  let abortedTooSlow = false;
  let input: import("mediabunny").Input | null = null;
  let conversion: import("mediabunny").Conversion | null = null;
  let watchdog: EncodeWatchdog | null = null;

  const stopWatchdog = () => {
    if (!watchdog) return;
    watchdog.stop();
    activeWatchdogs.delete(watchdog);
  };

  activeCancels.set(id, () => {
    cancelled = true;
    stopWatchdog();
    void conversion?.cancel().catch(() => {});
  });

  try {
    const mb = await import("mediabunny");
    if (cancelled) {
      post({ type: "done", id, reason: "skipped", durationSec: null });
      return;
    }

    const profile = VIDEO_PROFILES[purpose];
    input = new mb.Input({
      formats: mb.ALL_FORMATS,
      source: new mb.BlobSource(file),
    });

    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      post({ type: "done", id, reason: "fallback", durationSec: null });
      return;
    }

    const [displayWidth, displayHeight, videoCodec, metaDuration] = await Promise.all([
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      videoTrack.getCodec(),
      input.getDurationFromMetadata().catch(() => null),
    ]);

    const durationSec =
      metaDuration && Number.isFinite(metaDuration) && metaDuration > 0
        ? metaDuration
        : await input.computeDuration().catch(() => null);

    if (durationSec !== null && !isDurationWithinLimit(durationSec)) {
      post({ type: "duration_exceeded", id, durationSec });
      return;
    }

    const fpsMetrics = await videoTrack
      .computeFrameRateMetrics({ targetPacketCount: 60 })
      .catch(() => null);
    const fps =
      fpsMetrics?.bestGuessFrameRate && Number.isFinite(fpsMetrics.bestGuessFrameRate)
        ? fpsMetrics.bestGuessFrameRate
        : null;

    const reasons = getVideoNormalizationReasons(
      {
        width: displayWidth,
        height: displayHeight,
        fps,
        durationSec,
        codec: videoCodec,
      },
      file.size,
      purpose,
    );

    if (reasons.length === 0) {
      post({ type: "done", id, reason: "already_compact", durationSec });
      return;
    }

    const canDecodeVideo = await videoTrack.canDecode().catch(() => false);
    if (!canDecodeVideo) {
      post({ type: "done", id, reason: "unsupported", durationSec });
      return;
    }

    const targetDims = computeTargetDimensions(displayWidth, displayHeight, profile);
    const videoQuality = new mb.Quality({
      bitrate: profile.targetVideoBitrate,
      bitrateMode: "variable",
    });

    // Strictly require GPU hardware acceleration (NVENC / VideoToolbox / MediaCodec / QSV).
    // Never fall back to browser CPU software H.264 — raw parallel upload + server FFmpeg is 10x faster.
    const canEncodeHw = await mb
      .canEncodeVideo("avc", {
        width: targetDims.width,
        height: targetDims.height,
        quality: videoQuality,
        hardwareAcceleration: "prefer-hardware",
      })
      .catch(() => false);

    if (!canEncodeHw) {
      post({ type: "done", id, reason: "unsupported", durationSec });
      return;
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    let audioOptions: import("mediabunny").ConversionAudioOptions | undefined;
    if (audioTrack) {
      const audioCodec = await audioTrack.getCodec().catch(() => null);
      if (audioCodec !== "aac") {
        const audioQuality = new mb.Quality({
          bitrate: profile.audioBitrate,
          bitrateMode: "variable",
        });
        const channels =
          profile.audioChannels ?? (await audioTrack.getNumberOfChannels().catch(() => 2));
        const canEncodeAac = await mb
          .canEncodeAudio("aac", {
            numberOfChannels: Math.max(1, Math.min(2, channels || 2)),
            sampleRate: 48000,
            quality: audioQuality,
          })
          .catch(() => false);
        if (!canEncodeAac) {
          post({ type: "done", id, reason: "unsupported", durationSec });
          return;
        }
        audioOptions = {
          codec: "aac",
          quality: audioQuality,
          sampleRate: 48000,
          ...(profile.audioChannels ? { numberOfChannels: profile.audioChannels } : {}),
        };
      }
    }

    const needsResize = targetDims.width !== displayWidth || targetDims.height !== displayHeight;
    const needsFpsCap = fps !== null && fps > profile.maxFps;

    const bufferTarget = stream ? null : new mb.BufferTarget();
    const target =
      bufferTarget ??
      new mb.StreamTarget(
        new WritableStream<import("mediabunny").StreamTargetChunk>({
          write: ({ data, position }) => {
            const buffer =
              data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer;
            post({ type: "chunk", id, position, data: buffer }, [buffer]);
          },
        }),
      );
    const output = new mb.Output({
      // `raw` & `vault` skip expensive in-memory moov rewrite; `direct` reserves moov space in one pass
      format: new mb.Mp4OutputFormat({
        fastStart: purpose === "direct" ? "reserve" : false,
      }),
      target,
    });

    conversion = await mb.Conversion.init({
      input,
      output,
      tracks: "primary",
      showWarnings: false,
      video: {
        codec: "avc",
        quality: videoQuality,
        hardwareAcceleration: "prefer-hardware",
        ...(needsResize ? { width: targetDims.width, height: targetDims.height, fit: "fill" } : {}),
        ...(needsFpsCap ? { frameRate: profile.targetFps } : {}),
        forceTranscode: true,
      },
      ...(audioOptions ? { audio: audioOptions } : {}),
    });

    if (!conversion.isValid) {
      post({ type: "done", id, reason: "unsupported", durationSec });
      return;
    }

    if (cancelled) {
      await conversion.cancel().catch(() => {});
      post({ type: "done", id, reason: "skipped", durationSec });
      return;
    }

    let lastPct = -1;
    let writtenBytes = 0;
    target.on("write", ({ end }) => {
      writtenBytes = Math.max(writtenBytes, end);
    });

    watchdog = createEncodeWatchdog({
      fileSizeBytes: file.size,
      durationSec,
      purpose,
      uplinkBps,
      hidden: pageHidden,
      overlapped: stream,
      onTooSlow: () => {
        if (cancelled) return;
        abortedTooSlow = true;
        void conversion?.cancel().catch(() => {});
      },
    });
    activeWatchdogs.add(watchdog);

    conversion.onProgress = (progress) => {
      const fraction = Math.max(0, Math.min(1, progress));
      const pct = Math.max(0, Math.min(99, Math.round(fraction * 100)));
      if (pct !== lastPct) {
        lastPct = pct;
        post({ type: "progress", id, pct });
      }
      watchdog?.progress(fraction, writtenBytes);
    };

    await conversion.execute();
    stopWatchdog();

    if (abortedTooSlow) {
      post({ type: "done", id, reason: "too_slow", durationSec });
      return;
    }

    if (cancelled) {
      post({ type: "done", id, reason: "skipped", durationSec });
      return;
    }

    const buffer = bufferTarget?.buffer ?? undefined;
    const totalSize = bufferTarget ? (buffer?.byteLength ?? 0) : writtenBytes;
    if (totalSize === 0) {
      post({ type: "done", id, reason: "fallback", durationSec });
      return;
    }

    const structuralChange =
      reasons.includes("resolution") || reasons.includes("frame_rate") || reasons.includes("codec");
    // A streamed output is mostly uploaded already, so any saving is worth keeping.
    const sizeAccepted = structuralChange
      ? totalSize <= file.size * 1.15
      : totalSize < file.size * (stream ? 1 : 0.92);

    if (!sizeAccepted) {
      post({ type: "done", id, reason: "not_smaller", durationSec });
      return;
    }

    post({ type: "progress", id, pct: 100 });
    post(
      { type: "done", id, reason: "optimized", durationSec, totalSize, buffer },
      buffer ? [buffer] : undefined,
    );
  } catch {
    post({
      type: "done",
      id,
      reason: abortedTooSlow ? "too_slow" : cancelled ? "skipped" : "fallback",
      durationSec: null,
    });
  } finally {
    stopWatchdog();
    activeCancels.delete(id);
    try {
      input?.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
}

self.onmessage = (event: MessageEvent<OptimizerWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === "cancel") {
    activeCancels.get(msg.id)?.();
    return;
  }
  if (msg.type === "visibility") {
    pageHidden = msg.hidden;
    for (const watchdog of activeWatchdogs) watchdog.setHidden(msg.hidden);
    return;
  }
  if (msg.type === "probe") {
    void handleProbe(msg.id, msg.file);
    return;
  }
  if (msg.type === "optimize") {
    void handleOptimize(msg.id, msg.file, msg.purpose, msg.uplinkBps, msg.stream);
  }
};
