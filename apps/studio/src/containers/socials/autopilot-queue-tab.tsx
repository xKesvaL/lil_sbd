import {
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowsShuffle,
  IconCalendar,
  IconCalendarClock,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDisc,
  IconExternalLink,
  IconFolder,
  IconLoader2,
  IconPhoto,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSparkles,
  IconTrash,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  PublishablePlatform,
  SocialPlatform,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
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
  formatStudioDateTime,
  formatStudioInputDateTime,
  getStudioDateKey,
  getStudioTimeZone,
  isBrowserTimezoneDifferent,
  JOB_TYPE_LABELS,
  parseStudioDateTimeLocalToIso,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  resolveDisplayPlatforms,
  type ReleasesSection,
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
  onNavigateTab: (
    tab: "create" | "vault" | "releases" | "settings",
    section?: SettingsSection | ReleasesSection,
  ) => void;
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
  const studioTz = getStudioTimeZone(profile.timezone);
  const [showTzMismatchBadge, setShowTzMismatchBadge] = useState(false);

  useEffect(() => {
    setShowTzMismatchBadge(isBrowserTimezoneDifferent(studioTz));
  }, [studioTz]);

  const [isRebalancing, setIsRebalancing] = useState(false);
  const [isRefreshingJobs, setIsRefreshingJobs] = useState(false);
  const [publishingPostId, setPublishingPostId] = useState<string | null>(null);
  const [retryingPostId, setRetryingPostId] = useState<string | null>(null);
  const [movingPostId, setMovingPostId] = useState<string | null>(null);
  const [reschedulingPostId, setReschedulingPostId] = useState<string | null>(null);
  const [deletingPostId, setDeletingPostId] = useState<string | null>(null);
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [slotDraftByPostId, setSlotDraftByPostId] = useState<Record<string, string>>({});
  const [showAllJobs, setShowAllJobs] = useState(false);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [postToDelete, setPostToDelete] = useState<SocialPostRecord | null>(null);
  const [postToPublish, setPostToPublish] = useState<{
    post: SocialPostRecord;
    targets: Array<PublishablePlatform | "instagram_story">;
  } | null>(null);
  const [selectedDateStr, setSelectedDateStr] = useState<string | null>(null);

  const [calendarMonth, setCalendarMonth] = useState(() => {
    const todayParts = getStudioDateKey(new Date(), studioTz).split("-");
    const y = Number(todayParts[0]) || new Date().getUTCFullYear();
    const m = (Number(todayParts[1]) || new Date().getUTCMonth() + 1) - 1;
    return new Date(Date.UTC(y, m, 1, 12, 0, 0));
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

  // Auto-poll worker activity while any background job or delivery is actively running
  const hasLiveWorkerActivity =
    recentJobs.some((j) => j.status === "running" || j.status === "queued") ||
    queuedPosts.some((p) =>
      Object.values(p.platformDeliveries ?? {}).some((d) => d?.status === "publishing"),
    );

  useEffect(() => {
    if (!hasLiveWorkerActivity) return;
    const timer = setInterval(() => {
      void onRefresh();
    }, 4500);
    return () => clearInterval(timer);
  }, [hasLiveWorkerActivity, onRefresh]);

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
    const isStoryPost = (post.platforms ?? []).includes("instagram_story");
    if (!post.videoUrl && !(isStoryPost && post.thumbnailUrl)) {
      toast.error(
        isStoryPost ? "No Story image attached to this post." : "No video attached to this post.",
      );
      return;
    }
    const connectedSet = new Set(connections.map((c) => c.platform));
    const allLinkedTargets: Array<PublishablePlatform | "instagram_story"> = isStoryPost
      ? connectedSet.has("instagram_reels")
        ? ["instagram_story"]
        : []
      : (post.platforms ?? []).filter(
          (p): p is PublishablePlatform =>
            PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform) &&
            connectedSet.has(p as PublishablePlatform),
        );
    const pendingTargets = allLinkedTargets.filter((p) => {
      const st = post.platformDeliveries?.[p]?.status;
      return st !== "published" && st !== "inbox_ready";
    });
    const targets = pendingTargets.length > 0 ? pendingTargets : allLinkedTargets;
    if (targets.length === 0) {
      toast.error("Connect at least one target channel in Settings first.", {
        action: {
          label: "Open Channel Settings",
          onClick: () => onNavigateTab("settings", "channels"),
        },
      });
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
        const liveLabels = targets.map((p) => PLATFORM_META[p].shortLabel).join(", ");
        toast.success(`Published "${post.title}" to ${liveLabels}!`);
      } else if (res.anySucceeded) {
        const succeededLabels = targets
          .filter((p) => {
            const st = res.deliveries[p]?.status;
            return st === "published" || st === "inbox_ready";
          })
          .map((p) => PLATFORM_META[p].shortLabel);
        const failedDetails = targets
          .filter((p) => res.deliveries[p]?.status === "failed")
          .map((p) => `${PLATFORM_META[p].shortLabel}: ${res.deliveries[p]?.error || "Failed"}`);
        toast.warning(
          `Published to ${succeededLabels.join(", ")}, but failed on ${failedDetails.join(" • ")}`,
          { duration: 9000 },
        );
      } else {
        const failedDetails = targets
          .map((p) =>
            res.deliveries[p]?.error
              ? `${PLATFORM_META[p].shortLabel}: ${res.deliveries[p]?.error}`
              : null,
          )
          .filter(Boolean);
        toast.error(failedDetails.join(" • ") || "Publishing failed", { duration: 8000 });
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
    setMovingPostId(postId);
    try {
      await updateReviewPostServerFn({
        data: { postId, reviewStatus: "needs_review", autoPublish: false },
      });
      await onRefresh();
      toast.success("Moved back to Review Inbox", {
        action: {
          label: "Open in Review →",
          onClick: () => onNavigateTab("create"),
        },
      });
    } catch {
      toast.error("Could not move post back to review");
    } finally {
      setMovingPostId(null);
    }
  };

  const handleSaveReschedule = async (post: SocialPostRecord) => {
    const raw = slotDraftByPostId[post.id];
    if (!raw) return;
    const iso = parseStudioDateTimeLocalToIso(raw, studioTz);
    if (!iso) {
      toast.error("Choose a valid date and time.");
      return;
    }
    setReschedulingPostId(post.id);
    try {
      await updateReviewPostServerFn({
        data: { postId: post.id, scheduledFor: iso },
      });
      await onRefresh();
      toast.success(`Rescheduled to ${formatStudioDateTime(iso, studioTz)}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update schedule");
    } finally {
      setReschedulingPostId(null);
    }
  };

  const toggleExpandPost = (post: SocialPostRecord) => {
    setExpandedPostId((prev) => {
      const next = prev === post.id ? null : post.id;
      if (next === post.id && !slotDraftByPostId[post.id]) {
        setSlotDraftByPostId((drafts) => ({
          ...drafts,
          [post.id]: formatStudioInputDateTime(post.scheduledFor, studioTz),
        }));
      }
      return next;
    });
  };

  const jumpToPostPreview = (post: SocialPostRecord) => {
    if (!slotDraftByPostId[post.id]) {
      setSlotDraftByPostId((drafts) => ({
        ...drafts,
        [post.id]: formatStudioInputDateTime(post.scheduledFor, studioTz),
      }));
    }
    setExpandedPostId(post.id);
    setTimeout(() => {
      document.getElementById(`queue-post-${post.id}`)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 60);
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

  // Calendar grid computation (aligned strictly to studioTz, UTC-anchored for SSR determinism)
  const year = calendarMonth.getUTCFullYear();
  const month = calendarMonth.getUTCMonth();
  const firstDayOfWeek = (new Date(Date.UTC(year, month, 1, 12, 0, 0)).getUTCDay() + 6) % 7; // Mon = 0
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0, 12, 0, 0)).getUTCDate();
  const calendarCells: Array<{ dateStr: string; dayNumber: number; weekday: number } | null> = [];
  for (let i = 0; i < firstDayOfWeek; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const pad = (n: number) => String(n).padStart(2, "0");
    const dt = new Date(Date.UTC(year, month, d, 12, 0, 0));
    calendarCells.push({
      dateStr: `${year}-${pad(month + 1)}-${pad(d)}`,
      dayNumber: d,
      weekday: dt.getUTCDay(),
    });
  }

  const todayStr = getStudioDateKey(new Date(), studioTz);
  const [todayY, todayM] = todayStr.split("-").map(Number);
  const isCurrentMonth =
    year === todayY && month === (todayM ? todayM - 1 : new Date().getUTCMonth());

  const getCalendarDateForPost = (p: SocialPostRecord) =>
    p.status === "posted" || p.reviewStatus === "published"
      ? p.postedAt || p.scheduledFor
      : p.scheduledFor;

  const getPostsForDate = (dateStr: string) =>
    posts.filter((p) => {
      const effectiveDate = getCalendarDateForPost(p);
      if (!effectiveDate) return false;
      return getStudioDateKey(effectiveDate, studioTz) === dateStr;
    });

  const selectedDayPosts = selectedDateStr ? getPostsForDate(selectedDateStr) : [];
  const selectedDayIsCadence = selectedDateStr
    ? cadenceDays.includes(new Date(`${selectedDateStr}T12:00:00Z`).getUTCDay())
    : false;
  const visibleJobs = showAllJobs ? recentJobs : recentJobs.slice(0, 8);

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
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Active Cadence ({studioTz})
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
            {showTzMismatchBadge ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-200"
              >
                Times in {studioTz}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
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
            size="sm"
            variant="outline"
            disabled={isRebalancing || queuedPosts.length === 0}
            onClick={handleRebalance}
          >
            <IconArrowsShuffle className={cn("size-3.5", isRebalancing && "animate-spin")} />
            <span>{isRebalancing ? "Rebalancing..." : "Rebalance Queue"}</span>
          </Button>
          <Button
            size="sm"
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
              Click any scheduled item to preview video/captions or adjust its slot without
              unapproving.
            </p>
          </div>
          <Button size="sm" onClick={() => onNavigateTab("create")}>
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
              const isStoryPost = (post.platforms ?? []).includes("instagram_story");
              const displayPlatforms = resolveDisplayPlatforms(post.platforms ?? []);
              const failedPlatforms = displayPlatforms
                .map((p) => ({ platform: p, deliv: post.platformDeliveries?.[p] }))
                .filter((x) => x.deliv?.status === "failed");
              const hasFailure = failedPlatforms.length > 0;
              const isPublishing = publishingPostId === post.id;
              const isRetrying = retryingPostId === post.id;
              const isMoving = movingPostId === post.id;
              const isRescheduling = reschedulingPostId === post.id;
              const isExpanded = expandedPostId === post.id;

              return (
                <div
                  key={post.id}
                  id={`queue-post-${post.id}`}
                  className="transition-colors hover:bg-card/40"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                    <button
                      type="button"
                      onClick={() => toggleExpandPost(post)}
                      aria-expanded={isExpanded}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none"
                    >
                      {post.thumbnailUrl ? (
                        <img
                          src={post.thumbnailUrl}
                          alt={post.title}
                          className="h-14 w-9 shrink-0 border border-border/80 bg-black object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-9 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/15 text-violet-200">
                          {isStoryPost ? (
                            <IconPhoto className="size-4.5" />
                          ) : (
                            <IconVideo className="size-4.5" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-foreground">
                            {post.title}
                          </span>
                          <IconChevronDown
                            className={cn(
                              "size-3.5 shrink-0 text-muted-foreground transition-transform",
                              isExpanded && "rotate-180 text-violet-300",
                            )}
                          />
                          {post.editRecipe?.autopilotEvaluation?.approved ? (
                            <span className="inline-flex items-center border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[0.68rem] font-semibold text-emerald-300">
                              Auto-Approved
                            </span>
                          ) : null}
                          {track ? (
                            <span className="inline-flex items-center gap-1 border border-border/65 bg-card/65 px-1.5 py-0.5 text-[0.68rem] text-muted-foreground">
                              <IconDisc className="size-3 text-violet-300" />
                              <span>{track.title}</span>
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          <span className="font-medium text-foreground/85">
                            {formatStudioDateTime(post.scheduledFor, studioTz)}
                          </span>
                          {post.captionEn ? ` • ${post.captionEn}` : ""}
                        </p>
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1">
                        {displayPlatforms.map((p: SocialPlatform) => {
                          const meta = PLATFORM_META[p];
                          const deliv = post.platformDeliveries?.[p];
                          const stMeta = deliv ? DELIVERY_STATUS_META[deliv.status] : null;
                          return (
                            <span
                              key={p}
                              title={`${meta.label}${deliv?.error ? `: ${deliv.error}` : stMeta ? ` (${stMeta.label})` : ""}`}
                              className={cn(
                                "inline-flex items-center gap-1 border px-2 py-0.5 text-xs font-medium",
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
                          size="sm"
                          disabled={isRetrying}
                          onClick={() => void handleRetryFailed(post.id)}
                        >
                          <IconRefresh className={cn("size-3.5", isRetrying && "animate-spin")} />
                          <span>Retry</span>
                        </Button>
                      ) : null}

                      <Button
                        size="sm"
                        variant="outline"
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

                      <div className="flex items-center gap-1.5">
                        {isStoryPost ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => onNavigateTab("releases", "stories")}
                            title="Open Promo Story Studio"
                          >
                            <span>Story Studio</span>
                          </Button>
                        ) : (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={isMoving}
                            onClick={() => void handleSendToReview(post.id)}
                            aria-label="Unapprove & Edit in Review"
                            title="Unapprove & Edit in Review"
                          >
                            {isMoving ? (
                              <IconLoader2 className="size-4 animate-spin" />
                            ) : (
                              <IconArrowBackUp className="size-4" />
                            )}
                          </Button>
                        )}
                        <span aria-hidden="true" className="h-4 w-px bg-border/60" />
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => setPostToDelete(post)}
                          aria-label="Delete scheduled post"
                          title="Delete post"
                          className="hover:bg-destructive/15"
                        >
                          <IconTrash className="size-4 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Inline Full Error Details for Failed Platforms (no truncation or hover-only tooltips) */}
                  {hasFailure ? (
                    <div className="mx-3.5 mb-3 space-y-1.5 border border-rose-500/45 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                      {failedPlatforms.map(({ platform, deliv }) => (
                        <div
                          key={platform}
                          className="flex flex-wrap items-start justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-rose-100">
                              <IconAlertTriangle className="mr-1 inline size-3.5 text-rose-300" />
                              {PLATFORM_META[platform].label} failed:
                            </span>{" "}
                            <span className="break-words">
                              {deliv?.error || "Unknown publishing error"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* Expandable Preview & Direct Slot Reschedule Drawer */}
                  {isExpanded ? (
                    <div className="grid gap-4 border-t border-border/55 bg-card/35 p-4 md:grid-cols-[180px_1fr]">
                      <div className="mx-auto aspect-9/16 w-40 overflow-hidden border border-border/80 bg-black">
                        {isStoryPost && post.thumbnailUrl ? (
                          <img
                            src={post.thumbnailUrl}
                            alt={post.title}
                            className="size-full object-cover"
                          />
                        ) : post.videoUrl ? (
                          <video
                            src={post.videoUrl}
                            poster={post.thumbnailUrl ?? undefined}
                            controls
                            playsInline
                            preload="metadata"
                            className="size-full object-cover"
                          />
                        ) : (
                          <div className="flex size-full items-center justify-center text-xs text-muted-foreground">
                            No preview
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 space-y-3">
                        <div className="space-y-1">
                          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            Caption &amp; Hashtags
                          </p>
                          <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                            {post.captionEn || post.captionFr || "(No caption — image Story)"}
                          </p>
                          {post.hashtags && post.hashtags.length > 0 ? (
                            <p className="text-xs text-violet-300">{post.hashtags.join(" ")}</p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-end gap-2 border-t border-border/50 pt-3">
                          <div className="space-y-1">
                            <label
                              htmlFor={`slot-input-${post.id}`}
                              className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                            >
                              Reschedule Slot ({studioTz})
                            </label>
                            <input
                              id={`slot-input-${post.id}`}
                              type="datetime-local"
                              value={
                                slotDraftByPostId[post.id] ??
                                formatStudioInputDateTime(post.scheduledFor, studioTz)
                              }
                              onChange={(e) =>
                                setSlotDraftByPostId((prev) => ({
                                  ...prev,
                                  [post.id]: e.target.value,
                                }))
                              }
                              className="h-9 border border-border/80 bg-background/85 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                            />
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            disabled={isRescheduling}
                            onClick={() => void handleSaveReschedule(post)}
                          >
                            {isRescheduling ? (
                              <IconLoader2 className="size-3.5 animate-spin" />
                            ) : (
                              <IconCheck className="size-3.5" />
                            )}
                            <span>Update Slot</span>
                          </Button>
                          {!isStoryPost ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isMoving}
                              onClick={() => void handleSendToReview(post.id)}
                            >
                              <IconArrowBackUp className="size-3.5" />
                              <span>Unapprove &amp; Edit in Review</span>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : null}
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
                {new Intl.DateTimeFormat("en-US", {
                  timeZone: "UTC",
                  month: "long",
                  year: "numeric",
                }).format(calendarMonth)}
              </h3>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 bg-primary" /> Scheduled
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 bg-emerald-400" /> Posted
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 bg-amber-400" /> In Review
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-full border border-violet-400 bg-violet-400/35" />{" "}
                  Open cadence slot
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Previous month"
              onClick={() => {
                setSelectedDateStr(null);
                setCalendarMonth(new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)));
              }}
            >
              <IconChevronLeft className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isCurrentMonth}
              onClick={() => {
                setSelectedDateStr(null);
                setCalendarMonth(
                  new Date(Date.UTC(todayY || new Date().getUTCFullYear(), (todayM || 1) - 1, 1, 12, 0, 0)),
                );
              }}
            >
              Today
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Next month"
              onClick={() => {
                setSelectedDateStr(null);
                setCalendarMonth(new Date(Date.UTC(year, month + 1, 1, 12, 0, 0)));
              }}
            >
              <IconChevronRight className="size-4" />
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-7 border-b border-border/60 pb-1.5 text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground">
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
            const formattedDayLabel = new Intl.DateTimeFormat("en-US", {
              timeZone: "UTC",
              weekday: "long",
              month: "long",
              day: "numeric",
            }).format(new Date(`${cell.dateStr}T12:00:00Z`));
            const dayAriaLabel = `${formattedDayLabel} — ${
              dayPosts.length > 0
                ? `${dayPosts.length} post${dayPosts.length > 1 ? "s" : ""}`
                : isCadenceDay
                  ? "open cadence slot"
                  : "no posts"
            }`;

            return (
              <button
                key={cell.dateStr}
                type="button"
                aria-label={dayAriaLabel}
                aria-pressed={isSelected}
                onClick={() =>
                  setSelectedDateStr((prev) => (prev === cell.dateStr ? null : cell.dateStr))
                }
                className={cn(
                  "flex min-h-14 cursor-pointer flex-col justify-between border p-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-violet-400/70 focus-visible:outline-none sm:min-h-20",
                  isSelected
                    ? "border-violet-300 bg-primary/20"
                    : isToday
                      ? "border-violet-400/80 bg-primary/14"
                      : isCadenceDay
                        ? "border-violet-400/30 bg-background/65 hover:border-violet-400/60"
                        : "border-border/45 bg-background/30 hover:border-border/80",
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span
                    className={cn(
                      "text-xs font-bold tabular-nums",
                      isToday ? "text-violet-300" : "text-muted-foreground",
                    )}
                  >
                    {cell.dayNumber}
                  </span>
                  {isCadenceDay && dayPosts.length === 0 ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="size-2 rounded-full border border-violet-400 bg-violet-400/35 sm:hidden"
                      />
                      <span className="hidden border border-violet-400/35 bg-violet-500/15 px-1 text-[0.58rem] font-semibold text-violet-200 sm:inline">
                        Open
                      </span>
                    </>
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
                      <span className="text-[0.62rem] text-muted-foreground">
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
                    <span className="block text-[0.62rem] text-muted-foreground">
                      +{dayPosts.length - 2} more
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>

        {/* Actionable Selected Day Details Drawer (works on mobile & desktop) */}
        {selectedDateStr ? (
          <div className="space-y-2.5 border border-violet-400/35 bg-background/80 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-foreground">
                {new Intl.DateTimeFormat("en-US", {
                  timeZone: "UTC",
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                }).format(new Date(`${selectedDateStr}T12:00:00Z`))}{" "}
                ({selectedDayPosts.length})
              </p>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Close day details"
                onClick={() => setSelectedDateStr(null)}
              >
                <IconX className="size-4" />
              </Button>
            </div>
            {selectedDayPosts.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {selectedDayIsCadence
                    ? "Open cadence slot — ready to fill."
                    : "No posts scheduled on this day."}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => onNavigateTab("vault")}>
                    <IconFolder className="size-3.5" />
                    <span>Fill from Vault</span>
                  </Button>
                  <Button size="sm" onClick={() => onNavigateTab("create")}>
                    <IconPlus className="size-3.5" />
                    <span>Drop New Clip</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {selectedDayPosts.map((p) => {
                  const isQueued =
                    p.status !== "posted" && (p.reviewStatus === "approved" || p.autoPublish);
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 border border-border/60 bg-card/50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-foreground">{p.title}</p>
                        <p className="text-xs text-muted-foreground">
                          {p.status === "posted" ? "Published " : ""}
                          {formatStudioDateTime(getCalendarDateForPost(p), studioTz)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-xs",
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
                        {isQueued ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => jumpToPostPreview(p)}
                          >
                            Preview / Reschedule
                          </Button>
                        ) : p.status !== "posted" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => onNavigateTab("create")}
                          >
                            Open Review
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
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
              {publishedPosts.map((post) => {
                const displayPlatforms = resolveDisplayPlatforms(post.platforms ?? []);
                const failedRecent = displayPlatforms
                  .map((p) => ({ platform: p, deliv: post.platformDeliveries?.[p] }))
                  .filter((x) => x.deliv?.status === "failed");

                return (
                  <div
                    key={post.id}
                    className="space-y-2 border border-border/55 bg-background/65 p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-foreground">{post.title}</p>
                        <p className="text-xs text-muted-foreground">
                          <IconCheck className="mr-1 inline size-3 text-emerald-400" />
                          {formatStudioDateTime(post.postedAt || post.scheduledFor, studioTz)}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        {displayPlatforms.map((p) => {
                          const d = post.platformDeliveries?.[p];
                          if (!d) return null;
                          const meta = PLATFORM_META[p];
                          if (d.status === "failed") {
                            return (
                              <span
                                key={p}
                                title={d.error || "Publishing failed"}
                                className="inline-flex items-center gap-1 border border-rose-500/45 bg-rose-500/15 px-1.5 py-0.5 text-xs font-medium text-rose-200"
                              >
                                <meta.Icon className="size-3" />
                                <span>Failed</span>
                              </span>
                            );
                          }
                          if (d.status !== "published" && d.status !== "inbox_ready") {
                            return null;
                          }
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
                                  "inline-flex items-center gap-1 border px-1.5 py-0.5 text-xs transition-opacity hover:opacity-80",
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
                                "inline-flex items-center gap-1 border px-1.5 py-0.5 text-xs",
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

                    {failedRecent.length > 0 ? (
                      <div className="flex flex-wrap items-start justify-between gap-2 border-t border-rose-500/30 pt-2 text-xs text-rose-200">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          {failedRecent.map(({ platform, deliv }) => (
                            <p key={platform} className="break-words">
                              <strong>{PLATFORM_META[platform].shortLabel}:</strong>{" "}
                              {deliv?.error || "Delivery failed"}
                            </p>
                          ))}
                        </div>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={retryingPostId === post.id}
                          onClick={() => void handleRetryFailed(post.id)}
                        >
                          <IconRefresh
                            className={cn("size-3", retryingPostId === post.id && "animate-spin")}
                          />
                          <span>Retry</span>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-3 border border-border/75 bg-card/45 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                Worker Activity ({recentJobs.length})
              </h3>
              {recentJobs.length > 8 ? (
                <p className="text-xs text-muted-foreground">
                  Showing {visibleJobs.length} of {recentJobs.length} recent jobs
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              {recentJobs.length > 8 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setShowAllJobs((v) => !v)}
                >
                  {showAllJobs ? "Show latest 8" : `Show all (${recentJobs.length})`}
                </Button>
              ) : null}
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label="Refresh worker activity"
                disabled={isRefreshingJobs}
                onClick={async () => {
                  setIsRefreshingJobs(true);
                  try {
                    await onRefresh();
                  } finally {
                    setIsRefreshingJobs(false);
                  }
                }}
              >
                <IconRefresh
                  className={cn(
                    "size-3.5",
                    (isRefreshingJobs || hasLiveWorkerActivity) && "animate-spin",
                  )}
                />
              </Button>
            </div>
          </div>

          {recentJobs.length === 0 ? (
            <p className="text-xs text-muted-foreground">No background jobs yet.</p>
          ) : (
            <div className="space-y-1.5">
              {visibleJobs.map((job) => {
                const typeLabel = JOB_TYPE_LABELS[job.jobType] ?? job.jobType.replace(/_/g, " ");
                const timeAgo = formatRelativeTime(job.completedAt || job.updatedAt || job.createdAt);
                const isJobExpanded = expandedJobId === job.id;
                return (
                  <div
                    key={job.id}
                    className="border border-border/55 bg-background/65 px-2.5 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-foreground">
                          <span className="font-semibold text-violet-300">{typeLabel}</span>
                          {" — "}
                          <span>{job.stageLabel}</span>
                        </p>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          {timeAgo ? <span suppressHydrationWarning>{timeAgo}</span> : null}
                          {job.error ? (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedJobId((prev) => (prev === job.id ? null : job.id))
                              }
                              className="cursor-pointer truncate text-left text-rose-300 hover:underline"
                            >
                              {isJobExpanded ? "Hide error" : job.error}
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          "shrink-0 text-xs capitalize",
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
                    {isJobExpanded && job.error ? (
                      <p className="mt-2 border-t border-rose-500/30 pt-2 font-mono text-xs break-words whitespace-pre-wrap text-rose-200">
                        {job.error}
                      </p>
                    ) : null}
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
            ? `This will immediately publish "${postToPublish.post.title}" to ${postToPublish.targets
                .map((p) => PLATFORM_META[p].label)
                .join(", ")} instead of waiting for ${formatStudioDateTime(postToPublish.post.scheduledFor, studioTz)}.`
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
