import { isMobileUploadDevice } from "#/lib/background-upload";
import {
  isUploadAbortError,
  type UploadController,
  type UploadMediaOptions,
  type UploadProgressEvent,
  uploadMediaWithOptimization,
} from "#/lib/chunked-uploader";
import {
  getEstimatedUplinkBps,
  isWebCodecsSupported,
  optimizeVideoInBrowser,
  probeVideoMetadataFast,
  shouldOptimizeVideoInBrowser,
  shouldStreamOptimizeInBrowser,
  VideoDurationExceededError,
} from "#/lib/client-video-optimizer";
import { type StagedUploadFile, stageFilesForBatchUpload } from "#/lib/file-staging";
import {
  formatUploadBytes,
  getMaxUploadBytes,
  isDurationWithinLimit,
  isVideoPurpose,
  MAX_VIDEO_DURATION_SEC,
  type UploadPurpose,
} from "#/lib/upload-policy";

export interface BatchUploadItemInput {
  file: File;
  clientDurationSec?: number;
}

export interface BatchUploadProgress {
  /** Overall 0..100 completion across all files in the batch. */
  overallPct: number;
  completedCount: number;
  totalCount: number;
  activeCount: number;
  canSkipDeviceOptimization: boolean;
  label: string;
  subtext: string;
}

export interface BatchUploadItemOutcome<TResult> {
  index: number;
  originalName: string;
  ok: boolean;
  result?: TResult;
  error?: string;
}

export interface RunPipelinedBatchOptions<TResult> {
  files: Array<File | BatchUploadItemInput>;
  purpose: UploadPurpose;
  vault?: UploadMediaOptions["vault"];
  signal?: AbortSignal;
  /** Max files uploading concurrently (defaults to 2 on mobile, 3 on desktop). */
  uploadConcurrency?: number;
  /** Max concurrent on-device WebCodecs encodes (defaults to 1 on mobile, 2 on desktop). */
  optimizeConcurrency?: number;
  /** Optional prefix formatter for single/multi-file progress banners. */
  formatLabel?: (index: number, total: number, fileName: string, ev: UploadProgressEvent) => string;
  onProgress?: (progress: BatchUploadProgress) => void;
  onController?: (controller: UploadController) => void;
  /** Fires immediately as each individual file finishes (great for eager sync or progressive UI refresh). */
  onItemComplete?: (index: number, originalName: string, result: TResult) => void;
  onItemError?: (index: number, originalName: string, error: string) => void;
}

function createSemaphore(max: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiters.shift();
      if (next) next();
    }
  };
}

function normalizeInput(item: File | BatchUploadItemInput): BatchUploadItemInput {
  return item instanceof File ? { file: item } : item;
}

/**
 * Overlapped 2-stage multi-file upload pipeline:
 * - Stage A (Device Optimize): runs Web Worker hardware WebCodecs (1 mobile / 2 desktop)
 * - Stage B (Network Upload + Finalize): runs 2-3 concurrent file uploads sharing a coordinated
 *   chunk concurrency budget so File #2 optimizes while File #1 uploads & finalizes!
 *
 * For single-file uploads, delegates straight to `uploadMediaWithOptimization` (enabling
 * 1-shot atomic fast path & streaming fMP4 transcode-while-uploading).
 */
export async function runPipelinedBatchUpload<TResult = unknown>(
  options: RunPipelinedBatchOptions<TResult>,
): Promise<{
  outcomes: Array<BatchUploadItemOutcome<TResult>>;
  cancelled: boolean;
}> {
  const normalized = options.files.map(normalizeInput);
  const totalCount = normalized.length;
  if (totalCount === 0) {
    return { outcomes: [], cancelled: false };
  }

  const batchAbort = new AbortController();
  const activeControllers = new Set<UploadController>();
  const activeSkipControllers = new Set<AbortController>();

  const onExternalAbort = () => batchAbort.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return { outcomes: [], cancelled: true };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  options.onController?.({
    skipDeviceOptimization: () => {
      for (const ctrl of activeControllers) ctrl.skipDeviceOptimization();
      for (const sc of activeSkipControllers) sc.abort();
    },
    cancel: () => {
      batchAbort.abort();
      for (const ctrl of activeControllers) ctrl.cancel();
      for (const sc of activeSkipControllers) sc.abort();
    },
  });

  // Single-file fast path: zero batch overhead, full streaming & 1-shot support
  if (totalCount === 1) {
    const single = normalized[0]!;
    const maxBytes = getMaxUploadBytes(options.purpose);
    try {
      if (single.file.size > maxBytes) {
        throw new Error(
          `Exceeds ${formatUploadBytes(maxBytes)} limit (${formatUploadBytes(single.file.size)})`,
        );
      }
      const res = await uploadMediaWithOptimization<TResult>({
        file: single.file,
        purpose: options.purpose,
        clientDurationSec: single.clientDurationSec,
        vault: options.vault,
        signal: batchAbort.signal,
        onController: (ctrl) => {
          activeControllers.add(ctrl);
        },
        onProgress: (ev) => {
          const label = options.formatLabel
            ? options.formatLabel(0, 1, single.file.name, ev)
            : `${single.file.name} — ${ev.label}`;
          const subtext =
            ev.stage === "optimizing_device"
              ? "Optimizing video on your device for faster upload..."
              : ev.stage === "optimizing_server"
                ? "Optimizing on server..."
                : ev.stage === "uploading" && ev.uploadSizeBytes < ev.originalSizeBytes
                  ? `Optimized ${formatUploadBytes(ev.originalSizeBytes)} → ${formatUploadBytes(ev.uploadSizeBytes)} • Uploading in parallel...`
                  : "";
          options.onProgress?.({
            overallPct: ev.stagePct,
            completedCount: 0,
            totalCount: 1,
            activeCount: 1,
            canSkipDeviceOptimization: ev.canSkipDeviceOptimization,
            label,
            subtext,
          });
        },
      });
      options.onItemComplete?.(0, single.file.name, res);
      return {
        outcomes: [{ index: 0, originalName: single.file.name, ok: true, result: res }],
        cancelled: false,
      };
    } catch (err) {
      if (isUploadAbortError(err) || batchAbort.signal.aborted) {
        return { outcomes: [], cancelled: true };
      }
      const message = err instanceof Error ? err.message : "Upload failed";
      options.onItemError?.(0, single.file.name, message);
      return {
        outcomes: [{ index: 0, originalName: single.file.name, ok: false, error: message }],
        cancelled: false,
      };
    } finally {
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  // Multi-file overlapped pipeline
  const isMobile = isMobileUploadDevice();
  const uploadConcurrency = Math.max(
    1,
    Math.min(4, options.uploadConcurrency ?? (isMobile ? 2 : 3)),
  );
  const optimizeConcurrency = Math.max(
    1,
    Math.min(2, options.optimizeConcurrency ?? (isMobile ? 1 : 2)),
  );
  const chunkBudgetPerFile = uploadConcurrency >= 3 ? 2 : 3;

  const withOptimizeSlot = createSemaphore(optimizeConcurrency);
  const withUploadSlot = createSemaphore(uploadConcurrency);

  let stagedFiles: StagedUploadFile[] = [];
  const outcomes: Array<BatchUploadItemOutcome<TResult> | undefined> = new Array(totalCount);
  const itemProgressPct = new Array<number>(totalCount).fill(0);
  const itemActive = new Set<number>();
  const itemCanSkip = new Set<number>();
  let completedCount = 0;
  let lastHeadline = `Uploading ${totalCount} clips in parallel...`;
  let lastSubtext = "";
  let cancelled = false;

  const emitBatchProgress = (headline?: string, subtext?: string) => {
    if (headline) lastHeadline = headline;
    if (subtext !== undefined) lastSubtext = subtext;
    const sumPct = itemProgressPct.reduce((acc, v) => acc + v, 0);
    const overallPct = Math.max(0, Math.min(100, Math.round(sumPct / totalCount)));
    options.onProgress?.({
      overallPct,
      completedCount,
      totalCount,
      activeCount: itemActive.size,
      canSkipDeviceOptimization: itemCanSkip.size > 0,
      label: lastHeadline,
      subtext:
        lastSubtext ||
        (itemActive.size > 1
          ? `Processing ${itemActive.size} clips simultaneously (${completedCount}/${totalCount} done)...`
          : `${completedCount}/${totalCount} clips complete`),
    });
  };

  try {
    stagedFiles = await stageFilesForBatchUpload(normalized.map((n) => n.file));

    const maxBytes = getMaxUploadBytes(options.purpose);

    const runOne = async (index: number) => {
      const staged = stagedFiles[index]!;
      const metaInput = normalized[index]!;
      itemActive.add(index);

      try {
        if (batchAbort.signal.aborted) {
          cancelled = true;
          return;
        }

        const file = await staged.resolveFile();
        if (batchAbort.signal.aborted) {
          cancelled = true;
          return;
        }

        if (file.size > maxBytes) {
          throw new Error(
            `Exceeds ${formatUploadBytes(maxBytes)} limit (${formatUploadBytes(file.size)})`,
          );
        }

        let uploadFile = file;
        let optimizedOnDevice = false;
        let durationSec = metaInput.clientDurationSec;
        let useDirectStreaming = false;

        // Stage A: Probe & optional on-device hardware optimization (bounded semaphore)
        if (isVideoPurpose(options.purpose)) {
          const videoPurpose = options.purpose;
          const probe = await probeVideoMetadataFast(file);
          if (batchAbort.signal.aborted) {
            cancelled = true;
            return;
          }
          if (!durationSec && probe.durationSec) {
            durationSec = probe.durationSec;
          }
          if (!isDurationWithinLimit(durationSec)) {
            throw new VideoDurationExceededError(durationSec ?? MAX_VIDEO_DURATION_SEC + 1);
          }

          const shouldOpt =
            isWebCodecsSupported() &&
            shouldOptimizeVideoInBrowser(
              probe,
              file.size,
              videoPurpose,
              getEstimatedUplinkBps(),
            );

          if (shouldOpt) {
            // If file qualifies for streaming fMP4, let Stage B overlap encode+upload directly!
            if (shouldStreamOptimizeInBrowser(probe, file.size, videoPurpose)) {
              useDirectStreaming = true;
            } else {
              await withOptimizeSlot(async () => {
                if (batchAbort.signal.aborted) return;
                const skipCtrl = new AbortController();
                activeSkipControllers.add(skipCtrl);
                const optAbort = new AbortController();
                const onAbort = () => optAbort.abort();
                batchAbort.signal.addEventListener("abort", onAbort, { once: true });
                skipCtrl.signal.addEventListener("abort", onAbort, { once: true });
                itemCanSkip.add(index);

                try {
                  const outcome = await optimizeVideoInBrowser(file, videoPurpose, {
                    signal: optAbort.signal,
                    onProgress: (pct) => {
                      itemProgressPct[index] = Math.round(pct * 0.45);
                      emitBatchProgress(
                        `${index + 1}/${totalCount} ${staged.originalName} — Optimizing on device (${pct}%)...`,
                        `Optimizing on GPU while other clips upload (${completedCount}/${totalCount} done)...`,
                      );
                    },
                  });
                  if (outcome.durationSec && !durationSec) durationSec = outcome.durationSec;
                  if (outcome.optimized) {
                    uploadFile = outcome.file;
                    optimizedOnDevice = true;
                  }
                } finally {
                  itemCanSkip.delete(index);
                  activeSkipControllers.delete(skipCtrl);
                  batchAbort.signal.removeEventListener("abort", onAbort);
                  skipCtrl.signal.removeEventListener("abort", onAbort);
                }
              });
            }
          }
        }

        if (batchAbort.signal.aborted) {
          cancelled = true;
          return;
        }

        // Stage B: Concurrent network upload + finalize (overlapped with next file's Stage A!)
        const result = await withUploadSlot(async () => {
          if (batchAbort.signal.aborted) throw new DOMException("Upload cancelled", "AbortError");
          let fileController: UploadController | null = null;
          try {
            return await uploadMediaWithOptimization<TResult>({
              file: uploadFile,
              purpose: options.purpose,
              clientDurationSec: durationSec,
              skipClientOptimization: !useDirectStreaming,
              alreadyOptimizedOnDevice: optimizedOnDevice,
              originalSizeBytesOverride: file.size,
              maxChunkConcurrency: chunkBudgetPerFile,
              vault: options.vault,
              signal: batchAbort.signal,
              onController: (ctrl) => {
                fileController = ctrl;
                activeControllers.add(ctrl);
              },
              onProgress: (ev) => {
                if (ev.canSkipDeviceOptimization) {
                  itemCanSkip.add(index);
                } else {
                  itemCanSkip.delete(index);
                }
                const scaledPct = optimizedOnDevice
                  ? 45 + Math.round(ev.stagePct * 0.55)
                  : ev.stage === "optimizing_device"
                    ? Math.round(ev.stagePct * 0.65)
                    : ev.stage === "finalizing"
                      ? 96
                      : ev.stage === "optimizing_server"
                        ? 80 + Math.round(ev.stagePct * 0.2)
                        : Math.round(ev.stagePct * 0.95);
                itemProgressPct[index] = Math.max(itemProgressPct[index]!, scaledPct);
                const headline = options.formatLabel
                  ? options.formatLabel(index, totalCount, staged.originalName, ev)
                  : `${index + 1}/${totalCount} ${staged.originalName} — ${ev.label}`;
                const subtext =
                  ev.stage === "uploading" && ev.uploadSizeBytes < ev.originalSizeBytes
                    ? `Optimized ${formatUploadBytes(ev.originalSizeBytes)} → ${formatUploadBytes(ev.uploadSizeBytes)} • ${completedCount}/${totalCount} done`
                    : undefined;
                emitBatchProgress(headline, subtext);
              },
            });
          } finally {
            itemCanSkip.delete(index);
            if (fileController) activeControllers.delete(fileController);
          }
        });

        itemProgressPct[index] = 100;
        completedCount++;
        outcomes[index] = {
          index,
          originalName: staged.originalName,
          ok: true,
          result,
        };
        options.onItemComplete?.(index, staged.originalName, result);
        emitBatchProgress(
          `${completedCount}/${totalCount} clips uploaded`,
          completedCount < totalCount
            ? `Uploading remaining ${totalCount - completedCount} clip(s) in parallel...`
            : "All clips ready!",
        );
      } catch (err) {
        if (isUploadAbortError(err) || batchAbort.signal.aborted) {
          cancelled = true;
          return;
        }
        const message = err instanceof Error ? err.message : "Upload failed";
        itemProgressPct[index] = 100;
        completedCount++;
        outcomes[index] = {
          index,
          originalName: staged.originalName,
          ok: false,
          error: message,
        };
        options.onItemError?.(index, staged.originalName, message);
        emitBatchProgress();
      } finally {
        itemActive.delete(index);
        itemCanSkip.delete(index);
        await staged.cleanup();
      }
    };

    // Launch all items; semaphores naturally pipeline Stage A (optimize) and Stage B (upload)!
    await Promise.all(normalized.map((_, idx) => runOne(idx)));

    return {
      outcomes: outcomes.filter((o): o is BatchUploadItemOutcome<TResult> => Boolean(o)),
      cancelled,
    };
  } finally {
    await Promise.all(stagedFiles.map((s) => s.cleanup()));
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
