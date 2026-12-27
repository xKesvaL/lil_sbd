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

import {
  ALREADY_COMPACT_MAX_SIZE_RATIO,
  type AdaptiveCompressionCodec,
  type AdaptiveCompressionTier,
  buildFastHardwarePlan,
  type CompressionPlan,
  shouldReencodeAlreadyCompactClip,
} from "#/lib/adaptive-compression";
import {
  createEncodeWatchdog,
  type EncodeWatchdog,
  estimateSavedUploadSec,
} from "#/lib/encode-watchdog";
import {
  computeTargetDimensions,
  getVideoNormalizationReasons,
  isDurationWithinLimit,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";

const MIN_STEPDOWN_SAVED_SEC = 5;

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
      /** Remaining upload bytes for clips ahead of this clip in a batch. */
      backlogBytesAhead?: number;
      /** Ordered adaptive compression candidate plans (defaults to single fast HW H.264 plan). */
      plans?: CompressionPlan[];
      /** Post the output as `chunk` messages while encoding instead of one buffer at the end. */
      stream?: boolean;
    }
  | {
      type: "network_update";
      id: string;
      uplinkBps: number | null;
      backlogBytesAhead: number;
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
      codec?: AdaptiveCompressionCodec;
      tier?: AdaptiveCompressionTier;
      planLabel?: string;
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
      codec?: AdaptiveCompressionCodec;
      tier?: AdaptiveCompressionTier;
      planLabel?: string;
    }
  | {
      type: "duration_exceeded";
      id: string;
      durationSec: number;
    };

const activeCancels = new Map<string, () => void>();
const activeNetworkUpdaters = new Map<
  string,
  (update: { uplinkBps: number | null; backlogBytesAhead: number }) => void
>();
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

function buildMediabunnyQuality(
  mb: typeof import("mediabunny"),
  plan: CompressionPlan,
): import("mediabunny").Quality {
  if (plan.qualitativeQuality !== null) {
    return new mb.Quality(plan.qualitativeQuality);
  }
  if (plan.quantizer !== null) {
    return new mb.Quality({
      quantizer: plan.quantizer,
      bitrate: plan.targetVideoBitrate,
      bitrateMode: "variable",
    });
  }
  return new mb.Quality({
    bitrate: plan.targetVideoBitrate,
    bitrateMode: "variable",
  });
}

async function handleOptimize(
  id: string,
  file: File,
  purpose: VideoUploadPurpose,
  uplinkBps?: number | null,
  stream = false,
  plans?: CompressionPlan[],
  backlogBytesAhead = 0,
): Promise<void> {
  let cancelled = false;
  let liveUplinkBps: number | null = uplinkBps ?? null;
  let liveBacklogBytesAhead = Math.max(0, backlogBytesAhead);
  let input: import("mediabunny").Input | null = null;
  let activeConversion: import("mediabunny").Conversion | null = null;
  let watchdog: EncodeWatchdog | null = null;

  const stopWatchdog = () => {
    if (!watchdog) return;
    watchdog.stop();
    activeWatchdogs.delete(watchdog);
    watchdog = null;
  };

  activeCancels.set(id, () => {
    cancelled = true;
    stopWatchdog();
    void activeConversion?.cancel().catch(() => {});
  });

  activeNetworkUpdaters.set(id, (update) => {
    liveUplinkBps = update.uplinkBps;
    liveBacklogBytesAhead = Math.max(0, update.backlogBytesAhead);
    watchdog?.updateNetwork(update);
  });

  try {
    const mb = await import("mediabunny");
    if (cancelled) {
      post({ type: "done", id, reason: "skipped", durationSec: null });
      return;
    }

    const profile = VIDEO_PROFILES[purpose];
    const candidatePlans =
      !stream && plans && plans.length > 0 ? plans : [buildFastHardwarePlan(purpose)];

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

    const eligiblePlans =
      reasons.length > 0
        ? candidatePlans
        : candidatePlans.filter((plan) =>
            shouldReencodeAlreadyCompactClip({
              plan,
              fileSizeBytes: file.size,
              durationSec,
              purpose,
              uplinkBps: liveUplinkBps,
            }),
          );

    if (eligiblePlans.length === 0) {
      post({ type: "done", id, reason: "already_compact", durationSec });
      return;
    }

    const canDecodeVideo = await videoTrack.canDecode().catch(() => false);
    if (!canDecodeVideo) {
      post({ type: "done", id, reason: "unsupported", durationSec });
      return;
    }

    const targetDims = computeTargetDimensions(displayWidth, displayHeight, profile);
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
    const structuralChange =
      reasons.includes("resolution") || reasons.includes("frame_rate") || reasons.includes("codec");

    let anySupported = false;
    let anyTooSlow = false;
    let steppedDownFromTooSlow = false;

    for (const plan of eligiblePlans) {
      if (cancelled) {
        post({ type: "done", id, reason: "skipped", durationSec });
        return;
      }

      if (plan.abortWhenHidden && pageHidden) {
        continue;
      }

      // After a slow tier aborts (e.g. network sped up to 5G/Wi-Fi), only step down to a faster
      // hardware tier if it still saves meaningful upload time at the current live uplink speed.
      if (steppedDownFromTooSlow) {
        if (plan.tier === "deep_sw") {
          continue;
        }
        if (
          reasons.length === 0 &&
          !shouldReencodeAlreadyCompactClip({
            plan,
            fileSizeBytes: file.size,
            durationSec,
            purpose,
            uplinkBps: liveUplinkBps,
          })
        ) {
          continue;
        }
        const savedSec = estimateSavedUploadSec(
          file.size,
          durationSec,
          purpose,
          liveUplinkBps,
          0,
          plan.targetVideoBitrate,
        );
        if (savedSec !== null && savedSec <= MIN_STEPDOWN_SAVED_SEC) {
          break;
        }
      }

      const videoQuality = buildMediabunnyQuality(mb, plan);
      const canEncodePlan = await mb
        .canEncodeVideo(plan.codec, {
          width: targetDims.width,
          height: targetDims.height,
          quality: videoQuality,
          hardwareAcceleration: plan.hardwareAcceleration,
        })
        .catch(() => false);

      if (!canEncodePlan) {
        continue;
      }

      anySupported = true;
      let abortedTooSlow = false;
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

      const conversion = await mb.Conversion.init({
        input,
        output,
        tracks: "primary",
        showWarnings: false,
        video: {
          codec: plan.codec,
          quality: videoQuality,
          hardwareAcceleration: plan.hardwareAcceleration,
          ...(needsResize
            ? { width: targetDims.width, height: targetDims.height, fit: "fill" }
            : {}),
          ...(needsFpsCap ? { frameRate: profile.targetFps } : {}),
          forceTranscode: true,
        },
        ...(audioOptions ? { audio: audioOptions } : {}),
      });
      activeConversion = conversion;

      if (!conversion.isValid) {
        activeConversion = null;
        continue;
      }

      if (cancelled) {
        await conversion.cancel().catch(() => {});
        activeConversion = null;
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
        uplinkBps: liveUplinkBps,
        targetVideoBitrate: plan.targetVideoBitrate,
        backlogBytesAhead: liveBacklogBytesAhead,
        deadlineBudgetRatio: plan.deadlineBudgetRatio,
        maxEncodeDurationSec: plan.maxEncodeDurationSec,
        abortWhenHidden: plan.abortWhenHidden,
        hidden: pageHidden,
        overlapped: stream,
        onTooSlow: () => {
          if (cancelled) return;
          abortedTooSlow = true;
          void conversion.cancel().catch(() => {});
        },
      });
      activeWatchdogs.add(watchdog);

      post({
        type: "progress",
        id,
        pct: 0,
        codec: plan.codec,
        tier: plan.tier,
        planLabel: plan.label,
      });

      conversion.onProgress = (progress) => {
        const fraction = Math.max(0, Math.min(1, progress));
        const pct = Math.max(0, Math.min(99, Math.round(fraction * 100)));
        if (pct !== lastPct) {
          lastPct = pct;
          post({
            type: "progress",
            id,
            pct,
            codec: plan.codec,
            tier: plan.tier,
            planLabel: plan.label,
          });
        }
        watchdog?.progress(fraction, writtenBytes);
      };

      try {
        await conversion.execute();
      } catch {
        stopWatchdog();
        activeConversion = null;
        if (cancelled) {
          post({ type: "done", id, reason: "skipped", durationSec });
          return;
        }
        if (abortedTooSlow) {
          anyTooSlow = true;
          steppedDownFromTooSlow = true;
          if (!stream) continue;
          post({ type: "done", id, reason: "too_slow", durationSec });
          return;
        }
        // Try next candidate plan if this codec failed at runtime (e.g. mobile driver quirk)
        if (!stream) continue;
        post({ type: "done", id, reason: "fallback", durationSec });
        return;
      }

      stopWatchdog();
      activeConversion = null;

      if (abortedTooSlow) {
        anyTooSlow = true;
        steppedDownFromTooSlow = true;
        if (!stream) continue;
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
        if (!stream) continue;
        post({ type: "done", id, reason: "fallback", durationSec });
        return;
      }

      const maxRatio = reasons.length === 0 ? ALREADY_COMPACT_MAX_SIZE_RATIO : plan.maxSizeRatio;
      // A streamed output is mostly uploaded already, so any saving is worth keeping.
      const sizeAccepted = structuralChange
        ? totalSize <= file.size * 1.15
        : totalSize < file.size * (stream ? 1 : maxRatio);

      if (!sizeAccepted) {
        post({
          type: "done",
          id,
          reason: reasons.length === 0 ? "already_compact" : "not_smaller",
          durationSec,
        });
        return;
      }

      post({
        type: "progress",
        id,
        pct: 100,
        codec: plan.codec,
        tier: plan.tier,
        planLabel: plan.label,
      });
      post(
        {
          type: "done",
          id,
          reason: "optimized",
          durationSec,
          totalSize,
          buffer,
          codec: plan.codec,
          tier: plan.tier,
          planLabel: plan.label,
        },
        buffer ? [buffer] : undefined,
      );
      return;
    }

    post({
      type: "done",
      id,
      reason: cancelled
        ? "skipped"
        : anyTooSlow
          ? "too_slow"
          : !anySupported
            ? "unsupported"
            : reasons.length === 0
              ? "already_compact"
              : "fallback",
      durationSec,
    });
  } catch {
    post({
      type: "done",
      id,
      reason: cancelled ? "skipped" : "fallback",
      durationSec: null,
    });
  } finally {
    stopWatchdog();
    activeCancels.delete(id);
    activeNetworkUpdaters.delete(id);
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
  if (msg.type === "network_update") {
    activeNetworkUpdaters.get(msg.id)?.({
      uplinkBps: msg.uplinkBps,
      backlogBytesAhead: msg.backlogBytesAhead,
    });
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
    void handleOptimize(
      msg.id,
      msg.file,
      msg.purpose,
      msg.uplinkBps,
      msg.stream,
      msg.plans,
      msg.backlogBytesAhead,
    );
  }
};
