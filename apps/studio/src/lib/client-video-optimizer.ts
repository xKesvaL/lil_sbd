import {
  computeTargetDimensions,
  getVideoNormalizationReasons,
  isDurationWithinLimit,
  MAX_VIDEO_DURATION_SEC,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";

export interface BrowserVideoMetadata {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps?: number | null;
  codec?: string | null;
}

export type ClientOptimizationReason =
  | "optimized"
  | "already_compact"
  | "unsupported"
  | "skipped"
  | "not_smaller"
  | "fallback";

export interface ClientOptimizationOutcome {
  file: File;
  optimized: boolean;
  originalSizeBytes: number;
  finalSizeBytes: number;
  durationSec: number | null;
  reason: ClientOptimizationReason;
}

export class VideoDurationExceededError extends Error {
  readonly durationSec: number;

  constructor(durationSec: number) {
    super(
      `Clip is ${Math.round(durationSec)}s long. Clips can be up to ${MAX_VIDEO_DURATION_SEC / 60} minutes.`,
    );
    this.name = "VideoDurationExceededError";
    this.durationSec = durationSec;
  }
}

const UNKNOWN_METADATA_OPTIMIZE_THRESHOLD_BYTES = 30 * 1024 * 1024;

export function isWebCodecsSupported(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof globalThis.VideoEncoder === "function" &&
    typeof globalThis.VideoDecoder === "function" &&
    typeof globalThis.EncodedVideoChunk === "function"
  );
}

/**
 * Fast `<video>` metadata probe used to fail fast on over-length clips and
 * skip unnecessary on-device transcoding for already-compact recordings.
 */
export function probeBrowserVideoMetadata(
  file: File,
  timeoutMs = 6000,
): Promise<BrowserVideoMetadata> {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return Promise.resolve({ durationSec: null, width: null, height: null });
  }

  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    let settled = false;

    const finish = (meta: BrowserVideoMetadata) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      try {
        video.removeAttribute("src");
        video.load();
      } catch {
        // Ignore cleanup errors
      }
      URL.revokeObjectURL(url);
      resolve(meta);
    };

    const timer = setTimeout(() => {
      finish({ durationSec: null, width: null, height: null });
    }, timeoutMs);

    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const width = video.videoWidth > 0 ? video.videoWidth : null;
      const height = video.videoHeight > 0 ? video.videoHeight : null;
      finish({ durationSec: duration, width, height });
    };
    video.onerror = () => {
      finish({ durationSec: null, width: null, height: null });
    };
    video.src = url;
  });
}

/**
 * Decides whether it is worth launching the on-device WebCodecs optimizer
 * before uploading. Already-compact clips (e.g. in-app 1080p30 6 Mbps takes)
 * skip transcoding completely to avoid double-encoding.
 */
export function shouldOptimizeVideoInBrowser(
  meta: BrowserVideoMetadata,
  fileSizeBytes: number,
  purpose: VideoUploadPurpose,
): boolean {
  const reasons = getVideoNormalizationReasons(meta, fileSizeBytes, purpose);
  if (reasons.length > 0) return true;

  // If `<video>` couldn't parse container metadata (e.g. HEVC MOV in Chrome) and
  // the file is large, let Mediabunny demux and inspect exact stream properties.
  if (
    meta.durationSec === null &&
    meta.width === null &&
    fileSizeBytes >= UNKNOWN_METADATA_OPTIMIZE_THRESHOLD_BYTES
  ) {
    return true;
  }

  return false;
}

function replaceExtension(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return `${base || "clip"}${ext}`;
}

/**
 * Hardware-accelerated browser transcode powered by `mediabunny` + WebCodecs.
 * Never throws for unsupported codecs/devices — returns a fallback outcome so
 * the caller can seamlessly upload the raw file in chunks for FFmpeg to handle.
 *
 * Still throws `VideoDurationExceededError` if demuxing reveals a clip over 5 min.
 */
export async function optimizeVideoInBrowser(
  file: File,
  purpose: VideoUploadPurpose,
  options?: {
    signal?: AbortSignal;
    onProgress?: (pct: number) => void;
  },
): Promise<ClientOptimizationOutcome> {
  const base: Omit<ClientOptimizationOutcome, "reason"> = {
    file,
    optimized: false,
    originalSizeBytes: file.size,
    finalSizeBytes: file.size,
    durationSec: null,
  };

  if (options?.signal?.aborted) {
    return { ...base, reason: "skipped" };
  }
  if (!isWebCodecsSupported()) {
    return { ...base, reason: "unsupported" };
  }

  const profile = VIDEO_PROFILES[purpose];
  let input: import("mediabunny").Input | null = null;
  let conversion: import("mediabunny").Conversion | null = null;
  let removeAbortListener: (() => void) | null = null;

  try {
    const mb = await import("mediabunny");
    if (options?.signal?.aborted) {
      return { ...base, reason: "skipped" };
    }

    input = new mb.Input({
      formats: mb.ALL_FORMATS,
      source: new mb.BlobSource(file),
    });

    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      return { ...base, reason: "fallback" };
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
      throw new VideoDurationExceededError(durationSec);
    }

    const fpsMetrics = await videoTrack
      .computeFrameRateMetrics({ targetPacketCount: 120 })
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
      return { ...base, durationSec, reason: "already_compact" };
    }

    const canDecodeVideo = await videoTrack.canDecode().catch(() => false);
    if (!canDecodeVideo) {
      return { ...base, durationSec, reason: "unsupported" };
    }

    const targetDims = computeTargetDimensions(displayWidth, displayHeight, profile);
    const videoQuality = new mb.Quality({
      bitrate: profile.targetVideoBitrate,
      bitrateMode: "variable",
    });

    const canEncodeAvc = await mb
      .canEncodeVideo("avc", {
        width: targetDims.width,
        height: targetDims.height,
        quality: videoQuality,
      })
      .catch(() => false);

    if (!canEncodeAvc) {
      return { ...base, durationSec, reason: "unsupported" };
    }

    // Check audio compatibility: if the source has audio that isn't already AAC,
    // verify the browser can encode AAC so we never silently strip audio needed for sync.
    const audioTrack = await input.getPrimaryAudioTrack();
    let audioOptions: import("mediabunny").ConversionAudioOptions | undefined;
    if (audioTrack) {
      const audioCodec = await audioTrack.getCodec().catch(() => null);
      if (audioCodec !== "aac") {
        const audioQuality = new mb.Quality({
          bitrate: profile.audioBitrate,
          bitrateMode: "variable",
        });
        const channels = profile.audioChannels ?? (await audioTrack.getNumberOfChannels().catch(() => 2));
        const canEncodeAac = await mb
          .canEncodeAudio("aac", {
            numberOfChannels: Math.max(1, Math.min(2, channels || 2)),
            sampleRate: 48000,
            quality: audioQuality,
          })
          .catch(() => false);
        if (!canEncodeAac) {
          return { ...base, durationSec, reason: "unsupported" };
        }
        audioOptions = {
          codec: "aac",
          quality: audioQuality,
          sampleRate: 48000,
          ...(profile.audioChannels ? { numberOfChannels: profile.audioChannels } : {}),
        };
      }
    }

    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }),
      target,
    });

    const needsResize = targetDims.width !== displayWidth || targetDims.height !== displayHeight;
    const needsFpsCap = fps !== null && fps > profile.maxFps;

    conversion = await mb.Conversion.init({
      input,
      output,
      tracks: "primary",
      showWarnings: false,
      video: {
        codec: "avc",
        quality: videoQuality,
        ...(needsResize ? { width: targetDims.width, height: targetDims.height, fit: "fill" } : {}),
        ...(needsFpsCap ? { frameRate: profile.targetFps } : {}),
        forceTranscode: true,
      },
      ...(audioOptions ? { audio: audioOptions } : {}),
    });

    if (!conversion.isValid) {
      return { ...base, durationSec, reason: "unsupported" };
    }

    if (options?.signal) {
      const onAbort = () => {
        void conversion?.cancel().catch(() => {});
      };
      if (options.signal.aborted) {
        await conversion.cancel().catch(() => {});
        return { ...base, durationSec, reason: "skipped" };
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => options.signal?.removeEventListener("abort", onAbort);
    }

    let lastPct = -1;
    conversion.onProgress = (progress) => {
      const pct = Math.max(0, Math.min(99, Math.round(progress * 100)));
      if (pct !== lastPct) {
        lastPct = pct;
        options?.onProgress?.(pct);
      }
    };

    await conversion.execute();

    if (options?.signal?.aborted) {
      return { ...base, durationSec, reason: "skipped" };
    }

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      return { ...base, durationSec, reason: "fallback" };
    }

    const structuralChange =
      reasons.includes("resolution") || reasons.includes("frame_rate") || reasons.includes("codec");
    const sizeAccepted = structuralChange
      ? buffer.byteLength <= file.size * 1.15
      : buffer.byteLength < file.size * 0.92;

    if (!sizeAccepted) {
      return { ...base, durationSec, reason: "not_smaller" };
    }

    options?.onProgress?.(100);
    const optimizedFile = new File([buffer], replaceExtension(file.name, ".mp4"), {
      type: "video/mp4",
      lastModified: file.lastModified,
    });

    return {
      file: optimizedFile,
      optimized: true,
      originalSizeBytes: file.size,
      finalSizeBytes: optimizedFile.size,
      durationSec,
      reason: "optimized",
    };
  } catch (err) {
    if (err instanceof VideoDurationExceededError) {
      throw err;
    }
    if (options?.signal?.aborted) {
      return { ...base, reason: "skipped" };
    }
    return { ...base, reason: "fallback" };
  } finally {
    removeAbortListener?.();
    try {
      input?.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
}
