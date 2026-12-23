import {
  computeTargetDimensions,
  estimateTotalBitrate,
  getVideoNormalizationReasons,
  isDurationWithinLimit,
  MAX_VIDEO_DURATION_SEC,
  normalizeVideoCodecName,
  STREAMING_ENCODE_CHUNK_BYTES,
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
/** Only stream-encode-while-uploading when the source is large enough that overlapping encode & upload saves real wall-clock time. */
const STREAM_ENCODE_MIN_BYTES = 18 * 1024 * 1024;
/** Always optimize very large files (> 250 MB) on device if WebCodecs is available. */
const ALWAYS_OPTIMIZE_ABOVE_BYTES = 250 * 1024 * 1024;

let cachedThroughputBps: number | null = null;
let cachedEncodeSpeedRatio: number | null = null;

function isMobileUserAgent(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

/**
 * Records observed device WebCodecs encode speed (`videoDurationSec / wallClockSec`)
 * so the smart speed gate learns how fast this specific device's GPU actually is.
 */
export function recordDeviceEncodeSpeed(durationSec: number | null | undefined, elapsedMs: number): void {
  if (!durationSec || durationSec < 1 || elapsedMs < 200) return;
  const ratio = durationSec / (elapsedMs / 1000);
  if (!Number.isFinite(ratio) || ratio <= 0) return;
  const clamped = Math.max(0.15, Math.min(20, ratio));
  cachedEncodeSpeedRatio =
    cachedEncodeSpeedRatio === null ? clamped : cachedEncodeSpeedRatio * 0.65 + clamped * 0.35;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(ENCODE_SPEED_STORAGE_KEY, cachedEncodeSpeedRatio.toFixed(3));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getEstimatedEncodeSpeedRatio(): number {
  if (cachedEncodeSpeedRatio !== null) return cachedEncodeSpeedRatio;
  try {
    if (typeof localStorage !== "undefined") {
      const saved = Number(localStorage.getItem(ENCODE_SPEED_STORAGE_KEY));
      if (Number.isFinite(saved) && saved > 0.1) {
        cachedEncodeSpeedRatio = saved;
        return saved;
      }
    }
  } catch {
    // Ignore
  }
  return isMobileUserAgent() ? 1.0 : 1.8;
}

/**
 * Records observed network upload throughput (exponential moving average)
 * so client-side optimization can skip slow re-encoding when a fast uplink
 * would finish uploading a borderline clip in < 4 seconds.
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
    // Ignore storage errors
  }
  // Note: Chrome privacy-caps `navigator.connection.downlink` at 10 Mbps even on 1 Gbps fiber!
  // Only rely on downlink on mobile; on desktop, assume a conservative 45 Mbps broadband baseline
  // until real chunk throughput calibrates it on the first transfer.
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

// ============================================================================
// Reusable Web Worker manager (offloads Mediabunny/WebCodecs from main thread)
// ============================================================================

let sharedOptimizerWorker: Worker | null = null;
let workerUnavailable = false;
let workerJobSeq = 0;

function getOptimizerWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined" || typeof window === "undefined") {
    return null;
  }
  if (sharedOptimizerWorker) return sharedOptimizerWorker;
  try {
    sharedOptimizerWorker = new Worker(
      new URL("./video-optimizer.worker.ts", import.meta.url),
      { type: "module" },
    );
    sharedOptimizerWorker.onerror = () => {
      try {
        sharedOptimizerWorker?.terminate();
      } catch {
        // Ignore
      }
      sharedOptimizerWorker = null;
      workerUnavailable = true;
    };
    return sharedOptimizerWorker;
  } catch {
    workerUnavailable = true;
    return null;
  }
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
 * Instant container-header probe via Mediabunny in a Web Worker (~10-30ms),
 * avoiding Chrome's 2-6s `<video>` timeout hang on HEVC/MOV files.
 * Falls back cleanly to `<video>` probing when Workers are unavailable.
 */
export async function probeVideoMetadataFast(
  file: File,
  timeoutMs = 2000,
): Promise<BrowserVideoMetadata> {
  const worker = getOptimizerWorker();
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
 * Decides whether it is worth launching the on-device WebCodecs optimizer
 * before uploading. Already-compact clips skip transcoding completely, and
 * borderline browser-playable clips on fast uplinks skip slow client re-encode
 * when uploading directly finishes faster.
 */
export function shouldOptimizeVideoInBrowser(
  meta: BrowserVideoMetadata,
  fileSizeBytes: number,
  purpose: VideoUploadPurpose,
  estimatedUplinkBps?: number | null,
  encodeSpeedRatio?: number | null,
): boolean {
  const reasons = getVideoNormalizationReasons(meta, fileSizeBytes, purpose);
  if (reasons.length > 0) {
    // Calibrated speed gate: because server normalization runs 100% asynchronously in the
    // background for all purposes (raw, direct, vault), only run on-device WebCodecs when
    // client transcode + smaller upload actually beats raw 6-way parallel upload by >= 20% and >= 2.5s!
    if (
      estimatedUplinkBps &&
      estimatedUplinkBps > 0 &&
      fileSizeBytes <= ALWAYS_OPTIMIZE_ABOVE_BYTES
    ) {
      const rawUploadSec = (fileSizeBytes * 8) / estimatedUplinkBps;
      const profile = VIDEO_PROFILES[purpose];
      const speedRatio = Math.max(0.2, encodeSpeedRatio ?? getEstimatedEncodeSpeedRatio());

      if (meta.durationSec && meta.durationSec > 0) {
        const estCompressedBytes =
          ((profile.targetVideoBitrate + profile.audioBitrate) / 8) * meta.durationSec;
        const optUploadSec = (estCompressedBytes * 8) / estimatedUplinkBps;
        const encodeSec = meta.durationSec / speedRatio;
        const canOverlapStream = purpose !== "direct" && fileSizeBytes >= STREAM_ENCODE_MIN_BYTES;
        const estOptTotalSec =
          (canOverlapStream ? Math.max(encodeSec, optUploadSec) : encodeSec + optUploadSec) + 0.6;

        if (estOptTotalSec >= rawUploadSec * 0.8 || rawUploadSec - estOptTotalSec < 2.5) {
          return false;
        }
      } else {
        // Duration unknown: skip if raw upload itself takes < 4 seconds at estimated uplink
        const codec = normalizeVideoCodecName(meta.codec);
        const isPlayable = !codec || codec === "h264" || codec === "vp8" || codec === "vp9";
        if (isPlayable && rawUploadSec <= 4.0) {
          return false;
        }
      }
    }
    return true;
  }

  // If `<video>` couldn't parse container metadata (e.g. HEVC MOV in Chrome) and
  // the file is large, let Mediabunny demux and inspect exact stream properties.
  if (
    meta.durationSec === null &&
    meta.width === null &&
    fileSizeBytes >= UNKNOWN_METADATA_OPTIMIZE_THRESHOLD_BYTES
  ) {
    // On very fast uplinks (e.g. >= 80 Mbps), uploading 30-80 MB raw takes < 8s and lets the
    // server probe & normalize asynchronously in the background without blocking the user.
    if (estimatedUplinkBps && estimatedUplinkBps >= 80_000_000 && fileSizeBytes <= 80 * 1024 * 1024) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Returns true when a clip is a strong candidate for streaming fragmented MP4
 * transcode-while-uploading (large `raw`/`vault` files where output is guaranteed
 * to be significantly smaller than input, hiding upload latency behind GPU encode).
 */
export function shouldStreamOptimizeInBrowser(
  meta: BrowserVideoMetadata,
  fileSizeBytes: number,
  purpose: VideoUploadPurpose,
): boolean {
  if (purpose === "direct") return false;
  if (fileSizeBytes < STREAM_ENCODE_MIN_BYTES) return false;
  if (!isWebCodecsSupported() || typeof Worker === "undefined") return false;
  const reasons = getVideoNormalizationReasons(meta, fileSizeBytes, purpose);
  if (reasons.includes("resolution") || reasons.includes("frame_rate")) return true;
  const bitrate = estimateTotalBitrate(fileSizeBytes, meta.durationSec);
  if (bitrate !== null && bitrate >= 14_000_000) return true;
  return false;
}

function replaceExtension(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return `${base || "clip"}${ext}`;
}

/**
 * Streaming fragmented-MP4 (`fMP4`) browser optimization in a Web Worker.
 * Invokes `onChunk(offset, bytes)` with 4 MB chunks AS Mediabunny encodes them,
 * allowing parallel network uploads to run concurrently with GPU transcoding.
 */
export async function streamOptimizeVideoInBrowser(
  file: File,
  purpose: VideoUploadPurpose,
  options: {
    signal?: AbortSignal;
    chunkSize?: number;
    onChunk: (offset: number, bytes: Uint8Array) => void;
    onProgress?: (pct: number) => void;
  },
): Promise<StreamOptimizationOutcome> {
  if (options.signal?.aborted) {
    return { optimized: false, totalSize: 0, durationSec: null, reason: "skipped" };
  }
  if (!isWebCodecsSupported() || purpose === "direct") {
    return { optimized: false, totalSize: 0, durationSec: null, reason: "unsupported" };
  }
  const worker = getOptimizerWorker();
  if (!worker) {
    return { optimized: false, totalSize: 0, durationSec: null, reason: "unsupported" };
  }

  const id = nextWorkerJobId();
  return new Promise<StreamOptimizationOutcome>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (outcome: StreamOptimizationOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = () => {
      worker.postMessage({ type: "cancel", id } satisfies OptimizerWorkerRequest);
      finish({ optimized: false, totalSize: 0, durationSec: null, reason: "skipped" });
    };

    const onError = () => {
      finish({ optimized: false, totalSize: 0, durationSec: null, reason: "fallback" });
    };

    const onMessage = (ev: MessageEvent<OptimizerWorkerResponse>) => {
      const data = ev.data;
      if (!data || data.id !== id) return;
      if (data.type === "progress") {
        options.onProgress?.(data.pct);
        return;
      }
      if (data.type === "stream_chunk") {
        options.onChunk(data.offset, new Uint8Array(data.buffer));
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
        finish({
          optimized: data.reason === "optimized",
          totalSize: data.totalSize ?? 0,
          durationSec: data.durationSec,
          reason: data.reason,
        });
      }
    };

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    if (options.signal) {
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
      streaming: true,
      chunkSize: options.chunkSize ?? STREAMING_ENCODE_CHUNK_BYTES,
    } satisfies OptimizerWorkerRequest);
  });
}

/**
 * Hardware-accelerated browser transcode powered by `mediabunny` + WebCodecs.
 * Runs in a dedicated Web Worker when available (zero UI thread contention) and
 * explicitly requests GPU `prefer-hardware` encoding.
 *
 * Never throws for unsupported codecs/devices — returns a fallback outcome so
 * the caller can seamlessly upload the raw file in parallel chunks.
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

  // Prefer dedicated Web Worker path
  const worker = getOptimizerWorker();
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
        streaming: false,
      } satisfies OptimizerWorkerRequest);
    });
  }

  // Fallback main-thread execution (environments without Worker support)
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

    let hardwareAcceleration: "prefer-hardware" | "no-preference" = "prefer-hardware";
    const canEncodeHw = await mb
      .canEncodeVideo("avc", {
        width: targetDims.width,
        height: targetDims.height,
        quality: videoQuality,
        hardwareAcceleration: "prefer-hardware",
      })
      .catch(() => false);

    if (!canEncodeHw) {
      hardwareAcceleration = "no-preference";
      const canEncodeAny = await mb
        .canEncodeVideo("avc", {
          width: targetDims.width,
          height: targetDims.height,
          quality: videoQuality,
        })
        .catch(() => false);
      if (!canEncodeAny) {
        return { ...base, durationSec, reason: "unsupported" };
      }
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
        hardwareAcceleration,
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
