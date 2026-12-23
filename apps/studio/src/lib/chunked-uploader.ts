import {
  acquireUploadWakeLock,
  type BackgroundUploadJobSnapshot,
  tryRunBackgroundFetchDirectS3Upload,
  tryRunBackgroundFetchProxyUpload,
  tryRunServiceWorkerDirectS3Upload,
  tryRunServiceWorkerProxyUpload,
} from "#/lib/background-upload";
import { LocalFileReadError, readChunkBlobSafely } from "#/lib/file-staging";
import {
  isWebCodecsSupported,
  optimizeVideoInBrowser,
  probeBrowserVideoMetadata,
  shouldOptimizeVideoInBrowser,
  VideoDurationExceededError,
} from "#/lib/client-video-optimizer";
import {
  formatUploadBytes,
  getMaxUploadBytes,
  hasAllowedExtension,
  isDurationWithinLimit,
  isVideoPurpose,
  MAX_ADAPTIVE_CHUNK_BYTES,
  MAX_VIDEO_DURATION_SEC,
  MIN_UPLOAD_CHUNK_BYTES,
  UPLOAD_CHUNK_BYTES,
  type UploadPurpose,
} from "#/lib/upload-policy";

export type UploadStage =
  | "probing"
  | "optimizing_device"
  | "uploading"
  | "optimizing_server"
  | "finalizing";

export interface UploadProgressEvent {
  stage: UploadStage;
  /** 0..100 within the current stage. */
  stagePct: number;
  /** Human-readable status label for banners and progress bars. */
  label: string;
  /** True while the user can skip on-device transcoding and upload the raw file. */
  canSkipDeviceOptimization: boolean;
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
const POLL_INTERVAL_MS = 1200;

/**
 * Inactivity watchdog while request bytes are being uploaded.
 * Resets every time progress advances, so steady slow uplinks NEVER time out.
 */
const CHUNK_STALL_TIMEOUT_MS = 60_000;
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
const DIRECT_S3_CONCURRENCY = 3;
const CHECKPOINT_DB_NAME = "studio-upload-checkpoints-v1";
const CHECKPOINT_STORE_NAME = "checkpoints";
const CHECKPOINT_TTL_MS = 23 * 60 * 60 * 1000;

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

export function buildUploadFingerprint(file: Pick<File, "name" | "size" | "lastModified">, purpose: UploadPurpose): string {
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

async function tryDirectS3MultipartUpload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  clientDurationSec?: number | null;
  vault?: UploadMediaOptions["vault"];
  signal: AbortSignal;
  emit: (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: { canSkip?: boolean; uploadSizeBytes?: number; uploadedBytes?: number },
  ) => void;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  const { file, originalSizeBytes, purpose, clientDurationSec, vault, signal, emit } = params;
  const fingerprint = buildUploadFingerprint(file, purpose);

  const emitFromSw = (snap: BackgroundUploadJobSnapshot) => {
    const mappedStage: UploadStage =
      snap.stage === "finalizing"
        ? "finalizing"
        : snap.stage === "optimizing_server"
          ? "optimizing_server"
          : "uploading";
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
      // Fallback cleanly to proxy chunked upload if presign endpoint is unavailable or non-S3
      return { handled: false };
    }

    const presignJson = (await presignRes.json().catch(() => null)) as {
      strategy?: string;
      objectId?: string;
      uploadId?: string;
      storageKey?: string;
      partSize?: number;
      parts?: Array<{ partNumber: number; url: string }>;
    } | null;

    if (
      !presignJson ||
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

  // Tier 1 (OS Background Fetch) & Tier 2 (Service Worker) for Direct S3/R2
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

          try {
            const putRes = await fetchWithTimeout(
              part.url,
              { method: "PUT", body: blob },
              signal,
              CHUNK_RESPONSE_TIMEOUT_MS,
            );
            if (putRes.ok) {
              etag = putRes.headers.get("etag") || putRes.headers.get("ETag") || `"part-${part.partNumber}"`;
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
    onRetry?: (attempt: number, maxRetries: number, reason: { status: number | null; message: string }) => void;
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
        typeof body.error === "string" && body.error
          ? body.error
          : `HTTP ${res.status}`;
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
): Promise<number | null> {
  if (signal.aborted || isBrowserOffline()) return null;
  try {
    const res = await fetchWithTimeout(
      sessionUrl,
      { method: "GET" },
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
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(makeAbortError());
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    // Keep xhr.timeout = 0 so steady slow uploads never hit a fixed wall-clock cutoff;
    // inactivity is enforced by the progress-resetting watchdog below.
    xhr.timeout = 0;
    xhr.setRequestHeader("x-chunk-offset", String(offset));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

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

    armWatchdog(CHUNK_STALL_TIMEOUT_MS, "Upload stalled waiting for network");

    xhr.upload.onprogress = (ev) => {
      if (settled || !ev.lengthComputable) return;
      const loaded = Math.min(chunk.size, ev.loaded);
      onChunkBytesLoaded(loaded);
      if (loaded > lastLoaded) {
        lastLoaded = loaded;
        if (loaded >= chunk.size) {
          armWatchdog(CHUNK_RESPONSE_TIMEOUT_MS, "Timed out waiting for server response");
        } else {
          armWatchdog(CHUNK_STALL_TIMEOUT_MS, "Upload stalled waiting for network");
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

function abortRemoteSession(uploadId: string): void {
  void fetch(`/api/socials/uploads/${encodeURIComponent(uploadId)}`, {
    method: "DELETE",
    keepalive: true,
  }).catch(() => {});
}

/**
 * Unified hybrid media uploader for Raw Clips, B-Roll Vault, Direct Upload,
 * and Master Audio.
 *
 * 1. Client metadata probe + instant duration/size guardrail check
 * 2. Optional hardware WebCodecs optimization (`mediabunny`) with Skip & Cancel
 * 3. Adaptive chunked streaming upload (256 KB–8 MB) with progress-based stall
 *    detection, offline waiting, server offset reconciliation, and generous retries
 * 4. Idempotent finalize (instant 200 for compact clips, or 202 live-polled FFmpeg fallback)
 */
export async function uploadMediaWithOptimization<TResult = unknown>(
  options: UploadMediaOptions,
): Promise<TResult> {
  const { file, purpose, onProgress, onController } = options;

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
  const releaseWakeLock = acquireUploadWakeLock();

  // Track when the browser tab goes to the background so foreground fallback pauses
  // gracefully instead of misreporting mobile app-switching as "Connection unstable".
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

  const emit = (
    stage: UploadStage,
    stagePct: number,
    label: string,
    extra?: {
      canSkipDeviceOptimization?: boolean;
      uploadSizeBytes?: number;
      uploadedBytes?: number;
    },
  ) => {
    onProgress?.({
      stage,
      stagePct: Math.max(0, Math.min(100, Math.round(stagePct))),
      label,
      canSkipDeviceOptimization: extra?.canSkipDeviceOptimization ?? false,
      originalSizeBytes: file.size,
      uploadSizeBytes: extra?.uploadSizeBytes ?? file.size,
      uploadedBytes: extra?.uploadedBytes ?? 0,
    });
  };

  try {
    let uploadFile = file;
    let optimizedOnDevice = false;
    let clientDurationSec: number | undefined =
      options.clientDurationSec &&
      Number.isFinite(options.clientDurationSec) &&
      options.clientDurationSec > 0
        ? options.clientDurationSec
        : undefined;

    if (isVideoPurpose(purpose)) {
      emit("probing", 0, "Checking video...");
      const meta = await probeBrowserVideoMetadata(file);
      if (cancelController.signal.aborted) throw makeAbortError();

      if (!clientDurationSec && meta.durationSec) {
        clientDurationSec = meta.durationSec;
      }
      if (!isDurationWithinLimit(clientDurationSec)) {
        throw new VideoDurationExceededError(clientDurationSec ?? MAX_VIDEO_DURATION_SEC + 1);
      }

      const shouldOptimize =
        !skipController.signal.aborted &&
        isWebCodecsSupported() &&
        shouldOptimizeVideoInBrowser(meta, file.size, purpose);

      if (shouldOptimize) {
        emit("optimizing_device", 0, "Optimizing on device (0%)...", {
          canSkipDeviceOptimization: true,
        });

        const optController = new AbortController();
        const abortOpt = () => optController.abort();
        cancelController.signal.addEventListener("abort", abortOpt, { once: true });
        skipController.signal.addEventListener("abort", abortOpt, { once: true });

        try {
          const outcome = await optimizeVideoInBrowser(file, purpose, {
            signal: optController.signal,
            onProgress: (pct) => {
              emit("optimizing_device", pct, `Optimizing on device (${pct}%)...`, {
                canSkipDeviceOptimization: true,
              });
            },
          });

          if (cancelController.signal.aborted) throw makeAbortError();
          if (outcome.durationSec && !clientDurationSec) {
            clientDurationSec = outcome.durationSec;
          }
          if (outcome.optimized) {
            uploadFile = outcome.file;
            optimizedOnDevice = true;
          }
        } finally {
          cancelController.signal.removeEventListener("abort", abortOpt);
          skipController.signal.removeEventListener("abort", abortOpt);
        }
      }
    }

    if (cancelController.signal.aborted) throw makeAbortError();

    // 1. Initialize server-side chunked session (with transient retry)
    emit("uploading", 0, `Uploading (${formatUploadBytes(uploadFile.size)})...`, {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: 0,
    });

    // 1A. Prefer Direct-to-R2/S3 Parallel Multipart Upload (with Background Fetch / SW / IndexedDB resume)
    // whenever R2/S3 is configured on the server; falls back seamlessly to proxy chunked upload on local NVMe.
    const directAttempt = await tryDirectS3MultipartUpload<TResult>({
      file: uploadFile,
      originalSizeBytes: file.size,
      purpose,
      clientDurationSec,
      vault: options.vault,
      signal: cancelController.signal,
      emit,
    });
    if (directAttempt.handled) {
      return directAttempt.result;
    }

    // 1B. Proxy Chunked Upload Fallback (local NVMe / single-node SSD)
    const initResponse = await fetchJsonWithRetry<{
      uploadId?: string;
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
          ...(purpose === "vault" && options.vault ? { vault: options.vault } : {}),
        }),
      },
      {
        signal: cancelController.signal,
        maxRetries: MAX_INIT_RETRIES,
        timeoutMs: 30_000,
        fallbackError: "Could not start upload",
        onRetry: (attempt, maxRetries, reason) => {
          // Quietly recover from a single stale keep-alive reset without flashing a false alarm
          if (attempt === 1 && reason.status === null) return;
          const label =
            reason.status === 429
              ? `Server busy (429) — retrying (${attempt}/${maxRetries})...`
              : reason.status && reason.status >= 500
                ? `Server hiccup (${reason.status}) — retrying (${attempt}/${maxRetries})...`
                : `Reconnecting — starting upload (${attempt}/${maxRetries})...`;
          emit("uploading", 0, label, {
            uploadSizeBytes: uploadFile.size,
            uploadedBytes: 0,
          });
        },
        onOffline: () => {
          emit("uploading", 0, "Offline — waiting for connection...", {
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

    const emitFromSwSnapshot = (snap: BackgroundUploadJobSnapshot) => {
      const mappedStage: UploadStage =
        snap.stage === "finalizing"
          ? "finalizing"
          : snap.stage === "optimizing_server"
            ? "optimizing_server"
            : "uploading";
      emit(mappedStage, snap.stagePct, snap.label, {
        uploadSizeBytes: snap.totalSize,
        uploadedBytes: snap.uploadedBytes,
      });
    };

    // 1C. Tier 1: OS-level Background Fetch API (Chrome/Edge Android & Desktop).
    // Transfers survive switching apps, locking the phone, or closing the tab.
    try {
      const bgProxy = await tryRunBackgroundFetchProxyUpload<TResult>({
        file: uploadFile,
        originalSizeBytes: file.size,
        purpose,
        uploadId,
        clientDurationSec,
        optimizedOnDevice,
        vault: options.vault,
        signal: cancelController.signal,
        onSnapshot: emitFromSwSnapshot,
      });
      if (bgProxy.handled) {
        uploadId = null;
        return bgProxy.result;
      }
    } catch (err) {
      if (isUploadAbortError(err) || cancelController.signal.aborted) {
        uploadId = null; // Already aborted by SW cancellation handler
      }
      throw err;
    }

    // 1D. Tier 2: Service Worker-managed chunked upload persisted in IndexedDB.
    // Survives in-app navigation and auto-resumes from exact byte offset on return.
    try {
      const swProxy = await tryRunServiceWorkerProxyUpload<TResult>({
        file: uploadFile,
        originalSizeBytes: file.size,
        purpose,
        uploadId,
        chunkSize: currentChunkSize,
        minChunkSize,
        maxChunkSize: maxAdaptiveChunkSize,
        clientDurationSec,
        optimizedOnDevice,
        vault: options.vault,
        signal: cancelController.signal,
        onSnapshot: emitFromSwSnapshot,
      });
      if (swProxy.handled) {
        uploadId = null;
        return swProxy.result;
      }
    } catch (err) {
      if (isUploadAbortError(err) || cancelController.signal.aborted) {
        uploadId = null; // Already aborted by SW cancellation handler
      }
      throw err;
    }

    // 2. Tier 3 Foreground Fallback: Stream sequential adaptive chunks with stall watchdog,
    // visibility-aware background pause/resume, retries & offset reconciliation
    let offset = 0;
    let highWaterBytes = 0;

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
        // Materialize the chunk bytes into memory before XHR so Chromium never fires a spurious
        // `net::ERR_UPLOAD_FILE_CHANGED` on mobile photo-picker handles, and so unreadable local
        // files throw `LocalFileReadError` immediately instead of retrying as "Connection unstable".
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
          );

          if (res.status >= 200 && res.status < 300) {
            const elapsedMs = Date.now() - attemptStartMs;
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
          lastFailureError = err instanceof Error ? err : new Error("Network error while uploading chunk");
        }

        if (nonRetryableError) {
          throw nonRetryableError;
        }

        // If the browser suspended/dropped the socket because the user switched to another app,
        // wait until the tab returns without shrinking chunk size, burning retries, or blaming
        // the network with a false "Connection unstable" banner.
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
          const resumedRemote = await reconcileRemoteOffset(sessionUrl, cancelController.signal);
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

        // Shrink chunk size so slow or flaky connections succeed on the next attempt
        currentChunkSize = computeNextChunkSize(
          currentChunkSize,
          { ok: false },
          { min: minChunkSize, max: maxAdaptiveChunkSize },
        );

        // Before re-uploading, ask the server whether it already persisted our bytes
        // (common when the response is lost on an unstable link).
        const remoteReceived = await reconcileRemoteOffset(sessionUrl, cancelController.signal);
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

        // Give a single stale keep-alive socket reset a quick silent retry (350ms) before
        // flashing a warning label — especially common right after a previous upload finishes.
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

    // 3. Finalize (idempotent; retried automatically on transient network/5xx errors)
    emit("finalizing", 100, "Finalizing upload...", {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: uploadFile.size,
    });

    const finResponse = await fetchJsonWithRetry<{
      status?: string;
      result?: TResult;
      progressPct?: number;
      error?: string;
    }>(
      sessionUrl,
      { method: "POST" },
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
      uploadId = null; // Finalized; don't send DELETE on cleanup
      return finJson.result as TResult;
    }

    // 4. Server-side FFmpeg fallback: poll until ready or failed (resilient to transient glitches)
    let lastPct = finJson.progressPct ?? 0;
    emit("optimizing_server", lastPct, `Optimizing on server (${lastPct}%)...`, {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: uploadFile.size,
    });

    let consecutivePollErrors = 0;
    while (true) {
      const waitMs =
        consecutivePollErrors > 0
          ? Math.max(POLL_INTERVAL_MS, computeBackoffMs(consecutivePollErrors))
          : POLL_INTERVAL_MS;
      await sleep(waitMs, cancelController.signal);
      await waitForOnline(cancelController.signal, () => {
        emit("optimizing_server", lastPct, "Offline — waiting for connection...", {
          uploadSizeBytes: uploadFile.size,
          uploadedBytes: uploadFile.size,
        });
      });

      let statusRes: Response;
      try {
        statusRes = await fetchWithTimeout(
          sessionUrl,
          { method: "GET" },
          cancelController.signal,
          30_000,
        );
      } catch (err) {
        if (isUploadAbortError(err) || cancelController.signal.aborted) throw makeAbortError();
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
        if (isRetryableStatus(statusRes.status) && consecutivePollErrors < MAX_POLL_CONSECUTIVE_ERRORS) {
          consecutivePollErrors++;
          continue;
        }
        throw new Error(
          statusJson.error || `Could not check optimization status (${statusRes.status})`,
        );
      }

      consecutivePollErrors = 0;

      if (statusJson.status === "ready") {
        uploadId = null;
        emit("optimizing_server", 100, "Optimization complete", {
          uploadSizeBytes: uploadFile.size,
          uploadedBytes: uploadFile.size,
        });
        return statusJson.result as TResult;
      }
      if (statusJson.status === "failed" || statusJson.status === "aborted") {
        uploadId = null;
        throw new Error(statusJson.error || "Video optimization failed on server");
      }
      const pct = typeof statusJson.progressPct === "number" ? statusJson.progressPct : lastPct;
      lastPct = pct;
      emit("optimizing_server", pct, `Optimizing on server (${pct}%)...`, {
        uploadSizeBytes: uploadFile.size,
        uploadedBytes: uploadFile.size,
      });
    }
  } catch (err) {
    if (uploadId && (isUploadAbortError(err) || cancelController.signal.aborted)) {
      abortRemoteSession(uploadId);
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
