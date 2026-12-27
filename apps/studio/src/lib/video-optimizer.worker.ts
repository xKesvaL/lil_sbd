/// <reference lib="webworker" />
/**
 * Dedicated Web Worker for hardware-accelerated Mediabunny + WebCodecs video
 * probing and buffered GPU transcoding with a real-time 3-second speed watchdog.
 *
 * Strictly requires hardware GPU acceleration (`prefer-hardware`) — never silently
 * falls back to slow browser CPU software H.264. If real-time encoding runs slower
 * than `minSpeedRatio` after 3 seconds, the watchdog cancels immediately so the
 * uploader can send the raw clip at full parallel speed while the server compresses
 * asynchronously in the background.
 */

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
      /** Minimum real-time encode ratio (`videoSec / wallSec`) required to keep encoding. */
      minSpeedRatio?: number;
    }
  | {
      type: "cancel";
      id: string;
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
      observedSpeedRatio?: number;
      buffer?: ArrayBuffer;
    }
  | {
      type: "duration_exceeded";
      id: string;
      durationSec: number;
    };

const WATCHDOG_MIN_ELAPSED_MS = 3_000;
const WATCHDOG_NO_PROGRESS_TIMEOUT_MS = 4_500;
const DEFAULT_MIN_SPEED_RATIO = 1.1;

const activeCancels = new Map<string, () => void>();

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
  requestedMinSpeedRatio?: number,
): Promise<void> {
  let cancelled = false;
  let abortedTooSlow = false;
  let observedSlowRatio: number | undefined;
  let input: import("mediabunny").Input | null = null;
  let conversion: import("mediabunny").Conversion | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStallTimer = () => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  activeCancels.set(id, () => {
    cancelled = true;
    clearStallTimer();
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

    const bufferTarget = new mb.BufferTarget();
    const output = new mb.Output({
      // `raw` & `vault` skip expensive in-memory moov rewrite; `direct` reserves moov space in one pass
      format: new mb.Mp4OutputFormat({
        fastStart: purpose === "direct" ? "reserve" : false,
      }),
      target: bufferTarget,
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

    const minSpeedRatio = Math.max(
      0.8,
      Math.min(
        10,
        typeof requestedMinSpeedRatio === "number" && Number.isFinite(requestedMinSpeedRatio)
          ? requestedMinSpeedRatio
          : DEFAULT_MIN_SPEED_RATIO,
      ),
    );
    const encodeStartedAt = Date.now();
    let lastPct = -1;
    let latestProgress = 0;

    const abortForSlowEncode = (ratio: number) => {
      if (abortedTooSlow || cancelled) return;
      abortedTooSlow = true;
      observedSlowRatio = Math.max(0.1, Number(ratio.toFixed(3)));
      clearStallTimer();
      void conversion?.cancel().catch(() => {});
    };

    // Guard against Chromium silently spinning up CPU software encoding that stalls near 0-2%
    stallTimer = setTimeout(() => {
      if (cancelled || abortedTooSlow) return;
      const elapsedSec = Math.max(0.5, (Date.now() - encodeStartedAt) / 1000);
      if (durationSec && durationSec > 0) {
        const liveRatio = (durationSec * latestProgress) / elapsedSec;
        if (latestProgress < 0.75 && liveRatio < minSpeedRatio) {
          abortForSlowEncode(liveRatio);
        }
      } else if (latestProgress < 0.06) {
        abortForSlowEncode(0.25);
      }
    }, WATCHDOG_NO_PROGRESS_TIMEOUT_MS);

    conversion.onProgress = (progress) => {
      latestProgress = Math.max(0, Math.min(1, progress));
      const pct = Math.max(0, Math.min(99, Math.round(latestProgress * 100)));
      if (pct !== lastPct) {
        lastPct = pct;
        post({ type: "progress", id, pct });
      }

      // Real-time 3-second speed watchdog: if actual GPU encode speed lags behind what beats
      // raw parallel upload, abort immediately instead of grinding for minutes!
      const elapsedMs = Date.now() - encodeStartedAt;
      if (
        !abortedTooSlow &&
        !cancelled &&
        durationSec &&
        durationSec >= 5 &&
        elapsedMs >= WATCHDOG_MIN_ELAPSED_MS &&
        latestProgress < 0.75
      ) {
        const elapsedSec = elapsedMs / 1000;
        const liveRatio = (durationSec * latestProgress) / elapsedSec;
        if (liveRatio < minSpeedRatio) {
          abortForSlowEncode(liveRatio);
        }
      }
    };

    await conversion.execute();
    clearStallTimer();

    if (abortedTooSlow) {
      post({
        type: "done",
        id,
        reason: "too_slow",
        durationSec,
        observedSpeedRatio: observedSlowRatio,
      });
      return;
    }

    if (cancelled) {
      post({ type: "done", id, reason: "skipped", durationSec });
      return;
    }

    const buffer = bufferTarget.buffer;
    if (!buffer || buffer.byteLength === 0) {
      post({ type: "done", id, reason: "fallback", durationSec });
      return;
    }

    const structuralChange =
      reasons.includes("resolution") || reasons.includes("frame_rate") || reasons.includes("codec");
    const sizeAccepted = structuralChange
      ? buffer.byteLength <= file.size * 1.15
      : buffer.byteLength < file.size * 0.92;

    if (!sizeAccepted) {
      post({ type: "done", id, reason: "not_smaller", durationSec });
      return;
    }

    post({ type: "progress", id, pct: 100 });
    post(
      {
        type: "done",
        id,
        reason: "optimized",
        durationSec,
        totalSize: buffer.byteLength,
        buffer,
      },
      [buffer],
    );
  } catch {
    clearStallTimer();
    post({
      type: "done",
      id,
      reason: abortedTooSlow ? "too_slow" : cancelled ? "skipped" : "fallback",
      durationSec: null,
      ...(abortedTooSlow && observedSlowRatio !== undefined
        ? { observedSpeedRatio: observedSlowRatio }
        : {}),
    });
  } finally {
    clearStallTimer();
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
  if (msg.type === "probe") {
    void handleProbe(msg.id, msg.file);
    return;
  }
  if (msg.type === "optimize") {
    void handleOptimize(msg.id, msg.file, msg.purpose, msg.minSpeedRatio);
  }
};
