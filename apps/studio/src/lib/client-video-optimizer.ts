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
  MAX_VIDEO_DURATION_SEC,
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
  codec?: AdaptiveCompressionCodec;
  tier?: AdaptiveCompressionTier;
  planLabel?: string;
}

export interface OptimizeProgressInfo {
  codec?: AdaptiveCompressionCodec;
  tier?: AdaptiveCompressionTier;
  planLabel?: string;
}

/** Receives the compressed file while it is being encoded. */
export interface OptimizedOutputSink {
  write(position: number, data: Uint8Array): void;
  toFile(totalSize: number, name: string, lastModified: number): File | null;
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
/** v1 held per-chunk speeds, which underestimated parallel uploads. */
const THROUGHPUT_STORAGE_KEY = "studio:upload-throughput-bps-v2";
/** Below this, encoder start-up and the watchdog's sample cost more than compressing saves. */
const MIN_SAVED_UPLOAD_SEC = 5;
const METER_WINDOW_MS = 2_000;
const METER_IDLE_MS = 3_000;

let cachedThroughputBps: number | null = null;

function isMobileUserAgent(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

export function getDeviceMemoryGb(): number | null {
  if (typeof navigator === "undefined") return null;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof mem === "number" && Number.isFinite(mem) && mem > 0 ? mem : null;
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

let meterWindow: { startedAtMs: number; lastAtMs: number; bytes: number } | null = null;

/**
 * Feeds bytes as they leave on any concurrent request, so the recorded speed is
 * the whole uplink rather than one chunk's share of it.
 */
export function recordUploadedBytes(bytes: number): void {
  if (bytes <= 0) return;
  const now = Date.now();
  // The first bytes after a pause only start the clock.
  if (!meterWindow || now - meterWindow.lastAtMs > METER_IDLE_MS) {
    meterWindow = { startedAtMs: now, lastAtMs: now, bytes: 0 };
    return;
  }
  meterWindow.lastAtMs = now;
  meterWindow.bytes += bytes;
  const elapsedMs = now - meterWindow.startedAtMs;
  if (elapsedMs < METER_WINDOW_MS) return;
  recordUploadThroughput(meterWindow.bytes, elapsedMs);
  meterWindow = { startedAtMs: now, lastAtMs: now, bytes: 0 };
}

/** Drops the current sample, for when requests are waiting on something other than the network. */
export function pauseUploadMeter(): void {
  meterWindow = null;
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
  meterWindow = null;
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
 * Decides whether it is worth trying hardware GPU compression before uploading:
 * the clip needs normalizing and a smaller file would save real upload time.
 * How fast this device encodes is judged live by the encode watchdog.
 */
export function shouldOptimizeVideoInBrowser(
  meta: BrowserVideoMetadata,
  fileSizeBytes: number,
  purpose: VideoUploadPurpose,
  estimatedUplinkBps?: number | null,
  plans?: CompressionPlan[],
): boolean {
  const unknownLargeClip =
    meta.durationSec === null &&
    meta.width === null &&
    fileSizeBytes >= UNKNOWN_METADATA_OPTIMIZE_THRESHOLD_BYTES;
  const reasons = getVideoNormalizationReasons(meta, fileSizeBytes, purpose);

  if (!unknownLargeClip && reasons.length === 0) {
    if (!plans || plans.length === 0) {
      return false;
    }
    return plans.some((plan) =>
      shouldReencodeAlreadyCompactClip({
        plan,
        fileSizeBytes,
        durationSec: meta.durationSec,
        purpose,
        uplinkBps: estimatedUplinkBps,
      }),
    );
  }

  const bestTargetBitrate =
    plans && plans.length > 0
      ? Math.min(...plans.map((p) => p.targetVideoBitrate))
      : undefined;
  const savedUploadSec = estimateSavedUploadSec(
    fileSizeBytes,
    meta.durationSec,
    purpose,
    estimatedUplinkBps,
    0,
    bestTargetBitrate,
  );
  return savedUploadSec === null || savedUploadSec > MIN_SAVED_UPLOAD_SEC;
}

export function replaceExtension(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return `${base || "clip"}${ext}`;
}

/** Reports the current page visibility, then every change until the returned stop is called. */
function forwardPageVisibility(onChange: (hidden: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  const report = () => onChange(document.visibilityState === "hidden");
  report();
  document.addEventListener("visibilitychange", report);
  return () => document.removeEventListener("visibilitychange", report);
}

/**
 * Hardware-accelerated browser compression powered by `mediabunny` + WebCodecs.
 * Runs in a dedicated Encode Web Worker with strict `prefer-hardware` enforcement
 * and an encode watchdog that stops once compressing no longer beats uploading
 * the original.
 */
export async function optimizeVideoInBrowser(
  file: File,
  purpose: VideoUploadPurpose,
  options?: {
    signal?: AbortSignal;
    uplinkBps?: number | null;
    backlogBytesAhead?: number;
    plans?: CompressionPlan[];
    subscribeNetworkUpdate?: (
      listener: (update: { uplinkBps: number | null; backlogBytesAhead: number }) => void,
    ) => () => void;
    onProgress?: (pct: number, info?: OptimizeProgressInfo) => void;
    /** Streams the output here while encoding. Ignored without Web Worker support. */
    sink?: OptimizedOutputSink;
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
      let stopForwardingVisibility: (() => void) | null = null;
      let stopNetworkSub: (() => void) | null = null;

      const cleanup = () => {
        stopForwardingVisibility?.();
        stopNetworkSub?.();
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
          options?.onProgress?.(data.pct, {
            codec: data.codec,
            tier: data.tier,
            planLabel: data.planLabel,
          });
          return;
        }
        if (data.type === "duration_exceeded") {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new VideoDurationExceededError(data.durationSec));
          return;
        }
        if (data.type === "chunk") {
          options?.sink?.write(data.position, new Uint8Array(data.data));
          return;
        }
        if (data.type === "done") {
          if (data.reason !== "optimized") {
            finish({ ...base, durationSec: data.durationSec, reason: data.reason });
            return;
          }
          const name = replaceExtension(file.name, ".mp4");
          const optimizedFile = data.buffer?.byteLength
            ? new File([data.buffer], name, { type: "video/mp4", lastModified: file.lastModified })
            : (options?.sink?.toFile(data.totalSize ?? 0, name, file.lastModified) ?? null);
          if (!optimizedFile) {
            finish({ ...base, durationSec: data.durationSec, reason: "fallback" });
            return;
          }
          finish({
            file: optimizedFile,
            optimized: true,
            originalSizeBytes: file.size,
            finalSizeBytes: optimizedFile.size,
            durationSec: data.durationSec,
            reason: "optimized",
            codec: data.codec,
            tier: data.tier,
            planLabel: data.planLabel,
          });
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

      stopForwardingVisibility = forwardPageVisibility((hidden) => {
        worker.postMessage({ type: "visibility", hidden } satisfies OptimizerWorkerRequest);
      });
      if (options?.subscribeNetworkUpdate) {
        stopNetworkSub = options.subscribeNetworkUpdate((update) => {
          worker.postMessage({
            type: "network_update",
            id,
            uplinkBps: update.uplinkBps,
            backlogBytesAhead: update.backlogBytesAhead,
          } satisfies OptimizerWorkerRequest);
        });
      }
      worker.postMessage({
        type: "optimize",
        id,
        file,
        purpose,
        uplinkBps: options?.uplinkBps,
        backlogBytesAhead: options?.backlogBytesAhead,
        plans: options?.plans,
        stream: Boolean(options?.sink),
      } satisfies OptimizerWorkerRequest);
    });
  }

  // Main-thread fallback (environments without Worker support)
  const profile = VIDEO_PROFILES[purpose];
  const candidatePlans =
    options?.plans && options.plans.length > 0 ? options.plans : [buildFastHardwarePlan(purpose)];
  let input: import("mediabunny").Input | null = null;
  let activeConversion: import("mediabunny").Conversion | null = null;
  let removeAbortListener: (() => void) | null = null;
  let stopForwardingVisibility: (() => void) | null = null;
  let stopNetworkSub: (() => void) | null = null;
  let watchdog: EncodeWatchdog | null = null;
  const stopWatchdog = () => {
    watchdog?.stop();
    watchdog = null;
  };
  let liveUplinkBps: number | null = options?.uplinkBps ?? null;
  let liveBacklogBytesAhead = Math.max(0, options?.backlogBytesAhead ?? 0);
  let pageHidden =
    typeof document !== "undefined" && document.visibilityState === "hidden";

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
      return { ...base, durationSec, reason: "already_compact" };
    }

    const canDecodeVideo = await videoTrack.canDecode().catch(() => false);
    if (!canDecodeVideo) {
      return { ...base, durationSec, reason: "unsupported" };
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

    if (options?.signal) {
      const onAbort = () => {
        void activeConversion?.cancel().catch(() => {});
      };
      if (options.signal.aborted) {
        return { ...base, durationSec, reason: "skipped" };
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => options.signal?.removeEventListener("abort", onAbort);
    }

    stopForwardingVisibility = forwardPageVisibility((hidden) => {
      pageHidden = hidden;
      watchdog?.setHidden(hidden);
    });
    if (options?.subscribeNetworkUpdate) {
      stopNetworkSub = options.subscribeNetworkUpdate((update) => {
        liveUplinkBps = update.uplinkBps;
        liveBacklogBytesAhead = Math.max(0, update.backlogBytesAhead);
        watchdog?.updateNetwork(update);
      });
    }

    const needsResize = targetDims.width !== displayWidth || targetDims.height !== displayHeight;
    const needsFpsCap = fps !== null && fps > profile.maxFps;
    const structuralChange =
      reasons.includes("resolution") || reasons.includes("frame_rate") || reasons.includes("codec");

    let anySupported = false;
    let anyTooSlow = false;
    let steppedDownFromTooSlow = false;

    for (const plan of eligiblePlans) {
      if (options?.signal?.aborted) {
        return { ...base, durationSec, reason: "skipped" };
      }
      if (plan.abortWhenHidden && pageHidden) continue;
      if (steppedDownFromTooSlow) {
        if (plan.tier === "deep_sw") continue;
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
        if (savedSec !== null && savedSec <= MIN_SAVED_UPLOAD_SEC) break;
      }

      const videoQuality =
        plan.qualitativeQuality !== null
          ? new mb.Quality(plan.qualitativeQuality)
          : plan.quantizer !== null
            ? new mb.Quality({
                quantizer: plan.quantizer,
                bitrate: plan.targetVideoBitrate,
                bitrateMode: "variable",
              })
            : new mb.Quality({
                bitrate: plan.targetVideoBitrate,
                bitrateMode: "variable",
              });

      const canEncodePlan = await mb
        .canEncodeVideo(plan.codec, {
          width: targetDims.width,
          height: targetDims.height,
          quality: videoQuality,
          hardwareAcceleration: plan.hardwareAcceleration,
        })
        .catch(() => false);
      if (!canEncodePlan) continue;

      anySupported = true;
      let abortedTooSlow = false;
      const target = new mb.BufferTarget();
      let writtenBytes = 0;
      target.on("write", ({ end }) => {
        writtenBytes = Math.max(writtenBytes, end);
      });
      const output = new mb.Output({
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
      if (options?.signal?.aborted) {
        await conversion.cancel().catch(() => {});
        activeConversion = null;
        return { ...base, durationSec, reason: "skipped" };
      }

      let lastPct = -1;
      stopWatchdog();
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
        onTooSlow: () => {
          abortedTooSlow = true;
          void conversion.cancel().catch(() => {});
        },
      });

      options?.onProgress?.(0, {
        codec: plan.codec,
        tier: plan.tier,
        planLabel: plan.label,
      });

      conversion.onProgress = (progress) => {
        const clamped = Math.max(0, Math.min(1, progress));
        const pct = Math.max(0, Math.min(99, Math.round(clamped * 100)));
        if (pct !== lastPct) {
          lastPct = pct;
          options?.onProgress?.(pct, {
            codec: plan.codec,
            tier: plan.tier,
            planLabel: plan.label,
          });
        }
        watchdog?.progress(clamped, writtenBytes);
      };

      try {
        await conversion.execute();
      } catch {
        stopWatchdog();
        activeConversion = null;
        if (options?.signal?.aborted) return { ...base, durationSec, reason: "skipped" };
        if (abortedTooSlow) {
          anyTooSlow = true;
          steppedDownFromTooSlow = true;
          continue;
        }
        continue;
      }

      stopWatchdog();
      activeConversion = null;

      if (abortedTooSlow) {
        anyTooSlow = true;
        steppedDownFromTooSlow = true;
        continue;
      }
      if (options?.signal?.aborted) {
        return { ...base, durationSec, reason: "skipped" };
      }

      const buffer = target.buffer;
      if (!buffer || buffer.byteLength === 0) {
        continue;
      }

      const maxRatio = reasons.length === 0 ? ALREADY_COMPACT_MAX_SIZE_RATIO : plan.maxSizeRatio;
      const sizeAccepted = structuralChange
        ? buffer.byteLength <= file.size * 1.15
        : buffer.byteLength < file.size * maxRatio;

      if (!sizeAccepted) {
        return {
          ...base,
          durationSec,
          reason: reasons.length === 0 ? "already_compact" : "not_smaller",
        };
      }

      options?.onProgress?.(100, {
        codec: plan.codec,
        tier: plan.tier,
        planLabel: plan.label,
      });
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
        codec: plan.codec,
        tier: plan.tier,
        planLabel: plan.label,
      };
    }

    return {
      ...base,
      durationSec,
      reason: options?.signal?.aborted
        ? "skipped"
        : anyTooSlow
          ? "too_slow"
          : !anySupported
            ? "unsupported"
            : reasons.length === 0
              ? "already_compact"
              : "fallback",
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
    stopWatchdog();
    stopForwardingVisibility?.();
    stopNetworkSub?.();
    removeAbortListener?.();
    try {
      input?.dispose();
    } catch {
      // Ignore dispose errors
    }
  }
}
