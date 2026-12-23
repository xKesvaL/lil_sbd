/* eslint-disable no-restricted-globals */
/**
 * LIL SBD Studio — Background Upload Service Worker
 *
 * Keeps media uploads alive across route switches, backgrounded mobile apps,
 * and transient drops via:
 *   1. OS-level Background Fetch API (Chrome/Edge Android & Desktop)
 *   2. Service Worker chunked streaming backed by IndexedDB job + blob persistence
 *   3. Background Sync (`studio-upload-sync`) auto-resume when connectivity returns
 *
 * Intentionally registers NO general `fetch` interception handler so SSR,
 * API auth cookies, media streams, and dev HMR remain untouched.
 */

const SW_VERSION = "studio-sw-v1";
const DB_NAME = "studio-bg-uploads-v1";
const DB_VERSION = 1;
const STORE_NAME = "jobs";
const BROADCAST_CHANNEL_NAME = "studio-bg-uploads";
const SYNC_TAG = "studio-upload-sync";

const MIN_CHUNK_BYTES = 256 * 1024;
const MAX_ADAPTIVE_CHUNK_BYTES = 8 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024;
const FAST_CHUNK_THRESHOLD_MS = 2000;
const SLOW_CHUNK_THRESHOLD_MS = 12000;
const MAX_CHUNK_RETRIES = 6;
const MAX_FINALIZE_RETRIES = 5;
const MAX_POLL_ERRORS = 12;
const POLL_INTERVAL_MS = 1200;
const CHUNK_TIMEOUT_MS = 90000;
const FINALIZE_TIMEOUT_MS = 180000;
const DIRECT_S3_CONCURRENCY = 3;
const TERMINAL_JOB_TTL_MS = 30 * 60 * 1000;

/** @type {Map<string, { abortController: AbortController; promise: Promise<void> }>} */
const activeRuns = new Map();

self.addEventListener("install", () => {
  self.skipWaiting();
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
// IndexedDB persistence
// ============================================================================

function openJobsDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Could not open upload DB"));
  });
}

async function getJob(id) {
  const db = await openJobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => {
      db.close();
      resolve(req.result || null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error("Could not read upload job"));
    };
  });
}

async function getAllJobs() {
  const db = await openJobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      db.close();
      resolve(Array.isArray(req.result) ? req.result : []);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error("Could not list upload jobs"));
    };
  });
}

async function putJob(job) {
  const db = await openJobsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put({ ...job, updatedAt: Date.now() });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error("Could not save upload job"));
    };
  });
}

async function deleteJob(id) {
  const db = await openJobsDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(id);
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

function computeNextChunkSize(currentSize, ok, elapsedMs, wasFullChunk, minSize, maxSize) {
  const clamp = (n) => Math.max(minSize, Math.min(maxSize, n));
  if (!ok) return clamp(Math.floor(currentSize / 2));
  if (elapsedMs > SLOW_CHUNK_THRESHOLD_MS) return clamp(Math.floor(currentSize / 2));
  if (wasFullChunk && elapsedMs < FAST_CHUNK_THRESHOLD_MS) return clamp(currentSize * 2);
  return clamp(currentSize);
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

// ============================================================================
// Server finalization & FFmpeg polling (shared by SW runner & Background Fetch)
// ============================================================================

async function finalizeProxyJob(job, signal) {
  const sessionUrl = `/api/socials/uploads/${encodeURIComponent(job.uploadId)}`;

  // Free blob bytes immediately once upload is complete
  delete job.fileBlob;
  job.stage = "finalizing";
  job.stagePct = 100;
  job.uploadedBytes = job.totalSize;
  job.label = "Finalizing upload...";
  await putJob(job);
  await broadcastEvent("UPLOAD_PROGRESS", job);

  const fin = await fetchJsonWithRetry(
    sessionUrl,
    { method: "POST", credentials: "include" },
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

  // Server-side FFmpeg normalization fallback
  let lastPct = typeof fin.body?.progressPct === "number" ? fin.body.progressPct : 0;
  job.stage = "optimizing_server";
  job.stagePct = lastPct;
  job.label = `Optimizing on server (${lastPct}%)...`;
  await putJob(job);
  await broadcastEvent("UPLOAD_PROGRESS", job);

  let consecutiveErrors = 0;
  while (true) {
    const waitMs =
      consecutiveErrors > 0
        ? Math.max(POLL_INTERVAL_MS, computeBackoffMs(consecutiveErrors))
        : POLL_INTERVAL_MS;
    await sleep(waitMs, signal);

    let statusRes;
    try {
      statusRes = await fetchWithTimeout(
        sessionUrl,
        { method: "GET", credentials: "include" },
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
    lastPct = pct;
    job.stage = "optimizing_server";
    job.stagePct = pct;
    job.label = `Optimizing on server (${pct}%)...`;
    await putJob(job);
    await broadcastEvent("UPLOAD_PROGRESS", job);
  }
}

async function finalizeDirectS3Job(job, orderedParts, signal) {
  delete job.fileBlob;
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
// Service Worker Chunked Runners (Proxy & Direct S3/R2)
// ============================================================================

async function runProxyUploadInSw(job, signal) {
  // If already finalizing or optimizing on server, resume directly there
  if (job.stage === "finalizing" || job.stage === "optimizing_server") {
    if (job.uploadId) {
      await finalizeProxyJob(job, signal);
      return;
    }
  }

  const blob = job.fileBlob;
  if (!blob || typeof blob.slice !== "function") {
    throw new Error("Upload file data is no longer available. Please re-select the file.");
  }

  // Ensure server session exists and reconcile offset
  if (job.uploadId) {
    try {
      const checkRes = await fetchWithTimeout(
        `/api/socials/uploads/${encodeURIComponent(job.uploadId)}`,
        { method: "GET", credentials: "include" },
        signal,
        15000,
      );
      if (checkRes.ok) {
        const statusBody = await checkRes.json().catch(() => null);
        if (statusBody?.status === "ready") {
          delete job.fileBlob;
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
        if (typeof statusBody?.receivedBytes === "number" && Number.isFinite(statusBody.receivedBytes)) {
          job.offset = Math.max(0, Math.min(job.totalSize, statusBody.receivedBytes));
          job.uploadedBytes = job.offset;
        }
      } else if (checkRes.status === 404) {
        // Stale server session (>2h old) — transparently create a new session from persisted blob
        job.uploadId = null;
        job.offset = 0;
        job.uploadedBytes = 0;
      }
    } catch (err) {
      if (isAbortError(err) || signal.aborted) throw makeAbortError();
      // Keep saved offset and proceed to retry loop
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
  const minChunkSize = job.minChunkSize || MIN_CHUNK_BYTES;
  const maxChunkSize = job.maxChunkSize || MAX_ADAPTIVE_CHUNK_BYTES;
  let currentChunkSize = job.chunkSize || DEFAULT_CHUNK_BYTES;
  let offset = job.offset || 0;

  while (offset < job.totalSize) {
    if (signal.aborted) throw makeAbortError();

    let attempt = 0;
    let chunkSent = false;

    while (!chunkSent) {
      if (signal.aborted) throw makeAbortError();

      const end = Math.min(offset + currentChunkSize, job.totalSize);
      const rawChunk = blob.slice(offset, end);
      let chunkBytes;
      try {
        chunkBytes = new Uint8Array(await rawChunk.arrayBuffer());
        if (rawChunk.size > 0 && chunkBytes.byteLength === 0) {
          throw new Error("Empty chunk read");
        }
      } catch {
        throw new Error(
          "Your device closed access to this video before it could be uploaded. Please re-select the clip.",
        );
      }
      const wasFullChunk = chunkBytes.byteLength === currentChunkSize;
      const attemptStart = Date.now();
      let lastErr = null;
      let fatalErr = null;

      try {
        const putRes = await fetchWithTimeout(
          sessionUrl,
          {
            method: "PUT",
            credentials: "include",
            headers: {
              "x-chunk-offset": String(offset),
              "Content-Type": "application/octet-stream",
            },
            body: chunkBytes,
          },
          signal,
          CHUNK_TIMEOUT_MS,
        );

        const body = await putRes.json().catch(() => null);

        if (putRes.ok) {
          const elapsedMs = Date.now() - attemptStart;
          currentChunkSize = computeNextChunkSize(
            currentChunkSize,
            true,
            elapsedMs,
            wasFullChunk,
            minChunkSize,
            maxChunkSize,
          );
          offset = typeof body?.receivedBytes === "number" ? body.receivedBytes : end;
          const pct =
            offset >= job.totalSize ? 100 : Math.min(99, Math.round((offset / job.totalSize) * 100));
          job.offset = offset;
          job.chunkSize = currentChunkSize;
          job.uploadedBytes = offset;
          job.stage = "uploading";
          job.stagePct = pct;
          job.label = `Uploading in background (${pct}%)...`;
          await putJob(job);
          await broadcastEvent("UPLOAD_PROGRESS", job);
          chunkSent = true;
          continue;
        }

        if (putRes.status === 409 && typeof body?.receivedBytes === "number") {
          offset = body.receivedBytes;
          job.offset = offset;
          job.uploadedBytes = offset;
          await putJob(job);
          chunkSent = true;
          continue;
        }

        const msg = typeof body?.error === "string" ? body.error : `Upload failed (${putRes.status})`;
        if (!isRetryableStatus(putRes.status)) {
          fatalErr = new Error(msg);
        } else {
          lastErr = new Error(msg);
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted) throw makeAbortError();
        lastErr = err instanceof Error ? err : new Error("Network interrupted during chunk upload");
      }

      if (fatalErr) throw fatalErr;

      currentChunkSize = computeNextChunkSize(
        currentChunkSize,
        false,
        0,
        false,
        minChunkSize,
        maxChunkSize,
      );

      // Reconcile server offset in case the response was lost while switching apps
      try {
        const statusRes = await fetchWithTimeout(
          sessionUrl,
          { method: "GET", credentials: "include" },
          signal,
          15000,
        );
        if (statusRes.ok) {
          const statusBody = await statusRes.json().catch(() => null);
          if (typeof statusBody?.receivedBytes === "number" && statusBody.receivedBytes > offset) {
            offset = statusBody.receivedBytes;
            const pct =
              offset >= job.totalSize
                ? 100
                : Math.min(99, Math.round((offset / job.totalSize) * 100));
            job.offset = offset;
            job.uploadedBytes = offset;
            job.stage = "uploading";
            job.stagePct = pct;
            job.label = `Uploading in background (${pct}%)...`;
            await putJob(job);
            await broadcastEvent("UPLOAD_PROGRESS", job);
            chunkSent = true;
            continue;
          }
        }
      } catch (err) {
        if (isAbortError(err) || signal.aborted) throw makeAbortError();
      }

      if (attempt >= MAX_CHUNK_RETRIES) {
        // Instead of permanently losing progress when a phone pauses network in background,
        // keep the blob + offset saved in IndexedDB and schedule Background Sync resume!
        const pct = Math.min(99, Math.round((offset / job.totalSize) * 100));
        job.stage = "paused_background";
        job.stagePct = pct;
        job.label = `Paused at ${pct}% — will resume automatically`;
        job.error = null;
        await putJob(job);
        await broadcastEvent("UPLOAD_PAUSED", job);
        await registerBackgroundSync();
        return;
      }

      attempt++;
      const retryPct = Math.min(99, Math.round((offset / job.totalSize) * 100));
      job.stage = "uploading";
      job.stagePct = retryPct;
      job.label = `Reconnecting — resuming from ${retryPct}% (${attempt}/${MAX_CHUNK_RETRIES})...`;
      await putJob(job);
      await broadcastEvent("UPLOAD_PROGRESS", job);

      await sleep(computeBackoffMs(attempt), signal);
    }
  }

  await finalizeProxyJob(job, signal);
}

async function runDirectS3UploadInSw(job, signal) {
  const blob = job.fileBlob;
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
      await putJob(job);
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
      // OS Background Fetch owns this transfer until backgroundfetchsuccess/fail fires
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
      delete latest.fileBlob;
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
  delete job.fileBlob;
  await deleteJob(jobId);
  await broadcastEvent("UPLOAD_CANCELLED", job);
}

// ============================================================================
// Client Messages, Background Sync, and OS Background Fetch Events
// ============================================================================

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "SW_START_UPLOAD" && typeof data.jobId === "string") {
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
          // Verify all chunk responses were accepted before finalizing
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
        delete job.fileBlob;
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

      // If we still have the blob in IndexedDB, mark paused_background so SW can resume cleanly!
      if (job.fileBlob && job.strategy === "background_fetch_proxy") {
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

      delete job.fileBlob;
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
