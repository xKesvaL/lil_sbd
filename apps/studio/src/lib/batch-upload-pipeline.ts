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
  recordDeviceEncodeSpeed,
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

export type BatchItemStage =
  | "queued"
  | "probing"
  | "optimizing_device"
  | "streaming_live"
  | "uploading"
  | "finalizing"
  | "optimizing_server"
  | "ready"
  | "error"
  | "cancelled";

export interface BatchUploadItemState {
  id: string;
  index: number;
  file: File;
  fileName: string;
  originalSizeBytes: number;
  uploadSizeBytes: number;
  uploadedBytes: number;
  stage: BatchItemStage;
  /** 0..100 within the active stage (100 when ready). */
  stagePct: number;
  /** Live per-file speed in bytes/sec during network transfer. */
  speedBps: number;
  canSkip: boolean;
  normalizingInBackground: boolean;
  syncSummary: string | null;
  error: string | null;
}

export interface BatchUploadSnapshot {
  items: BatchUploadItemState[];
  overallPct: number;
  aggregateSpeedBps: number;
  etaSec: number | null;
  totalOriginalBytes: number;
  totalUploadBytes: number;
  totalUploadedBytes: number;
  completedCount: number;
  failedCount: number;
  activeCount: number;
  totalCount: number;
  allDone: boolean;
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

export interface BatchUploadController extends UploadController {
  skipItem: (itemId: string) => void;
  cancelItem: (itemId: string) => void;
  retryItem: (itemId: string) => Promise<void>;
}

export interface RunPipelinedBatchOptions<TResult> {
  files: Array<File | BatchUploadItemInput>;
  purpose: UploadPurpose;
  /** Optional catalog track ID for zero-RTT inline acoustic sync on raw clips. */
  syncTrackId?: string | null;
  vault?: UploadMediaOptions["vault"];
  signal?: AbortSignal;
  /** Max files actively transferring bytes concurrently (defaults to 2 mobile / 3 desktop). */
  uploadConcurrency?: number;
  /** Max concurrent on-device WebCodecs encodes (defaults to 1 mobile / 2 desktop). */
  optimizeConcurrency?: number;
  formatLabel?: (index: number, total: number, fileName: string, ev: UploadProgressEvent) => string;
  /** Legacy summary progress callback. */
  onProgress?: (progress: BatchUploadProgress) => void;
  /** Rich per-file snapshot for the multi-row UploadPipelinePanel UI. */
  onSnapshot?: (snapshot: BatchUploadSnapshot) => void;
  onController?: (controller: BatchUploadController) => void;
  onItemComplete?: (index: number, originalName: string, result: TResult) => void;
  onItemError?: (index: number, originalName: string, error: string) => void;
}

function createReleasableSemaphore(max: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function acquire(): Promise<() => void> {
    if (active >= max) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      const next = waiters.shift();
      if (next) next();
    };
  };
}

function normalizeInput(item: File | BatchUploadItemInput): BatchUploadItemInput {
  return item instanceof File ? { file: item } : item;
}

function itemWeightPct(item: BatchUploadItemState): number {
  switch (item.stage) {
    case "ready":
    case "error":
    case "cancelled":
      return 100;
    case "queued":
      return 0;
    case "probing":
      return 4;
    case "optimizing_device":
      return 5 + Math.round(item.stagePct * 0.4);
    case "streaming_live":
      return 5 + Math.round(item.stagePct * 0.85);
    case "uploading":
      return item.uploadSizeBytes < item.originalSizeBytes
        ? 45 + Math.round(item.stagePct * 0.5)
        : 5 + Math.round(item.stagePct * 0.88);
    case "finalizing":
      return 96;
    case "optimizing_server":
      return 85 + Math.round(item.stagePct * 0.14);
  }
}

function extractResultHints(result: unknown): {
  normalizingInBackground: boolean;
  syncSummary: string | null;
} {
  if (!result || typeof result !== "object") {
    return { normalizingInBackground: false, syncSummary: null };
  }
  const rec = result as Record<string, unknown>;
  const normalizingInBackground = rec.normalizingInBackground === true;
  let syncSummary: string | null = null;
  if (rec.sync && typeof rec.sync === "object") {
    const sync = rec.sync as {
      confidence?: number;
      method?: string;
      needsManualSync?: boolean;
    };
    if (typeof sync.confidence === "number") {
      if (sync.needsManualSync) {
        syncSummary = "Low audio — sync ready";
      } else {
        syncSummary = `Synced ${Math.round(sync.confidence * 100)}%`;
      }
    }
  }
  return { normalizingInBackground, syncSummary };
}

/**
 * True 3-stage decoupled multi-file upload pipeline:
 * - Stage 1 (Optional GPU Optimize): runs ONLY when calibrated speed model predicts a real speedup
 *   (bounded semaphore: 1 mobile / 2 desktop).
 * - Stage 2 (Pure Network Uplink): acquires a network slot and RELEASES IT THE MILLISECOND the
 *   last byte is transferred (via `onBytesUploaded`), so the next take starts uploading immediately
 *   without ever waiting for server finalize, sync, or background FFmpeg!
 * - Stage 3 (Server Finalize + Inline Sync): runs concurrently across all clips with zero uplink lock.
 *
 * Emits rich per-file `BatchUploadSnapshot` updates for zero-flicker multi-row UI rendering,
 * including per-clip Skip, Cancel, and Retry controls.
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
  const isMobile = isMobileUploadDevice();
  const uploadConcurrency = Math.max(
    1,
    Math.min(4, options.uploadConcurrency ?? (isMobile ? 2 : 3)),
  );
  const optimizeConcurrency = Math.max(
    1,
    Math.min(2, options.optimizeConcurrency ?? (isMobile ? 1 : 2)),
  );
  const chunkBudgetPerFile =
    totalCount === 1 ? undefined : uploadConcurrency >= 3 ? 2 : 3;

  const acquireOptimizeSlot = createReleasableSemaphore(optimizeConcurrency);
  const acquireUploadSlot = createReleasableSemaphore(uploadConcurrency);

  const itemAbortMap = new Map<string, AbortController>();
  const itemSkipMap = new Map<string, () => void>();
  const outcomes = new Array<BatchUploadItemOutcome<TResult> | undefined>(totalCount);

  const items: BatchUploadItemState[] = normalized.map((entry, idx) => ({
    id: `upitem-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    index: idx,
    file: entry.file,
    fileName: entry.file.name,
    originalSizeBytes: entry.file.size,
    uploadSizeBytes: entry.file.size,
    uploadedBytes: 0,
    stage: "queued",
    stagePct: 0,
    speedBps: 0,
    canSkip: false,
    normalizingInBackground: false,
    syncSummary: null,
    error: null,
  }));

  let smoothedAggregateSpeed = 0;
  let lastHeadline =
    totalCount > 1
      ? `Uploading ${totalCount} clips in parallel...`
      : `${items[0]!.fileName} — Checking video...`;
  let lastSubtext = "";
  let cancelled = false;

  const buildSnapshot = (): BatchUploadSnapshot => {
    let totalOriginalBytes = 0;
    let totalUploadBytes = 0;
    let totalUploadedBytes = 0;
    let completedCount = 0;
    let failedCount = 0;
    let activeCount = 0;
    let rawSpeedSum = 0;
    let weightedSum = 0;

    for (const it of items) {
      totalOriginalBytes += it.originalSizeBytes;
      totalUploadBytes += it.uploadSizeBytes;
      totalUploadedBytes += it.stage === "ready" ? it.uploadSizeBytes : it.uploadedBytes;
      weightedSum += itemWeightPct(it);
      if (it.stage === "ready") {
        completedCount++;
      } else if (it.stage === "error") {
        failedCount++;
      } else if (it.stage !== "cancelled") {
        activeCount++;
        if (it.speedBps > 0) rawSpeedSum += it.speedBps;
      }
    }

    if (rawSpeedSum > 0) {
      smoothedAggregateSpeed =
        smoothedAggregateSpeed > 0
          ? smoothedAggregateSpeed * 0.7 + rawSpeedSum * 0.3
          : rawSpeedSum;
    } else if (activeCount === 0) {
      smoothedAggregateSpeed = 0;
    }

    const remainingBytes = Math.max(0, totalUploadBytes - totalUploadedBytes);
    const etaSec =
      activeCount > 0 && smoothedAggregateSpeed > 64 * 1024 && remainingBytes > 0
        ? Math.max(1, Math.ceil(remainingBytes / smoothedAggregateSpeed))
        : null;

    const overallPct = Math.max(0, Math.min(100, Math.round(weightedSum / totalCount)));
    return {
      items: items.map((it) => ({ ...it })),
      overallPct,
      aggregateSpeedBps: smoothedAggregateSpeed,
      etaSec,
      totalOriginalBytes,
      totalUploadBytes,
      totalUploadedBytes,
      completedCount,
      failedCount,
      activeCount,
      totalCount,
      allDone: activeCount === 0,
    };
  };

  const emitAll = (headline?: string, subtext?: string) => {
    if (headline) lastHeadline = headline;
    if (subtext !== undefined) lastSubtext = subtext;
    const snap = buildSnapshot();
    options.onSnapshot?.(snap);
    options.onProgress?.({
      overallPct: snap.overallPct,
      completedCount: snap.completedCount,
      totalCount: snap.totalCount,
      activeCount: snap.activeCount,
      canSkipDeviceOptimization: snap.items.some((i) => i.canSkip),
      label: lastHeadline,
      subtext:
        lastSubtext ||
        (snap.activeCount > 1
          ? `Processing ${snap.activeCount} clips simultaneously (${snap.completedCount}/${snap.totalCount} done)...`
          : `${snap.completedCount}/${snap.totalCount} clips complete`),
    });
  };

  let stagedFiles: StagedUploadFile[] = [];

  const runSingleItem = async (index: number) => {
    const item = items[index]!;
    const staged = stagedFiles[index];
    const metaInput = normalized[index]!;
    const itemAbort = new AbortController();
    itemAbortMap.set(item.id, itemAbort);

    const onBatchAbort = () => itemAbort.abort();
    batchAbort.signal.addEventListener("abort", onBatchAbort, { once: true });

    const maxBytes = getMaxUploadBytes(options.purpose);
    let releaseUploadSlot: (() => void) | null = null;

    try {
      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
        return;
      }

      item.stage = "probing";
      item.stagePct = 0;
      item.error = null;
      emitAll();

      const file = staged ? await staged.resolveFile() : metaInput.file;
      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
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

      // Single-file uploads delegate straight to uploadMediaWithOptimization (keeps streaming + 1-shot intact)
      if (totalCount === 1) {
        const res = await uploadMediaWithOptimization<TResult>({
          file,
          purpose: options.purpose,
          clientDurationSec: durationSec,
          syncTrackId: options.syncTrackId,
          vault: options.vault,
          signal: itemAbort.signal,
          onController: (ctrl) => {
            itemSkipMap.set(item.id, () => ctrl.skipDeviceOptimization());
          },
          onProgress: (ev) => {
            item.stage = ev.streamingLive
              ? "streaming_live"
              : ev.stage === "probing"
                ? "probing"
                : ev.stage === "optimizing_device"
                  ? "optimizing_device"
                  : ev.stage === "finalizing"
                    ? "finalizing"
                    : ev.stage === "optimizing_server"
                      ? "optimizing_server"
                      : "uploading";
            item.stagePct = ev.stagePct;
            item.uploadSizeBytes = ev.uploadSizeBytes;
            item.uploadedBytes = ev.uploadedBytes;
            item.speedBps = ev.speedBps ?? 0;
            item.canSkip = ev.canSkipDeviceOptimization;
            const label = options.formatLabel
              ? options.formatLabel(0, 1, item.fileName, ev)
              : `${item.fileName} — ${ev.label}`;
            emitAll(label);
          },
        });
        const hints = extractResultHints(res);
        item.stage = "ready";
        item.stagePct = 100;
        item.uploadedBytes = item.uploadSizeBytes;
        item.speedBps = 0;
        item.canSkip = false;
        item.normalizingInBackground = hints.normalizingInBackground;
        item.syncSummary = hints.syncSummary;
        outcomes[index] = { index, originalName: item.fileName, ok: true, result: res };
        options.onItemComplete?.(index, item.fileName, res);
        emitAll(`${item.fileName} ready`);
        return;
      }

      // Multi-file Stage 1: Probe + calibrated speed gate -> optional GPU optimize
      if (isVideoPurpose(options.purpose)) {
        const videoPurpose = options.purpose;
        const probe = await probeVideoMetadataFast(file);
        if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
          item.stage = "cancelled";
          emitAll();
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
          if (shouldStreamOptimizeInBrowser(probe, file.size, videoPurpose)) {
            useDirectStreaming = true;
          } else {
            const releaseOpt = await acquireOptimizeSlot();
            const optAbort = new AbortController();
            const onCancel = () => optAbort.abort();
            itemAbort.signal.addEventListener("abort", onCancel, { once: true });
            itemSkipMap.set(item.id, () => optAbort.abort());
            item.stage = "optimizing_device";
            item.stagePct = 0;
            item.canSkip = true;
            emitAll();
            const encodeStart = Date.now();

            try {
              const outcome = await optimizeVideoInBrowser(file, videoPurpose, {
                signal: optAbort.signal,
                onProgress: (pct) => {
                  item.stage = "optimizing_device";
                  item.stagePct = pct;
                  emitAll();
                },
              });
              if (outcome.durationSec && !durationSec) durationSec = outcome.durationSec;
              if (outcome.optimized) {
                recordDeviceEncodeSpeed(
                  outcome.durationSec ?? durationSec,
                  Date.now() - encodeStart,
                );
                uploadFile = outcome.file;
                optimizedOnDevice = true;
                item.uploadSizeBytes = outcome.file.size;
              }
            } finally {
              item.canSkip = false;
              itemSkipMap.delete(item.id);
              itemAbort.signal.removeEventListener("abort", onCancel);
              releaseOpt();
            }
          }
        }
      }

      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
        return;
      }

      // Multi-file Stage 2 (Pure Network Uplink) -> releases slot IMMEDIATELY on `onBytesUploaded`
      // so Stage 3 (Server Finalize + Inline Sync) NEVER blocks the next take from uploading!
      item.stage = "queued";
      emitAll();
      releaseUploadSlot = await acquireUploadSlot();
      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
        return;
      }

      const result = await uploadMediaWithOptimization<TResult>({
        file: uploadFile,
        purpose: options.purpose,
        clientDurationSec: durationSec,
        skipClientOptimization: !useDirectStreaming,
        alreadyOptimizedOnDevice: optimizedOnDevice,
        originalSizeBytesOverride: file.size,
        maxChunkConcurrency: chunkBudgetPerFile,
        syncTrackId: options.syncTrackId,
        vault: options.vault,
        signal: itemAbort.signal,
        onBytesUploaded: () => {
          // Free the network slot the exact millisecond bytes finish transferring!
          releaseUploadSlot?.();
          releaseUploadSlot = null;
        },
        onController: (ctrl) => {
          itemSkipMap.set(item.id, () => ctrl.skipDeviceOptimization());
        },
        onProgress: (ev) => {
          item.stage = ev.streamingLive
            ? "streaming_live"
            : ev.stage === "optimizing_device"
              ? "optimizing_device"
              : ev.stage === "finalizing"
                ? "finalizing"
                : ev.stage === "optimizing_server"
                  ? "optimizing_server"
                  : "uploading";
          item.stagePct = ev.stagePct;
          item.uploadSizeBytes = ev.uploadSizeBytes;
          item.uploadedBytes = ev.uploadedBytes;
          item.speedBps = ev.speedBps ?? 0;
          item.canSkip = ev.canSkipDeviceOptimization;
          const label = options.formatLabel
            ? options.formatLabel(index, totalCount, item.fileName, ev)
            : `${index + 1}/${totalCount} ${item.fileName} — ${ev.label}`;
          emitAll(label);
        },
      });

      const hints = extractResultHints(result);
      item.stage = "ready";
      item.stagePct = 100;
      item.uploadedBytes = item.uploadSizeBytes;
      item.speedBps = 0;
      item.canSkip = false;
      item.normalizingInBackground = hints.normalizingInBackground;
      item.syncSummary = hints.syncSummary;
      outcomes[index] = { index, originalName: item.fileName, ok: true, result };
      options.onItemComplete?.(index, item.fileName, result);
      emitAll();
    } catch (err) {
      if (isUploadAbortError(err) || batchAbort.signal.aborted || itemAbort.signal.aborted) {
        if (batchAbort.signal.aborted) cancelled = true;
        item.stage = "cancelled";
        item.speedBps = 0;
        item.canSkip = false;
        emitAll();
        return;
      }
      const message = err instanceof Error ? err.message : "Upload failed";
      item.stage = "error";
      item.speedBps = 0;
      item.canSkip = false;
      item.error = message;
      outcomes[index] = { index, originalName: item.fileName, ok: false, error: message };
      options.onItemError?.(index, item.fileName, message);
      emitAll();
    } finally {
      releaseUploadSlot?.();
      releaseUploadSlot = null;
      itemSkipMap.delete(item.id);
      itemAbortMap.delete(item.id);
      batchAbort.signal.removeEventListener("abort", onBatchAbort);
    }
  };

  const controller: BatchUploadController = {
    skipDeviceOptimization: () => {
      for (const fn of itemSkipMap.values()) fn();
    },
    cancel: () => {
      cancelled = true;
      batchAbort.abort();
      for (const ac of itemAbortMap.values()) ac.abort();
    },
    skipItem: (itemId: string) => {
      itemSkipMap.get(itemId)?.();
    },
    cancelItem: (itemId: string) => {
      itemAbortMap.get(itemId)?.abort();
    },
    retryItem: async (itemId: string) => {
      const target = items.find((i) => i.id === itemId);
      if (!target || (target.stage !== "error" && target.stage !== "cancelled")) return;
      target.stage = "queued";
      target.stagePct = 0;
      target.uploadedBytes = 0;
      target.error = null;
      emitAll();
      await runSingleItem(target.index);
    },
  };
  options.onController?.(controller);

  const onExternalAbort = () => controller.cancel();
  if (options.signal) {
    if (options.signal.aborted) {
      return { outcomes: [], cancelled: true };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    emitAll();
    stagedFiles =
      totalCount > 1 ? await stageFilesForBatchUpload(normalized.map((n) => n.file)) : [];
    await Promise.all(normalized.map((_, idx) => runSingleItem(idx)));

    return {
      outcomes: outcomes.filter((o): o is BatchUploadItemOutcome<TResult> => Boolean(o)),
      cancelled,
    };
  } finally {
    await Promise.all(stagedFiles.map((s) => s.cleanup()));
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
