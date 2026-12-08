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
  MAX_VIDEO_DURATION_SEC,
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

const MAX_CHUNK_RETRIES = 3;
const POLL_INTERVAL_MS = 1200;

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
    xhr.setRequestHeader("x-chunk-offset", String(offset));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

    const onAbort = () => {
      xhr.abort();
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onChunkBytesLoaded(Math.min(chunk.size, ev.loaded));
      }
    };

    xhr.onload = () => {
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
      cleanup();
      reject(new Error("Network error while uploading chunk"));
    };

    xhr.onabort = () => {
      cleanup();
      reject(makeAbortError());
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
 * 3. Resumable 8 MB chunked streaming upload (never hits Bun/Cloudflare body caps)
 * 4. Instant 200 finalize for compact clips, or 202 live-polled FFmpeg fallback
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
      options.clientDurationSec && Number.isFinite(options.clientDurationSec) && options.clientDurationSec > 0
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

    // 1. Initialize server-side chunked session
    emit("uploading", 0, `Uploading (${formatUploadBytes(uploadFile.size)})...`, {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: 0,
    });

    const initRes = await fetch("/api/socials/uploads/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: cancelController.signal,
      body: JSON.stringify({
        purpose,
        fileName: uploadFile.name,
        totalSize: uploadFile.size,
        mimeType: uploadFile.type,
        clientDurationSec: clientDurationSec ?? null,
        optimizedOnDevice,
        ...(purpose === "vault" && options.vault ? { vault: options.vault } : {}),
      }),
    });

    const initJson = (await initRes.json().catch(() => ({}))) as {
      uploadId?: string;
      chunkSize?: number;
      error?: string;
    };
    if (!initRes.ok || !initJson.uploadId) {
      throw new Error(initJson.error || `Could not start upload (${initRes.status})`);
    }

    uploadId = initJson.uploadId;
    const chunkSize =
      typeof initJson.chunkSize === "number" && initJson.chunkSize > 0
        ? initJson.chunkSize
        : UPLOAD_CHUNK_BYTES;
    const sessionUrl = `/api/socials/uploads/${encodeURIComponent(uploadId)}`;

    // 2. Stream sequential chunks with automatic retries & offset reconciliation
    let offset = 0;
    while (offset < uploadFile.size) {
      if (cancelController.signal.aborted) throw makeAbortError();
      const end = Math.min(offset + chunkSize, uploadFile.size);
      const chunk = uploadFile.slice(offset, end);
      let attempt = 0;
      let chunkSent = false;

      while (!chunkSent) {
        if (cancelController.signal.aborted) throw makeAbortError();
        try {
          const res = await sendChunkXhr(
            sessionUrl,
            offset,
            chunk,
            cancelController.signal,
            (loaded) => {
              const totalLoaded = Math.min(uploadFile.size, offset + loaded);
              const pct = Math.round((totalLoaded / uploadFile.size) * 100);
              emit("uploading", pct, `Uploading (${pct}%)...`, {
                uploadSizeBytes: uploadFile.size,
                uploadedBytes: totalLoaded,
              });
            },
          );

          if (res.status >= 200 && res.status < 300) {
            const received =
              typeof res.body?.receivedBytes === "number" ? res.body.receivedBytes : end;
            offset = received;
            const pct = Math.round((offset / uploadFile.size) * 100);
            emit("uploading", pct, `Uploading (${pct}%)...`, {
              uploadSizeBytes: uploadFile.size,
              uploadedBytes: offset,
            });
            chunkSent = true;
            continue;
          }

          if (res.status === 409 && typeof res.body?.receivedBytes === "number") {
            offset = res.body.receivedBytes;
            chunkSent = true;
            continue;
          }

          const retryable = res.status >= 500 || res.status === 429 || res.status === 408;
          if (!retryable || attempt >= MAX_CHUNK_RETRIES) {
            const serverMsg =
              typeof res.body?.error === "string"
                ? res.body.error
                : `Upload failed (${res.status})`;
            throw new Error(serverMsg);
          }
        } catch (err) {
          if (isUploadAbortError(err)) throw err;
          if (attempt >= MAX_CHUNK_RETRIES) throw err;
        }

        attempt++;
        const backoffMs = 500 * 2 ** (attempt - 1);
        await sleep(backoffMs, cancelController.signal);
      }
    }

    // 3. Finalize (instant 200 for compact clips, or 202 async FFmpeg fallback)
    emit("finalizing", 100, "Finalizing upload...", {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: uploadFile.size,
    });

    const finRes = await fetch(sessionUrl, {
      method: "POST",
      signal: cancelController.signal,
    });
    const finJson = (await finRes.json().catch(() => ({}))) as {
      status?: string;
      result?: TResult;
      progressPct?: number;
      error?: string;
    };

    if (!finRes.ok) {
      throw new Error(finJson.error || `Could not finish upload (${finRes.status})`);
    }

    if (finJson.status === "ready") {
      uploadId = null; // Finalized; don't send DELETE on cleanup
      return finJson.result as TResult;
    }

    // 4. Server-side FFmpeg fallback: poll until ready or failed
    let lastPct = finJson.progressPct ?? 0;
    emit("optimizing_server", lastPct, `Optimizing on server (${lastPct}%)...`, {
      uploadSizeBytes: uploadFile.size,
      uploadedBytes: uploadFile.size,
    });

    while (true) {
      await sleep(POLL_INTERVAL_MS, cancelController.signal);
      const statusRes = await fetch(sessionUrl, {
        method: "GET",
        signal: cancelController.signal,
      });
      const statusJson = (await statusRes.json().catch(() => ({}))) as {
        status?: string;
        progressPct?: number | null;
        result?: TResult;
        error?: string;
      };
      if (!statusRes.ok) {
        throw new Error(statusJson.error || `Could not check optimization status (${statusRes.status})`);
      }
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
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
