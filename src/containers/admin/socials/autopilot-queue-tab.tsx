import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowsShuffle,
  IconCalendar,
  IconCalendarClock,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDisc,
  IconExternalLink,
  IconFolder,
  IconLoader2,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSparkles,
  IconTrash,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  PublishablePlatform,
  SocialPostRecord,
} from "#/db/schema";
import { cn } from "#/lib/utils";
import {
  deleteSocialPostServerFn,
  publishPostNowServerFn,
  rebalanceAutopilotQueueServerFn,
  retryFailedPublishServerFn,
  updateReviewPostServerFn,
} from "#/server/socials";
import {
  DELIVERY_STATUS_META,
  formatRelativeTime,
  JOB_TYPE_LABELS,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type SafeSocialConnection,
  type SettingsSection,
  WEEKDAY_OPTIONS,
} from "./social-constants";
import { ConfirmActionDialog } from "./studio-ui";

interface AutopilotQueueTabProps {
  profile: ArtistProfileRecord;
  posts: SocialPostRecord[];
  catalog: ArtistCatalogItemRecord[];
  connections: SafeSocialConnection[];
  recentJobs: BackgroundJobRecord[];
  openSlotsNext14Days?: string[];
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: "create" | "vault" | "releases" | "settings", section?: SettingsSection) => void;
}

function formatSlot(dateLike?: Date | string | null): string {
  if (!dateLike) return "Unscheduled";
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return "Unscheduled";
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AutopilotQueueTab({
  profile,
  posts,
  catalog,
  connections,
  recentJobs,
  openSlotsNext14Days = [],
  onRefresh,
  onNavigateTab,
}: AutopilotQueueTabProps) {
  const [isRebalancing, setIsRebalancing] = useState(false);
  const [publishingPostId, setPublishingPostId] = useState<string | null>(null);
  const [retryingPostId, setRetryingPostId] = useState<string | null>(null);
  const [deletingPostId, setDeletingPostId] = useState<string | null>(null);
  const [postToDelete, setPostToDelete] = useState<SocialPostRecord | null>(null);
  const [postToPublish, setPostToPublish] = useState<{
    post: SocialPostRecord;
    targets: PublishablePlatform[];
  } | null>(null);
  const [selectedDateStr, setSelectedDateStr] = useState<string | null>(null);

  const [calendarMonth, setCalendarMonth] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });

  const queuedPosts = [...posts]
    .filter(
      (p) => p.status !== "posted" && (p.reviewStatus === "approved" || p.autoPublish),
    )
    .sort((a, b) => {
      const da = a.scheduledFor ? new Date(a.scheduledFor).getTime() : Infinity;
      const dbTime = b.scheduledFor ? new Date(b.scheduledFor).getTime() : Infinity;
      return da - dbTime;
    });

  const publishedPosts = [...posts]
    .filter((p) => p.status === "posted" || p.reviewStatus === "published")
    .sort((a, b) => {
      const da = a.postedAt ? new Date(a.postedAt).getTime() : 0;
      const dbTime = b.postedAt ? new Date(b.postedAt).getTime() : 0;
      return dbTime - da;
    })
    .slice(0, 12);

  const cadenceDays = profile.cadenceDays?.length ? profile.cadenceDays : [1, 3, 5, 0];
  const cadenceLabel = WEEKDAY_OPTIONS.filter((w) => cadenceDays.includes(w.day))
    .map((w) => w.short)
    .join(" · ");

  const handleRebalance = async () => {
    setIsRebalancing(true);
    try {
      const res = await rebalanceAutopilotQueueServerFn();
      await onRefresh();
      toast.success(
        res.rebalancedCount > 0
          ? `Rebalanced ${res.rebalancedCount} queued post(s) across your cadence.`
          : "No approved posts in queue to rebalance.",
      );
    } catch {
      toast.error("Could not rebalance queue");
    } finally {
      setIsRebalancing(false);
    }
  };

  const requestPublishNow = (post: SocialPostRecord) => {
    if (!post.videoUrl) {
      toast.error("No video attached to this post.");
      return;
    }
    const connectedSet = new Set(connections.map((c) => c.platform));
    const targets = (post.platforms ?? []).filter(
      (p): p is PublishablePlatform =>
        PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform) &&
        connectedSet.has(p as PublishablePlatform),
    );
    if (targets.length === 0) {
      toast.error("Connect at least one target channel in Tracks & Settings first.");
      return;
    }
    setPostToPublish({ post, targets });
  };

  const confirmPublishNow = async () => {
    if (!postToPublish) return;
    const { post, targets } = postToPublish;
    setPublishingPostId(post.id);
    try {
      const res = await publishPostNowServerFn({
        data: { postId: post.id, platforms: targets },
      });
      await onRefresh();
      setPostToPublish(null);
      if (res.allSucceeded) {
        toast.success(`Published "${post.title}" live!`);
      } else if (res.anySucceeded) {
        toast.success("Published to connected channels (see per-channel status).");
      } else {
        const firstErr = Object.values(res.deliveries).find((d) => d?.error)?.error;
        toast.error(firstErr || "Publishing failed");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publishing failed");
    } finally {
      setPublishingPostId(null);
    }
  };

  const handleRetryFailed = async (postId: string) => {
    setRetryingPostId(postId);
    try {
      await retryFailedPublishServerFn({ data: { postId } });
      await onRefresh();
      toast.success("Queued retry job in background worker.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not queue retry");
    } finally {
      setRetryingPostId(null);
    }
  };

  const handleSendToReview = async (postId: string) => {
    try {
      await updateReviewPostServerFn({
        data: { postId, reviewStatus: "needs_review", autoPublish: false },
      });
      await onRefresh();
      toast.success("Moved back to Review Inbox");
      onNavigateTab("create");
    } catch {
      toast.error("Could not move post back to review");
    }
  };

  const confirmDeletePost = async () => {
    if (!postToDelete) return;
    setDeletingPostId(postToDelete.id);
    try {
      await deleteSocialPostServerFn({ data: { id: postToDelete.id } });
      await onRefresh();
      setPostToDelete(null);
      toast.success("Removed post from queue");
    } catch {
      toast.error("Could not delete post");
    } finally {
      setDeletingPostId(null);
    }
  };

  // Calendar grid computation
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  const firstDayOfWeek = (new Date(year, month, 1).getDay() + 6) % 7; // Mon = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const calendarCells: Array<{ dateStr: string; dayNumber: number; weekday: number } | null> = [];
  for (let i = 0; i < firstDayOfWeek; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const pad = (n: number) => String(n).padStart(2, "0");
    const dt = new Date(year, month, d);
    calendarCells.push({
      dateStr: `${year}-${pad(month + 1)}-${pad(d)}`,
      dayNumber: d,
      weekday: dt.getDay(),
    });
  }

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();

  const getPostsForDate = (dateStr: string) =>
    posts.filter((p) => {
      if (!p.scheduledFor) return false;
      const dt = new Date(p.scheduledFor);
      const pStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
      return pStr === dateStr;
    });

  const selectedDayPosts = selectedDateStr ? getPostsForDate(selectedDateStr) : [];

  return (
    <div className="space-y-6">
      {/* ====================================================================
          1. AUTOPILOT CADENCE STRIP
          ==================================================================== */}
      <section className="flex flex-wrap items-center justify-between gap-3 border border-border/75 bg-card/55 p-4 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/18 text-violet-200">
              <IconCalendarClock className="size-4.5" />
            </div>
            <div>
              <p className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                Active Cadence ({profile.timezone || "Europe/Paris"})
              </p>
              <p className="text-sm font-bold text-foreground">
                {cadenceLabel} @ {profile.cadenceTime || "18:00"}
              </p>
            </div>
          </div>

          <div className="hidden h-7 w-px bg-border/60 sm:block" />

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="text-xs">
              {queuedPosts.length} Queued
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "text-xs",
                profile.avoidConsecutiveTrack !== false
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "text-muted-foreground",
              )}
            >
              Track Rotation: {profile.avoidConsecutiveTrack !== false ? "ON" : "OFF"}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            onClick={() => onNavigateTab("vault")}
            title="Pair B-Roll Vault clips with unused track drops to fill open cadence slots"
          >
            <IconSparkles className="size-3.5" />
            <span>
              Fill Next 2 Weeks
              {openSlotsNext14Days.length > 0 ? ` (${openSlotsNext14Days.length})` : ""}
            </span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={isRebalancing || queuedPosts.length === 0}
            onClick={handleRebalance}
          >
            <IconArrowsShuffle className={cn("size-3.5", isRebalancing && "animate-spin")} />
            <span>{isRebalancing ? "Rebalancing..." : "Rebalance Queue"}</span>
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => onNavigateTab("settings", "cadence")}
          >
            Edit Cadence
          </Button>
        </div>
      </section>

      {/* ====================================================================
          2. UPCOMING AUTOPILOT FEED
          ==================================================================== */}
      <section className="space-y-3 border border-border/75 bg-card/45 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-foreground">
              Upcoming Drops ({queuedPosts.length})
            </h2>
            <p className="text-xs text-muted-foreground">
              Approved clips publish automatically on schedule with retry backoff.
            </p>
          </div>
          <Button size="xs" onClick={() => onNavigateTab("create")}>
            <IconPlus className="size-3.5" />
            <span>Drop New Clip</span>
          </Button>
        </div>

        {queuedPosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-border/70 bg-background/40 px-4 py-9 text-center">
            <div className="flex size-10 items-center justify-center border border-border/70 bg-card/60 text-muted-foreground">
              <IconCalendarClock className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">No upcoming clips queued</p>
              <p className="max-w-md text-xs text-muted-foreground">
                Drop clips in Create &amp; Review and approve them to fill your weekly schedule
                automatically.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" onClick={() => onNavigateTab("vault")}>
                <IconFolder className="size-4" />
                <span>Fill Next 2 Weeks from Vault</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => onNavigateTab("create")}>
                Go to Create &amp; Review
              </Button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border/60 border border-border/75 bg-background/75">
            {queuedPosts.map((post) => {
              const track = catalog.find((c) => c.id === post.catalogItemId);
              const targets = (post.platforms ?? []).filter((p): p is PublishablePlatform =>
                PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
              );
              const hasFailure = targets.some(
                (p) => post.platformDeliveries?.[p]?.status === "failed",
              );
              const firstError = targets
                .map((p) => post.platformDeliveries?.[p]?.error)
                .find(Boolean);
              const isPublishing = publishingPostId === post.id;
              const isRetrying = retryingPostId === post.id;

              return (
                <div
                  key={post.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 transition-colors hover:bg-card/50"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {post.thumbnailUrl ? (
                      <img
                        src={post.thumbnailUrl}
                        alt={post.title}
                        className="h-14 w-9 shrink-0 border border-border/80 bg-black object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-9 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/15 text-violet-200">
                        <IconVideo className="size-4.5" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-bold text-foreground">
                          {post.title}
                        </span>
                        {post.editRecipe?.autopilotEvaluation?.approved ? (
                          <span className="inline-flex items-center border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[0.64rem] font-semibold text-emerald-300">
                            Auto-Approved
                          </span>
                        ) : null}
                        {track ? (
                          <span className="inline-flex items-center gap-1 border border-border/65 bg-card/65 px-1.5 py-0.5 text-[0.64rem] text-muted-foreground">
                            <IconDisc className="size-3 text-violet-300" />
                            <span>{track.title}</span>
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        <span className="font-medium text-foreground/85">
                          {formatSlot(post.scheduledFor)}
                        </span>
                        {post.captionEn ? ` • ${post.captionEn}` : ""}
                      </p>
                      {hasFailure && firstError ? (
                        <p className="flex items-center gap-1 text-[0.7rem] text-rose-300">
                          <IconAlertTriangle className="size-3.5 shrink-0" />
                          <span className="truncate">{firstError}</span>
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1">
                      {targets.map((p) => {
                        const meta = PLATFORM_META[p];
                        const deliv = post.platformDeliveries?.[p];
                        const stMeta = deliv ? DELIVERY_STATUS_META[deliv.status] : null;
                        return (
                          <span
                            key={p}
                            title={`${meta.label}${deliv?.error ? `: ${deliv.error}` : stMeta ? ` (${stMeta.label})` : ""}`}
                            className={cn(
                              "inline-flex items-center gap-1 border px-2 py-0.5 text-[0.66rem] font-medium",
                              meta.badgeClass,
                            )}
                          >
                            <meta.Icon className="size-3" />
                            <span className="hidden sm:inline">{meta.shortLabel}</span>
                            {stMeta ? (
                              <span className={cn("size-1.5 rounded-full", stMeta.dotClass)} />
                            ) : null}
                          </span>
                        );
                      })}
                    </div>

                    {hasFailure ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isRetrying}
                        onClick={() => void handleRetryFailed(post.id)}
                      >
                        <IconRefresh className={cn("size-3.5", isRetrying && "animate-spin")} />
                        <span>Retry</span>
                      </Button>
                    ) : null}

                    <Button
                      size="xs"
                      disabled={isPublishing}
                      onClick={() => requestPublishNow(post)}
                    >
                      {isPublishing ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconRocket className="size-3.5" />
                      )}
                      <span>Publish Now</span>
                    </Button>

                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => void handleSendToReview(post.id)}
                      aria-label="Move back to Review Inbox"
                      title="Move back to Review Inbox to edit"
                    >
                      <IconArrowBackUp className="size-3.5" />
                    </Button>

                    <Button
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => setPostToDelete(post)}
                      aria-label="Delete post"
                      title="Delete post"
                    >
                      <IconTrash className="size-3.5 text-destructive" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ====================================================================
          3. COMPACT MONTHLY CADENCE CALENDAR
          ==================================================================== */}
      <section className="space-y-3 border border-border/75 bg-card/45 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <IconCalendar className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-bold text-foreground sm:text-base">
                {calendarMonth.toLocaleString(undefined, { month: "long", year: "numeric" })}
              </h3>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.68rem] text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="size-2 bg-primary inline-block" /> Scheduled
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-2 bg-emerald-400 inline-block" /> Posted
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-2 bg-amber-400 inline-block" /> In Review
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-violet-400/70 inline-block" /> Open
                  cadence slot
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="icon-xs"
              variant="outline"
              aria-label="Previous month"
              onClick={() => {
                setSelectedDateStr(null);
                setCalendarMonth(new Date(year, month - 1, 1));
              }}
            >
              <IconChevronLeft className="size-4" />
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={isCurrentMonth}
              onClick={() => {
                const n = new Date();
                setSelectedDateStr(null);
                setCalendarMonth(new Date(n.getFullYear(), n.getMonth(), 1));
              }}
            >
              Today
            </Button>
            <Button
              size="icon-xs"
              variant="outline"
              aria-label="Next month"
              onClick={() => {
                setSelectedDateStr(null);
                setCalendarMonth(new Date(year, month + 1, 1));
              }}
            >
              <IconChevronRight className="size-4" />
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-7 border-b border-border/60 pb-1.5 text-center text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {calendarCells.map((cell, idx) => {
            if (!cell) {
              return <div key={`e-${idx}`} className="min-h-14 bg-background/15 sm:min-h-20" />;
            }

            const dayPosts = getPostsForDate(cell.dateStr);
            const isToday = cell.dateStr === todayStr;
            const isCadenceDay = cadenceDays.includes(cell.weekday);
            const isSelected = selectedDateStr === cell.dateStr;

            return (
              <button
                key={cell.dateStr}
                type="button"
                onClick={() =>
                  setSelectedDateStr((prev) => (prev === cell.dateStr ? null : cell.dateStr))
                }
                className={cn(
                  "flex min-h-14 cursor-pointer flex-col justify-between border p-1.5 text-left transition-colors sm:min-h-20",
                  isSelected
                    ? "border-violet-300 bg-primary/20"
                    : isToday
                      ? "border-violet-400/80 bg-primary/14"
                      : isCadenceDay
                        ? "border-violet-400/30 bg-background/65 hover:border-violet-400/60"
                        : "border-border/45 bg-background/30 hover:border-border/80",
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={cn(
                      "text-[0.7rem] font-bold tabular-nums",
                      isToday ? "text-violet-300" : "text-muted-foreground",
                    )}
                  >
                    {cell.dayNumber}
                  </span>
                  {isCadenceDay && dayPosts.length === 0 ? (
                    <span
                      className="size-1.5 rounded-full bg-violet-400/70"
                      title="Open cadence slot"
                    />
                  ) : null}
                </div>

                {/* Mobile compact dots */}
                {dayPosts.length > 0 ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1 sm:hidden">
                    {dayPosts.slice(0, 3).map((p) => (
                      <span
                        key={p.id}
                        className={cn(
                          "size-2 rounded-full",
                          p.status === "posted"
                            ? "bg-emerald-400"
                            : p.reviewStatus === "approved"
                              ? "bg-violet-400"
                              : "bg-amber-400",
                        )}
                      />
                    ))}
                    {dayPosts.length > 3 ? (
                      <span className="text-[0.58rem] text-muted-foreground">
                        +{dayPosts.length - 3}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* Desktop / tablet title pills */}
                <div className="mt-1 hidden w-full space-y-0.5 sm:block">
                  {dayPosts.slice(0, 2).map((p) => (
                    <div
                      key={p.id}
                      title={p.title}
                      className={cn(
                        "truncate border px-1 py-0.5 text-[0.62rem] font-medium",
                        p.status === "posted"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                          : p.reviewStatus === "approved"
                            ? "border-violet-400/45 bg-primary/20 text-foreground"
                            : "border-amber-500/40 bg-amber-500/15 text-amber-200",
                      )}
                    >
                      {p.title}
                    </div>
                  ))}
                  {dayPosts.length > 2 ? (
                    <span className="block text-[0.6rem] text-muted-foreground">
                      +{dayPosts.length - 2} more
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Day Details Drawer (works on mobile & desktop) */}
        {selectedDateStr ? (
          <div className="space-y-2 border border-violet-400/35 bg-background/80 p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-foreground">
                {new Date(`${selectedDateStr}T12:00:00`).toLocaleDateString(undefined, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}{" "}
                ({selectedDayPosts.length})
              </p>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Close day details"
                onClick={() => setSelectedDateStr(null)}
              >
                <IconX className="size-3.5" />
              </Button>
            </div>
            {selectedDayPosts.length === 0 ? (
              <p className="text-xs text-muted-foreground">No posts scheduled on this day.</p>
            ) : (
              <div className="space-y-1.5">
                {selectedDayPosts.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 border border-border/60 bg-card/50 px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">{p.title}</p>
                      <p className="text-[0.68rem] text-muted-foreground">
                        {formatSlot(p.scheduledFor)}
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[0.65rem]",
                        p.status === "posted"
                          ? "border-emerald-500/40 text-emerald-300"
                          : p.reviewStatus === "approved"
                            ? "border-violet-400/40 text-violet-200"
                            : "border-amber-500/40 text-amber-200",
                      )}
                    >
                      {p.status === "posted"
                        ? "Posted"
                        : p.reviewStatus === "approved"
                          ? "Scheduled"
                          : "In Review"}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* ====================================================================
          4. RECENTLY PUBLISHED & WORKER JOBS (2-COLUMN)
          ==================================================================== */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3 border border-border/75 bg-card/45 p-4">
          <h3 className="text-sm font-bold text-foreground">
            Recently Published ({publishedPosts.length})
          </h3>
          {publishedPosts.length === 0 ? (
            <p className="text-xs text-muted-foreground">No published posts yet.</p>
          ) : (
            <div className="space-y-2">
              {publishedPosts.map((post) => (
                <div
                  key={post.id}
                  className="flex items-center justify-between gap-2 border border-border/55 bg-background/65 p-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{post.title}</p>
                    <p className="text-[0.68rem] text-muted-foreground">
                      <IconCheck className="mr-1 inline size-3 text-emerald-400" />
                      {formatSlot(post.postedAt || post.scheduledFor)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {PUBLISHABLE_PLATFORMS.map((p) => {
                      const d = post.platformDeliveries?.[p];
                      if (!d || (d.status !== "published" && d.status !== "inbox_ready")) {
                        return null;
                      }
                      const meta = PLATFORM_META[p];
                      if (d.externalUrl) {
                        return (
                          <a
                            key={p}
                            href={d.externalUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`View on ${meta.label}`}
                            title={`View on ${meta.label}`}
                            className={cn(
                              "inline-flex items-center gap-1 border px-1.5 py-0.5 text-[0.66rem] transition-opacity hover:opacity-80",
                              meta.badgeClass,
                            )}
                          >
                            <meta.Icon className="size-3" />
                            <IconExternalLink className="size-2.5" />
                          </a>
                        );
                      }
                      return (
                        <span
                          key={p}
                          title={`${meta.label}: ${DELIVERY_STATUS_META[d.status].label}`}
                          className={cn(
                            "inline-flex items-center gap-1 border px-1.5 py-0.5 text-[0.66rem]",
                            meta.badgeClass,
                          )}
                        >
                          <meta.Icon className="size-3" />
                          <span>{d.status === "inbox_ready" ? "Inbox" : "Live"}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3 border border-border/75 bg-card/45 p-4">
          <h3 className="text-sm font-bold text-foreground">
            Worker Activity ({recentJobs.length})
          </h3>
          {recentJobs.length === 0 ? (
            <p className="text-xs text-muted-foreground">No background jobs yet.</p>
          ) : (
            <div className="space-y-1.5">
              {recentJobs.slice(0, 8).map((job) => {
                const typeLabel = JOB_TYPE_LABELS[job.jobType] ?? job.jobType.replace(/_/g, " ");
                const timeAgo = formatRelativeTime(job.completedAt || job.updatedAt || job.createdAt);
                return (
                  <div
                    key={job.id}
                    className="flex items-center justify-between gap-2 border border-border/55 bg-background/65 px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        <span className="font-semibold text-violet-300">{typeLabel}</span>
                        {" — "}
                        <span>{job.stageLabel}</span>
                      </p>
                      <div className="flex items-center gap-2 text-[0.68rem] text-muted-foreground">
                        {timeAgo ? <span>{timeAgo}</span> : null}
                        {job.error ? (
                          <span className="truncate text-rose-300">{job.error}</span>
                        ) : null}
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0 text-[0.64rem] capitalize",
                        job.status === "succeeded"
                          ? "border-emerald-500/40 text-emerald-300"
                          : job.status === "failed"
                            ? "border-rose-500/40 text-rose-300"
                            : "border-amber-500/40 text-amber-200",
                      )}
                    >
                      {job.status} {job.status === "running" ? `${job.progress}%` : ""}
                    </Badge>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Confirmation Dialogs */}
      <ConfirmActionDialog
        open={Boolean(postToDelete)}
        onOpenChange={(open) => !open && setPostToDelete(null)}
        title="Delete scheduled post?"
        description={`"${postToDelete?.title || "This post"}" will be permanently removed from your Autopilot Queue and will not publish.`}
        confirmLabel="Delete Post"
        variant="destructive"
        isPending={Boolean(deletingPostId)}
        onConfirm={confirmDeletePost}
      />

      <ConfirmActionDialog
        open={Boolean(postToPublish)}
        onOpenChange={(open) => !open && setPostToPublish(null)}
        title="Publish live right now?"
        description={
          postToPublish
            ? `This will immediately upload "${postToPublish.post.title}" to ${postToPublish.targets
                .map((p) => PLATFORM_META[p].label)
                .join(", ")} instead of waiting for ${formatSlot(postToPublish.post.scheduledFor)}.`
            : ""
        }
        confirmLabel="Publish Now"
        variant="default"
        isPending={Boolean(publishingPostId)}
        onConfirm={confirmPublishNow}
      />
    </div>
  );
}
