import {
  IconActivity,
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
  IconEdit,
  IconExternalLink,
  IconFolder,
  IconGripVertical,
  IconLayoutGrid,
  IconLoader2,
  IconPhoto,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSettings,
  IconShare,
  IconSparkles,
  IconTrash,
  IconVideo,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@lilsbd/ui/components/dropdown-menu";
import { Input } from "@lilsbd/ui/components/input";
import { Label } from "@lilsbd/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@lilsbd/ui/components/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@lilsbd/ui/components/sheet";
import { Textarea } from "@lilsbd/ui/components/textarea";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  PublishablePlatform,
  SocialPlatform,
  SocialPostRecord,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";
import {
  bulkShiftAutopilotQueueServerFn,
  createReviewLinkServerFn,
  deleteSocialPostServerFn,
  publishPostNowServerFn,
  rebalanceAutopilotQueueServerFn,
  retryFailedPublishServerFn,
  updateReviewPostServerFn,
} from "#/server/socials";
import { VisualGridPlanner } from "./visual-grid-planner";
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
  const [queueViewMode, setQueueViewMode] = useState<"calendar" | "grid">("calendar");
  const [calendarScale, setCalendarScale] = useState<"month" | "week">("month");
  const [weekOffset, setWeekOffset] = useState(0);
  const [pendingShiftDays, setPendingShiftDays] = useState<number | null>(null);
  const [isBulkShifting, setIsBulkShifting] = useState(false);
  const [draggingCalendarPostId, setDraggingCalendarPostId] = useState<string | null>(null);
  const [dragOverDateStr, setDragOverDateStr] = useState<string | null>(null);
  const [quickEditPost, setQuickEditPost] = useState<SocialPostRecord | null>(null);
  const [quickEditTitle, setQuickEditTitle] = useState("");
  const [quickEditCaption, setQuickEditCaption] = useState("");
  const [quickEditHashtags, setQuickEditHashtags] = useState("");
  const [isSavingQuickEdit, setIsSavingQuickEdit] = useState(false);

  const openQuickEdit = (post: SocialPostRecord) => {
    setQuickEditPost(post);
    setQuickEditTitle(post.title);
    setQuickEditCaption(post.captionEn || "");
    setQuickEditHashtags((post.hashtags ?? []).join(" "));
  };

  const handleSaveQuickEdit = async () => {
    if (!quickEditPost) return;
    setIsSavingQuickEdit(true);
    try {
      const hashtags = quickEditHashtags
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t) => (t.startsWith("#") ? t : `#${t}`));
      await updateReviewPostServerFn({
        data: {
          postId: quickEditPost.id,
          title: quickEditTitle.trim() || quickEditPost.title,
          caption: quickEditCaption,
          hashtags,
        },
      });
      await onRefresh();
      setQuickEditPost(null);
      toast.success("Scheduled post updated in place");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update post");
    } finally {
      setIsSavingQuickEdit(false);
    }
  };

  const handleBulkShiftQueue = async (shiftDays: number) => {
    setIsBulkShifting(true);
    try {
      const res = await bulkShiftAutopilotQueueServerFn({ data: { shiftDays } });
      await onRefresh();
      trackStudioEvent("studio_queue_bulk_shifted", {
        shift_days: shiftDays,
        shifted_count: res.shiftedCount,
      });
      toast.success(
        res.shiftedCount > 0
          ? `Shifted ${res.shiftedCount} queued post(s) by ${shiftDays > 0 ? `+${shiftDays}` : shiftDays} day(s).`
          : "No scheduled posts to shift.",
      );
    } catch (err) {
      captureStudioError(err, { source: "autopilot_queue", action: "bulk_shift" });
      toast.error(err instanceof Error ? err.message : "Could not shift schedule");
    } finally {
      setIsBulkShifting(false);
    }
  };

  const handleShareReviewLink = async (post: SocialPostRecord) => {
    try {
      const link = await createReviewLinkServerFn({
        data: {
          postId: post.id,
          label: `${profile.stageName} — Client / Label Review`,
          allowApproval: true,
          expiresInDays: 14,
        },
      });
      const url = `${window.location.origin}/review/${link.token}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        toast.success("Shareable approval link copied!", { description: url });
      } else {
        toast.success("Shareable approval link created", { description: url });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create review link");
    }
  };

  const handleSwapGridSlots = async (sourcePostId: string, targetPostId: string) => {
    const source = queuedPosts.find((p) => p.id === sourcePostId);
    const target = queuedPosts.find((p) => p.id === targetPostId);
    if (!source?.scheduledFor || !target?.scheduledFor) return;
    try {
      await Promise.all([
        updateReviewPostServerFn({
          data: { postId: source.id, scheduledFor: new Date(target.scheduledFor).toISOString() },
        }),
        updateReviewPostServerFn({
          data: { postId: target.id, scheduledFor: new Date(source.scheduledFor).toISOString() },
        }),
      ]);
      await onRefresh();
      toast.success("Swapped scheduled slots on your Visual Grid");
    } catch {
      toast.error("Could not swap scheduled slots");
    }
  };

  const handleDropPostOnDate = async (postId: string, targetDateStr: string) => {
    const post = posts.find((p) => p.id === postId);
    if (!post || post.status === "posted") return;
    const existingInput = formatStudioInputDateTime(post.scheduledFor, studioTz);
    const timePart = existingInput.includes("T")
      ? existingInput.split("T")[1]!.slice(0, 5)
      : (profile.cadenceTime || "18:00");
    const nextIso = parseStudioDateTimeLocalToIso(`${targetDateStr}T${timePart}`, studioTz);
    if (!nextIso) return;
    setReschedulingPostId(post.id);
    try {
      await updateReviewPostServerFn({
        data: { postId: post.id, scheduledFor: nextIso },
      });
      await onRefresh();
      toast.success(`Rescheduled "${post.title}" to ${targetDateStr} at ${timePart}`);
    } catch {
      toast.error("Could not reschedule post");
    } finally {
      setReschedulingPostId(null);
    }
  };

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
      trackStudioEvent("studio_queue_rebalanced", {
        rebalanced_count: res.rebalancedCount,
      });
      toast.success(
        res.rebalancedCount > 0
          ? `Rebalanced ${res.rebalancedCount} queued post(s) across your cadence.`
          : "No approved posts in queue to rebalance.",
      );
    } catch (err) {
      captureStudioError(err, { source: "autopilot_queue", action: "rebalance" });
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
  const runningJobsCount = recentJobs.filter(
    (j) => j.status === "running" || j.status === "queued",
  ).length;
  const igConnection = connections.find((c) => c.platform === "instagram_reels");

  const nextScheduledPost = queuedPosts[0] ?? null;
  const failedPostsCount = posts.filter((p) => {
    const deliveries = Object.values(p.platformDeliveries ?? {});
    return deliveries.some((d) => d?.status === "failed");
  }).length;

  // Week view dates (Mon-Sun starting from current studio week + weekOffset)
  const weekDays = (() => {
    const base = new Date(`${todayStr}T12:00:00Z`);
    const mondayOffset = (base.getUTCDay() + 6) % 7;
    const mondayMs = base.getTime() - mondayOffset * 86_400_000 + weekOffset * 7 * 86_400_000;
    return Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(mondayMs + i * 86_400_000);
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const d = String(dt.getUTCDate()).padStart(2, "0");
      return {
        dateStr: `${y}-${m}-${d}`,
        dayNumber: dt.getUTCDate(),
        weekday: dt.getUTCDay(),
        shortLabel: new Intl.DateTimeFormat("en-US", {
          timeZone: "UTC",
          weekday: "short",
          month: "short",
          day: "numeric",
        }).format(dt),
      };
    });
  })();

  const hasPostFailure = (p: SocialPostRecord) =>
    Object.values(p.platformDeliveries ?? {}).some((d) => d?.status === "failed");

  const safeDropOnDate = (postId: string, targetDateStr: string) => {
    if (targetDateStr < todayStr) {
      toast.error("Cannot reschedule a post into the past.");
      return;
    }
    void handleDropPostOnDate(postId, targetDateStr);
  };

  return (
    <div className="space-y-6">
      {/* ====================================================================
          1. TELEMETRY STRIP + UNIFIED TOP BAR
          ==================================================================== */}
      <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border/75 bg-background/70 p-0.5">
              <button
                type="button"
                onClick={() => setQueueViewMode("calendar")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  queueViewMode === "calendar"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconCalendar className="size-3.5" />
                <span>Queue &amp; Calendar</span>
              </button>
              <button
                type="button"
                onClick={() => setQueueViewMode("grid")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  queueViewMode === "grid"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconLayoutGrid className="size-3.5" />
                <span>Visual Grid</span>
              </button>
            </div>

            {showTzMismatchBadge ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-200"
              >
                Times in {studioTz}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Compact Live Worker Activity Pill Popover */}
            <Popover>
              <PopoverTrigger
                render={
                  <Button type="button" size="sm" variant="outline" className="gap-1.5" />
                }
              >
                <IconActivity
                  className={cn(
                    "size-3.5",
                    hasLiveWorkerActivity ? "animate-pulse text-violet-300" : "text-muted-foreground",
                  )}
                />
                <span>
                  {runningJobsCount > 0 ? `${runningJobsCount} Running` : `Jobs (${recentJobs.length})`}
                </span>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-0 sm:w-96">
                <div className="flex items-center justify-between border-b border-border/70 px-3.5 py-2.5">
                  <div>
                    <p className="text-xs font-semibold text-foreground">
                      Worker Activity ({recentJobs.length})
                    </p>
                    <p className="text-[0.7rem] text-muted-foreground">
                      Background renders, syncs &amp; publishes
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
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
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => onNavigateTab("settings", "system")}
                    >
                      System Health
                    </Button>
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto p-2.5">
                  {recentJobs.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      No background jobs recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {visibleJobs.map((job) => {
                        const typeLabel =
                          JOB_TYPE_LABELS[job.jobType] ?? job.jobType.replace(/_/g, " ");
                        const timeAgo = formatRelativeTime(
                          job.completedAt || job.updatedAt || job.createdAt,
                        );
                        const isJobExpanded = expandedJobId === job.id;
                        return (
                          <div
                            key={job.id}
                            className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium text-foreground">
                                  <span className="text-violet-300">{typeLabel}</span> ·{" "}
                                  <span>{job.stageLabel}</span>
                                </p>
                                <div className="flex items-center gap-2 text-[0.7rem] text-muted-foreground">
                                  {timeAgo ? <span suppressHydrationWarning>{timeAgo}</span> : null}
                                  {job.error ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedJobId((prev) =>
                                          prev === job.id ? null : job.id,
                                        )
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
                                  "shrink-0 text-[0.65rem] capitalize",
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
                              <p className="mt-1.5 border-t border-rose-500/30 pt-1.5 font-mono text-[0.68rem] break-words whitespace-pre-wrap text-rose-200">
                                {job.error}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                      {recentJobs.length > 8 ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="w-full"
                          onClick={() => setShowAllJobs((v) => !v)}
                        >
                          {showAllJobs ? "Show latest 8" : `Show all (${recentJobs.length})`}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              </PopoverContent>
            </Popover>

            {/* Queue Actions Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button type="button" size="sm" variant="outline" />}
              >
                <span>Queue Actions</span>
                <IconChevronDown className="size-3.5 opacity-70" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => onNavigateTab("vault")}>
                  <IconSparkles className="size-4 text-violet-300" />
                  <span>
                    Fill Next 2 Weeks
                    {openSlotsNext14Days.length > 0 ? ` (${openSlotsNext14Days.length})` : ""}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={isRebalancing || queuedPosts.length === 0}
                  onClick={() => void handleRebalance()}
                >
                  <IconArrowsShuffle className="size-4" />
                  <span>{isRebalancing ? "Rebalancing..." : "Rebalance Queue"}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={isBulkShifting || queuedPosts.length === 0}
                  onClick={() => setPendingShiftDays(1)}
                >
                  <IconCalendarClock className="size-4" />
                  <span>Shift All Upcoming +1 Day</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={isBulkShifting || queuedPosts.length === 0}
                  onClick={() => setPendingShiftDays(7)}
                >
                  <IconCalendarClock className="size-4" />
                  <span>Shift All Upcoming +7 Days</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onNavigateTab("settings", "cadence")}>
                  <IconSettings className="size-4" />
                  <span>Edit Cadence &amp; Defaults</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button size="sm" onClick={() => onNavigateTab("create")}>
              <IconPlus className="size-3.5" />
              <span>Drop New Clip</span>
            </Button>
          </div>
        </div>

        {/* 4-Stat Telemetry Strip */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-border/75 bg-background/55 p-3">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
              Next Drop
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-foreground">
              {nextScheduledPost?.scheduledFor
                ? formatStudioDateTime(nextScheduledPost.scheduledFor, studioTz)
                : "No drop scheduled"}
            </p>
            <p className="mt-0.5 truncate text-[0.7rem] text-muted-foreground">
              {nextScheduledPost ? nextScheduledPost.title : "Approve a clip in Create"}
            </p>
          </div>

          <div className="rounded-lg border border-border/75 bg-background/55 p-3">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
              14-Day Runway
            </p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
              {queuedPosts.length} queued
            </p>
            <p className="mt-0.5 text-[0.7rem] text-muted-foreground">
              {openSlotsNext14Days.length > 0
                ? `${openSlotsNext14Days.length} open slot${openSlotsNext14Days.length === 1 ? "" : "s"} to fill`
                : "Next 2 weeks covered"}
            </p>
          </div>

          <div className="rounded-lg border border-border/75 bg-background/55 p-3">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
              Active Cadence ({studioTz})
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-foreground">
              {cadenceLabel} @ {profile.cadenceTime || "18:00"}
            </p>
            <p className="mt-0.5 text-[0.7rem] text-muted-foreground">
              Track Rotation:{" "}
              <span
                className={
                  profile.avoidConsecutiveTrack !== false
                    ? "text-emerald-300"
                    : "text-muted-foreground"
                }
              >
                {profile.avoidConsecutiveTrack !== false ? "ON" : "OFF"}
              </span>
            </p>
          </div>

          <div
            className={cn(
              "rounded-lg border p-3",
              failedPostsCount > 0
                ? "border-rose-500/40 bg-rose-500/10"
                : "border-border/75 bg-background/55",
            )}
          >
            <p className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted-foreground">
              Delivery Health
            </p>
            <p
              className={cn(
                "mt-1 font-mono text-lg font-semibold tabular-nums",
                failedPostsCount > 0 ? "text-rose-200" : "text-emerald-300",
              )}
            >
              {failedPostsCount > 0 ? `${failedPostsCount} Alert${failedPostsCount === 1 ? "" : "s"}` : "All Clear"}
            </p>
            <p className="mt-0.5 text-[0.7rem] text-muted-foreground">
              {failedPostsCount > 0
                ? "Retry failed platform deliveries below"
                : `${publishedPosts.length} published cleanly`}
            </p>
          </div>
        </div>
      </section>

      {/* ====================================================================
          2. UPCOMING AUTOPILOT FEED / PHONE-FRAME VISUAL GRID
          ==================================================================== */}
      <section className="space-y-3 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {queueViewMode === "grid"
                ? "Instagram Visual Grid Preview"
                : `Upcoming Drops (${queuedPosts.length})`}
            </h2>
            <p className="text-xs text-muted-foreground">
              {queueViewMode === "grid"
                ? "Preview your 3-column Instagram feed rhythm and drag queued tiles to swap slots."
                : "Drag posts on the calendar to reschedule or click Edit to open the Slide-Over Inspector."}
            </p>
          </div>
        </div>

        {queueViewMode === "grid" ? (
          <VisualGridPlanner
            queuedPosts={queuedPosts}
            publishedPosts={publishedPosts}
            studioTz={studioTz}
            artistName={profile.stageName}
            accountHandle={igConnection?.accountName}
            bio={profile.tagline}
            onSwapScheduledSlots={handleSwapGridSlots}
            onQuickEdit={openQuickEdit}
            onShareReviewLink={handleShareReviewLink}
          />
        ) : queuedPosts.length === 0 ? (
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
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => openQuickEdit(post)}
                          aria-label="Quick edit post inline"
                          title="Quick edit title, caption & hashtags without unapproving"
                        >
                          <IconEdit className="size-4" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => void handleShareReviewLink(post)}
                          aria-label="Create shareable approval link"
                          title="Copy Shareable Client / Label Approval Link"
                        >
                          <IconShare className="size-4" />
                        </Button>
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
          3. WEEK / MONTH CADENCE CALENDAR (FIXED GRIDCELL D&D)
          ==================================================================== */}
      <section className="space-y-3 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <IconCalendar className="size-4.5 text-violet-300" />
            <div>
              <h3 className="text-sm font-semibold text-foreground sm:text-base">
                {calendarScale === "week"
                  ? `${weekDays[0]?.shortLabel} — ${weekDays[6]?.shortLabel}`
                  : new Intl.DateTimeFormat("en-US", {
                      timeZone: "UTC",
                      month: "long",
                      year: "numeric",
                    }).format(calendarMonth)}
              </h3>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-xs bg-primary" /> Scheduled
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-xs bg-emerald-400" /> Posted
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-xs bg-amber-400" /> In Review
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-xs bg-rose-400" /> Failed
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2 rounded-full border border-violet-400 bg-violet-400/35" />{" "}
                  Open cadence slot
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Month | Week Toggle */}
            <div className="inline-flex rounded-lg border border-border/75 bg-background/70 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setCalendarScale("month")}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                  calendarScale === "month"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Month
              </button>
              <button
                type="button"
                onClick={() => setCalendarScale("week")}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                  calendarScale === "week"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Week
              </button>
            </div>

            <div className="flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={calendarScale === "week" ? "Previous week" : "Previous month"}
                onClick={() => {
                  setSelectedDateStr(null);
                  if (calendarScale === "week") {
                    setWeekOffset((w) => w - 1);
                  } else {
                    setCalendarMonth(new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)));
                  }
                }}
              >
                <IconChevronLeft className="size-4" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={calendarScale === "week" ? weekOffset === 0 : isCurrentMonth}
                onClick={() => {
                  setSelectedDateStr(null);
                  if (calendarScale === "week") {
                    setWeekOffset(0);
                  } else {
                    setCalendarMonth(
                      new Date(
                        Date.UTC(
                          todayY || new Date().getUTCFullYear(),
                          (todayM || 1) - 1,
                          1,
                          12,
                          0,
                          0,
                        ),
                      ),
                    );
                  }
                }}
              >
                Today
              </Button>
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={calendarScale === "week" ? "Next week" : "Next month"}
                onClick={() => {
                  setSelectedDateStr(null);
                  if (calendarScale === "week") {
                    setWeekOffset((w) => w + 1);
                  } else {
                    setCalendarMonth(new Date(Date.UTC(year, month + 1, 1, 12, 0, 0)));
                  }
                }}
              >
                <IconChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </div>

        {calendarScale === "week" ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
            {weekDays.map((day) => {
              const dayPosts = getPostsForDate(day.dateStr);
              const isToday = day.dateStr === todayStr;
              const isPast = day.dateStr < todayStr;
              const isCadenceDay = cadenceDays.includes(day.weekday);

              return (
                <div
                  key={day.dateStr}
                  role="gridcell"
                  onDragOver={(e) => {
                    if (draggingCalendarPostId && !isPast) {
                      e.preventDefault();
                      setDragOverDateStr(day.dateStr);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverDateStr === day.dateStr) setDragOverDateStr(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId =
                      draggingCalendarPostId || e.dataTransfer.getData("text/plain");
                    setDraggingCalendarPostId(null);
                    setDragOverDateStr(null);
                    if (droppedId) safeDropOnDate(droppedId, day.dateStr);
                  }}
                  className={cn(
                    "flex min-h-48 flex-col gap-2 rounded-lg border p-2.5 transition-colors",
                    dragOverDateStr === day.dateStr
                      ? "border-primary bg-primary/20 ring-2 ring-primary/50"
                      : isToday
                        ? "border-primary/65 bg-primary/10"
                        : isCadenceDay && !isPast
                          ? "border-border/80 bg-background/60"
                          : "border-border/55 bg-background/35",
                  )}
                >
                  <div className="flex items-center justify-between gap-1 border-b border-border/50 pb-1.5">
                    <span
                      className={cn(
                        "text-xs font-semibold",
                        isToday ? "text-violet-200" : "text-foreground/85",
                      )}
                    >
                      {day.shortLabel}
                    </span>
                    {isCadenceDay && !isPast && dayPosts.length === 0 ? (
                      <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[0.625rem] font-medium text-violet-200">
                        Open
                      </span>
                    ) : null}
                  </div>

                  {dayPosts.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center text-[0.7rem] text-muted-foreground/60">
                      {isPast ? "—" : isCadenceDay ? "Open slot" : "No drops"}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {dayPosts.map((p) => {
                        const canDrag = p.status !== "posted";
                        const failed = hasPostFailure(p);
                        return (
                          <div
                            key={p.id}
                            draggable={canDrag}
                            onClick={() => openQuickEdit(p)}
                            onDragStart={(e) => {
                              if (!canDrag) return;
                              e.stopPropagation();
                              setDraggingCalendarPostId(p.id);
                              e.dataTransfer.setData("text/plain", p.id);
                            }}
                            onDragEnd={() => {
                              setDraggingCalendarPostId(null);
                              setDragOverDateStr(null);
                            }}
                            className={cn(
                              "group cursor-pointer overflow-hidden rounded-lg border bg-card/85 transition-all hover:border-primary/60",
                              canDrag && "cursor-grab active:cursor-grabbing",
                              draggingCalendarPostId === p.id && "opacity-45",
                              failed
                                ? "border-rose-500/55 bg-rose-500/10"
                                : p.status === "posted"
                                  ? "border-emerald-500/40"
                                  : "border-border/75",
                            )}
                          >
                            {p.thumbnailUrl ? (
                              <div className="relative aspect-[4/3] w-full overflow-hidden bg-black">
                                <img
                                  src={p.thumbnailUrl}
                                  alt={p.title}
                                  loading="lazy"
                                  className="size-full object-cover"
                                />
                                {failed ? (
                                  <span className="absolute top-1 right-1 rounded bg-rose-600/90 px-1 py-0.5 text-[0.6rem] font-semibold text-white">
                                    Failed
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                            <div className="space-y-1 p-2">
                              <p className="line-clamp-2 text-[0.7rem] font-medium leading-tight text-foreground">
                                {p.title}
                              </p>
                              <div className="flex items-center justify-between gap-1 text-[0.65rem] text-muted-foreground">
                                <span className="font-mono">
                                  {formatStudioDateTime(
                                    getCalendarDateForPost(p),
                                    studioTz,
                                  ).split(",").pop()?.trim()}
                                </span>
                                {canDrag ? (
                                  <IconGripVertical className="size-3 opacity-50 group-hover:opacity-100" />
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-7 border-b border-border/60 pb-1.5 text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>

            <div role="grid" className="grid grid-cols-7 gap-1">
              {calendarCells.map((cell, idx) => {
                if (!cell) {
                  return (
                    <div
                      key={`e-${idx}`}
                      className="min-h-14 rounded-lg bg-background/15 sm:min-h-24"
                    />
                  );
                }

                const dayPosts = getPostsForDate(cell.dateStr);
                const isToday = cell.dateStr === todayStr;
                const isPast = cell.dateStr < todayStr;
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
                    : isCadenceDay && !isPast
                      ? "open cadence slot"
                      : "no posts"
                }`;

                return (
                  <div
                    key={cell.dateStr}
                    role="gridcell"
                    onDragOver={(e) => {
                      if (draggingCalendarPostId && !isPast) {
                        e.preventDefault();
                        setDragOverDateStr(cell.dateStr);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverDateStr === cell.dateStr) setDragOverDateStr(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const droppedId =
                        draggingCalendarPostId || e.dataTransfer.getData("text/plain");
                      setDraggingCalendarPostId(null);
                      setDragOverDateStr(null);
                      if (droppedId) {
                        safeDropOnDate(droppedId, cell.dateStr);
                      }
                    }}
                    className={cn(
                      "flex min-h-14 flex-col justify-between rounded-lg border p-1.5 text-left transition-colors sm:min-h-24",
                      dragOverDateStr === cell.dateStr
                        ? "border-primary bg-primary/25 ring-2 ring-primary/60"
                        : isSelected
                          ? "border-primary/75 bg-primary/16"
                          : isToday
                            ? "border-primary/60 bg-primary/10"
                            : isCadenceDay && !isPast
                              ? "border-border/75 bg-background/60 hover:border-border"
                              : "border-border/45 bg-background/30 hover:border-border/75",
                    )}
                  >
                    <button
                      type="button"
                      aria-label={dayAriaLabel}
                      aria-pressed={isSelected}
                      onClick={() =>
                        setSelectedDateStr((prev) =>
                          prev === cell.dateStr ? null : cell.dateStr,
                        )
                      }
                      className="flex w-full cursor-pointer items-center justify-between gap-1 rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <span
                        className={cn(
                          "font-mono text-xs font-semibold tabular-nums",
                          isToday
                            ? "text-violet-300"
                            : isPast
                              ? "text-muted-foreground/60"
                              : "text-muted-foreground",
                        )}
                      >
                        {cell.dayNumber}
                      </span>
                      {isCadenceDay && !isPast && dayPosts.length === 0 ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-2 rounded-full border border-violet-400 bg-violet-400/35 sm:hidden"
                          />
                          <span className="hidden rounded border border-primary/35 bg-primary/14 px-1 text-[0.625rem] font-medium text-violet-200 sm:inline">
                            Open
                          </span>
                        </>
                      ) : null}
                    </button>

                    {/* Mobile compact dots */}
                    {dayPosts.length > 0 ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1 sm:hidden">
                        {dayPosts.slice(0, 3).map((p) => (
                          <span
                            key={p.id}
                            className={cn(
                              "size-2 rounded-full",
                              hasPostFailure(p)
                                ? "bg-rose-400"
                                : p.status === "posted"
                                  ? "bg-emerald-400"
                                  : p.reviewStatus === "approved"
                                    ? "bg-violet-400"
                                    : "bg-amber-400",
                            )}
                          />
                        ))}
                        {dayPosts.length > 3 ? (
                          <span className="text-[0.65rem] text-muted-foreground">
                            +{dayPosts.length - 3}
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Desktop / tablet title pills (valid sibling draggable divs!) */}
                    <div className="mt-1 hidden w-full space-y-1 sm:block">
                      {dayPosts.slice(0, 2).map((p) => {
                        const canDrag = p.status !== "posted";
                        const failed = hasPostFailure(p);
                        return (
                          <div
                            key={p.id}
                            draggable={canDrag}
                            onClick={() => openQuickEdit(p)}
                            onDragStart={(e) => {
                              if (!canDrag) return;
                              e.stopPropagation();
                              setDraggingCalendarPostId(p.id);
                              e.dataTransfer.setData("text/plain", p.id);
                            }}
                            onDragEnd={() => {
                              setDraggingCalendarPostId(null);
                              setDragOverDateStr(null);
                            }}
                            title={
                              canDrag
                                ? `${p.title} (click to inspect or drag to reschedule)`
                                : p.title
                            }
                            className={cn(
                              "flex items-center gap-1 truncate rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium transition-opacity",
                              canDrag
                                ? "cursor-grab active:cursor-grabbing"
                                : "cursor-pointer",
                              draggingCalendarPostId === p.id && "opacity-45",
                              failed
                                ? "border-rose-500/50 bg-rose-500/18 text-rose-200"
                                : p.status === "posted"
                                  ? "border-emerald-500/40 bg-emerald-500/14 text-emerald-200"
                                  : p.reviewStatus === "approved"
                                    ? "border-primary/45 bg-primary/18 text-foreground"
                                    : "border-amber-500/40 bg-amber-500/14 text-amber-200",
                            )}
                          >
                            {canDrag ? (
                              <IconGripVertical className="size-2.5 shrink-0 opacity-60" />
                            ) : null}
                            <span className="truncate">{p.title}</span>
                          </div>
                        );
                      })}
                      {dayPosts.length > 2 ? (
                        <button
                          type="button"
                          onClick={() => setSelectedDateStr(cell.dateStr)}
                          className="block cursor-pointer text-[0.65rem] text-muted-foreground hover:text-foreground"
                        >
                          +{dayPosts.length - 2} more
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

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
          4. RECENTLY PUBLISHED (FULL WIDTH — WORKER JOBS MOVED TO HEADER PILL)
          ==================================================================== */}
      <div>
        <section className="space-y-3 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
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
      </div>

      {/* Unified Slide-Over Post Inspector Sheet */}
      <Sheet
        open={Boolean(quickEditPost)}
        onOpenChange={(open) => {
          if (!open) setQuickEditPost(null);
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-y-auto border-border/80 bg-popover p-0 sm:max-w-lg"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !isSavingQuickEdit) {
              e.preventDefault();
              void handleSaveQuickEdit();
            }
          }}
        >
          <SheetHeader className="border-b border-border/70 px-5 py-4">
            <SheetTitle className="text-base font-semibold">Post Inspector</SheetTitle>
            <SheetDescription className="text-xs">
              Edit title, caption, or hashtags inline without losing your scheduled slot. Press{" "}
              <kbd className="rounded bg-muted px-1 py-0.5 font-mono text-[0.65rem]">⌘↵</kbd> to
              save.
            </SheetDescription>
          </SheetHeader>

          {quickEditPost ? (
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {quickEditPost.videoUrl ? (
                <div className="overflow-hidden rounded-xl border border-border/75 bg-black">
                  <video
                    key={quickEditPost.id}
                    src={quickEditPost.videoUrl}
                    poster={quickEditPost.thumbnailUrl ?? undefined}
                    controls
                    playsInline
                    className="mx-auto max-h-[240px] w-auto object-contain"
                  />
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/55 px-3 py-2 text-xs">
                <span className="font-mono text-muted-foreground">
                  {formatStudioDateTime(
                    quickEditPost.scheduledFor || quickEditPost.postedAt,
                    studioTz,
                  )}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleShareReviewLink(quickEditPost)}
                >
                  <IconShare className="size-3.5" />
                  <span>Share Review Link</span>
                </Button>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="inspector-title" className="text-xs text-muted-foreground">
                  Title
                </Label>
                <Input
                  id="inspector-title"
                  value={quickEditTitle}
                  onChange={(e) => setQuickEditTitle(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="inspector-caption" className="text-xs text-muted-foreground">
                    Caption
                  </Label>
                  <span
                    className={cn(
                      "font-mono text-[0.7rem]",
                      quickEditCaption.length > 2200
                        ? "text-rose-300"
                        : "text-muted-foreground",
                    )}
                  >
                    {quickEditCaption.length} / 2200
                  </span>
                </div>
                <Textarea
                  id="inspector-caption"
                  rows={5}
                  value={quickEditCaption}
                  onChange={(e) => setQuickEditCaption(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="inspector-hashtags" className="text-xs text-muted-foreground">
                  Hashtags (space or comma separated)
                </Label>
                <Input
                  id="inspector-hashtags"
                  value={quickEditHashtags}
                  onChange={(e) => setQuickEditHashtags(e.target.value)}
                  placeholder="#newmusic #electronic #producer"
                />
              </div>
            </div>
          ) : null}

          <SheetFooter className="border-t border-border/70 px-5 py-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setQuickEditPost(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isSavingQuickEdit}
              onClick={() => void handleSaveQuickEdit()}
            >
              {isSavingQuickEdit ? <IconLoader2 className="size-4 animate-spin" /> : null}
              <span>Save Changes</span>
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* Confirm Bulk Queue Shift (+1d / +7d) */}
      <ConfirmActionDialog
        open={pendingShiftDays !== null}
        onOpenChange={(open) => {
          if (!open) setPendingShiftDays(null);
        }}
        title={`Shift ${queuedPosts.length} upcoming post${queuedPosts.length === 1 ? "" : "s"} forward by ${pendingShiftDays ?? 0} day${pendingShiftDays === 1 ? "" : "s"}?`}
        description="Every currently approved & scheduled post in your Autopilot Queue will move forward to make room for a new announcement or release."
        confirmLabel={`Shift +${pendingShiftDays ?? 0}d`}
        variant="default"
        isPending={isBulkShifting}
        onConfirm={async () => {
          if (pendingShiftDays === null) return;
          const days = pendingShiftDays;
          setPendingShiftDays(null);
          await handleBulkShiftQueue(days);
        }}
      />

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
