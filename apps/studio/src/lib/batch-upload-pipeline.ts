import type {
  AdaptiveCompressionCodec,
  AdaptiveCompressionTier,
} from "#/lib/adaptive-compression";
import {
  isUploadAbortError,
  type UploadController,
  type UploadMediaOptions,
  type UploadProgressEvent,
  type UploadTransportKind,
  uploadMediaWithOptimization,
} from "#/lib/chunked-uploader";
import { getEstimatedUplinkBps } from "#/lib/client-video-optimizer";
import { type StagedUploadFile, stageFilesForBatchUpload } from "#/lib/file-staging";
import {
  clearForegroundBatch,
  publishForegroundBatch,
} from "#/lib/studio-upload-store";
import { formatUploadBytes, getMaxUploadBytes, type UploadPurpose } from "#/lib/upload-policy";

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
  /** Active adaptive compression tier during/after on-device optimization. */
  compressionTier?: AdaptiveCompressionTier;
  /** Active adaptive compression codec during/after on-device optimization. */
  compressionCodec?: AdaptiveCompressionCodec;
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
      return 2 + Math.round(stagePct * 0.9);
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
 *   dedicated Encode Worker with a break-even watchdog, so Clip #2 compresses on GPU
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
  // Pace encoding to at most 1 clip ahead of the active upload(s) so speed stays fresh
  // and mobile browsers never accumulate multiple finished encoded buffers in RAM.
  const acquireAheadSlot = createReleasableSemaphore(uploadConcurrency + 1);

  const itemAbortMap = new Map<string, AbortController>();
  const itemSkipMap = new Map<string, () => void>();
  const outcomes = new Array<BatchUploadItemOutcome<TResult> | undefined>(totalCount);
  const hasAudioSync = options.purpose === "raw" && Boolean(options.syncTrackId);
  const LIVE_SPEED_WAIT_TIMEOUT_MS = 4_500;
  const BACKLOG_NOTIFY_INTERVAL_MS = 1_000;

  let hasLiveBatchSpeed = false;
  let lastBacklogNotifyMs = 0;
  const liveSpeedWaiters = new Set<() => void>();
  const backlogSubscribers = new Map<
    number,
    Set<(update: { uplinkBps: number | null; backlogBytesAhead: number }) => void>
  >();

  const computeBacklogBytesAhead = (forIndex: number): number => {
    let bytes = 0;
    for (let i = 0; i < forIndex; i++) {
      const prior = items[i];
      if (!prior) continue;
      if (
        prior.stage === "ready" ||
        prior.stage === "error" ||
        prior.stage === "cancelled" ||
        prior.stage === "finalizing" ||
        prior.stage === "optimizing_server"
      ) {
        continue;
      }
      bytes += Math.max(0, prior.uploadSizeBytes - prior.uploadedBytes);
    }
    return bytes;
  };

  const getLiveUplinkBps = (): number | null => {
    if (smoothedAggregateSpeed > 0) {
      return smoothedAggregateSpeed * 8;
    }
    return getEstimatedUplinkBps();
  };

  const notifyLiveNetworkWatchers = (force = false) => {
    for (const wake of liveSpeedWaiters) wake();
    if (backlogSubscribers.size === 0) return;
    const now = Date.now();
    if (!force && now - lastBacklogNotifyMs < BACKLOG_NOTIFY_INTERVAL_MS) return;
    lastBacklogNotifyMs = now;
    const uplinkBps = getLiveUplinkBps();
    for (const [forIndex, listeners] of backlogSubscribers) {
      const backlogBytesAhead = computeBacklogBytesAhead(forIndex);
      for (const listener of listeners) {
        try {
          listener({ uplinkBps, backlogBytesAhead });
        } catch {
          // Ignore subscriber errors
        }
      }
    }
  };

  const waitForLiveSpeedForItem = async (
    forIndex: number,
    signal: AbortSignal,
  ): Promise<void> => {
    if (
      forIndex <= 0 ||
      hasLiveBatchSpeed ||
      computeBacklogBytesAhead(forIndex) === 0 ||
      signal.aborted
    ) {
      return;
    }

    const item = items[forIndex];
    if (item) {
      item.stage = "queued";
      item.phaseDetail = "Measuring upload speed...";
      emitAll();
    }

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        liveSpeedWaiters.delete(check);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const check = () => {
        if (hasLiveBatchSpeed || computeBacklogBytesAhead(forIndex) === 0 || signal.aborted) {
          finish();
        }
      };
      const timer = setTimeout(finish, LIVE_SPEED_WAIT_TIMEOUT_MS);
      liveSpeedWaiters.add(check);
      signal.addEventListener("abort", finish, { once: true });
      check();
    });
  };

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
      hasLiveBatchSpeed = true;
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

  const emitAll = (headline?: string, subtext?: string, forceNetworkNotify = false) => {
    if (headline) lastHeadline = headline;
    if (subtext !== undefined) lastSubtext = subtext;
    const snap = buildSnapshot();
    notifyLiveNetworkWatchers(forceNetworkNotify);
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
    let uploadSlot: Promise<() => void> | undefined;
    let aheadSlotRelease: (() => void) | undefined;
    // Releasing is idempotent, and also covers a slot that arrives after a cancel.
    const releaseAheadSlot = () => {
      const fn = aheadSlotRelease;
      aheadSlotRelease = undefined;
      fn?.();
    };
    const releaseUploadSlot = () => {
      void uploadSlot?.then((release) => release());
      releaseAheadSlot();
      notifyLiveNetworkWatchers(true);
    };

    try {
      if (batchAbort.signal.aborted || itemAbort.signal.aborted) {
        item.stage = "cancelled";
        emitAll();
        return;
      }

      if (totalCount > 1) {
        // Wait until we are at most 1 clip ahead of the active upload(s) before probing/encoding.
        const acquired = await new Promise<(() => void) | null>((resolve) => {
          let settled = false;
          const onAbort = () => {
            if (settled) return;
            settled = true;
            resolve(null);
          };
          if (itemAbort.signal.aborted) {
            onAbort();
            return;
          }
          itemAbort.signal.addEventListener("abort", onAbort, { once: true });
          void acquireAheadSlot().then((release) => {
            itemAbort.signal.removeEventListener("abort", onAbort);
            if (settled) {
              release();
              return;
            }
            settled = true;
            resolve(release);
          });
        });
        if (!acquired || batchAbort.signal.aborted || itemAbort.signal.aborted) {
          item.stage = "cancelled";
          emitAll();
          return;
        }
        aheadSlotRelease = acquired;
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

      // A batch runs one encode at a time, paces to 1 clip ahead of active upload(s),
      // and frees each upload slot as soon as the last byte lands so finalize/sync never block.
      const sharedSlots: Partial<UploadMediaOptions> =
        totalCount === 1
          ? {}
          : {
              batchIndex: index,
              maxChunkConcurrency: chunkBudgetPerFile,
              acquireEncodeSlot: acquireOptimizeSlot,
              waitForLiveSpeed: (sig) => waitForLiveSpeedForItem(index, sig),
              getUploadBacklog: () => ({
                backlogBytesAhead: computeBacklogBytesAhead(index),
                liveUplinkBps: getLiveUplinkBps(),
              }),
              subscribeUploadBacklog: (listener) => {
                let set = backlogSubscribers.get(index);
                if (!set) {
                  set = new Set();
                  backlogSubscribers.set(index, set);
                }
                set.add(listener);
                return () => {
                  const current = backlogSubscribers.get(index);
                  if (!current) return;
                  current.delete(listener);
                  if (current.size === 0) backlogSubscribers.delete(index);
                };
              },
              waitForUploadSlot: async ({ encoding, uploadSizeBytes }) => {
                uploadSlot ??= acquireUploadSlot();
                // A clip that is still compressing keeps showing that until a slot frees up.
                if (!encoding) {
                  item.stage = "queued";
                  item.phaseDetail ||= "Waiting for upload slot...";
                  item.uploadSizeBytes = uploadSizeBytes;
                  emitAll();
                }
                await uploadSlot;
              },
            };

      const result = await uploadMediaWithOptimization<TResult>({
        ...sharedSlots,
        file,
        purpose: options.purpose,
        clientDurationSec: metaInput.clientDurationSec,
        syncTrackId: options.syncTrackId,
        vault: options.vault,
        signal: itemAbort.signal,
        onBytesUploaded: releaseUploadSlot,
        onController: (ctrl) => {
          itemSkipMap.set(item.id, () => {
            // In a batch, only skip a clip that is compressing right now, not queued ones.
            if (totalCount === 1 || item.canSkip) ctrl.skipDeviceOptimization();
          });
        },
        onProgress: (ev) => {
          if (ev.stage === "optimizing_device" || ev.stage === "streaming_live") {
            item.willOptimizeOnDevice = true;
          }
          item.stage = ev.stage;
          item.stagePct = ev.stagePct;
          item.uploadSizeBytes = ev.uploadSizeBytes;
          item.uploadedBytes = ev.uploadedBytes;
          item.speedBps = ev.speedBps ?? 0;
          item.canSkip = ev.canSkipDeviceOptimization;
          if (ev.phaseDetail !== undefined) item.phaseDetail = ev.phaseDetail;
          if (ev.transport) item.transport = ev.transport;
          if (ev.compressionTier) item.compressionTier = ev.compressionTier;
          if (ev.compressionCodec) item.compressionCodec = ev.compressionCodec;
          updateMonotonicPct(item);
          // Background stages of a batch must not take over the headline.
          if (totalCount > 1 && (ev.stage === "probing" || ev.stage === "optimizing_device")) {
            emitAll();
            return;
          }
          const prefix = totalCount === 1 ? "" : `${index + 1}/${totalCount} `;
          emitAll(
            options.formatLabel
              ? options.formatLabel(index, totalCount, item.fileName, ev)
              : `${prefix}${item.fileName} — ${ev.label}`,
          );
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
      emitAll(totalCount === 1 ? `${item.fileName} ready` : undefined);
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
      releaseUploadSlot();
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
      target.compressionTier = undefined;
      target.compressionCodec = undefined;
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
