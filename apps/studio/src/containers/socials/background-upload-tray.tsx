import {
  IconAlertTriangle,
  IconCheck,
  IconCloudUpload,
  IconLoader2,
  IconPlayerPlay,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  type BackgroundUploadJobSnapshot,
  cancelBackgroundUploadJob,
  deleteBackgroundUploadJob,
  listBackgroundUploadJobs,
  notifySwResumeUploads,
  registerStudioServiceWorker,
  subscribeBackgroundUploadEvents,
} from "#/lib/background-upload";
import { formatUploadBytes } from "#/lib/upload-policy";
import {
  type ActiveForegroundBatch,
  listForegroundBatches,
  subscribeForegroundBatches,
} from "#/lib/studio-upload-store";
import { subscribeInlineUploadPanelVisible } from "./upload-pipeline-panel";

const RECENT_READY_DISPLAY_MS = 18_000;

interface BackgroundUploadTrayProps {
  onUploadCompleted?: (job: BackgroundUploadJobSnapshot) => void;
}

export function BackgroundUploadTray({ onUploadCompleted }: BackgroundUploadTrayProps) {
  const [jobs, setJobs] = useState<BackgroundUploadJobSnapshot[]>([]);
  const [foregroundBatches, setForegroundBatches] = useState<ActiveForegroundBatch[]>(() =>
    listForegroundBatches(),
  );
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [inlinePanelVisible, setInlinePanelVisible] = useState(false);

  useEffect(() => subscribeInlineUploadPanelVisible(setInlinePanelVisible), []);
  useEffect(
    () =>
      subscribeForegroundBatches(() => {
        setForegroundBatches(listForegroundBatches());
      }),
    [],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    let mounted = true;

    const loadAndResume = async () => {
      await registerStudioServiceWorker();
      const existing = await listBackgroundUploadJobs();
      if (!mounted) return;
      const now = Date.now();
      const relevant = existing.filter((j) => {
        if (j.stage === "cancelled") return false;
        if (j.stage === "ready") return now - j.updatedAt < RECENT_READY_DISPLAY_MS;
        return true;
      });
      setJobs(relevant);

      const hasPending = relevant.some(
        (j) =>
          j.stage === "uploading" ||
          j.stage === "paused_background" ||
          j.stage === "finalizing" ||
          j.stage === "optimizing_server",
      );
      if (hasPending) {
        void notifySwResumeUploads();
      }
    };

    void loadAndResume();

    const unsubscribe = subscribeBackgroundUploadEvents((msg) => {
      if (!mounted) return;
      const job = msg.job;
      if (msg.type === "UPLOAD_CANCELLED") {
        setJobs((prev) => prev.filter((item) => item.id !== job.id));
        return;
      }

      setJobs((prev) => {
        const idx = prev.findIndex((item) => item.id === job.id);
        const next = idx === -1 ? [job, ...prev].slice(0, 6) : prev.map((item, i) => (i === idx ? job : item));
        if (msg.type === "UPLOAD_COMPLETE") {
          const anyStillActive = next.some(
            (item) =>
              item.id !== job.id &&
              (item.stage === "uploading" ||
                item.stage === "finalizing" ||
                item.stage === "optimizing_server"),
          );
          if (!anyStillActive) {
            setTimeout(() => {
              if (mounted) onUploadCompleted?.(job);
            }, 350);
          }
        }
        return next;
      });
    });

    const handleWake = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void notifySwResumeUploads();
    };

    document.addEventListener("visibilitychange", handleWake);
    window.addEventListener("online", handleWake);

    return () => {
      mounted = false;
      unsubscribe();
      document.removeEventListener("visibilitychange", handleWake);
      window.removeEventListener("online", handleWake);
    };
  }, [onUploadCompleted]);

  // Auto-hide completed jobs after a short confirmation window
  useEffect(() => {
    const readyJobs = jobs.filter((j) => j.stage === "ready" && !dismissedIds[j.id]);
    if (readyJobs.length === 0) return;

    const timer = setTimeout(() => {
      const now = Date.now();
      setJobs((prev) =>
        prev.filter((j) => !(j.stage === "ready" && now - j.updatedAt >= RECENT_READY_DISPLAY_MS)),
      );
    }, 4000);
    return () => clearTimeout(timer);
  }, [jobs, dismissedIds]);

  const visibleJobs = jobs.filter((j) => !dismissedIds[j.id]);
  const activeForeground = foregroundBatches.filter((b) => !b.snapshot.allDone);
  // Hide floating tray while user is already watching the rich inline UploadPipelinePanel on this tab
  if (inlinePanelVisible || (visibleJobs.length === 0 && activeForeground.length === 0)) {
    return null;
  }

  const handleDismiss = (jobId: string) => {
    setDismissedIds((prev) => ({ ...prev, [jobId]: true }));
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    void deleteBackgroundUploadJob(jobId);
  };

  const handleCancel = (jobId: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    void cancelBackgroundUploadJob(jobId);
  };

  const handleResume = () => {
    void notifySwResumeUploads();
  };

  return (
    <aside
      aria-label="Background uploads"
      className="fixed right-3 bottom-20 z-40 w-[min(22rem,calc(100vw-1.5rem))] space-y-2 md:right-4 md:bottom-4"
    >
      {activeForeground.map((batch) => {
        const snap = batch.snapshot;
        const speedMbps = snap.aggregateSpeedBps / (1024 * 1024);
        const speedLabel =
          speedMbps >= 1
            ? `${speedMbps.toFixed(1)} MB/s`
            : snap.aggregateSpeedBps > 0
              ? `${Math.round(snap.aggregateSpeedBps / 1024)} KB/s`
              : "";
        return (
          <div
            key={batch.id}
            className="rounded-xl border border-primary/35 bg-card/95 p-3 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <IconLoader2 className="size-4 shrink-0 animate-spin text-violet-300" />
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {snap.totalCount === 1
                      ? snap.items[0]?.fileName || "Uploading clip"
                      : `Uploading ${snap.totalCount} clips (${snap.completedCount}/${snap.totalCount} ready)`}
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {speedLabel ? `${speedLabel} · ` : ""}
                    {formatUploadBytes(snap.totalUploadedBytes)} /{" "}
                    {formatUploadBytes(snap.totalUploadBytes)}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Badge
                  variant="outline"
                  className="border-primary/30 bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-violet-200"
                >
                  Active
                </Badge>
                {batch.controller ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6 text-muted-foreground hover:text-rose-300"
                    onClick={() => batch.controller?.cancel()}
                    aria-label="Cancel active uploads"
                  >
                    <IconX className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="mt-2 space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-primary to-violet-400 transition-[width] duration-200"
                  style={{ width: `${Math.max(4, snap.overallPct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>Continues while browsing Studio</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {snap.overallPct}%
                </span>
              </div>
            </div>
          </div>
        );
      })}
      {visibleJobs.map((job) => {
        const isDone = job.stage === "ready";
        const isFailed = job.stage === "failed";
        const isPaused = job.stage === "paused_background";
        const isActive = !isDone && !isFailed;
        const pct = Math.max(0, Math.min(100, Math.round(job.stagePct)));

        return (
          <div
            key={job.id}
            className="rounded-xl border border-primary/35 bg-card/95 p-3 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {isDone ? (
                  <IconCheck className="size-4 shrink-0 text-emerald-400" />
                ) : isFailed ? (
                  <IconAlertTriangle className="size-4 shrink-0 text-rose-400" />
                ) : isPaused ? (
                  <IconCloudUpload className="size-4 shrink-0 text-amber-300" />
                ) : (
                  <IconLoader2 className="size-4 shrink-0 animate-spin text-violet-300" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-foreground">{job.fileName}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{job.label}</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Badge
                  variant="outline"
                  className="border-primary/30 bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-violet-200"
                >
                  {job.transport === "background_fetch" ? "OS Background" : "Service Worker"}
                </Badge>
                {isActive ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6 text-muted-foreground hover:text-rose-300"
                    onClick={() => handleCancel(job.id)}
                    aria-label={`Cancel upload ${job.fileName}`}
                  >
                    <IconX className="size-3.5" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6 text-muted-foreground hover:text-foreground"
                    onClick={() => handleDismiss(job.id)}
                    aria-label={`Dismiss ${job.fileName}`}
                  >
                    <IconX className="size-3.5" />
                  </Button>
                )}
              </div>
            </div>

            {isActive ? (
              <div className="mt-2 space-y-1.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-300"
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span className="tabular-nums">
                    {formatUploadBytes(job.uploadedBytes)} / {formatUploadBytes(job.totalSize)}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold tabular-nums text-foreground">{pct}%</span>
                    {isPaused ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-5 px-1.5 text-[10px]"
                        onClick={handleResume}
                      >
                        <IconPlayerPlay className="size-2.5" />
                        <span>Resume</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </aside>
  );
}
