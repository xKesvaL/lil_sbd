import {
  IconCheck,
  IconClock,
  IconLoader2,
  IconSparkles,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@lilsbd/ui/components/button";
import { Progress } from "@lilsbd/ui/components/progress";
import type { PostingTimeIntelligence } from "#/server/analytics.server";
import { applyOptimalCadenceServerFn } from "#/server/socials";
import {
  formatCompactNumber,
  formatRelativeTime,
  PLATFORM_META,
} from "./social-constants";
import { StudioStamp } from "./studio-ui";

interface BestTimeHeatmapProps {
  postingTimes: PostingTimeIntelligence;
  onRefresh: () => Promise<void>;
}

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DISPLAY_DAYS = [1, 2, 3, 4, 5, 6, 0] as const; // Mon .. Sun
const HOUR_BLOCKS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22] as const;

const formatCompact = formatCompactNumber;

function scoreToCellStyle(score: number): string {
  if (score >= 85) return "border-violet-400/70 bg-primary/70 text-white";
  if (score >= 60) return "border-violet-400/45 bg-primary/40 text-violet-100";
  if (score >= 35) return "border-violet-400/25 bg-primary/20 text-violet-200";
  return "border-border bg-card text-muted-foreground";
}

export function BestTimeHeatmap({ postingTimes, onRefresh }: BestTimeHeatmapProps) {
  const [isApplying, setIsApplying] = useState(false);

  const cellMap = useMemo(() => {
    const map = new Map<string, (typeof postingTimes.heatmapCells)[number]>();
    for (const cell of postingTimes.heatmapCells) {
      map.set(`${cell.weekday}:${cell.hourBlock}`, cell);
    }
    return map;
  }, [postingTimes.heatmapCells]);

  const progressPct = Math.min(
    100,
    Math.round((postingTimes.currentSamplePosts / Math.max(1, postingTimes.minSamplePosts)) * 100),
  );

  const handleApplyTopSlots = async () => {
    if (!postingTimes.isBaselineMet || postingTimes.recommendedDays.length === 0) return;
    setIsApplying(true);
    try {
      const targetTime = postingTimes.recommendedCadenceTime ?? "18:00";
      await applyOptimalCadenceServerFn({
        data: {
          cadenceDays: postingTimes.recommendedDays,
          cadenceTime: targetTime,
          enableSmartSlots: true,
        },
      });
      await onRefresh();
      toast.success("Applied peak posting slots to your Autopilot cadence", {
        description: `Smart Slots enabled (${postingTimes.recommendedDays.map((d) => WEEKDAY_LABELS[d]).join(", ")} · ${targetTime} ${postingTimes.timezone}).`,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update posting cadence");
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <section className="space-y-4 border-t border-border pt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <IconClock className="mt-0.5 size-4.5 shrink-0 text-violet-300" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                Best Posting Times &amp; Auto-Sync
              </h3>
              <StudioStamp tone="neutral">{postingTimes.timezone}</StudioStamp>
              <StudioStamp tone={postingTimes.lastAutoSyncAt ? "success" : "neutral"}>
                {postingTimes.lastAutoSyncAt
                  ? `Auto-synced ${formatRelativeTime(postingTimes.lastAutoSyncAt)}`
                  : "Auto-syncs every 6h"}
              </StudioStamp>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Learns which studio-timezone windows drive the highest average views and engagement across your channels.
            </p>
          </div>
        </div>

        {postingTimes.isBaselineMet && postingTimes.recommendedSlots.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={isApplying}
            onClick={() => void handleApplyTopSlots()}
          >
            {isApplying ? (
              <IconLoader2 className="size-3.5 animate-spin" />
            ) : (
              <IconSparkles className="size-3.5 text-violet-300" />
            )}
            <span>Apply Top Slots to Cadence</span>
          </Button>
        ) : null}
      </div>

      {!postingTimes.isBaselineMet ? (
        <div className="rounded-[6px] border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">
              Gathering timing baseline ({postingTimes.currentSamplePosts}/
              {postingTimes.minSamplePosts} tracked posts)
            </span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {progressPct}%
            </span>
          </div>
          <Progress value={progressPct} className="mt-2 h-1.5" />
          <p className="mt-2 text-xs text-muted-foreground">
            Publish or sync at least {postingTimes.minSamplePosts} posts to unlock data-proven peak
            slots and automatic Smart Slot scheduling. Connected channels now auto-sync every 6 hours
            in the background.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-[6px] border border-border bg-card">
          {/* Top 3 Peak Windows */}
          <div className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {postingTimes.recommendedSlots.map((slot, idx) => (
              <div key={`${slot.weekday}:${slot.hourBlock}`} className="p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Peak Window #{idx + 1}
                  </span>
                  <StudioStamp tone={idx === 0 ? "brand" : "neutral"}>
                    Score {slot.score}
                  </StudioStamp>
                </div>
                <p className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                  {WEEKDAY_LABELS[slot.weekday]} {slot.timeLabel}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                  {formatCompact(slot.avgViews)} avg views · {slot.engagementRatePct}% eng ·{" "}
                  {slot.postsTracked} post{slot.postsTracked === 1 ? "" : "s"}
                </p>
              </div>
            ))}
          </div>

          {/* 7-day x 2-hour Heatmap */}
          <div className="border-t border-border bg-well p-3.5">
            <div className="overflow-x-auto">
              <div className="min-w-[560px] space-y-1">
                <div className="grid grid-cols-[44px_repeat(12,minmax(0,1fr))] gap-1 text-center font-mono text-[10px] text-muted-foreground tabular-nums">
                  <span />
                  {HOUR_BLOCKS.map((h) => (
                    <span key={h}>{String(h).padStart(2, "0")}h</span>
                  ))}
                </div>

                {DISPLAY_DAYS.map((day) => (
                  <div
                    key={day}
                    className="grid grid-cols-[44px_repeat(12,minmax(0,1fr))] items-center gap-1"
                  >
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {WEEKDAY_LABELS[day]}
                    </span>
                    {HOUR_BLOCKS.map((hour) => {
                      const cell = cellMap.get(`${day}:${hour}`);
                      if (!cell) {
                        return (
                          <div
                            key={hour}
                            aria-label={`${WEEKDAY_LABELS[day]} ${String(hour).padStart(2, "0")}:00 — no posts tracked`}
                            className="h-6 rounded-[3px] border border-border/50 bg-background/50"
                          />
                        );
                      }
                      return (
                        <div
                          key={hour}
                          title={`${WEEKDAY_LABELS[day]} ${cell.timeLabel} — ${formatCompact(cell.avgViews)} avg views, ${cell.engagementRatePct}% eng (${cell.postsTracked} post${cell.postsTracked === 1 ? "" : "s"})`}
                          aria-label={`${WEEKDAY_LABELS[day]} ${cell.timeLabel}: ${cell.avgViews} average views across ${cell.postsTracked} posts`}
                          className={`flex h-6 items-center justify-center rounded-[3px] border font-mono text-[10px] tabular-nums ${scoreToCellStyle(cell.score)}`}
                        >
                          {formatCompact(cell.avgViews)}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Per-platform Peak Strip */}
          <div className="grid divide-y divide-border border-t border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {postingTimes.platformBestTimes.map((item) => {
              const meta = PLATFORM_META[item.platform];
              return (
                <div key={item.platform} className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <meta.Icon className="size-3.5 text-muted-foreground" />
                    <span>{meta.shortLabel}</span>
                  </span>
                  {item.bestWeekday !== null && item.bestTimeLabel ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-foreground tabular-nums">
                      <IconCheck className="size-3 text-emerald-400" />
                      {WEEKDAY_LABELS[item.bestWeekday]} {item.bestTimeLabel} (
                      {formatCompact(item.avgViews)})
                    </span>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">No data yet</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
