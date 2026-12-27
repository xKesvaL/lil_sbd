import {
  acquireUploadWakeLock,
  type BackgroundUploadJobSnapshot,
  canHandOffToBackgroundFetch,
  isMobileUploadDevice,
  isStandalonePwa,
  tryHandOffProxyUploadToServiceWorker,
  tryRunBackgroundFetchDirectS3Upload,
  tryRunBackgroundFetchProxyUpload,
  tryRunServiceWorkerDirectS3Upload,
} from "#/lib/background-upload";
import { LocalFileReadError, readChunkBlobSafely } from "#/lib/file-staging";
import {
  computeMinEncodeSpeedRatio,
  getEstimatedUplinkBps,
  isWebCodecsSupported,
  optimizeVideoInBrowser,
  probeVideoMetadataFast,
  recordDeviceEncodeSpeed,
  recordUploadThroughput,
  shouldOptimizeVideoInBrowser,
  VideoDurationExceededError,
} from "#/lib/client-video-optimizer";
import {
  DEFAULT_PROXY_CHUNK_CONCURRENCY,
  DEFAULT_S3_CHUNK_CONCURRENCY,
  formatUploadBytes,
  getMaxUploadBytes,
  hasAllowedExtension,
  isDurationWithinLimit,
  isVideoPurpose,
  MAX_ADAPTIVE_CHUNK_BYTES,
  MAX_VIDEO_DURATION_SEC,
  MIN_UPLOAD_CHUNK_BYTES,
  ONESHOT_UPLOAD_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  type UploadPurpose,
} from "#/lib/upload-policy";
import { subscribeLiveUploadEvents } from "#/lib/use-studio-events";

export type UploadStage =
  | "probing"
  | "optimizing_device"
  | "uploading"
  | "optimizing_server"
  | "finalizing";

export type UploadTransportKind =
  | "oneshot"
  | "parallel_xhr"
  | "direct_s3"
  | "background_fetch"
  | "service_worker";

export interface UploadProgressEvent {
  stage: UploadStage;
  /** 0..100 within the current stage. */
  stagePct: number;
  /** Human-readable status label for banners and progress bars. */
  label: string;
  /** Optional contextual detail (e.g. chunk retry note or compression-skip explanation). */
  phaseDetail?: string | null;
  /** Active network transport used for this upload. */
  transport?: UploadTransportKind;
  /** True while the user can skip on-device transcoding and upload the raw file. */
  canSkipDeviceOptimization: boolean;
  /** True when streaming fMP4 chunks live while GPU is encoding (legacy, always false). */
  streamingLive?: boolean;
  /** Live smoothed upload transfer speed in bytes/sec (when uploading). */
  speedBps?: number;
  originalSizeBytes: number;
  uploadSizeBytes: number;
  uploadedBytes: number;
}

export interface UploadController {
  /** Stops on-device WebCodecs optimization and immediately starts chunked raw upload. */
  skipDeviceOptimization: () => void;
  /** Cancels the entire upload (device transcode, active chunk, or server FFmpeg job). */
  cancel: () => void;
}

export interface UploadMediaOptions {
  file: File;
  purpose: UploadPurpose;
  clientDurationSec?: number;
  /** Skip client optimization stage (e.g. when already optimized by a batch pipeline stage). */
  skipClientOptimization?: boolean;
  /** Hint that the passed file was already optimized on device. */
  alreadyOptimizedOnDevice?: boolean;
  /** Original file size before pre-optimization (for accurate progress labels). */
  originalSizeBytesOverride?: number;
  /** Optional cap on parallel proxy chunk workers (used by batch coordinator to share bandwidth). */
  maxChunkConcurrency?: number;
  /** Optional catalog track ID to run zero-RTT inline acoustic sync inside raw upload finalize. */
  syncTrackId?: string | null;
  /** Fires the exact millisecond all payload bytes finish uploading (before server finalize/sync). */
  onBytesUploaded?: () => void;
  vault?: {
    tags?: string[];
    energyLevel?: string;
    label?: string;
  };
  signal?: AbortSignal;
  onProgress?: (event: UploadProgressEvent) => void;
  onController?: (controller: UploadController) => void;
}

const MAX_INIT_RETRIES = 4;
const MAX_CHUNK_RETRIES = 8;
const MAX_FINALIZE_RETRIES = 5;
const MAX_POLL_CONSECUTIVE_ERRORS = 10;
const INITIAL_POLL_INTERVAL_MS = 350;
const MAX_POLL_INTERVAL_MS = 850;

/**
 * Inactivity watchdog while request bytes are being uploaded.
 * Resets every time progress advances, so steady slow uplinks NEVER time out.
 */
const CHUNK_STALL_TIMEOUT_MS = 60_000;
/** Tighter stall watchdog for parallel chunks so dead TCP sockets retry quickly instead of hanging. */
const PARALLEL_CHUNK_STALL_TIMEOUT_MS = 18_000;
/**
 * Generous wait after the browser hands the chunk to the OS TCP buffer, giving
 * slow uplinks plenty of time to drain buffered bytes and receive the server ACK.
 */
const CHUNK_RESPONSE_TIMEOUT_MS = 120_000;
const STATUS_SYNC_TIMEOUT_MS = 15_000;
const FINALIZE_TIMEOUT_MS = 180_000;

/** Chunk duration targets for adaptive sizing. */
const FAST_CHUNK_THRESHOLD_MS = 2_000;
const SLOW_CHUNK_THRESHOLD_MS = 12_000;
const MAX_BACKOFF_MS = 30_000;
const DIRECT_S3_CONCURRENCY = DEFAULT_S3_CHUNK_CONCURRENCY;
const CHECKPOINT_DB_NAME = "studio-upload-checkpoints-v1";
const CHECKPOINT_STORE_NAME = "checkpoints";
const CHECKPOINT_TTL_MS = 23 * 60 * 60 * 1000;

/** Cache server storage strategy (proxy_chunked vs direct_s3) to eliminate wasted presign-init RTTs on NVMe. */
const STRATEGY_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedServerStrategy: { strategy: "proxy_chunked" | "direct_s3"; expiresAt: number } | null = null;

/** Primes the storage strategy from server loader data (skips presign-init RTT on local NVMe). */
export function primeUploadStrategyHint(strategy: "proxy_chunked" | "direct_s3"): void {
  cachedServerStrategy = {
    strategy,
    expiresAt: Date.now() + STRATEGY_CACHE_TTL_MS,
  };
}

export function resetUploadStrategyCacheForTests(): void {
  cachedServerStrategy = null;
}

export interface ResumableUploadCheckpoint {
  fingerprint: string;
  objectId: string;
  uploadId: string;
  storageKey: string;
  partSize: number;
  parts: Array<{ partNumber: number; url: string }>;
  completedParts: Record<number, string>;
  updatedAt: number;
}

export function buildUploadFingerprint(
  file: Pick<File, "name" | "size" | "lastModified">,
  purpose: UploadPurpose,
): string {
  return `${purpose}:${file.name}:${file.size}:${file.lastModified}`;
}

function openCheckpointDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CHECKPOINT_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CHECKPOINT_STORE_NAME)) {
          db.createObjectStore(CHECKPOINT_STORE_NAME, { keyPath: "fingerprint" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadUploadCheckpoint(
  fingerprint: string,
): Promise<ResumableUploadCheckpoint | null> {
  const db = await openCheckpointDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CHECKPOINT_STORE_NAME, "readonly");
      const req = tx.objectStore(CHECKPOINT_STORE_NAME).get(fingerprint);
      req.onsuccess = () => {
        const row = req.result as ResumableUploadCheckpoint | undefined;
        db.close();
        if (!row || Date.now() - row.updatedAt > CHECKPOINT_TTL_MS) {
          resolve(null);
          return;
        }
        resolve(row);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveUploadCheckpoint(checkpoint: ResumableUploadCheckpoint): Promise<void> {
  const db = await openCheckpointDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CHECKPOINT_STORE_NAME, "readwrite");
      tx.objectStore(CHECKPOINT_STORE_NAME).put(checkpoint);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function clearUploadCheckpoint(fingerprint: string): Promise<void> {
  const db = await openCheckpointDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CHECKPOINT_STORE_NAME, "readwrite");
      tx.objectStore(CHECKPOINT_STORE_NAME).delete(fingerprint);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

function encodeUploadMetaHeader(meta: Record<string, unknown>): string {
  const json = JSON.stringify(meta);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

async function tryDirectS3MultipartUpload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  clientDurationSec?: number | null;
  vault?: UploadMediaOptions["vault"];
  signal: AbortSignal;
  onBytesUploaded?: () => void;
  emit: (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: { canSkip?: boolean; uploadSizeBytes?: number; uploadedBytes?: number },
  ) => void;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  // Skip presign-init round-trip completely when server recently reported local NVMe proxy mode!
  if (
    cachedServerStrategy &&
    cachedServerStrategy.strategy === "proxy_chunked" &&
    Date.now() < cachedServerStrategy.expiresAt
  ) {
    return { handled: false };
  }

  const {
    file,
    originalSizeBytes,
    purpose,
    clientDurationSec,
    vault,
    signal,
    onBytesUploaded,
    emit,
  } = params;
  const fingerprint = buildUploadFingerprint(file, purpose);

  const emitFromSw = (snap: BackgroundUploadJobSnapshot) => {
    const mappedStage: UploadStage =
      snap.stage === "finalizing"
        ? "finalizing"
        : snap.stage === "optimizing_server"
          ? "optimizing_server"
          : "uploading";
    if (mappedStage === "finalizing" || mappedStage === "optimizing_server") {
      onBytesUploaded?.();
    }
    emit(mappedStage, snap.stagePct, snap.label, {
      uploadSizeBytes: snap.totalSize,
      uploadedBytes: snap.uploadedBytes,
    });
  };

  let checkpoint = await loadUploadCheckpoint(fingerprint);
  let objectId: string;
  let uploadId: string;
  let storageKey: string;
  let partSize: number;
  let parts: Array<{ partNumber: number; url: string }>;
  let completedParts: Record<number, string> = {};

  if (checkpoint && checkpoint.parts.length > 0 && checkpoint.partSize > 0) {
    objectId = checkpoint.objectId;
    uploadId = checkpoint.uploadId;
    storageKey = checkpoint.storageKey;
    partSize = checkpoint.partSize;
    parts = checkpoint.parts;
    completedParts = { ...checkpoint.completedParts };
  } else {
    let presignRes: Response;
    try {
      presignRes = await fetchWithTimeout(
        "/api/socials/uploads/presign-init",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            purpose,
            fileName: file.name,
            totalSize: file.size,
            mimeType: file.type,
            clientDurationSec: clientDurationSec ?? null,
          }),
        },
        signal,
        20_000,
      );
    } catch (err) {
      if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
      return { handled: false };
    }

    if (!presignRes.ok) {
      return { handled: false };
    }

    const presignJson = (await presignRes.json().catch(() => null)) as {
      strategy?: string;
      objectId?: string;
      uploadId?: string;
      storageKey?: string;
      putUrl?: string;
      contentType?: string;
      partSize?: number;
      parts?: Array<{ partNumber: number; url: string }>;
    } | null;

    if (!presignJson || presignJson.strategy === "proxy_chunked") {
      cachedServerStrategy = {
        strategy: "proxy_chunked",
        expiresAt: Date.now() + STRATEGY_CACHE_TTL_MS,
      };
      return { handled: false };
    }

    // Fast path: Single-part presigned PUT for S3/R2 files <= 16 MB (skips multipart Create/Complete XML!)
    if (
      presignJson.strategy === "direct_s3_single" &&
      presignJson.objectId &&
      presignJson.putUrl
    ) {
      cachedServerStrategy = {
        strategy: "direct_s3",
        expiresAt: Date.now() + STRATEGY_CACHE_TTL_MS,
      };
      const putStart = Date.now();
      const blob = await readChunkBlobSafely(file);
      const putRes = await fetchWithTimeout(
        presignJson.putUrl,
        { method: "PUT", body: blob },
        signal,
        CHUNK_RESPONSE_TIMEOUT_MS,
      );
      if (!putRes.ok) {
        throw new Error(`Direct S3 upload failed (${putRes.status})`);
      }
      recordUploadThroughput(blob.size, Date.now() - putStart);
      emit("finalizing", 100, "Finalizing direct upload...", {
        uploadSizeBytes: file.size,
        uploadedBytes: file.size,
      });
      const completeRes = await fetchJsonWithRetry<{
        status?: string;
        result?: TResult;
        error?: string;
      }>(
        "/api/socials/uploads/presign-complete",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objectId: presignJson.objectId,
            purpose,
            singlePut: true,
            parts: [],
            clientDurationSec: clientDurationSec ?? null,
            ...(purpose === "vault" && vault ? { vault } : {}),
          }),
        },
        {
          signal,
          maxRetries: MAX_FINALIZE_RETRIES,
          timeoutMs: FINALIZE_TIMEOUT_MS,
          fallbackError: "Could not complete direct upload",
        },
      );
      if (!completeRes.ok || completeRes.body.status !== "ready") {
        throw new Error(completeRes.body.error || "Could not finalize direct upload");
      }
      return { handled: true, result: completeRes.body.result as TResult };
    }

    if (
      presignJson.strategy !== "direct_s3" ||
      !presignJson.objectId ||
      !presignJson.uploadId ||
      !presignJson.storageKey ||
      !presignJson.partSize ||
      !Array.isArray(presignJson.parts) ||
      presignJson.parts.length === 0
    ) {
      return { handled: false };
    }

    cachedServerStrategy = {
      strategy: "direct_s3",
      expiresAt: Date.now() + STRATEGY_CACHE_TTL_MS,
    };

    objectId = presignJson.objectId;
    uploadId = presignJson.uploadId;
    storageKey = presignJson.storageKey;
    partSize = presignJson.partSize;
    parts = presignJson.parts;
    checkpoint = {
      fingerprint,
      objectId,
      uploadId,
      storageKey,
      partSize,
      parts,
      completedParts: {},
      updatedAt: Date.now(),
    };
    await saveUploadCheckpoint(checkpoint);
  }

  let uploadedBytes = 0;
  for (const part of parts) {
    if (completedParts[part.partNumber]) {
      const start = (part.partNumber - 1) * partSize;
      const end = Math.min(file.size, start + partSize);
      uploadedBytes += Math.max(0, end - start);
    }
  }

  const remainingQueue = parts.filter((p) => !completedParts[p.partNumber]);
  let cursor = 0;

  if (Object.keys(completedParts).length === 0) {
    const bgS3 = await tryRunBackgroundFetchDirectS3Upload<TResult>({
      file,
      originalSizeBytes,
      purpose,
      objectId,
      s3UploadId: uploadId,
      storageKey,
      partSize,
      parts,
      clientDurationSec,
      vault,
      signal,
      onSnapshot: emitFromSw,
    });
    if (bgS3.handled) {
      await clearUploadCheckpoint(fingerprint);
      return bgS3;
    }
  }

  const swS3 = await tryRunServiceWorkerDirectS3Upload<TResult>({
    file,
    originalSizeBytes,
    purpose,
    objectId,
    s3UploadId: uploadId,
    storageKey,
    partSize,
    parts,
    completedParts,
    clientDurationSec,
    vault,
    signal,
    onSnapshot: emitFromSw,
  });
  if (swS3.handled) {
    await clearUploadCheckpoint(fingerprint);
    return swS3;
  }

  try {
    const worker = async () => {
      while (true) {
        if (signal.aborted) throw makeAbortError();
        const myIndex = cursor++;
        if (myIndex >= remainingQueue.length) break;
        const part = remainingQueue[myIndex]!;
        const start = (part.partNumber - 1) * partSize;
        const end = Math.min(file.size, start + partSize);
        const blob = await readChunkBlobSafely(file.slice(start, end));

        let etag: string | null = null;
        let attempt = 0;
        while (!etag) {
          if (signal.aborted) throw makeAbortError();
          await waitForOnline(signal, () => {
            const pct = Math.min(99, Math.round((uploadedBytes / file.size) * 100));
            emit("uploading", pct, "Offline — waiting for connection...", {
              uploadSizeBytes: file.size,
              uploadedBytes,
            });
          });

          const putStart = Date.now();
          try {
            const putRes = await fetchWithTimeout(
              part.url,
              { method: "PUT", body: blob },
              signal,
              CHUNK_RESPONSE_TIMEOUT_MS,
            );
            if (putRes.ok) {
              recordUploadThroughput(blob.size, Date.now() - putStart);
              etag =
                putRes.headers.get("etag") ||
                putRes.headers.get("ETag") ||
                `"part-${part.partNumber}"`;
              break;
            }
            if (!isRetryableStatus(putRes.status) || attempt >= MAX_CHUNK_RETRIES) {
              throw new Error(`Direct upload part ${part.partNumber} failed (${putRes.status})`);
            }
          } catch (err) {
            if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
            if (attempt >= MAX_CHUNK_RETRIES) throw err;
          }
          attempt++;
          await sleep(computeBackoffMs(attempt), signal);
        }

        completedParts[part.partNumber] = etag;
        uploadedBytes = Math.min(file.size, uploadedBytes + blob.size);
        const pct = Math.min(99, Math.round((uploadedBytes / file.size) * 100));
        emit("uploading", pct, `Uploading directly to edge (${pct}%)...`, {
          uploadSizeBytes: file.size,
          uploadedBytes,
        });

        await saveUploadCheckpoint({
          fingerprint,
          objectId,
          uploadId,
          storageKey,
          partSize,
          parts,
          completedParts: { ...completedParts },
          updatedAt: Date.now(),
        });
      }
    };

    const workerCount = Math.min(DIRECT_S3_CONCURRENCY, Math.max(1, remainingQueue.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    emit("finalizing", 100, "Finalizing direct upload...", {
      uploadSizeBytes: file.size,
      uploadedBytes: file.size,
    });

    const orderedParts = parts.map((p) => ({
      partNumber: p.partNumber,
      etag: completedParts[p.partNumber]!,
    }));

    const completeRes = await fetchJsonWithRetry<{
      status?: string;
      result?: TResult;
      error?: string;
    }>(
      "/api/socials/uploads/presign-complete",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          objectId,
          purpose,
          parts: orderedParts,
          clientDurationSec: clientDurationSec ?? null,
          ...(purpose === "vault" && vault ? { vault } : {}),
        }),
      },
      {
        signal,
        maxRetries: MAX_FINALIZE_RETRIES,
        timeoutMs: FINALIZE_TIMEOUT_MS,
        fallbackError: "Could not complete direct upload",
      },
    );

    if (!completeRes.ok || completeRes.body.status !== "ready") {
      throw new Error(completeRes.body.error || "Could not finalize direct upload");
    }

    await clearUploadCheckpoint(fingerprint);
    return { handled: true, result: completeRes.body.result as TResult };
  } catch (err) {
    if (isUploadAbortError(err) || signal.aborted) {
      await clearUploadCheckpoint(fingerprint);
      fetch("/api/socials/uploads/presign-abort", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objectId }),
        keepalive: true,
      }).catch(() => {});
    }
    throw err;
  }
}

function makeAbortError(): Error {
  const err = new Error("Upload cancelled");
  err.name = "AbortError";
  return err;
}

export function isUploadAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 408;
}

function computeBackoffMs(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.85 + Math.random() * 0.3;
  return Math.round(base * jitter);
}

export function computeNextChunkSize(
  currentSize: number,
  outcome: { ok: true; elapsedMs: number; wasFullChunk: boolean } | { ok: false },
  bounds: { min: number; max: number },
): number {
  const clamp = (size: number) => Math.max(bounds.min, Math.min(bounds.max, size));
  if (!outcome.ok) {
    return clamp(Math.floor(currentSize / 2));
  }
  if (outcome.elapsedMs > SLOW_CHUNK_THRESHOLD_MS) {
    return clamp(Math.floor(currentSize / 2));
  }
  if (outcome.wasFullChunk && outcome.elapsedMs < FAST_CHUNK_THRESHOLD_MS) {
    return clamp(currentSize * 2);
  }
  return clamp(currentSize);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function waitForPageVisible(signal: AbortSignal, onHidden?: () => void): Promise<void> {
  if (!isDocumentHidden()) return Promise.resolve();
  onHidden?.();

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }

    const cleanup = () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("pageshow", onFocus);
      }
      signal.removeEventListener("abort", onAbort);
    };

    const onVisible = () => {
      cleanup();
      resolve();
    };

    const onVisibility = () => {
      if (!isDocumentHidden()) onVisible();
    };

    const onFocus = () => {
      if (!isDocumentHidden()) onVisible();
    };

    const onAbort = () => {
      cleanup();
      reject(makeAbortError());
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      window.addEventListener("pageshow", onFocus);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForOnline(signal: AbortSignal, onOffline?: () => void): Promise<void> {
  if (!isBrowserOffline()) return Promise.resolve();
  onOffline?.();

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }

    const cleanup = () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
      }
      clearInterval(recheckTimer);
      signal.removeEventListener("abort", onAbort);
    };

    const onOnline = () => {
      cleanup();
      resolve();
    };

    const onAbort = () => {
      cleanup();
      reject(makeAbortError());
    };

    const recheckTimer = setInterval(() => {
      if (!isBrowserOffline()) {
        onOnline();
      }
    }, 2500);

    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline, { once: true });
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Response> {
  if (signal.aborted) throw makeAbortError();

  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  signal.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (signal.aborted) throw makeAbortError();
    if (timedOut) throw new Error("Request timed out");
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

async function fetchJsonWithRetry<T extends Record<string, unknown>>(
  url: string,
  init: RequestInit,
  options: {
    signal: AbortSignal;
    maxRetries: number;
    timeoutMs: number;
    fallbackError: string;
    onRetry?: (
      attempt: number,
      maxRetries: number,
      reason: { status: number | null; message: string },
    ) => void;
    onOffline?: () => void;
  },
): Promise<{ status: number; ok: boolean; body: T }> {
  let attempt = 0;

  while (true) {
    await waitForOnline(options.signal, options.onOffline);
    if (options.signal.aborted) throw makeAbortError();

    let failureStatus: number | null = null;
    let failureMessage = options.fallbackError;

    try {
      const res = await fetchWithTimeout(url, init, options.signal, options.timeoutMs);
      const body = (await res.json().catch(() => ({}))) as T;

      if (res.ok || !isRetryableStatus(res.status) || attempt >= options.maxRetries) {
        return { status: res.status, ok: res.ok, body };
      }
      failureStatus = res.status;
      failureMessage =
        typeof body.error === "string" && body.error ? body.error : `HTTP ${res.status}`;
    } catch (err) {
      if (isUploadAbortError(err) || options.signal.aborted) throw makeAbortError();
      failureMessage = err instanceof Error ? err.message : options.fallbackError;
      if (attempt >= options.maxRetries) {
        throw err instanceof Error ? err : new Error(options.fallbackError);
      }
    }

    attempt++;
    if (typeof console !== "undefined") {
      console.warn("[studio-upload] request retry", {
        url,
        attempt,
        status: failureStatus,
        message: failureMessage,
      });
    }
    options.onRetry?.(attempt, options.maxRetries, {
      status: failureStatus,
      message: failureMessage,
    });
    await waitForOnline(options.signal, options.onOffline);
    const delayMs = attempt === 1 && failureStatus === null ? 350 : computeBackoffMs(attempt);
    await sleep(delayMs, options.signal);
  }
}

async function reconcileRemoteOffset(
  sessionUrl: string,
  signal: AbortSignal,
  uploadToken?: string | null,
): Promise<number | null> {
  if (signal.aborted || isBrowserOffline()) return null;
  try {
    const headers: Record<string, string> = {};
    if (uploadToken) headers["x-upload-token"] = uploadToken;
    const res = await fetchWithTimeout(
      sessionUrl,
      { method: "GET", headers },
      signal,
      STATUS_SYNC_TIMEOUT_MS,
    );
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { receivedBytes?: unknown } | null;
    if (body && typeof body.receivedBytes === "number" && Number.isFinite(body.receivedBytes)) {
      return body.receivedBytes;
    }
    return null;
  } catch (err) {
    if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
    return null;
  }
}

function sendChunkXhr(
  url: string,
  offset: number,
  chunk: Blob,
  signal: AbortSignal,
  onChunkBytesLoaded: (loadedBytes: number) => void,
  extraHeaders?: Record<string, string>,
  stallTimeoutMs = CHUNK_STALL_TIMEOUT_MS,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.timeout = 0;
    xhr.setRequestHeader("x-chunk-offset", String(offset));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) {
        xhr.setRequestHeader(k, v);
      }
    }

    let settled = false;
    let lastLoaded = 0;
    let watchdog: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (watchdog !== null) {
        clearTimeout(watchdog);
        watchdog = null;
      }
      signal.removeEventListener("abort", onAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const armWatchdog = (timeoutMs: number, message: string) => {
      if (settled) return;
      if (watchdog !== null) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          xhr.abort();
        } catch {
          // Ignore abort errors on already-closed XHR
        }
        reject(new Error(message));
      }, timeoutMs);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        xhr.abort();
      } catch {
        // Ignore
      }
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });

    armWatchdog(stallTimeoutMs, "Upload stalled waiting for network");

    xhr.upload.onprogress = (ev) => {
      if (settled || !ev.lengthComputable) return;
      const loaded = Math.min(chunk.size, ev.loaded);
      onChunkBytesLoaded(loaded);
      if (loaded > lastLoaded) {
        lastLoaded = loaded;
        if (loaded >= chunk.size) {
          armWatchdog(CHUNK_RESPONSE_TIMEOUT_MS, "Timed out waiting for server response");
        } else {
          armWatchdog(stallTimeoutMs, "Upload stalled waiting for network");
        }
      }
    };

    xhr.upload.onload = () => {
      if (settled) return;
      armWatchdog(CHUNK_RESPONSE_TIMEOUT_MS, "Timed out waiting for server response");
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      let body: Record<string, unknown> | null = null;
      try {
        body = JSON.parse(xhr.responseText || "null") as Record<string, unknown> | null;
      } catch {
        body = null;
      }
      resolve({ status: xhr.status, body });
    };

    xhr.onerror = () => {
      fail(new Error("Network error while uploading chunk"));
    };

    xhr.ontimeout = () => {
      fail(new Error("Chunk upload timed out"));
    };

    xhr.onabort = () => {
      fail(signal.aborted ? makeAbortError() : new Error("Upload connection aborted"));
    };

    xhr.send(chunk);
  });
}

function abortRemoteSession(uploadId: string, uploadToken?: string | null): void {
  const headers: Record<string, string> = {};
  if (uploadToken) headers["x-upload-token"] = uploadToken;
  void fetch(`/api/socials/uploads/${encodeURIComponent(uploadId)}`, {
    method: "DELETE",
    headers,
    keepalive: true,
  }).catch(() => {});
}

/**
 * Waits for server-side FFmpeg normalization using real-time SSE events first
 * (0ms completion latency!) paired with fast adaptive polling fallback (350ms -> 850ms).
 */
async function waitForServerOptimization<TResult>(params: {
  uploadId: string;
  uploadToken?: string | null;
  initialPct: number;
  uploadSizeBytes: number;
  signal: AbortSignal;
  emit: (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: { uploadSizeBytes?: number; uploadedBytes?: number },
  ) => void;
}): Promise<TResult> {
  const { uploadId, uploadToken, uploadSizeBytes, signal, emit } = params;
  const sessionUrl = `/api/socials/uploads/${encodeURIComponent(uploadId)}`;
  let lastPct = params.initialPct;
  emit("optimizing_server", lastPct, `Optimizing on server (${lastPct}%)...`, {
    uploadSizeBytes,
    uploadedBytes: uploadSizeBytes,
  });

  const sseState: {
    done: { ok: true; result: TResult } | { ok: false; error: string } | null;
  } = { done: null };
  let wakeWaiter: (() => void) | null = null;

  const unsubscribeSse = subscribeLiveUploadEvents((ev) => {
    if (ev.uploadId !== uploadId) return;
    if (ev.type === "upload.progress" && typeof ev.progressPct === "number") {
      lastPct = ev.progressPct;
      emit("optimizing_server", lastPct, `Optimizing on server (${lastPct}%)...`, {
        uploadSizeBytes,
        uploadedBytes: uploadSizeBytes,
      });
    } else if (ev.type === "upload.completed") {
      sseState.done = { ok: true, result: ev.result as TResult };
      wakeWaiter?.();
    } else if (ev.type === "upload.failed") {
      sseState.done = { ok: false, error: ev.error || "Video optimization failed on server" };
      wakeWaiter?.();
    }
  });

  const sleepInterruptible = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(makeAbortError());
        return;
      }
      if (sseState.done) {
        resolve();
        return;
      }
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (wakeWaiter === finish) wakeWaiter = null;
        resolve();
      };
      const onAbort = () => {
        clearTimeout(timer);
        if (wakeWaiter === finish) wakeWaiter = null;
        reject(makeAbortError());
      };
      wakeWaiter = finish;
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  try {
    let consecutivePollErrors = 0;
    let pollAttempt = 0;

    while (true) {
      const doneBefore = sseState.done;
      if (doneBefore) {
        if (doneBefore.ok) {
          emit("optimizing_server", 100, "Optimization complete", {
            uploadSizeBytes,
            uploadedBytes: uploadSizeBytes,
          });
          return doneBefore.result;
        }
        throw new Error(doneBefore.error);
      }

      pollAttempt++;
      const baseMs = pollAttempt <= 8 ? INITIAL_POLL_INTERVAL_MS : MAX_POLL_INTERVAL_MS;
      const waitMs =
        consecutivePollErrors > 0
          ? Math.max(baseMs, computeBackoffMs(consecutivePollErrors))
          : baseMs;

      await sleepInterruptible(waitMs);

      const doneAfter = sseState.done;
      if (doneAfter) {
        if (doneAfter.ok) {
          emit("optimizing_server", 100, "Optimization complete", {
            uploadSizeBytes,
            uploadedBytes: uploadSizeBytes,
          });
          return doneAfter.result;
        }
        throw new Error(doneAfter.error);
      }

      await waitForOnline(signal, () => {
        emit("optimizing_server", lastPct, "Offline — waiting for connection...", {
          uploadSizeBytes,
          uploadedBytes: uploadSizeBytes,
        });
      });

      const headers: Record<string, string> = {};
      if (uploadToken) headers["x-upload-token"] = uploadToken;

      let statusRes: Response;
      try {
        statusRes = await fetchWithTimeout(sessionUrl, { method: "GET", headers }, signal, 30_000);
      } catch (err) {
        if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
        consecutivePollErrors++;
        if (consecutivePollErrors > MAX_POLL_CONSECUTIVE_ERRORS) {
          throw err instanceof Error ? err : new Error("Lost connection while optimizing video");
        }
        continue;
      }

      const statusJson = (await statusRes.json().catch(() => ({}))) as {
        status?: string;
        progressPct?: number | null;
        result?: TResult;
        error?: string;
      };
      if (!statusRes.ok) {
        if (
          isRetryableStatus(statusRes.status) &&
          consecutivePollErrors < MAX_POLL_CONSECUTIVE_ERRORS
        ) {
          consecutivePollErrors++;
          continue;
        }
        throw new Error(
          statusJson.error || `Could not check optimization status (${statusRes.status})`,
        );
      }

      consecutivePollErrors = 0;

      if (statusJson.status === "ready") {
        emit("optimizing_server", 100, "Optimization complete", {
          uploadSizeBytes,
          uploadedBytes: uploadSizeBytes,
        });
        return statusJson.result as TResult;
      }
      if (statusJson.status === "failed" || statusJson.status === "aborted") {
        throw new Error(statusJson.error || "Video optimization failed on server");
      }
      const pct = typeof statusJson.progressPct === "number" ? statusJson.progressPct : lastPct;
      lastPct = pct;
      emit("optimizing_server", pct, `Optimizing on server (${pct}%)...`, {
        uploadSizeBytes,
        uploadedBytes: uploadSizeBytes,
      });
    }
  } finally {
    unsubscribeSse();
  }
}

/**
 * Single-request atomic fast path for small/medium files (<= 12 MB).
 * Completes upload + server finalize in ONE HTTP round-trip!
 */
async function tryOneShotProxyUpload<TResult>(params: {
  file: File;
  purpose: UploadPurpose;
  clientDurationSec?: number;
  optimizedOnDevice: boolean;
  syncTrackId?: string | null;
  vault?: UploadMediaOptions["vault"];
  signal: AbortSignal;
  onBytesUploaded?: () => void;
  emit: (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: { uploadSizeBytes?: number; uploadedBytes?: number },
  ) => void;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  const {
    file,
    purpose,
    clientDurationSec,
    optimizedOnDevice,
    syncTrackId,
    vault,
    signal,
    onBytesUploaded,
    emit,
  } = params;
  if (file.size > ONESHOT_UPLOAD_MAX_BYTES) {
    return { handled: false };
  }

  const metaHeader = encodeUploadMetaHeader({
    purpose,
    fileName: file.name,
    mimeType: file.type,
    clientDurationSec: clientDurationSec ?? null,
    optimizedOnDevice,
    ...(purpose === "raw" && syncTrackId ? { syncTrackId } : {}),
    ...(purpose === "vault" && vault ? { vault } : {}),
  });

  const payload = isMobileUploadDevice() ? await readChunkBlobSafely(file) : file;
  const startMs = Date.now();

  let status = 0;
  let body: {
    oneShot?: boolean;
    status?: string;
    result?: TResult;
    uploadId?: string;
    progressPct?: number;
    error?: string;
  } = {};

  // Use XHR for 2-16 MB one-shot uploads so users get smooth 60fps byte progress + immediate
  // transition to "Syncing audio..." when bytes finish uploading (before server finalize completes).
  if (file.size > 2 * 1024 * 1024 && typeof XMLHttpRequest !== "undefined") {
    try {
      const xhrRes = await new Promise<{ status: number; body: Record<string, unknown> }>(
        (resolve, reject) => {
          if (signal.aborted) {
            reject(makeAbortError());
            return;
          }
          const xhr = new XMLHttpRequest();
          xhr.open("POST", "/api/socials/upload-oneshot");
          xhr.timeout = 0;
          xhr.setRequestHeader("Content-Type", "application/octet-stream");
          xhr.setRequestHeader("x-upload-meta", metaHeader);

          let settled = false;
          let lastEmit = 0;
          const onAbort = () => {
            if (settled) return;
            settled = true;
            try {
              xhr.abort();
            } catch {
              // Ignore
            }
            reject(makeAbortError());
          };
          signal.addEventListener("abort", onAbort, { once: true });

          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            try {
              xhr.abort();
            } catch {
              // Ignore
            }
            reject(new Error("One-shot upload timed out"));
          }, FINALIZE_TIMEOUT_MS);

          xhr.upload.onprogress = (ev) => {
            if (settled || !ev.lengthComputable) return;
            const now = Date.now();
            if (now - lastEmit < 80 && ev.loaded < file.size) return;
            lastEmit = now;
            const loaded = Math.min(file.size, ev.loaded);
            const pct = Math.min(99, Math.round((loaded / file.size) * 100));
            emit("uploading", pct, `Uploading (${pct}%)...`, {
              uploadSizeBytes: file.size,
              uploadedBytes: loaded,
            });
          };

          xhr.upload.onload = () => {
            if (settled) return;
            recordUploadThroughput(payload.size, Date.now() - startMs);
            onBytesUploaded?.();
            emit("finalizing", 100, "Finalizing upload...", {
              uploadSizeBytes: file.size,
              uploadedBytes: file.size,
            });
          };

          xhr.onload = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            let parsed: Record<string, unknown> = {};
            try {
              parsed = (JSON.parse(xhr.responseText || "{}") ?? {}) as Record<string, unknown>;
            } catch {
              parsed = {};
            }
            resolve({ status: xhr.status, body: parsed });
          };
          xhr.onerror = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(new Error("Network error during one-shot upload"));
          };
          xhr.onabort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(signal.aborted ? makeAbortError() : new Error("Upload aborted"));
          };

          xhr.send(payload);
        },
      );
      status = xhrRes.status;
      body = xhrRes.body as typeof body;
    } catch (err) {
      if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
      return { handled: false };
    }
  } else {
    let res: Response;
    try {
      res = await fetchWithTimeout(
        "/api/socials/upload-oneshot",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-upload-meta": metaHeader,
          },
          body: payload,
        },
        signal,
        FINALIZE_TIMEOUT_MS,
      );
    } catch (err) {
      if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
      return { handled: false };
    }
    status = res.status;
    body = (await res.json().catch(() => ({}))) as typeof body;
  }

  if (status === 404 || status === 405 || status === 413) {
    return { handled: false };
  }

  if (status < 200 || status >= 300) {
    if (isRetryableStatus(status)) {
      return { handled: false };
    }
    throw new Error(body.error || `Upload failed (${status})`);
  }

  if (body.oneShot !== true) {
    return { handled: false };
  }

  recordUploadThroughput(payload.size, Date.now() - startMs);
  onBytesUploaded?.();
  emit("uploading", 100, "Uploading (100%)...", {
    uploadSizeBytes: file.size,
    uploadedBytes: file.size,
  });

  if (body.status === "ready") {
    return { handled: true, result: body.result as TResult };
  }

  if (body.status === "processing" && body.uploadId) {
    const result = await waitForServerOptimization<TResult>({
      uploadId: body.uploadId,
      initialPct: body.progressPct ?? 0,
      uploadSizeBytes: file.size,
      signal,
      emit,
    });
    return { handled: true, result };
  }

  return { handled: false };
}

/**
 * Helper: computes exact un-uploaded byte ranges in `[0, totalSize)` given a list of
 * completed `[start, end)` intervals.
 */
function computeRemainingRanges(
  completed: Array<[number, number]>,
  totalSize: number,
): Array<{ start: number; end: number }> {
  if (totalSize <= 0) return [];
  const sorted = [...completed]
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev || s > prev[1]) {
      merged.push([s, e]);
    } else if (e > prev[1]) {
      prev[1] = e;
    }
  }
  const remaining: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) {
      remaining.push({ start: cursor, end: Math.min(totalSize, s) });
    }
    cursor = Math.max(cursor, e);
  }
  if (cursor < totalSize) {
    remaining.push({ start: cursor, end: totalSize });
  }
  return remaining;
}

async function reconcileRemoteRanges(
  sessionUrl: string,
  signal: AbortSignal,
  uploadToken?: string | null,
): Promise<Array<[number, number]> | null> {
  if (signal.aborted || isBrowserOffline()) return null;
  try {
    const headers: Record<string, string> = {};
    if (uploadToken) headers["x-upload-token"] = uploadToken;
    const res = await fetchWithTimeout(
      sessionUrl,
      { method: "GET", headers },
      signal,
      STATUS_SYNC_TIMEOUT_MS,
    );
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as {
      receivedRanges?: unknown;
      receivedBytes?: unknown;
    } | null;
    if (body && Array.isArray(body.receivedRanges)) {
      const valid = body.receivedRanges.filter(
        (r): r is [number, number] =>
          Array.isArray(r) &&
          r.length === 2 &&
          typeof r[0] === "number" &&
          typeof r[1] === "number" &&
          r[1] > r[0],
      );
      return valid;
    }
    if (body && typeof body.receivedBytes === "number" && body.receivedBytes > 0) {
      return [[0, body.receivedBytes]];
    }
    return null;
  } catch (err) {
    if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
    return null;
  }
}

/**
 * Adaptive zero-copy parallel foreground proxy chunk uploader (`x-chunk-mode: parallel` + `x-upload-token`).
 *
 * - Saturates the uplink with up to 6 concurrent XHR streams and smooth 60fps byte progress.
 * - Dynamically adapts chunk size (2 MB -> 4 -> 8 -> 16 MB on fast links, down to 512 KB on slow links).
 * - Zero-copy `file.slice()` on desktop (safe handle detachment on mobile).
 * - Detects stalled sockets in 18s and retries cleanly with user-visible retry status.
 * - Option 1 Mobile/PWA Handoff: if the user switches apps or locks the phone mid-upload,
 *   returns `{ handedOff: true, remainingRanges, completedBytes }` immediately so the caller
 *   can hand ONLY the remaining bytes to OS Background Fetch / zero-copy SW with zero IDB write.
 */
async function uploadProxyChunksParallel(params: {
  file: File;
  sessionUrl: string;
  uploadToken: string;
  initialChunkSize: number;
  minChunkSize: number;
  maxChunkSize: number;
  concurrency: number;
  allowBackgroundHandoff: boolean;
  signal: AbortSignal;
  emit: (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: {
      phaseDetail?: string | null;
      transport?: UploadTransportKind;
      uploadSizeBytes?: number;
      uploadedBytes?: number;
    },
  ) => void;
}): Promise<
  | { handedOff: false }
  | {
      handedOff: true;
      remainingRanges: Array<{ start: number; end: number }>;
      completedBytes: number;
    }
> {
  const {
    file,
    sessionUrl,
    uploadToken,
    initialChunkSize,
    minChunkSize,
    maxChunkSize,
    concurrency,
    allowBackgroundHandoff,
    signal,
    emit,
  } = params;

  const isMobile = isMobileUploadDevice();
  let currentChunkSize = Math.max(minChunkSize, Math.min(initialChunkSize, maxChunkSize));
  let nextOffset = 0;
  let completedBytes = 0;
  const completedRanges: Array<[number, number]> = [];
  const retryQueue: Array<{ start: number; end: number }> = [];
  const inFlightLoaded = new Map<number, number>();
  let chunkSeq = 0;
  let lastEmitMs = 0;
  let activeDetail: string | null = null;

  // Internal abort controller used ONLY to interrupt foreground XHRs cleanly during mobile/PWA handoff
  const handoffController = new AbortController();
  let handedOff = false;

  const onParentAbort = () => handoffController.abort();
  signal.addEventListener("abort", onParentAbort, { once: true });

  const onVisibilityHandoff = () => {
    if (
      !allowBackgroundHandoff ||
      handedOff ||
      signal.aborted ||
      !isDocumentHidden()
    ) {
      return;
    }
    const remainingBytes = Math.max(0, file.size - completedBytes);
    // Only hand off if meaningful bytes remain (> 2 MB); tiny tail finishes faster directly
    if (remainingBytes > 2 * 1024 * 1024) {
      handedOff = true;
      handoffController.abort();
    }
  };

  if (allowBackgroundHandoff && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityHandoff);
  }

  const reportProgress = (force = false, detailOverride?: string | null) => {
    if (detailOverride !== undefined) activeDetail = detailOverride;
    const now = Date.now();
    if (!force && now - lastEmitMs < 80) return;
    lastEmitMs = now;
    let activeLoaded = 0;
    for (const v of inFlightLoaded.values()) activeLoaded += v;
    const totalLoaded = Math.min(file.size, completedBytes + activeLoaded);
    // Keep uploading capped at 99% until server acknowledges final chunk and transitions to finalizing/syncing
    const pct = Math.min(99, Math.round((totalLoaded / file.size) * 100));
    emit("uploading", pct, `Uploading (${pct}%)...`, {
      phaseDetail: activeDetail,
      transport: "parallel_xhr",
      uploadSizeBytes: file.size,
      uploadedBytes: totalLoaded,
    });
  };

  const claimNextRange = (): { start: number; end: number; id: number } | null => {
    const retried = retryQueue.shift();
    if (retried) {
      return { ...retried, id: ++chunkSeq };
    }
    if (nextOffset >= file.size) return null;
    const start = nextOffset;
    const end = Math.min(file.size, start + currentChunkSize);
    nextOffset = end;
    return { start, end, id: ++chunkSeq };
  };

  const worker = async () => {
    while (true) {
      if (signal.aborted) throw makeAbortError();
      if (handedOff) return;
      const spec = claimNextRange();
      if (!spec) break;
      let attempt = 0;

      while (true) {
        if (signal.aborted) throw makeAbortError();
        if (handedOff) return;

        // Only pause on mobile when background handoff isn't taking over; desktop tabs keep uploading at 100% speed!
        if (isMobile && !allowBackgroundHandoff) {
          await waitForPageVisible(handoffController.signal, () => {
            const pct = Math.min(99, Math.round((completedBytes / file.size) * 100));
            emit("uploading", pct, "Paused in background — resumes automatically...", {
              phaseDetail: "Paused while app is in background",
              transport: "parallel_xhr",
              uploadSizeBytes: file.size,
              uploadedBytes: completedBytes,
            });
          });
        }
        await waitForOnline(handoffController.signal, () => {
          const pct = Math.min(99, Math.round((completedBytes / file.size) * 100));
          emit("uploading", pct, "Offline — waiting for connection...", {
            phaseDetail: "Waiting for internet connection...",
            transport: "parallel_xhr",
            uploadSizeBytes: file.size,
            uploadedBytes: completedBytes,
          });
        });

        const rawSlice = file.slice(spec.start, spec.end);
        // Zero-copy File.slice() on desktop; safe detached memory Blob on mobile to prevent ERR_UPLOAD_FILE_CHANGED
        const blob = isMobile ? await readChunkBlobSafely(rawSlice) : rawSlice;
        const wasFullChunk = blob.size >= currentChunkSize;
        const t0 = Date.now();
        let lastErr: Error | null = null;
        let nonRetryable: Error | null = null;

        try {
          const res = await sendChunkXhr(
            sessionUrl,
            spec.start,
            blob,
            handoffController.signal,
            (loaded) => {
              inFlightLoaded.set(spec.id, loaded);
              reportProgress(false, null);
            },
            {
              "x-chunk-mode": "parallel",
              "x-upload-token": uploadToken,
            },
            PARALLEL_CHUNK_STALL_TIMEOUT_MS,
          );

          if (res.status >= 200 && res.status < 300) {
            const elapsedMs = Date.now() - t0;
            recordUploadThroughput(blob.size, elapsedMs);
            currentChunkSize = computeNextChunkSize(
              currentChunkSize,
              { ok: true, elapsedMs, wasFullChunk },
              { min: minChunkSize, max: maxChunkSize },
            );
            inFlightLoaded.delete(spec.id);
            completedRanges.push([spec.start, spec.end]);
            completedBytes = Math.min(file.size, completedBytes + blob.size);
            reportProgress(true, null);
            break;
          }

          const msg =
            typeof res.body?.error === "string" ? res.body.error : `Upload failed (${res.status})`;
          if (!isRetryableStatus(res.status)) {
            nonRetryable = new Error(msg);
          } else {
            lastErr = new Error(msg);
          }
        } catch (err) {
          inFlightLoaded.delete(spec.id);
          if (handedOff && !signal.aborted) return;
          if (isUploadAbortError(err) || signal.aborted) throw makeAbortError();
          if (err instanceof LocalFileReadError) throw err;
          lastErr = err instanceof Error ? err : new Error("Network error while uploading chunk");
        }

        inFlightLoaded.delete(spec.id);
        if (handedOff && !signal.aborted) return;
        if (nonRetryable) throw nonRetryable;

        // Check if the server actually already persisted this range before retrying
        const remoteRanges = await reconcileRemoteRanges(
          sessionUrl,
          handoffController.signal,
          uploadToken,
        ).catch(() => null);
        if (
          remoteRanges &&
          remoteRanges.some(([s, e]) => s <= spec.start && e >= spec.end)
        ) {
          completedRanges.push([spec.start, spec.end]);
          completedBytes = Math.min(file.size, completedBytes + (spec.end - spec.start));
          reportProgress(true, null);
          break;
        }

        currentChunkSize = computeNextChunkSize(
          currentChunkSize,
          { ok: false },
          { min: minChunkSize, max: maxChunkSize },
        );

        if (attempt >= MAX_CHUNK_RETRIES) {
          throw lastErr ?? new Error("Upload timed out after multiple retries");
        }
        attempt++;
        reportProgress(
          true,
          `Network hiccup — retrying chunk (${attempt}/${MAX_CHUNK_RETRIES})...`,
        );
        await sleep(attempt === 1 ? 350 : computeBackoffMs(attempt), handoffController.signal);
      }
    }
  };

  try {
    const initialChunksEst = Math.max(1, Math.ceil(file.size / Math.max(1, initialChunkSize)));
    const workerCount = Math.min(concurrency, initialChunksEst);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (handedOff && !signal.aborted) {
      return {
        handedOff: true,
        remainingRanges: computeRemainingRanges(completedRanges, file.size),
        completedBytes,
      };
    }
    return { handedOff: false };
  } finally {
    signal.removeEventListener("abort", onParentAbort);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityHandoff);
    }
  }
}

/**
 * Unified hybrid media uploader for Raw Clips, B-Roll Vault, Direct Upload,
 * and Master Audio.
 *
 * 1. Instant Mediabunny header probe (~15ms on dedicated Probe Worker) + guardrails
 * 2. Hardware-only Web Worker GPU compression with 3s real-time speed watchdog
 *    (auto-aborts slow/software encodes and skips subsequent clips in 0ms)
 * 3. Zero-copy 6-way adaptive parallel foreground XHR (or 1-shot atomic <= 16 MB, or Direct R2/S3)
 *    with Option 1 zero-copy mobile/PWA background handoff on `visibilitychange: hidden`
 * 4. Instant finalize + 45s-capped inline acoustic sync + deferred background server FFmpeg
 */
export async function uploadMediaWithOptimization<TResult = unknown>(
  options: UploadMediaOptions,
): Promise<TResult> {
  const { file, purpose, onProgress, onController } = options;
  const reportedOriginalSize = options.originalSizeBytesOverride ?? file.size;

  if (!hasAllowedExtension(file.name, purpose)) {
    throw new Error(
      purpose === "master"
        ? "Unsupported audio format. Upload WAV, MP3, FLAC, M4A, or OGG."
        : "Unsupported video format. Upload MP4, MOV, M4V, or WebM.",
    );
  }

  const maxBytes = getMaxUploadBytes(purpose);
  if (file.size > maxBytes) {
    throw new Error(
      purpose === "master"
        ? `Audio file is ${formatUploadBytes(file.size)}. The limit is ${formatUploadBytes(maxBytes)}.`
        : `Video is ${formatUploadBytes(file.size)}. The limit is ${formatUploadBytes(maxBytes)} per clip.`,
    );
  }

  const cancelController = new AbortController();
  const skipController = new AbortController();
  let uploadId: string | null = null;
  let uploadToken: string | null = null;
  const releaseWakeLock = acquireUploadWakeLock();

  let lastHiddenAtMs = isDocumentHidden() ? Date.now() : 0;
  const onPageVisibilityChange = () => {
    if (isDocumentHidden()) {
      lastHiddenAtMs = Date.now();
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onPageVisibilityChange);
  }

  const onExternalAbort = () => {
    cancelController.abort();
    skipController.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      throw makeAbortError();
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const controller: UploadController = {
    skipDeviceOptimization: () => {
      skipController.abort();
    },
    cancel: () => {
      cancelController.abort();
      skipController.abort();
    },
  };
  onController?.(controller);

  let lastSpeedSampleMs = 0;
  let lastSpeedSampleBytes = 0;
  let smoothedSpeedBps = 0;
  let persistentPhaseNote: string | null = null;

  const emit = (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: {
      canSkipDeviceOptimization?: boolean;
      streamingLive?: boolean;
      phaseDetail?: string | null;
      transport?: UploadTransportKind;
      uploadSizeBytes?: number;
      uploadedBytes?: number;
    },
  ) => {
    const uploadedBytes = extra?.uploadedBytes ?? 0;
    const now = Date.now();
    if (stage === "uploading" && uploadedBytes > lastSpeedSampleBytes) {
      if (lastSpeedSampleMs > 0) {
        const dtSec = (now - lastSpeedSampleMs) / 1000;
        if (dtSec >= 0.15) {
          const instantBps = (uploadedBytes - lastSpeedSampleBytes) / dtSec;
          smoothedSpeedBps =
            smoothedSpeedBps > 0 ? smoothedSpeedBps * 0.65 + instantBps * 0.35 : instantBps;
          lastSpeedSampleMs = now;
          lastSpeedSampleBytes = uploadedBytes;
        }
      } else {
        lastSpeedSampleMs = now;
        lastSpeedSampleBytes = uploadedBytes;
      }
    }
    onProgress?.({
      stage,
      stagePct: Math.max(0, Math.min(100, Math.round(stagePct))),
      label,
      phaseDetail: extra?.phaseDetail !== undefined ? extra.phaseDetail : persistentPhaseNote,
      transport: extra?.transport,
      canSkipDeviceOptimization: extra?.canSkipDeviceOptimization ?? false,
      streamingLive: false,
      speedBps: stage === "uploading" ? smoothedSpeedBps : 0,
      originalSizeBytes: reportedOriginalSize,
      uploadSizeBytes: extra?.uploadSizeBytes ?? file.size,
      uploadedBytes,
    });
  };

  let bytesUploadedNotified = false;
  const notifyBytesUploaded = () => {
    if (bytesUploadedNotified) return;
    bytesUploadedNotified = true;
    options.onBytesUploaded?.();
  };

  try {
    let uploadFile = file;
    let optimizedOnDevice = Boolean(options.alreadyOptimizedOnDevice);
    let clientDurationSec: number | undefined =
      options.clientDurationSec &&
      Number.isFinite(options.clientDurationSec) &&
      options.clientDurationSec > 0
        ? options.clientDurationSec
        : undefined;

    const proxyConcurrency = Math.max(
      1,
      Math.min(6, options.maxChunkConcurrency ?? DEFAULT_PROXY_CHUNK_CONCURRENCY),
    );

    if (isVideoPurpose(purpose) && !options.skipClientOptimization) {
      emit("probing", 0, "Checking video...");
      const meta = await probeVideoMetadataFast(file);
      if (cancelController.signal.aborted) throw makeAbortError();

      if (!clientDurationSec && meta.durationSec) {
        clientDurationSec = meta.durationSec;
      }
      if (!isDurationWithinLimit(clientDurationSec)) {
        throw new VideoDurationExceededError(clientDurationSec ?? MAX_VIDEO_DURATION_SEC + 1);
      }

      const estimatedUplinkBps = getEstimatedUplinkBps();
      const shouldOptimize =
        !skipController.signal.aborted &&
        isWebCodecsSupported() &&
        shouldOptimizeVideoInBrowser(meta, file.size, purpose, estimatedUplinkBps);

      if (shouldOptimize && !skipController.signal.aborted) {
        emit("optimizing_device", 0, "Compressing on GPU (0%)...", {
          canSkipDeviceOptimization: true,
        });

        const optController = new AbortController();
        const abortOpt = () => optController.abort();
        cancelController.signal.addEventListener("abort", abortOpt, { once: true });
        skipController.signal.addEventListener("abort", abortOpt, { once: true });
        const encodeStartMs = Date.now();
        const minSpeedRatio = computeMinEncodeSpeedRatio(
          file.size,
          clientDurationSec,
          purpose,
          estimatedUplinkBps,
        );

        try {
          const outcome = await optimizeVideoInBrowser(file, purpose, {
            signal: optController.signal,
            minSpeedRatio,
            onProgress: (pct) => {
              emit("optimizing_device", pct, `Compressing on GPU (${pct}%)...`, {
                canSkipDeviceOptimization: true,
              });
            },
          });

          if (cancelController.signal.aborted) throw makeAbortError();
          if (outcome.durationSec && !clientDurationSec) {
            clientDurationSec = outcome.durationSec;
          }
          if (outcome.optimized) {
            recordDeviceEncodeSpeed(
              outcome.durationSec ?? clientDurationSec,
              Date.now() - encodeStartMs,
            );
            uploadFile = outcome.file;
            optimizedOnDevice = true;
          } else if (outcome.reason === "too_slow") {
            persistentPhaseNote = "Fast upload (skipped slow compression — server will optimize)";
          }
        } finally {
          cancelController.signal.removeEventListener("abort", abortOpt);
          skipController.signal.removeEventListener("abort", abortOpt);
        }
      }
    }

    if (cancelController.signal.aborted) throw makeAbortError();

    emit("uploading", 0, `Uploading (${formatUploadBytes(uploadFile.size)})...`, {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: 0,
      transport: "parallel_xhr",
    });

    // 1A. Direct-to-R2/S3 Upload (skips instantly with 0 RTT when local NVMe strategy is cached/primed!)
    const directAttempt = await tryDirectS3MultipartUpload<TResult>({
      file: uploadFile,
      originalSizeBytes: reportedOriginalSize,
      purpose,
      clientDurationSec,
      vault: options.vault,
      signal: cancelController.signal,
      onBytesUploaded: notifyBytesUploaded,
      emit,
    });
    if (directAttempt.handled) {
      notifyBytesUploaded();
      return directAttempt.result;
    }

    // 1B. Single-Request Atomic Fast Path for <= 16 MB Proxy Uploads (1 HTTP RTT!)
    if (uploadFile.size <= ONESHOT_UPLOAD_MAX_BYTES) {
      const oneShot = await tryOneShotProxyUpload<TResult>({
        file: uploadFile,
        purpose,
        clientDurationSec,
        optimizedOnDevice,
        syncTrackId: options.syncTrackId,
        vault: options.vault,
        signal: cancelController.signal,
        onBytesUploaded: notifyBytesUploaded,
        emit,
      });
      if (oneShot.handled) {
        notifyBytesUploaded();
        return oneShot.result;
      }
    }

    // 1C. Proxy Chunked Session Init
    const initResponse = await fetchJsonWithRetry<{
      uploadId?: string;
      uploadToken?: string;
      chunkSize?: number;
      minChunkSize?: number;
      maxChunkSize?: number;
      error?: string;
    }>(
      "/api/socials/uploads/init",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purpose,
          fileName: uploadFile.name,
          totalSize: uploadFile.size,
          mimeType: uploadFile.type,
          clientDurationSec: clientDurationSec ?? null,
          optimizedOnDevice,
          ...(purpose === "raw" && options.syncTrackId ? { syncTrackId: options.syncTrackId } : {}),
          ...(purpose === "vault" && options.vault ? { vault: options.vault } : {}),
        }),
      },
      {
        signal: cancelController.signal,
        maxRetries: MAX_INIT_RETRIES,
        timeoutMs: 30_000,
        fallbackError: "Could not start upload",
        onRetry: (attempt, maxRetries, reason) => {
          if (attempt === 1 && reason.status === null) return;
          const label =
            reason.status === 429
              ? `Server busy (429) — retrying (${attempt}/${maxRetries})...`
              : reason.status && reason.status >= 500
                ? `Server hiccup (${reason.status}) — retrying (${attempt}/${maxRetries})...`
                : `Reconnecting — starting upload (${attempt}/${maxRetries})...`;
          emit("uploading", 0, label, {
            phaseDetail: label,
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: 0,
          });
        },
        onOffline: () => {
          emit("uploading", 0, "Offline — waiting for connection...", {
            phaseDetail: "Waiting for internet connection...",
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: 0,
          });
        },
      },
    );

    const initJson = initResponse.body;
    if (!initResponse.ok || !initJson.uploadId) {
      throw new Error(initJson.error || `Could not start upload (${initResponse.status})`);
    }

    uploadId = initJson.uploadId;
    uploadToken = typeof initJson.uploadToken === "string" ? initJson.uploadToken : null;
    const minChunkSize =
      typeof initJson.minChunkSize === "number" && initJson.minChunkSize > 0
        ? initJson.minChunkSize
        : MIN_UPLOAD_CHUNK_BYTES;
    const serverMaxChunk =
      typeof initJson.maxChunkSize === "number" && initJson.maxChunkSize > 0
        ? initJson.maxChunkSize
        : MAX_ADAPTIVE_CHUNK_BYTES;
    const maxAdaptiveChunkSize = Math.max(
      minChunkSize,
      Math.min(serverMaxChunk, MAX_ADAPTIVE_CHUNK_BYTES),
    );
    const initialChunkSize =
      typeof initJson.chunkSize === "number" && initJson.chunkSize > 0
        ? initJson.chunkSize
        : UPLOAD_CHUNK_BYTES;
    let currentChunkSize = Math.max(minChunkSize, Math.min(initialChunkSize, maxAdaptiveChunkSize));

    const sessionUrl = `/api/socials/uploads/${encodeURIComponent(uploadId)}`;

    const emitFromBackgroundSnapshot = (snap: BackgroundUploadJobSnapshot) => {
      const mappedStage: UploadStage =
        snap.stage === "finalizing"
          ? "finalizing"
          : snap.stage === "optimizing_server"
            ? "optimizing_server"
            : "uploading";
      if (mappedStage === "finalizing" || mappedStage === "optimizing_server") {
        notifyBytesUploaded();
      }
      emit(mappedStage, snap.stagePct, snap.label, {
        phaseDetail:
          snap.transport === "background_fetch"
            ? "Uploading in OS background"
            : "Continuing in background worker",
        transport: snap.transport === "background_fetch" ? "background_fetch" : "service_worker",
        uploadSizeBytes: snap.totalSize,
        uploadedBytes: snap.uploadedBytes,
      });
    };

    // PRIMARY FAST PATH: Zero-copy adaptive parallel foreground XHR (6 concurrent streams, 60fps byte progress).
    // On mobile/installed PWA, automatically hands remaining byte ranges to OS Background Fetch / zero-copy SW
    // ONLY if the user backgrounds the app or locks the phone screen mid-upload!
    if (uploadToken && proxyConcurrency > 1 && uploadFile.size > currentChunkSize) {
      const allowBackgroundHandoff =
        (isMobileUploadDevice() || isStandalonePwa()) &&
        (canHandOffToBackgroundFetch() ||
          (typeof navigator !== "undefined" && "serviceWorker" in navigator));

      const parallelResult = await uploadProxyChunksParallel({
        file: uploadFile,
        sessionUrl,
        uploadToken,
        initialChunkSize: currentChunkSize,
        minChunkSize,
        maxChunkSize: maxAdaptiveChunkSize,
        concurrency: proxyConcurrency,
        allowBackgroundHandoff,
        signal: cancelController.signal,
        emit,
      });

      if (parallelResult.handedOff && parallelResult.remainingRanges.length > 0) {
        // Option 1: Zero-copy OS Background Fetch handoff for remaining ranges ONLY (no IDB blob write!)
        let handedOffResult: { handled: true; result: TResult } | { handled: false } = {
          handled: false,
        };
        if (canHandOffToBackgroundFetch()) {
          handedOffResult = await tryRunBackgroundFetchProxyUpload<TResult>({
            file: uploadFile,
            originalSizeBytes: reportedOriginalSize,
            purpose,
            uploadId,
            uploadToken,
            clientDurationSec,
            optimizedOnDevice,
            vault: options.vault,
            remainingRanges: parallelResult.remainingRanges,
            alreadyUploadedBytes: parallelResult.completedBytes,
            skipIdbBlobCopy: true,
            signal: cancelController.signal,
            onSnapshot: emitFromBackgroundSnapshot,
          });
        }
        if (!handedOffResult.handled) {
          handedOffResult = await tryHandOffProxyUploadToServiceWorker<TResult>({
            file: uploadFile,
            originalSizeBytes: reportedOriginalSize,
            purpose,
            uploadId,
            uploadToken,
            chunkSize: currentChunkSize,
            minChunkSize,
            maxChunkSize: maxAdaptiveChunkSize,
            chunkConcurrency: proxyConcurrency,
            alreadyUploadedBytes: parallelResult.completedBytes,
            clientDurationSec,
            optimizedOnDevice,
            vault: options.vault,
            signal: cancelController.signal,
            onSnapshot: emitFromBackgroundSnapshot,
          });
        }
        if (handedOffResult.handled) {
          uploadId = null;
          notifyBytesUploaded();
          return handedOffResult.result;
        }
        // Fallback (e.g. iOS Safari without BackgroundFetch or SW unavailable): wait for return & resume remaining chunks!
        await waitForPageVisible(cancelController.signal, () => {
          const pct = Math.min(
            99,
            Math.round((parallelResult.completedBytes / uploadFile.size) * 100),
          );
          emit("uploading", pct, "Paused in background — resumes automatically...", {
            phaseDetail: "Paused while app is in background",
            transport: "parallel_xhr",
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: parallelResult.completedBytes,
          });
        });
        const remoteRanges =
          (await reconcileRemoteRanges(sessionUrl, cancelController.signal, uploadToken)) ?? [];
        const stillRemaining = computeRemainingRanges(remoteRanges, uploadFile.size);
        for (const range of stillRemaining) {
          for (let off = range.start; off < range.end; off += currentChunkSize) {
            const end = Math.min(range.end, off + currentChunkSize);
            const slice = isMobileUploadDevice()
              ? await readChunkBlobSafely(uploadFile.slice(off, end))
              : uploadFile.slice(off, end);
            const res = await sendChunkXhr(
              sessionUrl,
              off,
              slice,
              cancelController.signal,
              (loaded) => {
                const approx = Math.min(uploadFile.size, parallelResult.completedBytes + loaded);
                const pct = Math.min(99, Math.round((approx / uploadFile.size) * 100));
                emit("uploading", pct, `Resuming upload (${pct}%)...`, {
                  transport: "parallel_xhr",
                  uploadSizeBytes: uploadFile.size,
                  uploadedBytes: approx,
                });
              },
              { "x-chunk-mode": "parallel", "x-upload-token": uploadToken },
              PARALLEL_CHUNK_STALL_TIMEOUT_MS,
            );
            if (res.status < 200 || res.status >= 300) {
              throw new Error(
                typeof res.body?.error === "string"
                  ? res.body.error
                  : `Upload failed (${res.status})`,
              );
            }
          }
        }
      }
    } else {
      // Tier 3B: Sequential adaptive XHR uploader (single-chunk files or legacy/test fallback)
      let offset = 0;
      let highWaterBytes = 0;
      const tokenHeaders = uploadToken ? { "x-upload-token": uploadToken } : undefined;

      while (offset < uploadFile.size) {
        if (cancelController.signal.aborted) throw makeAbortError();
        let attempt = 0;
        let chunkSent = false;

        while (!chunkSent) {
          if (cancelController.signal.aborted) throw makeAbortError();

          const currentPct = Math.min(
            99,
            Math.round((Math.max(offset, highWaterBytes) / uploadFile.size) * 100),
          );
          await waitForPageVisible(cancelController.signal, () => {
            emit("uploading", currentPct, "Paused in background — resumes automatically...", {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
          });
          await waitForOnline(cancelController.signal, () => {
            emit("uploading", currentPct, "Offline — waiting for connection...", {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
          });

          const end = Math.min(offset + currentChunkSize, uploadFile.size);
          const chunk = await readChunkBlobSafely(uploadFile.slice(offset, end));
          const wasFullChunk = chunk.size === currentChunkSize;
          const attemptStartMs = Date.now();
          let lastFailureError: Error | null = null;
          let lastFailureStatus: number | null = null;
          let nonRetryableError: Error | null = null;

          try {
            const res = await sendChunkXhr(
              sessionUrl,
              offset,
              chunk,
              cancelController.signal,
              (loaded) => {
                const totalLoaded = Math.min(uploadFile.size, offset + loaded);
                highWaterBytes = Math.max(highWaterBytes, totalLoaded);
                const pct = Math.min(99, Math.round((highWaterBytes / uploadFile.size) * 100));
                emit("uploading", pct, `Uploading (${pct}%)...`, {
                  uploadSizeBytes: uploadFile.size,
                  uploadedBytes: highWaterBytes,
                });
              },
              tokenHeaders,
            );

            if (res.status >= 200 && res.status < 300) {
              const elapsedMs = Date.now() - attemptStartMs;
              recordUploadThroughput(chunk.size, elapsedMs);
              currentChunkSize = computeNextChunkSize(
                currentChunkSize,
                { ok: true, elapsedMs, wasFullChunk },
                { min: minChunkSize, max: maxAdaptiveChunkSize },
              );
              const received =
                typeof res.body?.receivedBytes === "number" ? res.body.receivedBytes : end;
              offset = received;
              highWaterBytes = Math.max(highWaterBytes, offset);
              const pct =
                offset >= uploadFile.size
                  ? 100
                  : Math.min(99, Math.round((offset / uploadFile.size) * 100));
              emit("uploading", pct, `Uploading (${pct}%)...`, {
                uploadSizeBytes: uploadFile.size,
                uploadedBytes: offset,
              });
              chunkSent = true;
              continue;
            }

            if (res.status === 409 && typeof res.body?.receivedBytes === "number") {
              offset = res.body.receivedBytes;
              highWaterBytes = Math.max(highWaterBytes, offset);
              chunkSent = true;
              continue;
            }

            const serverMsg =
              typeof res.body?.error === "string"
                ? res.body.error
                : `Upload failed (${res.status})`;
            lastFailureStatus = res.status;
            if (!isRetryableStatus(res.status)) {
              nonRetryableError = new Error(serverMsg);
            } else {
              lastFailureError = new Error(serverMsg);
            }
          } catch (err) {
            if (isUploadAbortError(err) || cancelController.signal.aborted) throw makeAbortError();
            if (err instanceof LocalFileReadError) throw err;
            lastFailureError =
              err instanceof Error ? err : new Error("Network error while uploading chunk");
          }

          if (nonRetryableError) {
            throw nonRetryableError;
          }

          const interruptedByBackground =
            isDocumentHidden() || (lastHiddenAtMs > 0 && lastHiddenAtMs >= attemptStartMs);
          if (interruptedByBackground) {
            const pausedPct = Math.min(
              99,
              Math.round((Math.max(offset, highWaterBytes) / uploadFile.size) * 100),
            );
            emit("uploading", pausedPct, "Paused in background — resuming automatically...", {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
            await waitForPageVisible(cancelController.signal);
            await waitForOnline(cancelController.signal, () => {
              emit("uploading", pausedPct, "Offline — waiting for connection...", {
                uploadSizeBytes: uploadFile.size,
                uploadedBytes: offset,
              });
            });
            const resumedRemote = await reconcileRemoteOffset(
              sessionUrl,
              cancelController.signal,
              uploadToken,
            );
            if (resumedRemote !== null && resumedRemote > offset) {
              offset = resumedRemote;
              highWaterBytes = Math.max(highWaterBytes, offset);
              const pct =
                offset >= uploadFile.size
                  ? 100
                  : Math.min(99, Math.round((offset / uploadFile.size) * 100));
              emit("uploading", pct, `Resuming upload (${pct}%)...`, {
                uploadSizeBytes: uploadFile.size,
                uploadedBytes: offset,
              });
              chunkSent = true;
              continue;
            }
            emit("uploading", pausedPct, `Resuming upload (${pausedPct}%)...`, {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
            continue;
          }

          currentChunkSize = computeNextChunkSize(
            currentChunkSize,
            { ok: false },
            { min: minChunkSize, max: maxAdaptiveChunkSize },
          );

          const remoteReceived = await reconcileRemoteOffset(
            sessionUrl,
            cancelController.signal,
            uploadToken,
          );
          if (remoteReceived !== null && remoteReceived > offset) {
            offset = remoteReceived;
            highWaterBytes = Math.max(highWaterBytes, offset);
            const pct =
              offset >= uploadFile.size
                ? 100
                : Math.min(99, Math.round((offset / uploadFile.size) * 100));
            emit("uploading", pct, `Uploading (${pct}%)...`, {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
            chunkSent = true;
            continue;
          }

          if (attempt >= MAX_CHUNK_RETRIES) {
            throw lastFailureError ?? new Error("Upload timed out after multiple retries");
          }

          attempt++;
          if (typeof console !== "undefined") {
            console.warn("[studio-upload] chunk retry", {
              attempt,
              offset,
              chunkSize: currentChunkSize,
              status: lastFailureStatus,
              message: lastFailureError?.message,
            });
          }

          const retryPct = Math.min(
            99,
            Math.round((Math.max(offset, highWaterBytes) / uploadFile.size) * 100),
          );

          const isFirstQuickSocketReset = attempt === 1 && lastFailureStatus === null;
          if (!isFirstQuickSocketReset) {
            const retryLabel =
              lastFailureStatus === 429
                ? `Server busy (429) — retrying (${attempt}/${MAX_CHUNK_RETRIES})...`
                : lastFailureStatus && lastFailureStatus >= 500
                  ? `Server hiccup (${lastFailureStatus}) — retrying (${attempt}/${MAX_CHUNK_RETRIES})...`
                  : `Reconnecting — retrying (${attempt}/${MAX_CHUNK_RETRIES})...`;
            emit("uploading", retryPct, retryLabel, {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
          }

          await waitForOnline(cancelController.signal, () => {
            emit("uploading", retryPct, "Offline — waiting for connection...", {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
          });
          await sleep(
            isFirstQuickSocketReset ? 350 : computeBackoffMs(attempt),
            cancelController.signal,
          );
        }
      }
    }

    // All payload bytes are now persisted on the server — release any batch uplink slot immediately!
    notifyBytesUploaded();

    // 3. Finalize (idempotent; retried automatically on transient network/5xx errors)
    emit("finalizing", 100, "Finalizing upload...", {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: uploadFile.size,
    });

    const finHeaders: Record<string, string> = {};
    if (uploadToken) finHeaders["x-upload-token"] = uploadToken;

    const finResponse = await fetchJsonWithRetry<{
      status?: string;
      result?: TResult;
      progressPct?: number;
      error?: string;
    }>(
      sessionUrl,
      { method: "POST", headers: finHeaders },
      {
        signal: cancelController.signal,
        maxRetries: MAX_FINALIZE_RETRIES,
        timeoutMs: FINALIZE_TIMEOUT_MS,
        fallbackError: "Could not finish upload",
        onRetry: (attempt, maxRetries, reason) => {
          if (attempt === 1 && reason.status === null) return;
          const label =
            reason.status && reason.status >= 500
              ? `Server hiccup (${reason.status}) — retrying finalization (${attempt}/${maxRetries})...`
              : `Reconnecting — retrying finalization (${attempt}/${maxRetries})...`;
          emit("finalizing", 100, label, {
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: uploadFile.size,
          });
        },
        onOffline: () => {
          emit("finalizing", 100, "Offline — waiting to finish upload...", {
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: uploadFile.size,
          });
        },
      },
    );

    const finJson = finResponse.body;
    if (!finResponse.ok) {
      throw new Error(finJson.error || `Could not finish upload (${finResponse.status})`);
    }

    if (finJson.status === "ready") {
      uploadId = null;
      return finJson.result as TResult;
    }

    // 4. Server-side FFmpeg fallback (SSE push + fast 350-850ms poll fallback)
    const result = await waitForServerOptimization<TResult>({
      uploadId,
      uploadToken,
      initialPct: finJson.progressPct ?? 0,
      uploadSizeBytes: uploadFile.size,
      signal: cancelController.signal,
      emit,
    });
    uploadId = null;
    return result;
  } catch (err) {
    if (uploadId && (isUploadAbortError(err) || cancelController.signal.aborted)) {
      abortRemoteSession(uploadId, uploadToken);
    }
    throw err;
  } finally {
    releaseWakeLock();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onPageVisibilityChange);
    }
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
