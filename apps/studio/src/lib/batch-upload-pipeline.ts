import {
  isUploadAbortError,
  type UploadController,
  type UploadMediaOptions,
  type UploadProgressEvent,
  type UploadTransportKind,
  uploadMediaWithOptimization,
} from "#/lib/chunked-uploader";
import {
  computeMinEncodeSpeedRatio,
  getEstimatedUplinkBps,
  isWebCodecsSupported,
  optimizeVideoInBrowser,
  probeVideoMetadataFast,
  recordDeviceEncodeSpeed,
  shouldOptimizeVideoInBrowser,
  VideoDurationExceededError,
} from "#/lib/client-video-optimizer";
import { type StagedUploadFile, stageFilesForBatchUpload } from "#/lib/file-staging";
import {
  clearForegroundBatch,
  publishForegroundBatch,
} from "#/lib/studio-upload-store";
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
  /** Strictly monotonic 0..100 progress across the clip's entire lifecycle (never resets backwards). */
  monotonicPct?: number;
  /** True when this clip ran or is running hardware GPU compression before upload. */
  willOptimizeOnDevice?: boolean;
  /** True when the server runs inline acoustic sync during finalization (raw clips with track). */
  hasAudioSync?: boolean;
  /** Contextual phase note (e.g. watchdog skip notice, chunk retry, or OS background handoff). */
  phaseDetail?: string | null;
  /** Active network transport used for this clip. */
  transport?: UploadTransportKind;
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
  /**
   * Max files actively transferring bytes concurrently.
   * Defaults to 1 (100% uplink saturation via 6 parallel chunks per clip, pipelined with
   * GPU compression of the next clip and server finalize/sync of the previous clip), or 2
   * on verified high-speed uplinks (>= 60 Mbps).
   */
  uploadConcurrency?: number;
  /** Max concurrent on-device GPU encodes (defaults strictly to 1 to prevent GPU/worker thrashing). */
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

/**
 * Computes a single continuous 0..100 progress percentage across all stages of a clip's
 * lifecycle. Combined with a per-item high-water mark, progress bars NEVER snap backwards
 * (e.g. 100% -> 1%) when transitioning from GPU compression to network upload or finalize.
 */
export function computeMonotonicItemPct(item: BatchUploadItemState): number {
  const stagePct = Math.max(0, Math.min(100, item.stagePct));
  const usedClientOpt =
    Boolean(item.willOptimizeOnDevice) ||
    item.stage === "optimizing_device" ||
    item.uploadSizeBytes < item.originalSizeBytes;

  switch (item.stage) {
    case "ready":
      return 100;
    case "error":
    case "cancelled":
      return item.monotonicPct ?? 0;
    case "queued":
      return 0;
    case "probing":
      return 2;
    case "optimizing_device":
      return 2 + Math.round(stagePct * 0.33); // 2% -> 35%
    case "streaming_live":
      return 2 + Math.round(stagePct * 0.88);
    case "uploading":
      return usedClientOpt
        ? 35 + Math.round(stagePct * 0.57) // 35% -> 92%
        : 2 + Math.round(stagePct * 0.9); // 2% -> 92%
    case "finalizing":
      return 95;
    case "optimizing_server":
      return 92 + Math.round(stagePct * 0.07); // 92% -> 99%
  }
}

function updateMonotonicPct(item: BatchUploadItemState): void {
  if (item.stage === "ready") {
    item.monotonicPct = 100;
    return;
  }
  if (item.stage === "error" || item.stage === "cancelled") {
    return;
  }
  const computed = computeMonotonicItemPct(item);
  item.monotonicPct = Math.max(item.monotonicPct ?? 0, computed);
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
 * True 3-stage resource-dedicated multi-file upload pipeline:
 * - Stage 1 (Optional GPU Compress): strictly serialized (`optimizeConcurrency = 1`) on a
 *   dedicated Encode Worker with a 3s real-time speed watchdog so Clip #2 compresses on GPU
 *   while Clip #1 uploads over the network (zero GPU contention, zero software-encode stalls).
 * - Stage 2 (Full-Line-Rate Parallel XHR): saturates 100% of the uplink with 6 adaptive
 *   zero-copy chunks and RELEASES the network slot the millisecond the last byte lands
 *   (`onBytesUploaded`), so the next clip starts uploading immediately!
 * - Stage 3 (Server Finalize + 45s-capped Inline Audio Sync): runs concurrently across clips
 *   with zero uplink lock.
 *
 * Emits strictly monotonic per-clip & batch progress snapshots and publishes active foreground
 * progress to the Studio-wide upload store so navigating tabs never hides or stops an upload.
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

  const batchId = `fgbatch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const batchAbort = new AbortController();
  const estUplinkBps = getEstimatedUplinkBps();
  const defaultUploadConcurrency =
    estUplinkBps !== null && estUplinkBps >= 60_000_000 ? 2 : 1;
  const uploadConcurrency = Math.max(
    1,
    Math.min(4, options.uploadConcurrency ?? defaultUploadConcurrency),
  );
  // Strictly serialize GPU compression to 1 clip at a time so consumer GPUs/phones never thrash
  const optimizeConcurrency = Math.max(1, Math.min(2, options.optimizeConcurrency ?? 1));
  const chunkBudgetPerFile =
    uploadConcurrency === 1 ? 6 : uploadConcurrency === 2 ? 3 : 2;

  const acquireOptimizeSlot = createReleasableSemaphore(optimizeConcurrency);
  const acquireUploadSlot = createReleasableSemaphore(uploadConcurrency);

  const itemAbortMap = new Map<string, AbortController>();
  const itemSkipMap = new Map<string, () => void>();
  const outcomes = new Array<BatchUploadItemOutcome<TResult> | undefined>(totalCount);
  const hasAudioSync = options.purpose === "raw" && Boolean(options.syncTrackId);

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
    monotonicPct: 0,
    willOptimizeOnDevice: false,
    hasAudioSync,
    phaseDetail: null,
    speedBps: 0,
    canSkip: false,
    normalizingInBackground: false,
    syncSummary: null,
    error: null,
  }));

  let smoothedAggregateSpeed = 0;
  let lastHeadline =
    totalCount > 1
      ? `Preparing ${totalCount} clips...`
      : `${items[0]!.fileName} — Checking video...`;
  let lastSubtext = "";
  let cancelled = false;
  let batchOverallHighWater = 0;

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
      const pct =
        it.stage === "ready" || it.stage === "error" || it.stage === "cancelled"
          ? 100
          : (it.monotonicPct ?? computeMonotonicItemPct(it));
      weightedSum += pct;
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

    const rawOverallPct = Math.max(0, Math.min(100, Math.round(weightedSum / totalCount)));
    const overallPct =
      activeCount === 0
        ? 100
        : Math.max(batchOverallHighWater, rawOverallPct);
    batchOverallHighWater = overallPct;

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

  let controllerRef: BatchUploadController | null = null;

  const emitAll = (headline?: string, subtext?: string) => {
    if (headline) lastHeadline = headline;
    if (subtext !== undefined) lastSubtext = subtext;
    const snap = buildSnapshot();
    publishForegroundBatch({
      id: batchId,
      purpose: options.purpose,
      snapshot: snap,
      controller: controllerRef,
      updatedAt: Date.now(),
    });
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
          ? `Processing ${snap.activeCount} clips (${snap.completedCount}/${snap.totalCount} done)...`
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
      updateMonotonicPct(item);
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

      // Single-file uploads delegate straight to uploadMediaWithOptimization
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
            if (ev.stage === "optimizing_device") {
              item.willOptimizeOnDevice = true;
            }
            item.stage =
              ev.stage === "probing"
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
            if (ev.phaseDetail !== undefined) item.phaseDetail = ev.phaseDetail;
            if (ev.transport) item.transport = ev.transport;
            updateMonotonicPct(item);
            const label = options.formatLabel
              ? options.formatLabel(0, 1, item.fileName, ev)
              : `${item.fileName} — ${ev.label}`;
            emitAll(label);
          },
        });
        const hints = extractResultHints(res);
        item.stage = "ready";
        item.stagePct = 100;
        item.monotonicPct = 100;
        item.uploadedBytes = item.uploadSizeBytes;
        item.speedBps = 0;
        item.canSkip = false;
        item.phaseDetail = null;
        item.normalizingInBackground = hints.normalizingInBackground;
        item.syncSummary = hints.syncSummary;
        outcomes[index] = { index, originalName: item.fileName, ok: true, result: res };
        options.onItemComplete?.(index, item.fileName, res);
        emitAll(`${item.fileName} ready`);
        return;
      }

      // Multi-file Stage 1: Fast Probe + calibrated GPU speed gate -> serialized 1-at-a-time GPU compression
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

        const currentUplinkBps = getEstimatedUplinkBps();
        const shouldOpt =
          isWebCodecsSupported() &&
          shouldOptimizeVideoInBrowser(probe, file.size, videoPurpose, currentUplinkBps);

        if (shouldOpt) {
          const releaseOpt = await acquireOptimizeSlot();
          // Re-check after waiting for GPU slot: if Clip #1's watchdog just proved this GPU is slow,
          // skip Clip #2 in 0ms without wasting another 3 seconds!
          const stillWorthOptimizing = shouldOptimizeVideoInBrowser(
            probe,
            file.size,
            videoPurpose,
            getEstimatedUplinkBps(),
          );
          if (!stillWorthOptimizing) {
            releaseOpt();
            item.phaseDetail = "Fast upload (server will optimize in background)";
          } else {
            const optAbort = new AbortController();
            const onCancel = () => optAbort.abort();
            itemAbort.signal.addEventListener("abort", onCancel, { once: true });
            itemSkipMap.set(item.id, () => optAbort.abort());
            item.willOptimizeOnDevice = true;
            item.stage = "optimizing_device";
            item.stagePct = 0;
            item.canSkip = true;
            updateMonotonicPct(item);
            emitAll();
            const encodeStart = Date.now();
            const minSpeedRatio = computeMinEncodeSpeedRatio(
              file.size,
              durationSec,
              videoPurpose,
              getEstimatedUplinkBps(),
            );

            try {
              const outcome = await optimizeVideoInBrowser(file, videoPurpose, {
                signal: optAbort.signal,
                minSpeedRatio,
                onProgress: (pct) => {
                  item.stage = "optimizing_device";
                  item.stagePct = pct;
                  updateMonotonicPct(item);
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
              } else if (outcome.reason === "too_slow") {
                item.phaseDetail = "Fast upload (skipped slow compression — server will optimize)";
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

      // Multi-file Stage 2 (Full-Line-Rate Network Uplink) -> releases slot IMMEDIATELY on `onBytesUploaded`
      // so Stage 3 (Server Finalize + Inline Sync) NEVER blocks the next take from uploading!
      item.stage = "queued";
      item.phaseDetail = item.phaseDetail || "Waiting for upload slot...";
      emitAll();
      releaseUploadSlot = await acquireUploadSlot();
      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
        return;
      }
      if (item.phaseDetail === "Waiting for upload slot...") {
        item.phaseDetail = null;
      }

      const result = await uploadMediaWithOptimization<TResult>({
        file: uploadFile,
        purpose: options.purpose,
        clientDurationSec: durationSec,
        skipClientOptimization: true,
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
          item.stage =
            ev.stage === "optimizing_device"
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
          if (ev.phaseDetail !== undefined && ev.phaseDetail !== null) {
            item.phaseDetail = ev.phaseDetail;
          } else if (ev.stage === "finalizing") {
            item.phaseDetail = null;
          }
          if (ev.transport) item.transport = ev.transport;
          updateMonotonicPct(item);
          const label = options.formatLabel
            ? options.formatLabel(index, totalCount, item.fileName, ev)
            : `${index + 1}/${totalCount} ${item.fileName} — ${ev.label}`;
          emitAll(label);
        },
      });

      const hints = extractResultHints(result);
      item.stage = "ready";
      item.stagePct = 100;
      item.monotonicPct = 100;
      item.uploadedBytes = item.uploadSizeBytes;
      item.speedBps = 0;
      item.canSkip = false;
      item.phaseDetail = null;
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
        item.phaseDetail = null;
        emitAll();
        return;
      }
      const message = err instanceof Error ? err.message : "Upload failed";
      item.stage = "error";
      item.speedBps = 0;
      item.canSkip = false;
      item.phaseDetail = null;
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
      target.monotonicPct = 0;
      target.uploadedBytes = 0;
      target.willOptimizeOnDevice = false;
      target.phaseDetail = null;
      target.error = null;
      batchOverallHighWater = 0;
      emitAll();
      await runSingleItem(target.index);
    },
  };
  controllerRef = controller;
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
    clearForegroundBatch(batchId);
    await Promise.all(stagedFiles.map((s) => s.cleanup()));
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
