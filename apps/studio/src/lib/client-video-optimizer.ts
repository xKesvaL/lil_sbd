import {
  computeTargetDimensions,
  getVideoNormalizationReasons,
  isDurationWithinLimit,
  MAX_VIDEO_DURATION_SEC,
  normalizeVideoCodecName,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";
import type {
  OptimizerWorkerRequest,
  OptimizerWorkerResponse,
} from "#/lib/video-optimizer.worker";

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
  | "too_slow"
  | "not_smaller"
  | "fallback";

export interface ClientOptimizationOutcome {
  file: File;
  optimized: boolean;
  originalSizeBytes: number;
  finalSizeBytes: number;
  durationSec: number | null;
  reason: ClientOptimizationReason;
  observedSpeedRatio?: number;
}

export interface StreamOptimizationOutcome {
  optimized: boolean;
  totalSize: number;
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
const THROUGHPUT_STORAGE_KEY = "studio:upload-throughput-bps-v1";
const ENCODE_SPEED_STORAGE_KEY = "studio:device-encode-speed-v1";
/** Always consider GPU compression for very large clips (> 250 MB) IF hardware encode is fast. */
const LARGE_CLIP_OPTIMIZE_BYTES = 250 * 1024 * 1024;
/** If a device previously measured slower than 0.8x realtime, skip browser compression immediately. */
const MIN_VIABLE_DEVICE_ENCODE_RATIO = 0.8;

let cachedThroughputBps: number | null = null;
let cachedEncodeSpeedRatio: number | null = null;

function isMobileUserAgent(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

/**
 * Records an observed device WebCodecs encode speed ratio (`videoDurationSec / wallClockSec`)
 * directly — used both after fast encodes and when the 3-second watchdog aborts a slow encode.
 */
export function recordObservedEncodeSpeedRatio(ratio: number): void {
  if (!Number.isFinite(ratio) || ratio <= 0) return;
  const clamped = Math.max(0.1, Math.min(20, ratio));
  // If a watchdog just proved this device is slow (< 0.8x), trust that immediately so
  // subsequent clips in the same batch don't waste 3 seconds retrying software encode.
  cachedEncodeSpeedRatio =
    cachedEncodeSpeedRatio === null || clamped < MIN_VIABLE_DEVICE_ENCODE_RATIO
      ? clamped
      : cachedEncodeSpeedRatio * 0.65 + clamped * 0.35;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(ENCODE_SPEED_STORAGE_KEY, cachedEncodeSpeedRatio.toFixed(3));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Records observed device WebCodecs encode speed (`videoDurationSec / wallClockSec`)
 * so the smart speed gate learns how fast this specific device's GPU actually is.
 */
export function recordDeviceEncodeSpeed(
  durationSec: number | null | undefined,
  elapsedMs: number,
): void {
  if (!durationSec || durationSec < 1 || elapsedMs < 200) return;
  recordObservedEncodeSpeedRatio(durationSec / (elapsedMs / 1000));
}

export function getEstimatedEncodeSpeedRatio(): number {
  if (cachedEncodeSpeedRatio !== null) return cachedEncodeSpeedRatio;
  try {
    if (typeof localStorage !== "undefined") {
      const saved = Number(localStorage.getItem(ENCODE_SPEED_STORAGE_KEY));
      if (Number.isFinite(saved) && saved > 0.05) {
        cachedEncodeSpeedRatio = saved;
        return saved;
      }
    }
  } catch {
    // Ignore
  }
  return isMobileUserAgent() ? 1.2 : 1.8;
}

/**
 * Records observed network upload throughput (exponential moving average)
 * so client-side optimization skips re-encoding whenever direct parallel upload is faster.
 */
export function recordUploadThroughput(bytes: number, elapsedMs: number): void {
  if (bytes < 128 * 1024 || elapsedMs < 20) return;
  const sampleBps = (bytes * 8 * 1000) / elapsedMs;
  if (!Number.isFinite(sampleBps) || sampleBps <= 0) return;
  const clamped = Math.max(500_000, Math.min(2_000_000_000, sampleBps));
  cachedThroughputBps =
    cachedThroughputBps === null ? clamped : cachedThroughputBps * 0.7 + clamped * 0.3;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(THROUGHPUT_STORAGE_KEY, String(Math.round(cachedThroughputBps)));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getEstimatedUplinkBps(): number | null {
  if (cachedThroughputBps !== null) return cachedThroughputBps;
  try {
    if (typeof localStorage !== "undefined") {
      const saved = Number(localStorage.getItem(THROUGHPUT_STORAGE_KEY));
      if (Number.isFinite(saved) && saved > 0) {
        cachedThroughputBps = saved;
        return saved;
      }
    }
  } catch {
    // Ignore
  }
  // Chrome privacy-caps `navigator.connection.downlink` at 10 Mbps even on 1 Gbps fiber!
  if (isMobileUserAgent()) {
    if (typeof navigator !== "undefined") {
      const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
      if (conn && typeof conn.downlink === "number" && conn.downlink > 0) {
        return conn.downlink * 1_000_000 * 0.5;
      }
    }
    return 12_000_000;
  }
  if (typeof window !== "undefined") {
    return 45_000_000;
  }
  return null;
}

export function resetClientSpeedModelForTests(): void {
  cachedThroughputBps = null;
  cachedEncodeSpeedRatio = null;
}

export function isWebCodecsSupported(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof globalThis.VideoEncoder === "function" &&
    typeof globalThis.VideoDecoder === "function" &&
    typeof globalThis.EncodedVideoChunk === "function"
  );
}

/**
 * Computes the minimum real-time encode speed (`videoSec / wallSec`) required for
 * on-device compression + compressed upload to beat raw parallel upload.
 * Floored at `1.1x` realtime so slow/software encodes always abort within 3 seconds.
 */
export function computeMinEncodeSpeedRatio(
  fileSizeBytes: number,
  durationSec: number | null | undefined,
  purpose: VideoUploadPurpose,
  estimatedUplinkBps?: number | null,
): number {
  if (!durationSec || durationSec <= 0 || !estimatedUplinkBps || estimatedUplinkBps <= 0) {
    return 1.1;
  }
  const profile = VIDEO_PROFILES[purpose];
  const estCompressedBytes =
    ((profile.targetVideoBitrate + profile.audioBitrate) / 8) * durationSec;
  const savedBytes = fileSizeBytes - estCompressedBytes;
  if (savedBytes <= 0) return 10;
  const savedUploadSec = (savedBytes * 8) / estimatedUplinkBps;
  if (savedUploadSec <= 2) return 10;
  // Require encode time to stay strictly below 80% of the upload time saved
  const requiredRatio = durationSec / (savedUploadSec * 0.8);
  return Math.max(1.1, Math.min(8, Number(requiredRatio.toFixed(2))));
}

// ============================================================================
// Dedicated Probe Worker & Encode Worker (probing never queues behind encoding)
// ============================================================================

let sharedProbeWorker: Worker | null = null;
let sharedEncodeWorker: Worker | null = null;
let workerUnavailable = false;
let workerJobSeq = 0;

function createWorkerInstance(onCrash: () => void): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined" || typeof window === "undefined") {
    return null;
  }
  try {
    const worker = new Worker(
      new URL("./video-optimizer.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onerror = () => {
      try {
        worker.terminate();
      } catch {
        // Ignore
      }
      onCrash();
    };
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

function getProbeWorker(): Worker | null {
  if (sharedProbeWorker) return sharedProbeWorker;
  sharedProbeWorker = createWorkerInstance(() => {
    sharedProbeWorker = null;
  });
  return sharedProbeWorker;
}

function getEncodeWorker(): Worker | null {
  if (sharedEncodeWorker) return sharedEncodeWorker;
  sharedEncodeWorker = createWorkerInstance(() => {
    sharedEncodeWorker = null;
  });
  return sharedEncodeWorker;
}

function nextWorkerJobId(): string {
  workerJobSeq++;
  return `opt-${Date.now()}-${workerJobSeq}`;
}

/**
 * Fast `<video>` metadata probe fallback (used when Worker/Mediabunny probe is unavailable).
 */
export function probeBrowserVideoMetadata(
  file: File,
  timeoutMs = 2500,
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
 * Instant container-header probe via Mediabunny in a dedicated Probe Web Worker (~10-30ms),
 * never blocked behind an active GPU encode and avoiding Chrome's 2-6s `<video>` timeout hang.
 */
export async function probeVideoMetadataFast(
  file: File,
  timeoutMs = 2000,
): Promise<BrowserVideoMetadata> {
  const worker = getProbeWorker();
  if (!worker) {
    return probeBrowserVideoMetadata(file, timeoutMs);
  }

  const id = nextWorkerJobId();
  const workerMeta = await new Promise<BrowserVideoMetadata | null>((resolve) => {
    let settled = false;
    const done = (res: BrowserVideoMetadata | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener("message", onMessage);
      resolve(res);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const onMessage = (ev: MessageEvent<OptimizerWorkerResponse>) => {
      const data = ev.data;
      if (!data || data.id !== id) return;
      if (data.type === "probe_result") {
        done(data.meta);
      }
    };
    worker.addEventListener("message", onMessage);
    const req: OptimizerWorkerRequest = { type: "probe", id, file };
    worker.postMessage(req);
  });

  if (workerMeta && (workerMeta.durationSec !== null || workerMeta.width !== null)) {
    return workerMeta;
  }
  return probeBrowserVideoMetadata(file, timeoutMs);
}

/**
 * Decides whether it is worth launching hardware GPU WebCodecs compression
 * before uploading. Already-compact clips, devices with slow/software-only
 * encoders, and clips where direct parallel upload beats compress+upload skip
 * client compression completely.
 */
export function shouldOptimizeVideoInBrowser(
  meta: BrowserVideoMetadata,
  fileSizeBytes: number,
  purpose: VideoUploadPurpose,
  estimatedUplinkBps?: number | null,
  encodeSpeedRatio?: number | null,
): boolean {
  const effectiveSpeedRatio = encodeSpeedRatio ?? getEstimatedEncodeSpeedRatio();
  // If this device was already measured slower than 0.8x realtime, skip client compression immediately
  if (effectiveSpeedRatio < MIN_VIABLE_DEVICE_ENCODE_RATIO) {
    return false;
  }

  const reasons = getVideoNormalizationReasons(meta, fileSizeBytes, purpose);
  if (reasons.length > 0) {
    if (estimatedUplinkBps && estimatedUplinkBps > 0) {
      const rawUploadSec = (fileSizeBytes * 8) / estimatedUplinkBps;
      const profile = VIDEO_PROFILES[purpose];
      const speedRatio = Math.max(0.2, effectiveSpeedRatio);

      // Very large clips (> 250 MB) benefit dramatically from fast hardware compression
      // (e.g. 360 MB 1080p30 phone video -> ~75 MB) even on fast links, provided HW GPU is fast.
      if (fileSizeBytes > LARGE_CLIP_OPTIMIZE_BYTES && speedRatio >= 1.1) {
        return true;
      }

      if (meta.durationSec && meta.durationSec > 0) {
        const estCompressedBytes =
          ((profile.targetVideoBitrate + profile.audioBitrate) / 8) * meta.durationSec;
        const optUploadSec = (estCompressedBytes * 8) / estimatedUplinkBps;
        const encodeSec = meta.durationSec / speedRatio;
        const estOptTotalSec = encodeSec + optUploadSec + 0.8;

        if (estOptTotalSec >= rawUploadSec * 0.82 || rawUploadSec - estOptTotalSec < 3.0) {
          return false;
        }
      } else {
        const codec = normalizeVideoCodecName(meta.codec);
        const isPlayable = !codec || codec === "h264" || codec === "vp8" || codec === "vp9";
        if (isPlayable && rawUploadSec <= 5.0) {
          return false;
        }
      }
    }
    return true;
  }

  if (
    meta.durationSec === null &&
    meta.width === null &&
    fileSizeBytes >= UNKNOWN_METADATA_OPTIMIZE_THRESHOLD_BYTES
  ) {
    if (estimatedUplinkBps && estimatedUplinkBps >= 80_000_000 && fileSizeBytes <= 80 * 1024 * 1024) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Streaming fMP4 transcode-while-upload is intentionally disabled: buffered hardware GPU
 * encoding (1 clip at a time, pipelined with 6-way parallel XHR upload of the previous clip)
 * avoids 100% -> 1% drain resets, avoids double-encode fallbacks, and verifies output size
 * before transmitting bytes.
 */
export function shouldStreamOptimizeInBrowser(
  _meta: BrowserVideoMetadata,
  _fileSizeBytes: number,
  _purpose: VideoUploadPurpose,
): boolean {
  return false;
}

function replaceExtension(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return `${base || "clip"}${ext}`;
}

/**
 * Hardware-accelerated browser compression powered by `mediabunny` + WebCodecs.
 * Runs in a dedicated Encode Web Worker with strict `prefer-hardware` enforcement
 * and a real-time 3-second speed watchdog so slow/software devices abort cleanly
 * and upload raw at full parallel speed instead of stalling for minutes.
 */
export async function optimizeVideoInBrowser(
  file: File,
  purpose: VideoUploadPurpose,
  options?: {
    signal?: AbortSignal;
    minSpeedRatio?: number;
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

  const worker = getEncodeWorker();
  if (worker) {
    const id = nextWorkerJobId();
    return new Promise<ClientOptimizationOutcome>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        options?.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (outcome: ClientOptimizationOutcome) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(outcome);
      };

      const onAbort = () => {
        worker.postMessage({ type: "cancel", id } satisfies OptimizerWorkerRequest);
        finish({ ...base, reason: "skipped" });
      };

      const onError = () => {
        finish({ ...base, reason: "fallback" });
      };

      const onMessage = (ev: MessageEvent<OptimizerWorkerResponse>) => {
        const data = ev.data;
        if (!data || data.id !== id) return;
        if (data.type === "progress") {
          options?.onProgress?.(data.pct);
          return;
        }
        if (data.type === "duration_exceeded") {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new VideoDurationExceededError(data.durationSec));
          return;
        }
        if (data.type === "done") {
          if (data.reason === "too_slow" && typeof data.observedSpeedRatio === "number") {
            recordObservedEncodeSpeedRatio(data.observedSpeedRatio);
          }
          if (data.reason === "optimized" && data.buffer && data.buffer.byteLength > 0) {
            const optimizedFile = new File([data.buffer], replaceExtension(file.name, ".mp4"), {
              type: "video/mp4",
              lastModified: file.lastModified,
            });
            finish({
              file: optimizedFile,
              optimized: true,
              originalSizeBytes: file.size,
              finalSizeBytes: optimizedFile.size,
              durationSec: data.durationSec,
              reason: "optimized",
            });
          } else {
            finish({
              ...base,
              durationSec: data.durationSec,
              reason: data.reason,
              observedSpeedRatio: data.observedSpeedRatio,
            });
          }
        }
      };

      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      if (options?.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      worker.postMessage({
        type: "optimize",
        id,
        file,
        purpose,
        minSpeedRatio: options?.minSpeedRatio,
      } satisfies OptimizerWorkerRequest);
    });
  }

  // Main-thread fallback (environments without Worker support)
  const profile = VIDEO_PROFILES[purpose];
  let input: import("mediabunny").Input | null = null;
  let conversion: import("mediabunny").Conversion | null = null;
  let removeAbortListener: (() => void) | null = null;
  let abortedTooSlow = false;
  let observedSlowRatio: number | undefined;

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

    const canEncodeHw = await mb
      .canEncodeVideo("avc", {
        width: targetDims.width,
        height: targetDims.height,
        quality: videoQuality,
        hardwareAcceleration: "prefer-hardware",
      })
      .catch(() => false);

    if (!canEncodeHw) {
      return { ...base, durationSec, reason: "unsupported" };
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
      format: new mb.Mp4OutputFormat({
        fastStart: purpose === "direct" ? "reserve" : false,
      }),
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
        hardwareAcceleration: "prefer-hardware",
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

    const minSpeedRatio = Math.max(0.8, Math.min(10, options?.minSpeedRatio ?? 1.1));
    const encodeStartedAt = Date.now();
    let lastPct = -1;

    conversion.onProgress = (progress) => {
      const clamped = Math.max(0, Math.min(1, progress));
      const pct = Math.max(0, Math.min(99, Math.round(clamped * 100)));
      if (pct !== lastPct) {
        lastPct = pct;
        options?.onProgress?.(pct);
      }
      const elapsedMs = Date.now() - encodeStartedAt;
      if (
        !abortedTooSlow &&
        durationSec &&
        durationSec >= 5 &&
        elapsedMs >= 3_000 &&
        clamped < 0.75
      ) {
        const liveRatio = (durationSec * clamped) / (elapsedMs / 1000);
        if (liveRatio < minSpeedRatio) {
          abortedTooSlow = true;
          observedSlowRatio = Math.max(0.1, Number(liveRatio.toFixed(3)));
          recordObservedEncodeSpeedRatio(observedSlowRatio);
          void conversion?.cancel().catch(() => {});
        }
      }
    };

    await conversion.execute();

    if (abortedTooSlow) {
      return {
        ...base,
        durationSec,
        reason: "too_slow",
        observedSpeedRatio: observedSlowRatio,
      };
    }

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
    if (abortedTooSlow) {
      return {
        ...base,
        reason: "too_slow",
        observedSpeedRatio: observedSlowRatio,
      };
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
