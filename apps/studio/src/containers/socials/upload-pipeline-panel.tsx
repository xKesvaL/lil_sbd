import {
  IconAlertTriangle,
  IconBolt,
  IconCheck,
  IconCloudUpload,
  IconCpu,
  IconLoader2,
  IconPlayerSkipForward,
  IconRefresh,
  IconSparkles,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  type BatchItemStage,
  type BatchUploadController,
  type BatchUploadItemState,
  type BatchUploadSnapshot,
  computeMonotonicItemPct,
} from "#/lib/batch-upload-pipeline";
import { formatUploadBytes } from "#/lib/upload-policy";

// ============================================================================
// Inline Panel Presence Coordination (prevents duplicate floating SW tray cards)
// ============================================================================

let activeInlinePanelCount = 0;
const presenceListeners = new Set<(visible: boolean) => void>();

function notifyPresence() {
  const visible = activeInlinePanelCount > 0;
  for (const listener of presenceListeners) {
    try {
      listener(visible);
    } catch {
      // Ignore
    }
  }
}

export function subscribeInlineUploadPanelVisible(
  listener: (visible: boolean) => void,
): () => void {
  presenceListeners.add(listener);
  listener(activeInlinePanelCount > 0);
  return () => {
    presenceListeners.delete(listener);
  };
}

// ============================================================================
// Instant Local Video Frame Thumbnail Cache (non-blocking, WeakMap-cached)
// ============================================================================

const thumbCache = new WeakMap<File, string>();
const thumbInFlight = new WeakSet<File>();

function useLocalVideoThumb(file: File): string | null {
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => thumbCache.get(file) ?? null);

  useEffect(() => {
    const cached = thumbCache.get(file);
    if (cached) {
      setThumbUrl(cached);
      return;
    }
    if (
      typeof document === "undefined" ||
      typeof URL === "undefined" ||
      !URL.createObjectURL ||
      thumbInFlight.has(file)
    ) {
      return;
    }
    const isVideo =
      file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name);
    if (!isVideo) return;

    let cancelled = false;
    thumbInFlight.add(file);

    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(file);
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      try {
        video.removeAttribute("src");
        video.load();
      } catch {
        // Ignore
      }
      URL.revokeObjectURL(objectUrl);
    };

    const captureFrame = () => {
      try {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          const targetW = 72;
          const targetH = Math.max(48, Math.min(128, Math.round((video.videoHeight / video.videoWidth) * targetW)));
          const canvas = document.createElement("canvas");
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, targetW, targetH);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
            if (dataUrl && dataUrl.length > 64) {
              thumbCache.set(file, dataUrl);
              if (!cancelled) setThumbUrl(dataUrl);
            }
          }
        }
      } catch {
        // Ignore canvas/codec errors cleanly
      } finally {
        cleanup();
      }
    };

    const timer = setTimeout(cleanup, 2500);
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.onloadeddata = () => {
      try {
        const seekTo =
          Number.isFinite(video.duration) && video.duration > 0.3
            ? Math.min(0.25, video.duration * 0.1)
            : 0;
        if (seekTo > 0) {
          video.currentTime = seekTo;
        } else {
          captureFrame();
        }
      } catch {
        captureFrame();
      }
    };
    video.onseeked = captureFrame;
    video.onerror = cleanup;
    video.src = objectUrl;

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [file]);

  return thumbUrl;
}

// ============================================================================
// Formatting Helpers
// ============================================================================

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  const mbps = bytesPerSec / (1024 * 1024);
  if (mbps >= 10) return `${mbps.toFixed(1)} MB/s`;
  if (mbps >= 1) return `${mbps.toFixed(2)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function formatEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return "";
  if (sec < 60) return `~${Math.ceil(sec)}s left`;
  const m = Math.floor(sec / 60);
  const s = Math.ceil(sec % 60);
  return `~${m}m ${s}s left`;
}

function getStageMeta(item: BatchUploadItemState): {
  label: string;
  barClass: string;
  pillClass: string;
  pct: number;
  barPct: number;
} {
  const pct = Math.max(0, Math.min(100, Math.round(item.stagePct)));
  // Always drive the visual bar from the strictly monotonic 0..100 percentage so a clip NEVER
  // climbs to 100% and snaps back to 1% when moving from compression -> upload -> sync!
  const barPct = Math.max(
    0,
    Math.min(100, Math.round(item.monotonicPct ?? computeMonotonicItemPct(item))),
  );
  switch (item.stage) {
    case "queued":
      return {
        label: "Queued",
        barClass: "bg-muted-foreground/30",
        pillClass: "border-border/70 bg-background/60 text-muted-foreground",
        pct: 0,
        barPct,
      };
    case "probing":
      return {
        label: "Checking",
        barClass: "bg-violet-400/70",
        pillClass: "border-violet-400/30 bg-violet-500/10 text-violet-200",
        pct: 8,
        barPct: Math.max(4, barPct),
      };
    case "optimizing_device": {
      const label =
        item.compressionTier === "deep_sw"
          ? `Deep Compress · ${pct}%`
          : item.compressionCodec === "hevc"
            ? `HEVC Optimize · ${pct}%`
            : item.compressionCodec === "vp9"
              ? `VP9 Optimize · ${pct}%`
              : `GPU Optimize · ${pct}%`;
      return {
        label,
        barClass: "bg-gradient-to-r from-violet-500 to-fuchsia-400",
        pillClass: "border-violet-400/45 bg-violet-500/18 text-violet-100",
        pct,
        barPct,
      };
    }
    case "streaming_live":
      return {
        label: `Compress + Upload · ${pct}%`,
        barClass: "bg-gradient-to-r from-violet-500 via-primary to-cyan-400",
        pillClass: "border-cyan-400/45 bg-cyan-500/15 text-cyan-100",
        pct,
        barPct,
      };
    case "uploading":
      return {
        label: `Uploading · ${pct}%`,
        barClass: "bg-gradient-to-r from-primary to-violet-400",
        pillClass: "border-primary/45 bg-primary/18 text-violet-100",
        pct,
        barPct,
      };
    case "finalizing":
      return {
        label: item.hasAudioSync === false ? "Saving clip..." : "Syncing audio...",
        barClass: "bg-gradient-to-r from-violet-400 to-emerald-400 animate-pulse",
        pillClass: "border-violet-400/40 bg-violet-500/15 text-violet-100",
        pct: 96,
        barPct: Math.max(94, barPct),
      };
    case "optimizing_server":
      return {
        label: `Server Optimize · ${pct}%`,
        barClass: "bg-gradient-to-r from-amber-400 to-violet-400",
        pillClass: "border-amber-400/40 bg-amber-500/15 text-amber-100",
        pct,
        barPct,
      };
    case "ready":
      return {
        label: item.syncSummary || "Ready",
        barClass: "bg-emerald-500",
        pillClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
        pct: 100,
        barPct: 100,
      };
    case "error":
      return {
        label: "Failed",
        barClass: "bg-rose-500",
        pillClass: "border-rose-500/45 bg-rose-500/15 text-rose-200",
        pct: 100,
        barPct: 100,
      };
    case "cancelled":
      return {
        label: "Cancelled",
        barClass: "bg-muted-foreground/30",
        pillClass: "border-border/60 bg-muted/40 text-muted-foreground",
        pct: 0,
        barPct: 0,
      };
  }
}

function ClipStepIndicator({ item }: { item: BatchUploadItemState }) {
  const showCompressStep =
    Boolean(item.willOptimizeOnDevice) ||
    item.stage === "optimizing_device" ||
    item.uploadSizeBytes < item.originalSizeBytes;
  const finalLabel = item.hasAudioSync === false ? "Save" : "Sync";

  const steps: Array<{ key: string; label: string; state: "done" | "active" | "pending" }> = [];
  if (showCompressStep) {
    const compressDone =
      item.stage === "uploading" ||
      item.stage === "finalizing" ||
      item.stage === "optimizing_server" ||
      item.stage === "ready";
    steps.push({
      key: "compress",
      label: "Compress",
      state: compressDone
        ? "done"
        : item.stage === "optimizing_device" || item.stage === "streaming_live"
          ? "active"
          : "pending",
    });
  }

  const uploadDone =
    item.stage === "finalizing" ||
    item.stage === "optimizing_server" ||
    item.stage === "ready";
  steps.push({
    key: "upload",
    label: "Upload",
    state: uploadDone
      ? "done"
      : item.stage === "uploading" || item.stage === "streaming_live"
        ? "active"
        : "pending",
  });

  steps.push({
    key: "finalize",
    label: finalLabel,
    state:
      item.stage === "ready"
        ? "done"
        : item.stage === "finalizing" || item.stage === "optimizing_server"
          ? "active"
          : "pending",
  });

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
      {steps.map((step, idx) => (
        <span key={step.key} className="inline-flex items-center gap-1">
          {idx > 0 ? <span className="text-muted-foreground/45">→</span> : null}
          <span
            className={cn(
              "inline-flex items-center gap-0.5 font-medium",
              step.state === "done"
                ? "text-emerald-300/90"
                : step.state === "active"
                  ? "text-violet-200"
                  : "text-muted-foreground/60",
            )}
          >
            {step.state === "done" ? <IconCheck className="size-2.5" /> : null}
            <span>{step.label}</span>
          </span>
        </span>
      ))}
      {item.phaseDetail ? (
        <span className="truncate text-[10px] text-muted-foreground/90">
          · {item.phaseDetail}
        </span>
      ) : null}
    </div>
  );
}

function StageIcon({ stage }: { stage: BatchItemStage }) {
  switch (stage) {
    case "ready":
      return <IconCheck className="size-3 shrink-0" />;
    case "error":
      return <IconAlertTriangle className="size-3 shrink-0" />;
    case "optimizing_device":
      return <IconCpu className="size-3 shrink-0 animate-pulse" />;
    case "streaming_live":
      return <IconBolt className="size-3 shrink-0 animate-pulse" />;
    case "uploading":
      return <IconCloudUpload className="size-3 shrink-0" />;
    case "finalizing":
    case "optimizing_server":
    case "probing":
      return <IconLoader2 className="size-3 shrink-0 animate-spin" />;
    case "queued":
    case "cancelled":
      return <IconVideo className="size-3 shrink-0" />;
  }
}

function UploadPipelineRow({
  item,
  controller,
}: {
  item: BatchUploadItemState;
  controller: BatchUploadController | null;
}) {
  const thumbUrl = useLocalVideoThumb(item.file);
  const meta = getStageMeta(item);
  const isTerminal =
    item.stage === "ready" || item.stage === "error" || item.stage === "cancelled";
  const savedPct =
    item.uploadSizeBytes < item.originalSizeBytes && item.originalSizeBytes > 0
      ? Math.round((1 - item.uploadSizeBytes / item.originalSizeBytes) * 100)
      : 0;
  const speedText = item.speedBps > 0 ? formatSpeed(item.speedBps) : "";

  return (
    <div
      data-upload-item-id={item.id}
      className={cn(
        "group relative flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors",
        item.stage === "error"
          ? "border-rose-500/35 bg-rose-950/20"
          : item.stage === "ready"
            ? "border-emerald-500/25 bg-emerald-950/10"
            : "border-border/65 bg-background/70",
      )}
    >
      {/* Instant Local Video Frame Thumbnail */}
      <div className="relative flex h-11 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-border/70 bg-card/90">
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt=""
            className="size-full object-cover"
          />
        ) : (
          <IconVideo className="size-4 text-violet-300/70" />
        )}
        {item.stage === "ready" ? (
          <span className="absolute inset-0 flex items-center justify-center bg-emerald-950/45 text-emerald-300">
            <IconCheck className="size-4 stroke-[2.5]" />
          </span>
        ) : item.stage === "error" ? (
          <span className="absolute inset-0 flex items-center justify-center bg-rose-950/55 text-rose-300">
            <IconAlertTriangle className="size-4" />
          </span>
        ) : null}
      </div>

      {/* Main Content: Name, Size Telemetry, Stage Pill, Per-File Progress Bar */}
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-xs font-semibold text-foreground" title={item.fileName}>
              {item.fileName}
            </p>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {savedPct >= 8 ? (
                <>
                  {formatUploadBytes(item.originalSizeBytes)} →{" "}
                  <span className="text-foreground/90">{formatUploadBytes(item.uploadSizeBytes)}</span>{" "}
                  <span className="font-medium text-emerald-300">(-{savedPct}%)</span>
                </>
              ) : item.stage === "uploading" && item.uploadedBytes > 0 ? (
                <>
                  {formatUploadBytes(item.uploadedBytes)} / {formatUploadBytes(item.uploadSizeBytes)}
                </>
              ) : (
                formatUploadBytes(item.originalSizeBytes)
              )}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {speedText ? (
              <span className="text-[11px] font-medium tabular-nums text-violet-200/90">
                {speedText}
              </span>
            ) : null}

            <Badge
              variant="outline"
              className={cn(
                "h-5 gap-1 px-1.5 text-[10px] font-semibold tabular-nums",
                meta.pillClass,
              )}
            >
              <StageIcon stage={item.stage} />
              <span>{meta.label}</span>
            </Badge>

            {item.stage === "ready" && item.normalizingInBackground ? (
              <Badge
                variant="outline"
                className="h-5 gap-1 border-violet-400/35 bg-violet-500/12 px-1.5 text-[10px] font-medium text-violet-200"
              >
                <IconSparkles className="size-2.5" />
                <span>Refining in background</span>
              </Badge>
            ) : null}

            {item.canSkip && controller ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                className="h-5 px-1.5 text-[10px]"
                onClick={(e) => {
                  e.stopPropagation();
                  controller.skipItem(item.id);
                }}
              >
                <IconPlayerSkipForward className="size-2.5" />
                <span>Skip</span>
              </Button>
            ) : null}

            {item.stage === "error" && controller ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                className="h-5 px-1.5 text-[10px]"
                onClick={(e) => {
                  e.stopPropagation();
                  void controller.retryItem(item.id);
                }}
              >
                <IconRefresh className="size-2.5" />
                <span>Retry</span>
              </Button>
            ) : null}

            {!isTerminal && controller ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-5 text-muted-foreground hover:text-rose-300"
                aria-label={`Cancel ${item.fileName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  controller.cancelItem(item.id);
                }}
              >
                <IconX className="size-3" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* Per-Clip Smooth Monotonic Progress Bar or Crisp Error Message */}
        {item.stage === "error" && item.error ? (
          <p className="truncate text-[11px] text-rose-300" title={item.error}>
            {item.error}
          </p>
        ) : (
          <div className="space-y-1">
            <div className="h-1 w-full overflow-hidden rounded-full bg-muted/70">
              <div
                className={cn("h-full rounded-full transition-[width] duration-200", meta.barClass)}
                style={{
                  width: `${item.stage === "queued" || item.stage === "cancelled" ? 0 : Math.max(4, meta.barPct)}%`,
                }}
              />
            </div>
            {!isTerminal ? <ClipStepIndicator item={item} /> : null}
          </div>
        )}
      </div>
    </div>
  );
}

export interface UploadPipelinePanelProps {
  snapshot: BatchUploadSnapshot;
  controller: BatchUploadController | null;
  /** Optional contextual status note displayed in the footer (e.g. post-upload sync/queue note). */
  footerNote?: string | null;
  onCancelAll?: () => void;
  onDismiss?: () => void;
  className?: string;
}

/**
 * Multi-file upload command panel with a calm aggregate telemetry header
 * (live MB/s, ETA, bytes saved, overall %) and independent per-clip rows
 * with instant local video thumbnails and per-clip Skip / Cancel / Retry.
 */
export function UploadPipelinePanel({
  snapshot,
  controller,
  footerNote,
  onCancelAll,
  onDismiss,
  className,
}: UploadPipelinePanelProps) {
  // Coordinate with floating BackgroundUploadTray so users never see duplicate upload widgets
  useEffect(() => {
    if (snapshot.allDone) return;
    activeInlinePanelCount++;
    notifyPresence();
    return () => {
      activeInlinePanelCount = Math.max(0, activeInlinePanelCount - 1);
      notifyPresence();
    };
  }, [snapshot.allDone]);

  const savedTotalPct =
    snapshot.totalUploadBytes < snapshot.totalOriginalBytes && snapshot.totalOriginalBytes > 0
      ? Math.round((1 - snapshot.totalUploadBytes / snapshot.totalOriginalBytes) * 100)
      : 0;
  const speedText = formatSpeed(snapshot.aggregateSpeedBps);
  const etaText = formatEta(snapshot.etaSec);

  const activeItems = snapshot.items.filter(
    (it) => it.stage !== "ready" && it.stage !== "error" && it.stage !== "cancelled",
  );
  const allActiveFinalizing =
    activeItems.length > 0 && activeItems.every((it) => it.stage === "finalizing");
  const allActiveCompressing =
    activeItems.length > 0 && activeItems.every((it) => it.stage === "optimizing_device");

  const anyDeepCompressing = activeItems.some(
    (it) => it.stage === "optimizing_device" && it.compressionTier === "deep_sw",
  );

  const headline = snapshot.allDone
    ? snapshot.failedCount > 0
      ? `${snapshot.completedCount} of ${snapshot.totalCount} clips ready (${snapshot.failedCount} failed)`
      : snapshot.totalCount === 1
        ? "Clip ready"
        : `All ${snapshot.totalCount} clips ready`
    : allActiveFinalizing
      ? snapshot.totalCount === 1
        ? "Syncing audio & finalizing..."
        : `Syncing audio for ${activeItems.length} clip${activeItems.length > 1 ? "s" : ""}...`
      : allActiveCompressing
        ? anyDeepCompressing
          ? snapshot.totalCount === 1
            ? "Deep compressing video..."
            : `Deep compressing ${activeItems.length} clip${activeItems.length > 1 ? "s" : ""}...`
          : snapshot.totalCount === 1
            ? "Compressing video on GPU..."
            : `Compressing ${activeItems.length} clip${activeItems.length > 1 ? "s" : ""} on GPU...`
        : snapshot.totalCount === 1
          ? "Uploading clip"
          : `Uploading ${snapshot.totalCount} clips`;

  return (
    <div
      data-testid="upload-pipeline-panel"
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "w-full space-y-3 rounded-xl border border-primary/35 bg-card/90 p-3.5 text-left shadow-xl shadow-primary/5 backdrop-blur-md sm:p-4",
        className,
      )}
    >
      {/* Master Telemetry Header */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={cn(
                "flex size-2.5 shrink-0 rounded-full",
                snapshot.allDone
                  ? snapshot.failedCount > 0
                    ? "bg-amber-400"
                    : "bg-emerald-400"
                  : "animate-pulse bg-violet-400 shadow-[0_0_8px_rgba(167,139,250,0.75)]",
              )}
            />
            <span className="text-sm font-bold tracking-tight text-foreground">{headline}</span>
            {snapshot.totalCount > 1 && !snapshot.allDone ? (
              <Badge
                variant="outline"
                className="h-5 border-primary/30 bg-primary/10 px-1.5 text-[10px] font-semibold tabular-nums text-violet-200"
              >
                {snapshot.completedCount}/{snapshot.totalCount} ready
              </Badge>
            ) : null}
            {savedTotalPct >= 8 ? (
              <Badge
                variant="outline"
                className="h-5 border-emerald-500/35 bg-emerald-500/12 px-1.5 text-[10px] font-semibold tabular-nums text-emerald-200"
              >
                {formatUploadBytes(snapshot.totalOriginalBytes)} →{" "}
                {formatUploadBytes(snapshot.totalUploadBytes)} · -{savedTotalPct}%
              </Badge>
            ) : null}
          </div>

          <div className="flex items-center gap-2.5">
            {!snapshot.allDone && speedText ? (
              <span className="text-xs font-semibold tabular-nums text-violet-200">
                {speedText}
              </span>
            ) : null}
            {!snapshot.allDone && etaText ? (
              <span className="text-xs tabular-nums text-muted-foreground">{etaText}</span>
            ) : null}
            <span className="text-sm font-bold tabular-nums text-foreground">
              {snapshot.overallPct}%
            </span>
            {!snapshot.allDone ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-rose-300"
                onClick={(e) => {
                  e.stopPropagation();
                  controller?.cancel();
                  onCancelAll?.();
                }}
              >
                Cancel all
              </Button>
            ) : onDismiss ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  onDismiss();
                }}
              >
                Dismiss
              </Button>
            ) : null}
          </div>
        </div>

        {/* Master Smooth Progress Bar */}
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-200",
              snapshot.allDone && snapshot.failedCount === 0
                ? "bg-emerald-500"
                : "bg-gradient-to-r from-primary via-violet-400 to-fuchsia-400",
            )}
            style={{ width: `${Math.max(3, snapshot.overallPct)}%` }}
          />
        </div>
      </div>

      {/* Dedicated Per-File Track Rows (Zero Flickering / Zero Label Clobbering) */}
      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
        {snapshot.items.map((item) => (
          <UploadPipelineRow key={item.id} item={item} controller={controller} />
        ))}
      </div>

      {footerNote ? (
        <div className="flex items-center gap-2 border-t border-border/50 pt-2 text-xs text-muted-foreground">
          <IconLoader2 className="size-3.5 shrink-0 animate-spin text-violet-300" />
          <span>{footerNote}</span>
        </div>
      ) : null}
    </div>
  );
}
