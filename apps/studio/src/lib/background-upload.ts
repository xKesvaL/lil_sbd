import type { UploadPurpose } from "#/lib/upload-policy";

export const STUDIO_SW_URL = "/sw.js";
export const BG_UPLOAD_DB_NAME = "studio-bg-uploads-v1";
export const BG_UPLOAD_DB_VERSION = 2;
export const BG_UPLOAD_STORE_NAME = "jobs";
export const BG_UPLOAD_BLOB_STORE_NAME = "blobs";
export const BG_UPLOAD_CHANNEL_NAME = "studio-bg-uploads";

export type BackgroundUploadTransport =
  | "background_fetch"
  | "service_worker"
  | "foreground";

export type BackgroundUploadStrategy =
  | "proxy_chunked"
  | "direct_s3"
  | "background_fetch_proxy"
  | "background_fetch_s3";

export type BackgroundUploadJobStage =
  | "uploading"
  | "paused_background"
  | "finalizing"
  | "optimizing_server"
  | "ready"
  | "failed"
  | "cancelled";

export interface BackgroundUploadJobRecord {
  id: string;
  strategy: BackgroundUploadStrategy;
  transport: BackgroundUploadTransport;
  purpose: UploadPurpose;
  fileName: string;
  mimeType: string;
  totalSize: number;
  originalSizeBytes: number;
  uploadedBytes: number;
  stage: BackgroundUploadJobStage;
  stagePct: number;
  label: string;
  fileBlob?: Blob;
  uploadId?: string | null;
  uploadToken?: string | null;
  chunkSize?: number;
  minChunkSize?: number;
  maxChunkSize?: number;
  chunkConcurrency?: number;
  offset?: number;
  /** Bytes already uploaded via foreground XHR before handing remaining chunks to Background Fetch. */
  alreadyUploadedBytes?: number;
  objectId?: string | null;
  s3UploadId?: string | null;
  storageKey?: string | null;
  partSize?: number;
  parts?: Array<{ partNumber: number; url: string }>;
  completedParts?: Record<number, string>;
  clientDurationSec?: number | null;
  optimizedOnDevice?: boolean;
  vault?: { tags?: string[]; energyLevel?: string; label?: string } | null;
  bgFetchId?: string | null;
  result?: unknown;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface BackgroundUploadJobSnapshot {
  id: string;
  strategy: BackgroundUploadStrategy;
  transport: BackgroundUploadTransport;
  purpose: UploadPurpose;
  fileName: string;
  totalSize: number;
  originalSizeBytes: number;
  uploadedBytes: number;
  stage: BackgroundUploadJobStage;
  stagePct: number;
  label: string;
  uploadId: string | null;
  bgFetchId: string | null;
  result?: unknown;
  error: string | null;
  updatedAt: number;
}

export interface BackgroundUploadBroadcastMessage {
  type:
    | "UPLOAD_PROGRESS"
    | "UPLOAD_PAUSED"
    | "UPLOAD_COMPLETE"
    | "UPLOAD_FAILED"
    | "UPLOAD_CANCELLED";
  version?: string;
  job: BackgroundUploadJobSnapshot;
}

export interface BackgroundUploadCapabilities {
  hasServiceWorker: boolean;
  hasBackgroundFetch: boolean;
  hasBackgroundSync: boolean;
  hasWakeLock: boolean;
  isIos: boolean;
}

interface BackgroundFetchRegistrationLike extends EventTarget {
  readonly id: string;
  readonly uploadTotal: number;
  readonly uploaded: number;
  readonly result: "" | "success" | "failure";
  readonly failureReason: string;
  abort(): Promise<boolean>;
}

interface BackgroundFetchManagerLike {
  fetch(
    id: string,
    requests: RequestInfo | RequestInfo[],
    options?: {
      title?: string;
      icons?: Array<{ src: string; sizes?: string; type?: string }>;
      uploadTotal?: number;
      downloadTotal?: number;
    },
  ): Promise<BackgroundFetchRegistrationLike>;
  get(id: string): Promise<BackgroundFetchRegistrationLike | undefined>;
  getIds(): Promise<string[]>;
}

interface ExtendedServiceWorkerRegistration extends ServiceWorkerRegistration {
  backgroundFetch?: BackgroundFetchManagerLike;
  sync?: { register(tag: string): Promise<void> };
}

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}

const BG_FETCH_PROXY_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_FALLBACK_BLOB_BYTES_FOR_BGFETCH = 200 * 1024 * 1024;
/** Desktop foreground uploads <= 16 MB finish in ~0.5-1.5s directly without copying into IndexedDB. */
const SKIP_SW_BLOB_COPY_DESKTOP_MAX_BYTES = 16 * 1024 * 1024;

let swRegistrationPromise: Promise<ExtendedServiceWorkerRegistration | null> | null = null;
let bgDbPromise: Promise<IDBDatabase | null> | null = null;

export function isMobileUploadDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
    if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  } catch {
    // Ignore matchMedia errors
  }
  return false;
}

export function canHandOffToBackgroundFetch(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  if (!isMobileUploadDevice() && !isStandalonePwa()) return false;
  return "serviceWorker" in navigator && "BackgroundFetchManager" in window;
}

export function getBackgroundUploadCapabilities(): BackgroundUploadCapabilities {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      hasServiceWorker: false,
      hasBackgroundFetch: false,
      hasBackgroundSync: false,
      hasWakeLock: false,
      isIos: false,
    };
  }
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/.test(ua) && !("MSStream" in window);
  const hasServiceWorker = "serviceWorker" in navigator;
  const hasBackgroundFetch =
    hasServiceWorker && "BackgroundFetchManager" in window;
  const hasBackgroundSync = hasServiceWorker && "SyncManager" in window;
  const hasWakeLock = "wakeLock" in navigator;
  return {
    hasServiceWorker,
    hasBackgroundFetch,
    hasBackgroundSync,
    hasWakeLock,
    isIos,
  };
}

export function registerStudioServiceWorker(): Promise<ExtendedServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return Promise.resolve(null);
  }
  if (!("serviceWorker" in navigator)) {
    return Promise.resolve(null);
  }
  if (swRegistrationPromise) return swRegistrationPromise;

  swRegistrationPromise = (async () => {
    try {
      const reg = (await navigator.serviceWorker.register(STUDIO_SW_URL, {
        scope: "/",
        updateViaCache: "none",
      })) as ExtendedServiceWorkerRegistration;
      return reg;
    } catch {
      swRegistrationPromise = null;
      return null;
    }
  })();

  return swRegistrationPromise;
}

export async function getReadyStudioServiceWorker(
  timeoutMs = 2000,
): Promise<ExtendedServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  await registerStudioServiceWorker();

  try {
    const ready = await Promise.race<ExtendedServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready as Promise<ExtendedServiceWorkerRegistration>,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    return ready && ready.active ? ready : null;
  } catch {
    return null;
  }
}

// ============================================================================
// IndexedDB access (shared schema with public/sw.js)
// ============================================================================

function openBgUploadDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (bgDbPromise) return bgDbPromise;
  bgDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(BG_UPLOAD_DB_NAME, BG_UPLOAD_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BG_UPLOAD_STORE_NAME)) {
          db.createObjectStore(BG_UPLOAD_STORE_NAME, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(BG_UPLOAD_BLOB_STORE_NAME)) {
          db.createObjectStore(BG_UPLOAD_BLOB_STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          bgDbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore
          }
          bgDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        bgDbPromise = null;
        resolve(null);
      };
    } catch {
      bgDbPromise = null;
      resolve(null);
    }
  });
  return bgDbPromise;
}

function toSnapshot(job: BackgroundUploadJobRecord): BackgroundUploadJobSnapshot {
  return {
    id: job.id,
    strategy: job.strategy,
    transport: job.transport,
    purpose: job.purpose,
    fileName: job.fileName,
    totalSize: job.totalSize,
    originalSizeBytes: job.originalSizeBytes || job.totalSize,
    uploadedBytes: job.uploadedBytes || 0,
    stage: job.stage,
    stagePct: job.stagePct || 0,
    label: job.label || "Uploading...",
    uploadId: job.uploadId ?? null,
    bgFetchId: job.bgFetchId ?? null,
    result: job.stage === "ready" ? job.result : undefined,
    error: job.error ?? null,
    updatedAt: job.updatedAt || Date.now(),
  };
}

export async function saveBackgroundUploadJob(job: BackgroundUploadJobRecord): Promise<boolean> {
  const db = await openBgUploadDb();
  if (!db) return false;
  const { fileBlob, ...metaOnly } = job;
  return new Promise((resolve) => {
    try {
      const stores = fileBlob
        ? [BG_UPLOAD_STORE_NAME, BG_UPLOAD_BLOB_STORE_NAME]
        : [BG_UPLOAD_STORE_NAME];
      const tx = db.transaction(stores, "readwrite");
      tx.objectStore(BG_UPLOAD_STORE_NAME).put({ ...metaOnly, updatedAt: Date.now() });
      if (fileBlob) {
        tx.objectStore(BG_UPLOAD_BLOB_STORE_NAME).put({ id: job.id, blob: fileBlob });
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getBackgroundUploadJobSnapshot(
  id: string,
): Promise<BackgroundUploadJobSnapshot | null> {
  const db = await openBgUploadDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BG_UPLOAD_STORE_NAME, "readonly");
      const req = tx.objectStore(BG_UPLOAD_STORE_NAME).get(id);
      req.onsuccess = () => {
        const row = req.result as BackgroundUploadJobRecord | undefined;
        resolve(row ? toSnapshot(row) : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function listBackgroundUploadJobs(): Promise<BackgroundUploadJobSnapshot[]> {
  const db = await openBgUploadDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BG_UPLOAD_STORE_NAME, "readonly");
      const req = tx.objectStore(BG_UPLOAD_STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as BackgroundUploadJobRecord[]) : [];
        resolve(
          rows
            .filter(Boolean)
            .map(toSnapshot)
            .sort((a, b) => b.updatedAt - a.updatedAt),
        );
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function deleteBackgroundUploadJob(id: string): Promise<void> {
  const db = await openBgUploadDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const stores = db.objectStoreNames.contains(BG_UPLOAD_BLOB_STORE_NAME)
        ? [BG_UPLOAD_STORE_NAME, BG_UPLOAD_BLOB_STORE_NAME]
        : [BG_UPLOAD_STORE_NAME];
      const tx = db.transaction(stores, "readwrite");
      tx.objectStore(BG_UPLOAD_STORE_NAME).delete(id);
      if (db.objectStoreNames.contains(BG_UPLOAD_BLOB_STORE_NAME)) {
        tx.objectStore(BG_UPLOAD_BLOB_STORE_NAME).delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function notifySwResumeUploads(): Promise<void> {
  const reg = await getReadyStudioServiceWorker(1000);
  if (!reg?.active) return;
  try {
    reg.active.postMessage({ type: "SW_RESUME_UPLOADS" });
  } catch {
    // Ignore messaging error
  }
}

export async function cancelBackgroundUploadJob(jobId: string): Promise<void> {
  const reg = await getReadyStudioServiceWorker(1000);
  if (reg?.active) {
    try {
      reg.active.postMessage({ type: "SW_CANCEL_UPLOAD", jobId });
      return;
    } catch {
      // Fallback to direct delete below
    }
  }
  await deleteBackgroundUploadJob(jobId);
}

// ============================================================================
// Broadcast subscription (BroadcastChannel + ServiceWorker messages, deduped)
// ============================================================================

export function subscribeBackgroundUploadEvents(
  listener: (msg: BackgroundUploadBroadcastMessage) => void,
): () => void {
  if (typeof window === "undefined") return () => {};

  const lastSeenByJob = new Map<string, string>();
  const dispatch = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Partial<BackgroundUploadBroadcastMessage>;
    if (
      !msg.job ||
      typeof msg.job.id !== "string" ||
      (msg.type !== "UPLOAD_PROGRESS" &&
        msg.type !== "UPLOAD_PAUSED" &&
        msg.type !== "UPLOAD_COMPLETE" &&
        msg.type !== "UPLOAD_FAILED" &&
        msg.type !== "UPLOAD_CANCELLED")
    ) {
      return;
    }
    const sig = `${msg.type}:${msg.job.stage}:${msg.job.stagePct}:${msg.job.uploadedBytes}:${msg.job.updatedAt}`;
    if (lastSeenByJob.get(msg.job.id) === sig) return;
    lastSeenByJob.set(msg.job.id, sig);
    listener(msg as BackgroundUploadBroadcastMessage);
  };

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(BG_UPLOAD_CHANNEL_NAME);
      channel.onmessage = (ev) => dispatch(ev.data);
    }
  } catch {
    channel = null;
  }

  const onSwMessage = (ev: MessageEvent) => dispatch(ev.data);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onSwMessage);
  }

  return () => {
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.removeEventListener("message", onSwMessage);
    }
  };
}

// ============================================================================
// Screen Wake Lock helper (prevents mobile screen sleep while uploading)
// ============================================================================

export function acquireUploadWakeLock(): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return () => {};
  const wakeLockApi = (
    navigator as Navigator & {
      wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> };
    }
  ).wakeLock;
  if (!wakeLockApi) return () => {};

  let active = true;
  let sentinel: WakeLockSentinelLike | null = null;

  const requestLock = async () => {
    if (!active || document.visibilityState !== "visible") return;
    try {
      sentinel = await wakeLockApi.request("screen");
    } catch {
      // Ignore permission / low-battery rejection
    }
  };

  const onVisibility = () => {
    if (active && document.visibilityState === "visible" && (!sentinel || sentinel.released)) {
      void requestLock();
    }
  };

  void requestLock();
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    active = false;
    document.removeEventListener("visibilitychange", onVisibility);
    if (sentinel && !sentinel.released) {
      void sentinel.release().catch(() => {});
    }
    sentinel = null;
  };
}

// ============================================================================
// Execution bridges: Tier 1 (OS Background Fetch) & Tier 2 (SW Chunked Runner)
// ============================================================================

function makeJobId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `bgjob-${crypto.randomUUID()}`;
  }
  return `bgjob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeAbortError(): Error {
  const err = new Error("Upload cancelled");
  err.name = "AbortError";
  return err;
}

function awaitSwJobCompletion<TResult>(params: {
  jobId: string;
  originalSizeBytes: number;
  totalSize: number;
  signal: AbortSignal;
  onSnapshot: (snap: BackgroundUploadJobSnapshot) => void;
  onVisibilityWake?: () => void;
}): Promise<TResult> {
  const { jobId, signal, onSnapshot, onVisibilityWake } = params;

  return new Promise<TResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onWake);
        window.removeEventListener("focus", onWake);
      }
      clearInterval(syncPoll);
    };

    const finishResolve = (result: TResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const handleSnapshot = (snap: BackgroundUploadJobSnapshot) => {
      if (settled || snap.id !== jobId) return;
      onSnapshot(snap);
      if (snap.stage === "ready") {
        finishResolve(snap.result as TResult);
      } else if (snap.stage === "failed") {
        finishReject(new Error(snap.error || "Background upload failed"));
      } else if (snap.stage === "cancelled") {
        finishReject(makeAbortError());
      }
    };

    const syncFromDb = async () => {
      if (settled) return;
      const snap = await getBackgroundUploadJobSnapshot(jobId);
      if (!snap) return;
      handleSnapshot(snap);
      if (snap.stage === "paused_background" && navigator.onLine !== false) {
        onVisibilityWake?.();
      }
    };

    const onWake = () => {
      onVisibilityWake?.();
      void syncFromDb();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        onWake();
      }
    };

    const onAbort = () => {
      void cancelBackgroundUploadJob(jobId);
      finishReject(makeAbortError());
    };

    if (signal.aborted) {
      onAbort();
      return;
    }

    const unsubscribe = subscribeBackgroundUploadEvents((msg) => {
      if (msg.job.id !== jobId) return;
      handleSnapshot(msg.job);
    });

    signal.addEventListener("abort", onAbort, { once: true });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", onWake);
      window.addEventListener("focus", onWake);
    }

    // Light reconciliation safety net in case a message fired while the tab was frozen
    const syncPoll = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void syncFromDb();
      }
    }, 3500);

    // Check immediately in case SW finished before subscription attached
    void syncFromDb();
  });
}

export interface SwBridgeProgressCallback {
  (snap: BackgroundUploadJobSnapshot): void;
}

/**
 * Tier 1: OS-level Background Fetch API (Chrome/Edge Android & Installed PWA).
 * Supports zero-copy handoff of ONLY remaining un-uploaded byte ranges when the user
 * switches apps or locks the phone mid-upload (zero IndexedDB blob copying!).
 */
export async function tryRunBackgroundFetchProxyUpload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  uploadId: string;
  uploadToken?: string | null;
  clientDurationSec?: number | null;
  optimizedOnDevice?: boolean;
  vault?: { tags?: string[]; energyLevel?: string; label?: string };
  /** Optional subset of byte ranges still needing upload (for mid-upload foreground handoff). */
  remainingRanges?: Array<{ start: number; end: number }>;
  /** Bytes already confirmed uploaded before this handoff (keeps progress continuous). */
  alreadyUploadedBytes?: number;
  /** When true (default for zero-copy handoff), skips duplicating the file blob into IndexedDB. */
  skipIdbBlobCopy?: boolean;
  signal: AbortSignal;
  onSnapshot: SwBridgeProgressCallback;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  // Desktop foreground files <= 16 MB upload far faster directly in memory than copying to OS Background Fetch + IDB
  if (!isMobileUploadDevice() && params.file.size <= SKIP_SW_BLOB_COPY_DESKTOP_MAX_BYTES) {
    return { handled: false };
  }
  const reg = await getReadyStudioServiceWorker(1500);
  if (!reg?.active || !reg.backgroundFetch) {
    return { handled: false };
  }

  const { file, uploadId, uploadToken, purpose, signal, onSnapshot } = params;
  const jobId = makeJobId();
  const bgFetchId = `studio-upload-${jobId}`;
  const alreadyUploaded = Math.max(0, Math.min(file.size, params.alreadyUploadedBytes ?? 0));

  // Verify the OS file handle is still readable before handing chunk Requests to Background Fetch
  try {
    const probeSlice = file.slice(0, Math.min(16, file.size));
    const probeBuf = await probeSlice.arrayBuffer();
    if (file.size > 0 && probeBuf.byteLength === 0) {
      return { handled: false };
    }
  } catch {
    return { handled: false };
  }

  // Build 8 MB parallel-safe chunk requests for only the remaining un-uploaded ranges.
  const requests: Request[] = [];
  const sessionUrl = `/api/socials/uploads/${encodeURIComponent(uploadId)}`;
  let remainingTotalBytes = 0;

  const rangesToSend: Array<{ start: number; end: number }> =
    params.remainingRanges && params.remainingRanges.length > 0
      ? params.remainingRanges
      : [{ start: 0, end: file.size }];

  for (const range of rangesToSend) {
    for (let offset = range.start; offset < range.end; offset += BG_FETCH_PROXY_CHUNK_BYTES) {
      const end = Math.min(range.end, offset + BG_FETCH_PROXY_CHUNK_BYTES);
      if (end <= offset) continue;
      remainingTotalBytes += end - offset;
      const slice = file.slice(offset, end);
      const headers: Record<string, string> = {
        "x-chunk-offset": String(offset),
        "x-chunk-mode": "parallel",
        "Content-Type": "application/octet-stream",
      };
      if (uploadToken) headers["x-upload-token"] = uploadToken;
      requests.push(
        new Request(sessionUrl, {
          method: "PUT",
          credentials: "include",
          headers,
          body: slice,
        }),
      );
    }
  }

  if (requests.length === 0) {
    return { handled: false };
  }

  const initialPct =
    file.size > 0 ? Math.min(99, Math.round((alreadyUploaded / file.size) * 100)) : 0;

  const shouldCopyBlobToIdb =
    !params.skipIdbBlobCopy && file.size <= MAX_FALLBACK_BLOB_BYTES_FOR_BGFETCH;

  const jobRecord: BackgroundUploadJobRecord = {
    id: jobId,
    strategy: "background_fetch_proxy",
    transport: "background_fetch",
    purpose,
    fileName: file.name,
    mimeType: file.type,
    totalSize: file.size,
    originalSizeBytes: params.originalSizeBytes,
    uploadedBytes: alreadyUploaded,
    alreadyUploadedBytes: alreadyUploaded,
    stage: "uploading",
    stagePct: initialPct,
    label: `Uploading in background (${initialPct}%)...`,
    ...(shouldCopyBlobToIdb ? { fileBlob: file } : {}),
    uploadId,
    uploadToken: uploadToken ?? null,
    clientDurationSec: params.clientDurationSec ?? null,
    optimizedOnDevice: params.optimizedOnDevice ?? false,
    vault: params.vault ?? null,
    bgFetchId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const saved = await saveBackgroundUploadJob(jobRecord);
  if (!saved) {
    return { handled: false };
  }

  let bgFetch: BackgroundFetchRegistrationLike;
  try {
    bgFetch = await reg.backgroundFetch.fetch(bgFetchId, requests, {
      title: `Uploading ${file.name}`,
      icons: [{ src: "/logo192.png", sizes: "192x192", type: "image/png" }],
      uploadTotal: remainingTotalBytes,
    });
  } catch {
    // Background Fetch denied (e.g. incognito, permission blocked, or browser quirk)
    await deleteBackgroundUploadJob(jobId);
    return { handled: false };
  }

  const onBgProgress = () => {
    const bgUploaded = Math.max(0, bgFetch.uploaded || 0);
    const totalUploaded = Math.min(file.size, alreadyUploaded + bgUploaded);
    const pct = file.size > 0 ? Math.min(99, Math.round((totalUploaded / file.size) * 100)) : 0;
    onSnapshot({
      ...toSnapshot(jobRecord),
      uploadedBytes: totalUploaded,
      stage: "uploading",
      stagePct: pct,
      label: `Uploading in background (${pct}%)...`,
      updatedAt: Date.now(),
    });
  };
  bgFetch.addEventListener("progress", onBgProgress);

  try {
    const result = await awaitSwJobCompletion<TResult>({
      jobId,
      originalSizeBytes: params.originalSizeBytes,
      totalSize: file.size,
      signal,
      onSnapshot,
      onVisibilityWake: () => {
        void notifySwResumeUploads();
      },
    });
    return { handled: true, result };
  } finally {
    bgFetch.removeEventListener("progress", onBgProgress);
  }
}

/**
 * Zero-copy Service Worker handoff: transfers the lightweight `File` handle via
 * `postMessage` (no IndexedDB blob copy!) so the Service Worker can keep uploading
 * remaining byte ranges across brief app switches or route changes.
 */
export async function tryHandOffProxyUploadToServiceWorker<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  uploadId: string;
  uploadToken?: string | null;
  chunkSize: number;
  minChunkSize: number;
  maxChunkSize: number;
  chunkConcurrency?: number;
  alreadyUploadedBytes?: number;
  clientDurationSec?: number | null;
  optimizedOnDevice?: boolean;
  vault?: { tags?: string[]; energyLevel?: string; label?: string };
  signal: AbortSignal;
  onSnapshot: SwBridgeProgressCallback;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  const reg = await getReadyStudioServiceWorker(800);
  if (!reg?.active) return { handled: false };

  const alreadyUploaded = Math.max(0, Math.min(params.file.size, params.alreadyUploadedBytes ?? 0));
  const initialPct =
    params.file.size > 0 ? Math.min(99, Math.round((alreadyUploaded / params.file.size) * 100)) : 0;

  const jobId = makeJobId();
  const jobRecord: BackgroundUploadJobRecord = {
    id: jobId,
    strategy: "proxy_chunked",
    transport: "service_worker",
    purpose: params.purpose,
    fileName: params.file.name,
    mimeType: params.file.type,
    totalSize: params.file.size,
    originalSizeBytes: params.originalSizeBytes,
    uploadedBytes: alreadyUploaded,
    alreadyUploadedBytes: alreadyUploaded,
    stage: "uploading",
    stagePct: initialPct,
    label: `Continuing in background (${initialPct}%)...`,
    // Intentionally omit `fileBlob` — zero IndexedDB blob write! Passed via postMessage below.
    uploadId: params.uploadId,
    uploadToken: params.uploadToken ?? null,
    chunkSize: params.chunkSize,
    minChunkSize: params.minChunkSize,
    maxChunkSize: params.maxChunkSize,
    chunkConcurrency: params.chunkConcurrency,
    offset: alreadyUploaded,
    clientDurationSec: params.clientDurationSec ?? null,
    optimizedOnDevice: params.optimizedOnDevice ?? false,
    vault: params.vault ?? null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const saved = await saveBackgroundUploadJob(jobRecord);
  if (!saved) return { handled: false };

  try {
    // Structured clone of File/Blob is a lightweight OS file-handle reference (~1ms, zero copy)
    reg.active.postMessage({ type: "SW_START_UPLOAD", jobId, file: params.file });
  } catch {
    await deleteBackgroundUploadJob(jobId);
    return { handled: false };
  }

  const result = await awaitSwJobCompletion<TResult>({
    jobId,
    originalSizeBytes: params.originalSizeBytes,
    totalSize: params.file.size,
    signal: params.signal,
    onSnapshot: params.onSnapshot,
    onVisibilityWake: () => {
      void notifySwResumeUploads();
    },
  });

  return { handled: true, result };
}

/**
 * Tier 1 (S3/R2 Direct): OS-level Background Fetch directly to presigned R2/S3 part URLs.
 */
export async function tryRunBackgroundFetchDirectS3Upload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  objectId: string;
  s3UploadId: string;
  storageKey: string;
  partSize: number;
  parts: Array<{ partNumber: number; url: string }>;
  clientDurationSec?: number | null;
  vault?: { tags?: string[]; energyLevel?: string; label?: string };
  signal: AbortSignal;
  onSnapshot: SwBridgeProgressCallback;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  const reg = await getReadyStudioServiceWorker(1500);
  if (!reg?.active || !reg.backgroundFetch) {
    return { handled: false };
  }

  const { file, parts, partSize, signal, onSnapshot } = params;
  const jobId = makeJobId();
  const bgFetchId = `studio-s3-${jobId}`;

  const requests = parts.map((part) => {
    const start = (part.partNumber - 1) * partSize;
    const end = Math.min(file.size, start + partSize);
    return new Request(part.url, {
      method: "PUT",
      mode: "cors",
      body: file.slice(start, end),
    });
  });

  const jobRecord: BackgroundUploadJobRecord = {
    id: jobId,
    strategy: "background_fetch_s3",
    transport: "background_fetch",
    purpose: params.purpose,
    fileName: file.name,
    mimeType: file.type,
    totalSize: file.size,
    originalSizeBytes: params.originalSizeBytes,
    uploadedBytes: 0,
    stage: "uploading",
    stagePct: 0,
    label: "Uploading directly in background (0%)...",
    objectId: params.objectId,
    s3UploadId: params.s3UploadId,
    storageKey: params.storageKey,
    partSize,
    parts,
    clientDurationSec: params.clientDurationSec ?? null,
    vault: params.vault ?? null,
    bgFetchId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const saved = await saveBackgroundUploadJob(jobRecord);
  if (!saved) return { handled: false };

  let bgFetch: BackgroundFetchRegistrationLike;
  try {
    bgFetch = await reg.backgroundFetch.fetch(bgFetchId, requests, {
      title: `Uploading ${file.name}`,
      icons: [{ src: "/logo192.png", sizes: "192x192", type: "image/png" }],
      uploadTotal: file.size,
    });
  } catch {
    await deleteBackgroundUploadJob(jobId);
    return { handled: false };
  }

  const onBgProgress = () => {
    const total = bgFetch.uploadTotal || file.size;
    const uploaded = Math.min(total, bgFetch.uploaded || 0);
    const pct = total > 0 ? Math.min(99, Math.round((uploaded / total) * 100)) : 0;
    onSnapshot({
      ...toSnapshot(jobRecord),
      uploadedBytes: uploaded,
      stage: "uploading",
      stagePct: pct,
      label: `Uploading directly in background (${pct}%)...`,
      updatedAt: Date.now(),
    });
  };
  bgFetch.addEventListener("progress", onBgProgress);

  try {
    const result = await awaitSwJobCompletion<TResult>({
      jobId,
      originalSizeBytes: params.originalSizeBytes,
      totalSize: file.size,
      signal,
      onSnapshot,
      onVisibilityWake: () => {
        void notifySwResumeUploads();
      },
    });
    return { handled: true, result };
  } finally {
    bgFetch.removeEventListener("progress", onBgProgress);
  }
}

/**
 * Tier 2: Service Worker-managed chunked upload persisted in IndexedDB.
 * Survives in-app route switches, tab reloads, and auto-resumes instantly when returning from
 * another mobile app (including iOS Safari / PWA).
 */
export async function tryRunServiceWorkerProxyUpload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  uploadId: string;
  uploadToken?: string | null;
  chunkSize: number;
  minChunkSize: number;
  maxChunkSize: number;
  chunkConcurrency?: number;
  clientDurationSec?: number | null;
  optimizedOnDevice?: boolean;
  vault?: { tags?: string[]; energyLevel?: string; label?: string };
  signal: AbortSignal;
  onSnapshot: SwBridgeProgressCallback;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  // Desktop foreground files <= 16 MB complete faster directly in parallel Tier 3 without IDB blob duplication
  if (!isMobileUploadDevice() && params.file.size <= SKIP_SW_BLOB_COPY_DESKTOP_MAX_BYTES) {
    return { handled: false };
  }
  const reg = await getReadyStudioServiceWorker(1500);
  if (!reg?.active) return { handled: false };

  const jobId = makeJobId();
  const jobRecord: BackgroundUploadJobRecord = {
    id: jobId,
    strategy: "proxy_chunked",
    transport: "service_worker",
    purpose: params.purpose,
    fileName: params.file.name,
    mimeType: params.file.type,
    totalSize: params.file.size,
    originalSizeBytes: params.originalSizeBytes,
    uploadedBytes: 0,
    stage: "uploading",
    stagePct: 0,
    label: "Uploading via Service Worker (0%)...",
    fileBlob: params.file,
    uploadId: params.uploadId,
    uploadToken: params.uploadToken ?? null,
    chunkSize: params.chunkSize,
    minChunkSize: params.minChunkSize,
    maxChunkSize: params.maxChunkSize,
    chunkConcurrency: params.chunkConcurrency,
    offset: 0,
    clientDurationSec: params.clientDurationSec ?? null,
    optimizedOnDevice: params.optimizedOnDevice ?? false,
    vault: params.vault ?? null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const saved = await saveBackgroundUploadJob(jobRecord);
  if (!saved) {
    // IndexedDB unavailable or storage quota exceeded — gracefully fall back to Tier 3
    return { handled: false };
  }

  try {
    reg.active.postMessage({ type: "SW_START_UPLOAD", jobId });
  } catch {
    await deleteBackgroundUploadJob(jobId);
    return { handled: false };
  }

  const result = await awaitSwJobCompletion<TResult>({
    jobId,
    originalSizeBytes: params.originalSizeBytes,
    totalSize: params.file.size,
    signal: params.signal,
    onSnapshot: params.onSnapshot,
    onVisibilityWake: () => {
      void notifySwResumeUploads();
    },
  });

  return { handled: true, result };
}

/**
 * Tier 2 (S3/R2 Direct): Service Worker-managed multipart upload persisted in IndexedDB.
 */
export async function tryRunServiceWorkerDirectS3Upload<TResult>(params: {
  file: File;
  originalSizeBytes: number;
  purpose: UploadPurpose;
  objectId: string;
  s3UploadId: string;
  storageKey: string;
  partSize: number;
  parts: Array<{ partNumber: number; url: string }>;
  completedParts: Record<number, string>;
  clientDurationSec?: number | null;
  vault?: { tags?: string[]; energyLevel?: string; label?: string };
  signal: AbortSignal;
  onSnapshot: SwBridgeProgressCallback;
}): Promise<{ handled: true; result: TResult } | { handled: false }> {
  const reg = await getReadyStudioServiceWorker(1500);
  if (!reg?.active) return { handled: false };

  const jobId = makeJobId();
  const jobRecord: BackgroundUploadJobRecord = {
    id: jobId,
    strategy: "direct_s3",
    transport: "service_worker",
    purpose: params.purpose,
    fileName: params.file.name,
    mimeType: params.file.type,
    totalSize: params.file.size,
    originalSizeBytes: params.originalSizeBytes,
    uploadedBytes: 0,
    stage: "uploading",
    stagePct: 0,
    label: "Uploading directly via Service Worker (0%)...",
    fileBlob: params.file,
    objectId: params.objectId,
    s3UploadId: params.s3UploadId,
    storageKey: params.storageKey,
    partSize: params.partSize,
    parts: params.parts,
    completedParts: { ...params.completedParts },
    clientDurationSec: params.clientDurationSec ?? null,
    vault: params.vault ?? null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const saved = await saveBackgroundUploadJob(jobRecord);
  if (!saved) return { handled: false };

  try {
    reg.active.postMessage({ type: "SW_START_UPLOAD", jobId });
  } catch {
    await deleteBackgroundUploadJob(jobId);
    return { handled: false };
  }

  const result = await awaitSwJobCompletion<TResult>({
    jobId,
    originalSizeBytes: params.originalSizeBytes,
    totalSize: params.file.size,
    signal: params.signal,
    onSnapshot: params.onSnapshot,
    onVisibilityWake: () => {
      void notifySwResumeUploads();
    },
  });

  return { handled: true, result };
}
