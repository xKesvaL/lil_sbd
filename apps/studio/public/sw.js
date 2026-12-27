/* eslint-disable no-restricted-globals */
/**
 * LIL SBD Studio — Background Upload Service Worker (v2)
 *
 * Keeps media uploads alive across route switches, backgrounded mobile apps,
 * and transient drops via:
 *   1. OS-level Background Fetch API (Chrome/Edge Android & Desktop)
 *   2. Service Worker parallel chunked streaming backed by IndexedDB v2
 *      (`jobs` metadata store separated from write-once `blobs` store)
 *   3. Background Sync (`studio-upload-sync`) auto-resume when connectivity returns
 *
 * Intentionally registers NO general `fetch` interception handler so SSR,
 * API auth cookies, media streams, and dev HMR remain untouched.
 */

const SW_VERSION = "studio-sw-v3";
const DB_NAME = "studio-bg-uploads-v1";
const DB_VERSION = 2;
const STORE_NAME = "jobs";
const BLOB_STORE_NAME = "blobs";
const BROADCAST_CHANNEL_NAME = "studio-bg-uploads";
const SYNC_TAG = "studio-upload-sync";

const MIN_CHUNK_BYTES = 256 * 1024;
const MAX_ADAPTIVE_CHUNK_BYTES = 16 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const FAST_CHUNK_THRESHOLD_MS = 2000;
const SLOW_CHUNK_THRESHOLD_MS = 12000;
const MAX_CHUNK_RETRIES = 6;
const MAX_FINALIZE_RETRIES = 5;
const MAX_POLL_ERRORS = 12;
const INITIAL_POLL_INTERVAL_MS = 350;
const MAX_POLL_INTERVAL_MS = 850;
const CHUNK_TIMEOUT_MS = 90000;
const FINALIZE_TIMEOUT_MS = 180000;
const PROXY_CHUNK_CONCURRENCY = 4;
const DIRECT_S3_CONCURRENCY = 6;
const TERMINAL_JOB_TTL_MS = 30 * 60 * 1000;

/** @type {Map<string, { abortController: AbortController; promise: Promise<void> }>} */
const activeRuns = new Map();
/** Zero-copy in-memory File/Blob handles received via postMessage (avoids IndexedDB blob writes). */
/** @type {Map<string, Blob>} */
const ephemeralJobBlobs = new Map();
/** @type {Promise<IDBDatabase> | null} */
let cachedDbPromise = null;

self.addEventListener("install", () => {
  // Activate immediately on first install; on updates, wait so the UI can show an "Update" button
  // and let the user reload cleanly without interrupting active work or uploads.
  if (!self.registration || !self.registration.active) {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      await pruneTerminalJobs();
    })(),
  );
});

// ============================================================================
// IndexedDB v2 persistence (singleton DB handle; blobs stored ONCE separately)
// ============================================================================

function openJobsDb() {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE_NAME)) {
        db.createObjectStore(BLOB_STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // Ignore
        }
        cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error || new Error("Could not open upload DB"));
    };
  });
  return cachedDbPromise;
}

async function getJob(id) {
  const db = await openJobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error("Could not read upload job"));
  });
}

async function getAllJobs() {
  const db = await openJobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error || new Error("Could not list upload jobs"));
  });
}

async function putJob(job) {
  const db = await openJobsDb();
  // Never store binary fileBlob inside the frequently-updated metadata store!
  const { fileBlob: _ignoredBlob, ...metaOnly } = job;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put({ ...metaOnly, updatedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not save upload job"));
  });
}

async function getJobBlob(id) {
  const ephemeral = ephemeralJobBlobs.get(id);
  if (ephemeral) return ephemeral;
  const db = await openJobsDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(BLOB_STORE_NAME, "readonly");
      const req = tx.objectStore(BLOB_STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result?.blob || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function deleteJobBlob(id) {
  ephemeralJobBlobs.delete(id);
  try {
    const db = await openJobsDb();
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(BLOB_STORE_NAME, "readwrite");
        tx.objectStore(BLOB_STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // Ignore cleanup errors
  }
}

async function deleteJob(id) {
  await deleteJobBlob(id);
  const db = await openJobsDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getJobByBgFetchId(bgFetchId) {
  const jobs = await getAllJobs();
  return jobs.find((j) => j && j.bgFetchId === bgFetchId) || null;
}

async function pruneTerminalJobs() {
  try {
    const jobs = await getAllJobs();
    const cutoff = Date.now() - TERMINAL_JOB_TTL_MS;
    for (const job of jobs) {
      if (!job) continue;
      const isTerminal =
        job.stage === "ready" || job.stage === "failed" || job.stage === "cancelled";
      if (isTerminal && (job.updatedAt || 0) < cutoff) {
        await deleteJob(job.id);
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

function toPublicSnapshot(job) {
  return {
    id: job.id,
    strategy: job.strategy,
    transport: job.transport || "service_worker",
    purpose: job.purpose,
    fileName: job.fileName,
    totalSize: job.totalSize,
    originalSizeBytes: job.originalSizeBytes || job.totalSize,
    uploadedBytes: job.uploadedBytes || 0,
    stage: job.stage,
    stagePct: typeof job.stagePct === "number" ? job.stagePct : 0,
    label: job.label || "Uploading...",
    uploadId: job.uploadId || null,
    bgFetchId: job.bgFetchId || null,
    result: job.stage === "ready" ? job.result : undefined,
    error: job.error || null,
    updatedAt: job.updatedAt || Date.now(),
  };
}

async function broadcastEvent(type, job) {
  const payload = {
    type,
    version: SW_VERSION,
    job: toPublicSnapshot(job),
  };

  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.postMessage(payload);
      channel.close();
    }
  } catch {
    // Ignore BroadcastChannel errors on restricted browsers
  }

  try {
    const clients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    for (const client of clients) {
      try {
        client.postMessage(payload);
      } catch {
        // Ignore stale client
      }
    }
  } catch {
    // Ignore matchAll errors
  }
}

async function registerBackgroundSync() {
  try {
    if (self.registration && self.registration.sync && self.registration.sync.register) {
      await self.registration.sync.register(SYNC_TAG);
    }
  } catch {
    // Background Sync unsupported or denied
  }
}

// ============================================================================
// Network & Retry helpers
// ============================================================================

function isRetryableStatus(status) {
  return status >= 500 || status === 429 || status === 408;
}

function isAbortError(err) {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function makeAbortError() {
  const err = new Error("Upload cancelled");
  err.name = "AbortError";
  return err;
}

function computeBackoffMs(attempt) {
  const base = Math.min(20000, 1000 * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = 0.85 + Math.random() * 0.3;
  return Math.round(base * jitter);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithTimeout(url, init, signal, timeoutMs) {
  if (signal && signal.aborted) throw makeAbortError();
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  if (signal) signal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (signal && signal.aborted) throw makeAbortError();
    if (timedOut) throw new Error("Request timed out");
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onParentAbort);
  }
}

async function fetchJsonWithRetry(url, init, opts) {
  let attempt = 0;
  while (true) {
    if (opts.signal && opts.signal.aborted) throw makeAbortError();
    try {
      const res = await fetchWithTimeout(url, init, opts.signal, opts.timeoutMs);
      const body = await res.json().catch(() => ({}));
      if (res.ok || !isRetryableStatus(res.status) || attempt >= opts.maxRetries) {
        return { ok: res.ok, status: res.status, body };
      }
    } catch (err) {
      if (isAbortError(err) || (opts.signal && opts.signal.aborted)) throw makeAbortError();
      if (attempt >= opts.maxRetries) throw err;
    }
    attempt++;
    if (opts.onRetry) await opts.onRetry(attempt, opts.maxRetries);
    await sleep(computeBackoffMs(attempt), opts.signal);
  }
}

function buildAuthHeaders(job, extra) {
  const headers = { ...(extra || {}) };
  if (job.uploadToken) {
    headers["x-upload-token"] = job.uploadToken;
  }
  return headers;
}

function isRangeCovered(ranges, start, end) {
  if (!Array.isArray(ranges)) return false;
  return ranges.some((r) => Array.isArray(r) && r[0] <= start && r[1] >= end);
}

// ============================================================================
// Server finalization & FFmpeg polling (shared by SW runner & Background Fetch)
// ============================================================================

async function finalizeProxyJob(job, signal) {
  const sessionUrl = `/api/socials/uploads/${encodeURIComponent(job.uploadId)}`;

  // Free blob bytes immediately once upload is complete
  await deleteJobBlob(job.id);
  job.stage = "finalizing";
  job.stagePct = 100;
  job.uploadedBytes = job.totalSize;
  job.label = "Finalizing upload...";
  await putJob(job);
  await broadcastEvent("UPLOAD_PROGRESS", job);

  const fin = await fetchJsonWithRetry(
    sessionUrl,
    {
      method: "POST",
      credentials: "include",
      headers: buildAuthHeaders(job),
    },
    {
      signal,
      maxRetries: MAX_FINALIZE_RETRIES,
      timeoutMs: FINALIZE_TIMEOUT_MS,
      onRetry: async (attempt, maxRetries) => {
        job.label = `Reconnecting to finish upload (${attempt}/${maxRetries})...`;
        await putJob(job);
        await broadcastEvent("UPLOAD_PROGRESS", job);
      },
    },
  );

  if (!fin.ok) {
    throw new Error(fin.body?.error || `Could not finish upload (${fin.status})`);
  }

  if (fin.body?.status === "ready") {
    job.stage = "ready";
    job.stagePct = 100;
    job.label = "Upload complete";
    job.result = fin.body.result;
    job.error = null;
    await putJob(job);
    await broadcastEvent("UPLOAD_COMPLETE", job);
    return job;
  }

  // Server-side FFmpeg normalization fallback (fast initial polling ramping smoothly)
  let lastPct = typeof fin.body?.progressPct === "number" ? fin.body.progressPct : 0;
  job.stage = "optimizing_server";
  job.stagePct = lastPct;
  job.label = `Optimizing on server (${lastPct}%)...`;
  await putJob(job);
  await broadcastEvent("UPLOAD_PROGRESS", job);

  let consecutiveErrors = 0;
  let pollAttempt = 0;
  while (true) {
    pollAttempt++;
    const basePollMs =
      pollAttempt <= 8 ? INITIAL_POLL_INTERVAL_MS : MAX_POLL_INTERVAL_MS;
    const waitMs =
      consecutiveErrors > 0
        ? Math.max(basePollMs, computeBackoffMs(consecutiveErrors))
        : basePollMs;
    await sleep(waitMs, signal);

    let statusRes;
    try {
      statusRes = await fetchWithTimeout(
        sessionUrl,
        {
          method: "GET",
          credentials: "include",
          headers: buildAuthHeaders(job),
        },
        signal,
        30000,
      );
    } catch (err) {
      if (isAbortError(err) || (signal && signal.aborted)) throw makeAbortError();
      consecutiveErrors++;
      if (consecutiveErrors > MAX_POLL_ERRORS) {
        throw err instanceof Error ? err : new Error("Lost connection while optimizing video");
      }
      continue;
    }

    const statusJson = await statusRes.json().catch(() => ({}));
    if (!statusRes.ok) {
      if (isRetryableStatus(statusRes.status) && consecutiveErrors < MAX_POLL_ERRORS) {
        consecutiveErrors++;
        continue;
      }
      throw new Error(
        statusJson.error || `Could not check optimization status (${statusRes.status})`,
      );
    }

    consecutiveErrors = 0;
    if (statusJson.status === "ready") {
      job.stage = "ready";
      job.stagePct = 100;
      job.label = "Upload complete";
      job.result = statusJson.result;
      job.error = null;
      await putJob(job);
      await broadcastEvent("UPLOAD_COMPLETE", job);
      return job;
    }

    if (statusJson.status === "failed" || statusJson.status === "aborted") {
      throw new Error(statusJson.error || "Video optimization failed on server");
    }

    const pct = typeof statusJson.progressPct === "number" ? statusJson.progressPct : lastPct;
    if (pct !== lastPct) {
      lastPct = pct;
      job.stage = "optimizing_server";
      job.stagePct = pct;
      job.label = `Optimizing on server (${pct}%)...`;
      await putJob(job);
      await broadcastEvent("UPLOAD_PROGRESS", job);
    }
  }
}

async function finalizeDirectS3Job(job, orderedParts, signal) {
  await deleteJobBlob(job.id);
  job.stage = "finalizing";
  job.stagePct = 100;
  job.uploadedBytes = job.totalSize;
  job.label = "Finalizing direct upload...";
  await putJob(job);
  await broadcastEvent("UPLOAD_PROGRESS", job);

  const completeRes = await fetchJsonWithRetry(
    "/api/socials/uploads/presign-complete",
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        objectId: job.objectId,
        purpose: job.purpose,
        parts: orderedParts,
        clientDurationSec: job.clientDurationSec ?? null,
        ...(job.purpose === "vault" && job.vault ? { vault: job.vault } : {}),
      }),
    },
    {
      signal,
      maxRetries: MAX_FINALIZE_RETRIES,
      timeoutMs: FINALIZE_TIMEOUT_MS,
    },
  );

  if (!completeRes.ok || completeRes.body?.status !== "ready") {
    throw new Error(completeRes.body?.error || "Could not finalize direct upload");
  }

  job.stage = "ready";
  job.stagePct = 100;
  job.label = "Upload complete";
  job.result = completeRes.body.result;
  job.error = null;
  await putJob(job);
  await broadcastEvent("UPLOAD_COMPLETE", job);
  return job;
}

// ============================================================================
// Service Worker Parallel Chunked Runners (Proxy & Direct S3/R2)
// ============================================================================

async function runProxyUploadInSw(job, signal) {
  if (job.stage === "finalizing" || job.stage === "optimizing_server") {
    if (job.uploadId) {
      await finalizeProxyJob(job, signal);
      return;
    }
  }

  const blob = (await getJobBlob(job.id)) || job.fileBlob;
  if (!blob || typeof blob.slice !== "function") {
    throw new Error("Upload file data is no longer available. Please re-select the file.");
  }

  let serverRanges = [];

  // Reconcile server session state & already-persisted byte ranges
  if (job.uploadId) {
    try {
      const checkRes = await fetchWithTimeout(
        `/api/socials/uploads/${encodeURIComponent(job.uploadId)}`,
        {
          method: "GET",
          credentials: "include",
          headers: buildAuthHeaders(job),
        },
        signal,
        15000,
      );
      if (checkRes.ok) {
        const statusBody = await checkRes.json().catch(() => null);
        if (statusBody?.status === "ready") {
          await deleteJobBlob(job.id);
          job.stage = "ready";
          job.stagePct = 100;
          job.uploadedBytes = job.totalSize;
          job.result = statusBody.result;
          job.error = null;
          await putJob(job);
          await broadcastEvent("UPLOAD_COMPLETE", job);
          return;
        }
        if (statusBody?.status === "processing") {
          await finalizeProxyJob(job, signal);
          return;
        }
        if (Array.isArray(statusBody?.receivedRanges)) {
          serverRanges = statusBody.receivedRanges;
        } else if (typeof statusBody?.receivedBytes === "number" && statusBody.receivedBytes > 0) {
          serverRanges = [[0, statusBody.receivedBytes]];
        }
        if (typeof statusBody?.receivedBytes === "number" && Number.isFinite(statusBody.receivedBytes)) {
          job.uploadedBytes = Math.max(0, Math.min(job.totalSize, statusBody.receivedBytes));
        }
      } else if (checkRes.status === 404) {
        job.uploadId = null;
        job.uploadToken = null;
        job.offset = 0;
        job.uploadedBytes = 0;
      }
    } catch (err) {
      if (isAbortError(err) || signal.aborted) throw makeAbortError();
    }
  }

  if (!job.uploadId) {
    const initRes = await fetchJsonWithRetry(
      "/api/socials/uploads/init",
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purpose: job.purpose,
          fileName: job.fileName,
          totalSize: job.totalSize,
          mimeType: job.mimeType || "",
          clientDurationSec: job.clientDurationSec ?? null,
          optimizedOnDevice: Boolean(job.optimizedOnDevice),
          ...(job.purpose === "vault" && job.vault ? { vault: job.vault } : {}),
        }),
      },
      { signal, maxRetries: 4, timeoutMs: 30000 },
    );

    if (!initRes.ok || !initRes.body?.uploadId) {
      throw new Error(initRes.body?.error || `Could not start upload (${initRes.status})`);
    }
    job.uploadId = initRes.body.uploadId;
    job.uploadToken = initRes.body.uploadToken || null;
    job.minChunkSize =
      typeof initRes.body.minChunkSize === "number" && initRes.body.minChunkSize > 0
        ? initRes.body.minChunkSize
        : MIN_CHUNK_BYTES;
    job.maxChunkSize = Math.min(
      typeof initRes.body.maxChunkSize === "number" && initRes.body.maxChunkSize > 0
        ? initRes.body.maxChunkSize
        : MAX_ADAPTIVE_CHUNK_BYTES,
      MAX_ADAPTIVE_CHUNK_BYTES,
    );
    job.chunkSize = Math.max(
      job.minChunkSize,
      Math.min(
        typeof initRes.body.chunkSize === "number" && initRes.body.chunkSize > 0
          ? initRes.body.chunkSize
          : DEFAULT_CHUNK_BYTES,
        job.maxChunkSize,
      ),
    );
    job.offset = 0;
    job.uploadedBytes = 0;
    await putJob(job);
  }

  const sessionUrl = `/api/socials/uploads/${encodeURIComponent(job.uploadId)}`;
  const maxChunkSize = job.maxChunkSize || MAX_ADAPTIVE_CHUNK_BYTES;
  // Choose chunk size based on file size so large files saturate uplink with fewer HTTP requests
  const partChunkSize = Math.max(
    job.minChunkSize || MIN_CHUNK_BYTES,
    Math.min(
      maxChunkSize,
      job.totalSize >= 64 * 1024 * 1024 ? 8 * 1024 * 1024 : job.chunkSize || DEFAULT_CHUNK_BYTES,
    ),
  );

  /** @type {Array<{ start: number; end: number }>} */
  const pendingChunks = [];
  let alreadyUploaded = 0;
  for (let start = 0; start < job.totalSize; start += partChunkSize) {
    const end = Math.min(job.totalSize, start + partChunkSize);
    if (isRangeCovered(serverRanges, start, end)) {
      alreadyUploaded += end - start;
    } else {
      pendingChunks.push({ start, end });
    }
  }

  let uploadedBytes = Math.max(job.uploadedBytes || 0, alreadyUploaded);
  let cursor = 0;
  let pausedForNetwork = false;
  let fatalError = null;
  let lastMetaSaveMs = 0;

  const persistProgress = async (force) => {
    const now = Date.now();
    if (!force && now - lastMetaSaveMs < 400) return;
    lastMetaSaveMs = now;
    const pct =
      uploadedBytes >= job.totalSize
        ? 100
        : Math.min(99, Math.round((uploadedBytes / job.totalSize) * 100));
    job.uploadedBytes = Math.min(job.totalSize, uploadedBytes);
    job.stage = "uploading";
    job.stagePct = pct;
    job.label = `Uploading in background (${pct}%)...`;
    await putJob(job);
    await broadcastEvent("UPLOAD_PROGRESS", job);
  };

  const worker = async () => {
    while (true) {
      if (signal.aborted) throw makeAbortError();
      if (pausedForNetwork || fatalError) return;
      const idx = cursor++;
      if (idx >= pendingChunks.length) break;
      const chunkSpec = pendingChunks[idx];

      let chunkBytes;
      try {
        const rawChunk = blob.slice(chunkSpec.start, chunkSpec.end);
        chunkBytes = new Uint8Array(await rawChunk.arrayBuffer());
        if (rawChunk.size > 0 && chunkBytes.byteLength === 0) {
          throw new Error("Empty chunk read");
        }
      } catch {
        fatalError = new Error(
          "Your device closed access to this video before it could be uploaded. Please re-select the clip.",
        );
        return;
      }

      let attempt = 0;
      let sent = false;
      while (!sent) {
        if (signal.aborted) throw makeAbortError();
        if (pausedForNetwork || fatalError) return;

        try {
          const putRes = await fetchWithTimeout(
            sessionUrl,
            {
              method: "PUT",
              credentials: "include",
              headers: buildAuthHeaders(job, {
                "x-chunk-offset": String(chunkSpec.start),
                "x-chunk-mode": "parallel",
                "Content-Type": "application/octet-stream",
              }),
              body: chunkBytes,
            },
            signal,
            CHUNK_TIMEOUT_MS,
          );

          const body = await putRes.json().catch(() => null);
          if (putRes.ok) {
            if (typeof body?.receivedBytes === "number") {
              uploadedBytes = Math.max(uploadedBytes, body.receivedBytes);
            } else {
              uploadedBytes = Math.min(job.totalSize, uploadedBytes + chunkBytes.byteLength);
            }
            sent = true;
            await persistProgress(false);
            break;
          }

          const msg =
            typeof body?.error === "string" ? body.error : `Upload failed (${putRes.status})`;
          if (!isRetryableStatus(putRes.status)) {
            fatalError = new Error(msg);
            return;
          }
        } catch (err) {
          if (isAbortError(err) || signal.aborted) throw makeAbortError();
        }

        if (attempt >= MAX_CHUNK_RETRIES) {
          pausedForNetwork = true;
          return;
        }
        attempt++;
        await sleep(computeBackoffMs(attempt), signal);
      }
    }
  };

  const requestedConcurrency =
    typeof job.chunkConcurrency === "number" && Number.isInteger(job.chunkConcurrency)
      ? Math.max(1, Math.min(PROXY_CHUNK_CONCURRENCY, job.chunkConcurrency))
      : PROXY_CHUNK_CONCURRENCY;
  const workerCount = Math.min(requestedConcurrency, Math.max(1, pendingChunks.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (fatalError) throw fatalError;

  if (pausedForNetwork) {
    const pct = Math.min(99, Math.round((uploadedBytes / job.totalSize) * 100));
    job.uploadedBytes = Math.min(job.totalSize, uploadedBytes);
    job.stage = "paused_background";
    job.stagePct = pct;
    job.label = `Paused at ${pct}% — will resume automatically`;
    job.error = null;
    await putJob(job);
    await broadcastEvent("UPLOAD_PAUSED", job);
    await registerBackgroundSync();
    return;
  }

  await persistProgress(true);
  await finalizeProxyJob(job, signal);
}

async function runDirectS3UploadInSw(job, signal) {
  const blob = (await getJobBlob(job.id)) || job.fileBlob;
  if (!blob || typeof blob.slice !== "function") {
    throw new Error("Upload file data is no longer available. Please re-select the file.");
  }

  const parts = Array.isArray(job.parts) ? job.parts : [];
  const partSize = job.partSize || 8 * 1024 * 1024;
  const completedParts = { ...(job.completedParts || {}) };

  let uploadedBytes = 0;
  for (const part of parts) {
    if (completedParts[part.partNumber]) {
      const start = (part.partNumber - 1) * partSize;
      const end = Math.min(job.totalSize, start + partSize);
      uploadedBytes += Math.max(0, end - start);
    }
  }

  const remaining = parts.filter((p) => !completedParts[p.partNumber]);
  let cursor = 0;
  let pausedForNetwork = false;
  let lastMetaSaveMs = 0;

  const worker = async () => {
    while (true) {
      if (signal.aborted) throw makeAbortError();
      if (pausedForNetwork) return;
      const idx = cursor++;
      if (idx >= remaining.length) break;
      const part = remaining[idx];
      const start = (part.partNumber - 1) * partSize;
      const end = Math.min(job.totalSize, start + partSize);
      const rawSlice = blob.slice(start, end);
      let sliceBytes;
      try {
        sliceBytes = new Uint8Array(await rawSlice.arrayBuffer());
      } catch {
        throw new Error(
          "Your device closed access to this video before it could be uploaded. Please re-select the clip.",
        );
      }

      let etag = null;
      let attempt = 0;
      while (!etag) {
        if (signal.aborted) throw makeAbortError();
        try {
          const putRes = await fetchWithTimeout(
            part.url,
            { method: "PUT", body: sliceBytes },
            signal,
            CHUNK_TIMEOUT_MS,
          );
          if (putRes.ok) {
            etag =
              putRes.headers.get("etag") ||
              putRes.headers.get("ETag") ||
              `"part-${part.partNumber}"`;
            break;
          }
          if (!isRetryableStatus(putRes.status)) {
            throw new Error(`Direct upload part ${part.partNumber} failed (${putRes.status})`);
          }
        } catch (err) {
          if (isAbortError(err) || signal.aborted) throw makeAbortError();
          if (attempt >= MAX_CHUNK_RETRIES) {
            pausedForNetwork = true;
            return;
          }
        }
        attempt++;
        await sleep(computeBackoffMs(attempt), signal);
      }

      completedParts[part.partNumber] = etag;
      uploadedBytes = Math.min(job.totalSize, uploadedBytes + sliceBytes.byteLength);
      const pct = Math.min(99, Math.round((uploadedBytes / job.totalSize) * 100));
      job.completedParts = { ...completedParts };
      job.uploadedBytes = uploadedBytes;
      job.stage = "uploading";
      job.stagePct = pct;
      job.label = `Uploading directly to edge (${pct}%)...`;
      const now = Date.now();
      if (now - lastMetaSaveMs >= 350 || uploadedBytes >= job.totalSize) {
        lastMetaSaveMs = now;
        await putJob(job);
      }
      await broadcastEvent("UPLOAD_PROGRESS", job);
    }
  };

  const count = Math.min(DIRECT_S3_CONCURRENCY, Math.max(1, remaining.length));
  await Promise.all(Array.from({ length: count }, () => worker()));

  if (pausedForNetwork) {
    const pct = Math.min(99, Math.round((uploadedBytes / job.totalSize) * 100));
    job.stage = "paused_background";
    job.stagePct = pct;
    job.label = `Paused at ${pct}% — will resume automatically`;
    await putJob(job);
    await broadcastEvent("UPLOAD_PAUSED", job);
    await registerBackgroundSync();
    return;
  }

  const orderedParts = parts.map((p) => ({
    partNumber: p.partNumber,
    etag: completedParts[p.partNumber],
  }));
  await finalizeDirectS3Job(job, orderedParts, signal);
}

function startOrAttachJobRun(jobId) {
  const existing = activeRuns.get(jobId);
  if (existing) return existing.promise;

  const abortController = new AbortController();
  const promise = (async () => {
    const job = await getJob(jobId);
    if (!job) return;
    if (job.stage === "ready" || job.stage === "cancelled") return;
    if (
      (job.strategy === "background_fetch_proxy" || job.strategy === "background_fetch_s3") &&
      job.stage === "uploading"
    ) {
      return;
    }

    try {
      if (job.strategy === "direct_s3") {
        await runDirectS3UploadInSw(job, abortController.signal);
      } else {
        await runProxyUploadInSw(job, abortController.signal);
      }
    } catch (err) {
      if (isAbortError(err) || abortController.signal.aborted) {
        return;
      }
      const latest = (await getJob(jobId)) || job;
      await deleteJobBlob(jobId);
      latest.stage = "failed";
      latest.error = err instanceof Error ? err.message : "Upload failed";
      latest.label = latest.error;
      await putJob(latest);
      await broadcastEvent("UPLOAD_FAILED", latest);
    } finally {
      activeRuns.delete(jobId);
    }
  })();

  activeRuns.set(jobId, { abortController, promise });
  return promise;
}

async function resumeAllPendingJobs() {
  const jobs = await getAllJobs();
  const runnable = jobs.filter(
    (j) =>
      j &&
      (j.stage === "uploading" ||
        j.stage === "paused_background" ||
        j.stage === "finalizing" ||
        j.stage === "optimizing_server"),
  );
  await Promise.all(runnable.map((j) => startOrAttachJobRun(j.id)));
}

async function cancelJobInSw(jobId) {
  const running = activeRuns.get(jobId);
  if (running) {
    running.abortController.abort();
    activeRuns.delete(jobId);
  }

  const job = await getJob(jobId);
  if (!job) return;

  if (job.bgFetchId && self.registration && self.registration.backgroundFetch) {
    try {
      const reg = await self.registration.backgroundFetch.get(job.bgFetchId);
      if (reg) await reg.abort();
    } catch {
      // Ignore abort errors on already-finished background fetch
    }
  }

  if (job.uploadId) {
    fetch(`/api/socials/uploads/${encodeURIComponent(job.uploadId)}`, {
      method: "DELETE",
      credentials: "include",
      headers: buildAuthHeaders(job),
    }).catch(() => {});
  } else if (job.objectId) {
    fetch("/api/socials/uploads/presign-abort", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ objectId: job.objectId }),
    }).catch(() => {});
  }

  job.stage = "cancelled";
  await deleteJob(jobId);
  await broadcastEvent("UPLOAD_CANCELLED", job);
}

// ============================================================================
// Client Messages, Background Sync, and OS Background Fetch Events
// ============================================================================

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "STUDIO_SW_SKIP_WAITING") {
    self.skipWaiting();
    return;
  }

  if (data.type === "SW_START_UPLOAD" && typeof data.jobId === "string") {
    if (data.file && typeof data.file.slice === "function") {
      ephemeralJobBlobs.set(data.jobId, data.file);
    }
    event.waitUntil(startOrAttachJobRun(data.jobId));
    return;
  }

  if (data.type === "SW_RESUME_UPLOADS") {
    event.waitUntil(resumeAllPendingJobs());
    return;
  }

  if (data.type === "SW_CANCEL_UPLOAD" && typeof data.jobId === "string") {
    event.waitUntil(cancelJobInSw(data.jobId));
    return;
  }

  if (data.type === "SW_LIST_UPLOADS") {
    event.waitUntil(
      (async () => {
        const jobs = await getAllJobs();
        const snapshots = jobs.filter(Boolean).map(toPublicSnapshot);
        if (event.source && typeof event.source.postMessage === "function") {
          event.source.postMessage({ type: "UPLOAD_LIST", jobs: snapshots });
        }
      })(),
    );
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(resumeAllPendingJobs());
  }
});

self.addEventListener("backgroundfetchsuccess", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const job = await getJobByBgFetchId(bgFetch.id);
      if (!job) return;

      const controller = new AbortController();
      activeRuns.set(job.id, { abortController: controller, promise: Promise.resolve() });

      try {
        if (job.strategy === "background_fetch_s3") {
          const records = await bgFetch.matchAll();
          const etagsByUrl = new Map();
          for (const record of records) {
            const res = await record.responseReady;
            if (!res.ok) {
              throw new Error(`Background upload part failed (${res.status})`);
            }
            const etag = res.headers.get("etag") || res.headers.get("ETag");
            if (etag) etagsByUrl.set(record.request.url, etag);
          }

          const orderedParts = (job.parts || []).map((p) => ({
            partNumber: p.partNumber,
            etag: etagsByUrl.get(p.url) || `"part-${p.partNumber}"`,
          }));
          await finalizeDirectS3Job(job, orderedParts, controller.signal);
        } else {
          const records = await bgFetch.matchAll();
          for (const record of records) {
            const res = await record.responseReady;
            if (!res.ok && res.status !== 409) {
              const errBody = await res.json().catch(() => ({}));
              throw new Error(errBody.error || `Background chunk failed (${res.status})`);
            }
          }
          await finalizeProxyJob(job, controller.signal);
        }

        if (typeof event.updateUI === "function") {
          await event.updateUI({
            title: `Uploaded ${job.fileName}`,
            icons: [{ src: "/logo192.png", sizes: "192x192", type: "image/png" }],
          });
        }
      } catch (err) {
        if (isAbortError(err)) return;
        await deleteJobBlob(job.id);
        job.stage = "failed";
        job.error = err instanceof Error ? err.message : "Background upload finalization failed";
        job.label = job.error;
        await putJob(job);
        await broadcastEvent("UPLOAD_FAILED", job);
        if (typeof event.updateUI === "function") {
          await event.updateUI({
            title: `Upload failed: ${job.fileName}`,
          });
        }
      } finally {
        activeRuns.delete(job.id);
      }
    })(),
  );
});

self.addEventListener("backgroundfetchfail", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const job = await getJobByBgFetchId(bgFetch.id);
      if (!job) return;

      const blob = await getJobBlob(job.id);
      if (blob && job.strategy === "background_fetch_proxy") {
        job.strategy = "proxy_chunked";
        job.transport = "service_worker";
        job.stage = "paused_background";
        job.label = "Connection interrupted — resuming in Service Worker...";
        await putJob(job);
        await broadcastEvent("UPLOAD_PAUSED", job);
        await registerBackgroundSync();
        void startOrAttachJobRun(job.id);
        return;
      }

      await deleteJobBlob(job.id);
      job.stage = "failed";
      job.error =
        bgFetch.failureReason && bgFetch.failureReason !== ""
          ? `Background upload failed (${bgFetch.failureReason})`
          : "Background upload failed. Please retry.";
      job.label = job.error;
      await putJob(job);
      await broadcastEvent("UPLOAD_FAILED", job);
      if (typeof event.updateUI === "function") {
        await event.updateUI({ title: `Upload interrupted: ${job.fileName}` });
      }
    })(),
  );
});

self.addEventListener("backgroundfetchabort", (event) => {
  const bgFetch = event.registration;
  event.waitUntil(
    (async () => {
      const job = await getJobByBgFetchId(bgFetch.id);
      if (!job) return;
      await cancelJobInSw(job.id);
    })(),
  );
});

self.addEventListener("backgroundfetchclick", (event) => {
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const studioClient = clients.find((c) => c.url.includes("/socials")) || clients[0];
      if (studioClient && typeof studioClient.focus === "function") {
        await studioClient.focus();
      } else if (self.clients.openWindow) {
        await self.clients.openWindow("/socials");
      }
    })(),
  );
});
