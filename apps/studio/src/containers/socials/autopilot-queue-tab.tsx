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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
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
import { useStudioEventsContext } from "#/lib/use-studio-events";
import {
  bulkShiftAutopilotQueueServerFn,
  createReviewLinkServerFn,
  deleteSocialPostServerFn,
  publishPostNowServerFn,
  rebalanceAutopilotQueueServerFn,
  retryFailedPublishServerFn,
  updateReviewPostServerFn,
} from "#/server/socials";
import { ScheduleDatePicker } from "./schedule-date-picker";
import { VisualGridPlanner } from "./visual-grid-planner";
import {
  DELIVERY_STATUS_META,
  formatRelativeTime,
  formatStudioDateKeyLong,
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
  splitStudioInputDateTime,
  type ReleasesSection,
  type SafeSocialConnection,
  type SettingsSection,
  WEEKDAY_OPTIONS,
} from "./social-constants";
import { ConfirmActionDialog, StudioStamp, StudioSubNav } from "./studio-ui";

const EDGE_SWIPE_INITIAL_MS = 450;
const EDGE_SWIPE_REPEAT_MS = 850;

const CALENDAR_SLIDE_TRANSITION = {
  type: "spring" as const,
  stiffness: 420,
  damping: 34,
  mass: 0.85,
};

const EDGE_RAIL_SPRING = {
  type: "spring" as const,
  stiffness: 480,
  damping: 36,
};

const calendarGridVariants = {
  enter: (dir: number) => ({
    x: dir >= 0 ? 44 : -44,
    opacity: 0,
  }),
  center: {
    x: 0,
    opacity: 1,
  },
  exit: (dir: number) => ({
    x: dir >= 0 ? -44 : 44,
    opacity: 0,
    pointerEvents: "none" as const,
  }),
};

function canSwipePrevForPeriod(
  scale: "month" | "week",
  monthDate: Date,
  weekOff: number,
  todayKey: string,
): boolean {
  if (scale === "week") return weekOff > 0;
  const prevEnd = new Date(
    Date.UTC(monthDate.getUTCFullYear(), monthDate.getUTCMonth(), 0, 12, 0, 0),
  );
  const y = prevEnd.getUTCFullYear();
  const m = String(prevEnd.getUTCMonth() + 1).padStart(2, "0");
  const d = String(prevEnd.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}` >= todayKey;
}

interface AutopilotQueueTabProps {
  profile: ArtistProfileRecord;
  posts: SocialPostRecord[];
  catalog: ArtistCatalogItemRecord[];
  connections: SafeSocialConnection[];
  recentJobs: BackgroundJobRecord[];
  openSlotsNext14Days?: string[];
  initialPostId?: string;
  onClearInitialPostId?: () => void;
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
  initialPostId,
  onClearInitialPostId,
  onRefresh,
  onNavigateTab,
}: AutopilotQueueTabProps) {
  const { connected: sseConnected, liveJobProgress } = useStudioEventsContext();
  const studioTz = getStudioTimeZone(profile.timezone);
  const todayStr = getStudioDateKey(new Date(), studioTz);
  const [todayY, todayM] = todayStr.split("-").map(Number);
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
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const todayParts = getStudioDateKey(new Date(), studioTz).split("-");
    const y = Number(todayParts[0]) || new Date().getUTCFullYear();
    const m = (Number(todayParts[1]) || new Date().getUTCMonth() + 1) - 1;
    return new Date(Date.UTC(y, m, 1, 12, 0, 0));
  });
  const [calendarDirection, setCalendarDirection] = useState<1 | -1>(1);
  const [pendingShiftDays, setPendingShiftDays] = useState<number | null>(null);
  const [isBulkShifting, setIsBulkShifting] = useState(false);
  const [draggingCalendarPostId, setDraggingCalendarPostId] = useState<string | null>(null);
  const [dragOverDateStr, setDragOverDateStr] = useState<string | null>(null);
  const [edgeSwipeDirection, setEdgeSwipeDirection] = useState<"prev" | "next" | null>(null);
  const [edgeSwipeChargeKey, setEdgeSwipeChargeKey] = useState(0);
  const [edgeSwipeDurationMs, setEdgeSwipeDurationMs] = useState(EDGE_SWIPE_INITIAL_MS);
  const [recentlyMovedPostId, setRecentlyMovedPostId] = useState<string | null>(null);
  const [quickEditPost, setQuickEditPost] = useState<SocialPostRecord | null>(null);
  const [quickEditTitle, setQuickEditTitle] = useState("");
  const [quickEditCaption, setQuickEditCaption] = useState("");
  const [quickEditHashtags, setQuickEditHashtags] = useState("");
  const [quickEditDateStr, setQuickEditDateStr] = useState("");
  const [quickEditTimeStr, setQuickEditTimeStr] = useState(profile.cadenceTime || "18:00");
  const [quickEditOriginalSlot, setQuickEditOriginalSlot] = useState("");
  const [quickEditError, setQuickEditError] = useState<string | null>(null);
  const [isSavingQuickEdit, setIsSavingQuickEdit] = useState(false);

  const draggingCalendarPostIdRef = useRef<string | null>(null);
  const activeEdgeRef = useRef<"prev" | "next" | null>(null);
  const edgeSwipeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recentlyMovedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const calendarStateRef = useRef({
    calendarScale,
    calendarMonth,
    weekOffset,
    todayStr,
  });

  useEffect(() => {
    calendarStateRef.current = { calendarScale, calendarMonth, weekOffset, todayStr };
  }, [calendarScale, calendarMonth, weekOffset, todayStr]);

  useEffect(() => {
    return () => {
      if (edgeSwipeTimerRef.current) clearTimeout(edgeSwipeTimerRef.current);
      if (recentlyMovedTimerRef.current) clearTimeout(recentlyMovedTimerRef.current);
    };
  }, []);

  const markPostRecentlyMoved = useCallback((postId: string) => {
    setRecentlyMovedPostId(postId);
    if (recentlyMovedTimerRef.current) clearTimeout(recentlyMovedTimerRef.current);
    recentlyMovedTimerRef.current = setTimeout(() => {
      setRecentlyMovedPostId((prev) => (prev === postId ? null : prev));
    }, 1500);
  }, []);

  const stopEdgeSwipe = useCallback(() => {
    if (edgeSwipeTimerRef.current) {
      clearTimeout(edgeSwipeTimerRef.current);
      edgeSwipeTimerRef.current = null;
    }
    activeEdgeRef.current = null;
    setEdgeSwipeDirection(null);
  }, []);

  const clearCalendarDragState = useCallback(() => {
    draggingCalendarPostIdRef.current = null;
    setDraggingCalendarPostId(null);
    setDragOverDateStr(null);
    stopEdgeSwipe();
  }, [stopEdgeSwipe]);

  const navigateCalendarMonth = useCallback((targetYear: number, targetMonth: number) => {
    setSelectedDateStr(null);
    setDragOverDateStr(null);
    const current = calendarStateRef.current.calendarMonth;
    const currentIdx = current.getUTCFullYear() * 12 + current.getUTCMonth();
    const nextIdx = targetYear * 12 + targetMonth;
    setCalendarDirection(nextIdx >= currentIdx ? 1 : -1);
    const nextDate = new Date(Date.UTC(targetYear, targetMonth, 1, 12, 0, 0));
    calendarStateRef.current = { ...calendarStateRef.current, calendarMonth: nextDate };
    setCalendarMonth(nextDate);
  }, []);

  const stepCalendarPeriod = useCallback((direction: "prev" | "next") => {
    const delta = direction === "next" ? 1 : -1;
    setCalendarDirection(delta);
    setSelectedDateStr(null);
    setDragOverDateStr(null);
    const snap = calendarStateRef.current;
    if (snap.calendarScale === "week") {
      const nextWeek = snap.weekOffset + delta;
      calendarStateRef.current = { ...snap, weekOffset: nextWeek };
      setWeekOffset(nextWeek);
    } else {
      const nextMonth = new Date(
        Date.UTC(snap.calendarMonth.getUTCFullYear(), snap.calendarMonth.getUTCMonth() + delta, 1, 12, 0, 0),
      );
      calendarStateRef.current = { ...snap, calendarMonth: nextMonth };
      setCalendarMonth(nextMonth);
    }
  }, []);

  const startEdgeSwipe = useCallback(
    (direction: "prev" | "next") => {
      if (!draggingCalendarPostIdRef.current) return;
      const snap = calendarStateRef.current;
      if (
        direction === "prev" &&
        !canSwipePrevForPeriod(snap.calendarScale, snap.calendarMonth, snap.weekOffset, snap.todayStr)
      ) {
        return;
      }
      if (activeEdgeRef.current === direction) return;

      if (edgeSwipeTimerRef.current) {
        clearTimeout(edgeSwipeTimerRef.current);
        edgeSwipeTimerRef.current = null;
      }

      activeEdgeRef.current = direction;
      setDragOverDateStr(null);
      setEdgeSwipeDirection(direction);
      setEdgeSwipeDurationMs(EDGE_SWIPE_INITIAL_MS);
      setEdgeSwipeChargeKey((k) => k + 1);

      const tick = () => {
        if (!draggingCalendarPostIdRef.current || activeEdgeRef.current !== direction) {
          stopEdgeSwipe();
          return;
        }
        const cur = calendarStateRef.current;
        if (
          direction === "prev" &&
          !canSwipePrevForPeriod(cur.calendarScale, cur.calendarMonth, cur.weekOffset, cur.todayStr)
        ) {
          stopEdgeSwipe();
          return;
        }

        stepCalendarPeriod(direction);

        const after = calendarStateRef.current;
        const canContinue =
          direction === "next" ||
          canSwipePrevForPeriod(
            after.calendarScale,
            after.calendarMonth,
            after.weekOffset,
            after.todayStr,
          );

        if (canContinue && activeEdgeRef.current === direction && draggingCalendarPostIdRef.current) {
          setEdgeSwipeDurationMs(EDGE_SWIPE_REPEAT_MS);
          setEdgeSwipeChargeKey((k) => k + 1);
          edgeSwipeTimerRef.current = setTimeout(tick, EDGE_SWIPE_REPEAT_MS);
        } else {
          stopEdgeSwipe();
        }
      };

      edgeSwipeTimerRef.current = setTimeout(tick, EDGE_SWIPE_INITIAL_MS);
    },
    [stepCalendarPeriod, stopEdgeSwipe],
  );

  // Guarantee drag state cleans up even if the source draggable element unmounted after flipping months
  useEffect(() => {
    if (!draggingCalendarPostId) return;
    const handleWindowDragEnd = () => clearCalendarDragState();
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") clearCalendarDragState();
    };
    const handleWindowPointerMove = (e: PointerEvent) => {
      if (e.buttons === 0) clearCalendarDragState();
    };
    window.addEventListener("dragend", handleWindowDragEnd);
    window.addEventListener("keydown", handleWindowKeyDown);
    window.addEventListener("pointermove", handleWindowPointerMove);
    return () => {
      window.removeEventListener("dragend", handleWindowDragEnd);
      window.removeEventListener("keydown", handleWindowKeyDown);
      window.removeEventListener("pointermove", handleWindowPointerMove);
    };
  }, [draggingCalendarPostId, clearCalendarDragState]);

  const openQuickEdit = (post: SocialPostRecord) => {
    setQuickEditPost(post);
    setQuickEditTitle(post.title);
    setQuickEditCaption(post.captionEn || "");
    setQuickEditHashtags((post.hashtags ?? []).join(" "));
    const existingInput = formatStudioInputDateTime(post.scheduledFor, studioTz);
    const { dateStr, timeStr } = splitStudioInputDateTime(
      existingInput,
      profile.cadenceTime || "18:00",
    );
    setQuickEditDateStr(dateStr);
    setQuickEditTimeStr(timeStr);
    setQuickEditOriginalSlot(dateStr ? `${dateStr}T${timeStr}` : "");
    setQuickEditError(null);
  };

  // Deep-link support (?postId=...): open the Post Inspector directly for the targeted post
  const handledInitialPostIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!initialPostId || handledInitialPostIdRef.current === initialPostId) return;
    const match = posts.find((p) => p.id === initialPostId);
    if (!match) return;
    handledInitialPostIdRef.current = initialPostId;
    openQuickEdit(match);
    onClearInitialPostId?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPostId, posts]);

  const handleSaveQuickEdit = async () => {
    if (!quickEditPost) return;
    setQuickEditError(null);
    const canEditSchedule = quickEditPost.status !== "posted";
    const resolvedTime = quickEditTimeStr || profile.cadenceTime || "18:00";
    const nextSlot = quickEditDateStr ? `${quickEditDateStr}T${resolvedTime}` : "";
    const scheduleChanged = canEditSchedule && nextSlot !== quickEditOriginalSlot;

    let nextScheduledIso: string | undefined;
    if (scheduleChanged) {
      if (!quickEditDateStr || quickEditDateStr < todayStr) {
        const msg = "Choose today or a future date to reschedule.";
        setQuickEditError(msg);
        toast.error(msg);
        return;
      }
      const parsedIso = parseStudioDateTimeLocalToIso(nextSlot, studioTz);
      if (!parsedIso) {
        const msg = "Choose a valid date and time.";
        setQuickEditError(msg);
        toast.error(msg);
        return;
      }
      nextScheduledIso = parsedIso;
    }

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
          ...(nextScheduledIso ? { scheduledFor: nextScheduledIso } : {}),
        },
      });
      await onRefresh();
      const savedPostId = quickEditPost.id;
      const savedDateStr = quickEditDateStr;
      setQuickEditPost(null);
      if (nextScheduledIso) {
        markPostRecentlyMoved(savedPostId);
        const [targetY, targetM] = savedDateStr.split("-").map(Number);
        const targetMonthIdx = (targetM || 1) - 1;
        const isDifferentMonth =
          calendarScale === "month" &&
          targetY !== undefined &&
          (targetY !== calendarMonth.getUTCFullYear() ||
            targetMonthIdx !== calendarMonth.getUTCMonth());
        toast.success(`Updated & rescheduled to ${formatStudioDateTime(nextScheduledIso, studioTz)}`, {
          action: isDifferentMonth
            ? {
                label: "View Month",
                onClick: () => navigateCalendarMonth(targetY, targetMonthIdx),
              }
            : undefined,
        });
      } else {
        toast.success("Scheduled post updated in place");
      }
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
      markPostRecentlyMoved(post.id);
      toast.success(
        `Rescheduled "${post.title}" to ${formatStudioDateKeyLong(targetDateStr)} at ${timePart}`,
      );
    } catch {
      toast.error("Could not reschedule post");
    } finally {
      setReschedulingPostId(null);
    }
  };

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

  // Merge real-time SSE job progress over DB snapshots so worker percentages update live
  const mergedRecentJobs = useMemo(
    () =>
      recentJobs.map((job) => {
        const live = liveJobProgress[job.id];
        if (!live || job.status === "succeeded" || job.status === "failed") return job;
        return {
          ...job,
          status: "running" as const,
          progress: live.progress,
          stageLabel: live.stageLabel,
        };
      }),
    [recentJobs, liveJobProgress],
  );

  // Auto-poll worker activity as a fallback when SSE is offline (or slow safety-net when live)
  const hasLiveWorkerActivity =
    Object.keys(liveJobProgress).length > 0 ||
    mergedRecentJobs.some((j) => j.status === "running" || j.status === "queued") ||
    queuedPosts.some((p) =>
      Object.values(p.platformDeliveries ?? {}).some((d) => d?.status === "publishing"),
    );

  useEffect(() => {
    if (!hasLiveWorkerActivity) return;
    const intervalMs = sseConnected ? 15_000 : 4500;
    const timer = setInterval(() => {
      void onRefresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [hasLiveWorkerActivity, sseConnected, onRefresh]);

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
  const prevMonthDays = new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const calendarCells: Array<{
    dateStr: string;
    dayNumber: number;
    weekday: number;
    isOutsideMonth: boolean;
    outsideMonthPrefix?: string;
    cellYear: number;
    cellMonth: number;
  }> = [];

  for (let i = firstDayOfWeek - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(year, month - 1, prevMonthDays - i, 12, 0, 0));
    const cy = dt.getUTCFullYear();
    const cm = dt.getUTCMonth();
    const cd = dt.getUTCDate();
    calendarCells.push({
      dateStr: `${cy}-${pad2(cm + 1)}-${pad2(cd)}`,
      dayNumber: cd,
      weekday: dt.getUTCDay(),
      isOutsideMonth: true,
      outsideMonthPrefix:
        i === 0
          ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(dt)
          : undefined,
      cellYear: cy,
      cellMonth: cm,
    });
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(Date.UTC(year, month, d, 12, 0, 0));
    calendarCells.push({
      dateStr: `${year}-${pad2(month + 1)}-${pad2(d)}`,
      dayNumber: d,
      weekday: dt.getUTCDay(),
      isOutsideMonth: false,
      cellYear: year,
      cellMonth: month,
    });
  }

  const trailingCount = (7 - (calendarCells.length % 7)) % 7;
  for (let d = 1; d <= trailingCount; d++) {
    const dt = new Date(Date.UTC(year, month + 1, d, 12, 0, 0));
    const cy = dt.getUTCFullYear();
    const cm = dt.getUTCMonth();
    const cd = dt.getUTCDate();
    calendarCells.push({
      dateStr: `${cy}-${pad2(cm + 1)}-${pad2(cd)}`,
      dayNumber: cd,
      weekday: dt.getUTCDay(),
      isOutsideMonth: true,
      outsideMonthPrefix:
        d === 1
          ? new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(dt)
          : undefined,
      cellYear: cy,
      cellMonth: cm,
    });
  }

  const isCurrentMonth =
    year === todayY && month === (todayM ? todayM - 1 : new Date().getUTCMonth());
  const canSwipePrev = canSwipePrevForPeriod(calendarScale, calendarMonth, weekOffset, todayStr);
  const draggingPost = draggingCalendarPostId
    ? posts.find((p) => p.id === draggingCalendarPostId) ?? null
    : null;
  const calendarPeriodKey =
    calendarScale === "week" ? `week-${weekOffset}` : `month-${year}-${month}`;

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
  const visibleJobs = showAllJobs ? mergedRecentJobs : mergedRecentJobs.slice(0, 8);
  const runningJobsCount = mergedRecentJobs.filter(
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
    <div className="space-y-7">
      {/* ====================================================================
          1. TELEMETRY LEDGER + UNIFIED TOP SUB-NAV
          ==================================================================== */}
      <section className="space-y-5">
        <StudioSubNav
          ariaLabel="Autopilot Queue views"
          value={queueViewMode}
          onChange={setQueueViewMode}
          items={[
            {
              id: "calendar",
              label: "Queue & Calendar",
              icon: <IconCalendar className="size-4" />,
            },
            {
              id: "grid",
              label: "Visual Grid",
              icon: <IconLayoutGrid className="size-4" />,
            },
          ]}
          rightSlot={
            <>
              {showTzMismatchBadge ? (
                <StudioStamp tone="neutral">Times in {studioTz}</StudioStamp>
              ) : null}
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
            </>
          }
        />

        {/* 4-Stat Architectural Ledger Strip */}
        <div className="grid grid-cols-2 divide-y divide-border border-y border-border bg-card/45 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
          <div className="px-4 py-3">
            <p className="text-[11px] font-medium text-muted-foreground">Next Drop</p>
            <p className="mt-1 truncate font-mono text-sm font-semibold text-foreground tabular-nums">
              {nextScheduledPost?.scheduledFor
                ? formatStudioDateTime(nextScheduledPost.scheduledFor, studioTz)
                : "No drop scheduled"}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {nextScheduledPost ? nextScheduledPost.title : "Approve a clip in Create"}
            </p>
          </div>

          <div className="px-4 py-3">
            <p className="text-[11px] font-medium text-muted-foreground">14-Day Runway</p>
            <p className="mt-1 font-mono text-lg font-semibold text-foreground tabular-nums">
              {queuedPosts.length} queued
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {openSlotsNext14Days.length > 0
                ? `${openSlotsNext14Days.length} open slot${openSlotsNext14Days.length === 1 ? "" : "s"} to fill`
                : "Next 2 weeks covered"}
            </p>
          </div>

          <div className="px-4 py-3">
            <p className="text-[11px] font-medium text-muted-foreground">
              Active Cadence ({studioTz})
            </p>
            <p className="mt-1 truncate font-mono text-sm font-semibold text-foreground tabular-nums">
              {cadenceLabel} @ {profile.cadenceTime || "18:00"}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Track Rotation:{" "}
              <span
                className={
                  profile.avoidConsecutiveTrack !== false
                    ? "font-mono text-emerald-300"
                    : "font-mono text-muted-foreground"
                }
              >
                {profile.avoidConsecutiveTrack !== false ? "ON" : "OFF"}
              </span>
            </p>
          </div>

          <div
            className={cn(
              "px-4 py-3",
              failedPostsCount > 0 && "bg-rose-500/[0.08]",
            )}
          >
            <p className="text-[11px] font-medium text-muted-foreground">Delivery Health</p>
            <p
              className={cn(
                "mt-1 font-mono text-lg font-semibold tabular-nums",
                failedPostsCount > 0 ? "text-rose-200" : "text-emerald-300",
              )}
            >
              {failedPostsCount > 0 ? `${failedPostsCount} Alert${failedPostsCount === 1 ? "" : "s"}` : "All Clear"}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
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
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-3">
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
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-dashed border-border bg-well/60 px-4 py-3.5">
            <div className="flex items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-[4px] border border-border bg-card text-muted-foreground">
                <IconCalendarClock className="size-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-foreground">No upcoming clips queued</p>
                <p className="text-xs text-muted-foreground">
                  Approve a cut in Create &amp; Review or batch-fill open cadence slots from your B-Roll Vault.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="xs" onClick={() => onNavigateTab("vault")}>
                <IconFolder className="size-3.5" />
                <span>Fill Next 2 Weeks from Vault</span>
              </Button>
              <Button size="xs" variant="outline" onClick={() => onNavigateTab("create")}>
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
          3. WEEK / MONTH CADENCE CALENDAR (MOTION CROSS-MONTH D&D)
          ==================================================================== */}
      <MotionConfig reducedMotion="user">
        <section className="space-y-4 border-t border-border pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <IconCalendar className="size-4.5 text-violet-300" />
              <div>
                <div className="overflow-hidden">
                  <motion.h3
                    key={calendarPeriodKey}
                    initial={{ x: calendarDirection >= 0 ? 14 : -14, opacity: 0 }}
                    animate={{ x: 0, opacity: 1 }}
                    transition={CALENDAR_SLIDE_TRANSITION}
                    className="text-sm font-semibold text-foreground sm:text-base"
                  >
                    {calendarScale === "week"
                      ? `${weekDays[0]?.shortLabel} — ${weekDays[6]?.shortLabel}`
                      : new Intl.DateTimeFormat("en-US", {
                          timeZone: "UTC",
                          month: "long",
                          year: "numeric",
                        }).format(calendarMonth)}
                  </motion.h3>
                </div>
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
                  className={cn(
                    edgeSwipeDirection === "prev" &&
                      "border-primary bg-primary/25 text-violet-200 ring-2 ring-primary/50",
                  )}
                  onDragOver={(e) => {
                    if (draggingCalendarPostId && canSwipePrev) {
                      e.preventDefault();
                      startEdgeSwipe("prev");
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      stopEdgeSwipe();
                    }
                  }}
                  onClick={() => stepCalendarPeriod("prev")}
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
                      setCalendarDirection(weekOffset > 0 ? -1 : 1);
                      setWeekOffset(0);
                    } else {
                      navigateCalendarMonth(
                        todayY || new Date().getUTCFullYear(),
                        (todayM || 1) - 1,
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
                  className={cn(
                    edgeSwipeDirection === "next" &&
                      "border-primary bg-primary/25 text-violet-200 ring-2 ring-primary/50",
                  )}
                  onDragOver={(e) => {
                    if (draggingCalendarPostId) {
                      e.preventDefault();
                      startEdgeSwipe("next");
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      stopEdgeSwipe();
                    }
                  }}
                  onClick={() => stepCalendarPeriod("next")}
                >
                  <IconChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </div>

          {/* Active Drag Banner */}
          <AnimatePresence initial={false}>
            {draggingCalendarPostId ? (
              <motion.div
                key="drag-banner"
                initial={{ opacity: 0, y: -6, height: 0 }}
                animate={{ opacity: 1, y: 0, height: "auto" }}
                exit={{ opacity: 0, y: -6, height: 0 }}
                transition={EDGE_RAIL_SPRING}
                className="overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/45 bg-primary/14 px-3 py-2 text-xs text-violet-100">
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <IconGripVertical className="size-3.5 shrink-0 text-violet-300" />
                    <span className="truncate">
                      Moving <strong className="text-white">“{draggingPost?.title ?? "post"}”</strong>{" "}
                      — drag to the left or right edge to switch{" "}
                      {calendarScale === "week" ? "week" : "month"}, or drop on any future day.
                    </span>
                  </span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          <div className="relative">
            {/* Left & Right Edge-Swipe Rails (shown while dragging a post) */}
            <AnimatePresence>
              {draggingCalendarPostId ? (
                <>
                  <motion.div
                    key="edge-rail-prev"
                    data-testid="calendar-drag-prev-edge"
                    aria-label={
                      calendarScale === "week"
                        ? "Drag here for previous week"
                        : "Drag here for previous month"
                    }
                    aria-disabled={!canSwipePrev}
                    initial={{ opacity: 0, x: -14 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -14 }}
                    transition={EDGE_RAIL_SPRING}
                    onDragOver={(e) => {
                      if (!canSwipePrev) return;
                      e.preventDefault();
                      startEdgeSwipe("prev");
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        stopEdgeSwipe();
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      clearCalendarDragState();
                    }}
                    className={cn(
                      "absolute inset-y-0 -left-3 z-20 flex w-11 flex-col items-center justify-center gap-1 overflow-hidden rounded-l-xl border-2 border-dashed backdrop-blur-sm transition-colors sm:w-12",
                      !canSwipePrev
                        ? "cursor-not-allowed border-border/50 bg-background/55 text-muted-foreground/45"
                        : edgeSwipeDirection === "prev"
                          ? "border-primary bg-primary/20 text-violet-100 shadow-lg shadow-primary/25"
                          : "border-primary/45 bg-background/75 text-violet-200/85 hover:border-primary/75",
                    )}
                  >
                    {edgeSwipeDirection === "prev" && canSwipePrev ? (
                      <motion.div
                        key={`prev-charge-${edgeSwipeChargeKey}`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{ duration: edgeSwipeDurationMs / 1000, ease: "linear" }}
                        className="pointer-events-none absolute inset-0 origin-bottom bg-primary/30"
                      />
                    ) : null}
                    <motion.span
                      className="relative z-10"
                      animate={
                        edgeSwipeDirection === "prev" && canSwipePrev
                          ? { x: [0, -3, 0] }
                          : { x: 0 }
                      }
                      transition={{ duration: 0.45, repeat: Infinity, ease: "easeInOut" }}
                    >
                      <IconChevronLeft className="size-5" />
                    </motion.span>
                    <span className="relative z-10 text-[0.6rem] font-semibold uppercase tracking-wider">
                      {!canSwipePrev ? "Past" : "Prev"}
                    </span>
                  </motion.div>

                  <motion.div
                    key="edge-rail-next"
                    data-testid="calendar-drag-next-edge"
                    aria-label={
                      calendarScale === "week"
                        ? "Drag here for next week"
                        : "Drag here for next month"
                    }
                    initial={{ opacity: 0, x: 14 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 14 }}
                    transition={EDGE_RAIL_SPRING}
                    onDragOver={(e) => {
                      e.preventDefault();
                      startEdgeSwipe("next");
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        stopEdgeSwipe();
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      clearCalendarDragState();
                    }}
                    className={cn(
                      "absolute inset-y-0 -right-3 z-20 flex w-11 flex-col items-center justify-center gap-1 overflow-hidden rounded-r-xl border-2 border-dashed backdrop-blur-sm transition-colors sm:w-12",
                      edgeSwipeDirection === "next"
                        ? "border-primary bg-primary/20 text-violet-100 shadow-lg shadow-primary/25"
                        : "border-primary/45 bg-background/75 text-violet-200/85 hover:border-primary/75",
                    )}
                  >
                    {edgeSwipeDirection === "next" ? (
                      <motion.div
                        key={`next-charge-${edgeSwipeChargeKey}`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{ duration: edgeSwipeDurationMs / 1000, ease: "linear" }}
                        className="pointer-events-none absolute inset-0 origin-bottom bg-primary/30"
                      />
                    ) : null}
                    <motion.span
                      className="relative z-10"
                      animate={
                        edgeSwipeDirection === "next" ? { x: [0, 3, 0] } : { x: 0 }
                      }
                      transition={{ duration: 0.45, repeat: Infinity, ease: "easeInOut" }}
                    >
                      <IconChevronRight className="size-5" />
                    </motion.span>
                    <span className="relative z-10 text-[0.6rem] font-semibold uppercase tracking-wider">
                      Next
                    </span>
                  </motion.div>
                </>
              ) : null}
            </AnimatePresence>

            <div className="overflow-hidden">
              <AnimatePresence mode="popLayout" initial={false} custom={calendarDirection}>
                {calendarScale === "week" ? (
                  <motion.div
                    key={calendarPeriodKey}
                    custom={calendarDirection}
                    variants={calendarGridVariants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={CALENDAR_SLIDE_TRANSITION}
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7"
                  >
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
                              stopEdgeSwipe();
                              setDragOverDateStr(day.dateStr);
                            }
                          }}
                          onDragLeave={() => {
                            if (dragOverDateStr === day.dateStr) setDragOverDateStr(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const droppedId =
                              draggingCalendarPostIdRef.current ||
                              draggingCalendarPostId ||
                              e.dataTransfer?.getData("text/plain");
                            clearCalendarDragState();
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
                                      draggingCalendarPostIdRef.current = p.id;
                                      setDraggingCalendarPostId(p.id);
                                      if (e.dataTransfer) {
                                        e.dataTransfer.effectAllowed = "move";
                                        e.dataTransfer.setData("text/plain", p.id);
                                      }
                                    }}
                                    onDragEnd={() => clearCalendarDragState()}
                                    className={cn(
                                      "group cursor-pointer overflow-hidden rounded-lg border bg-card/85 transition-all hover:border-primary/60",
                                      canDrag && "cursor-grab active:cursor-grabbing",
                                      draggingCalendarPostId === p.id && "opacity-45",
                                      recentlyMovedPostId === p.id &&
                                        "ring-2 ring-primary/80 shadow-[0_0_16px_oklch(0.6_0.25_293/0.45)]",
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
                                          )
                                            .split(",")
                                            .pop()
                                            ?.trim()}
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
                  </motion.div>
                ) : (
                  <motion.div
                    key={calendarPeriodKey}
                    custom={calendarDirection}
                    variants={calendarGridVariants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={CALENDAR_SLIDE_TRANSITION}
                    className="space-y-2"
                  >
                    <div className="grid grid-cols-7 border-b border-border/60 pb-1.5 text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                        <div key={d}>{d}</div>
                      ))}
                    </div>

                    <div role="grid" className="grid grid-cols-7 gap-1">
                      {calendarCells.map((cell) => {
                        const dayPosts = getPostsForDate(cell.dateStr);
                        const isToday = cell.dateStr === todayStr;
                        const isPast = cell.dateStr < todayStr;
                        const isCadenceDay = !cell.isOutsideMonth && cadenceDays.includes(cell.weekday);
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
                            data-date={cell.dateStr}
                            onDragOver={(e) => {
                              if (draggingCalendarPostId && !isPast) {
                                e.preventDefault();
                                stopEdgeSwipe();
                                setDragOverDateStr(cell.dateStr);
                              }
                            }}
                            onDragLeave={() => {
                              if (dragOverDateStr === cell.dateStr) setDragOverDateStr(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              const droppedId =
                                draggingCalendarPostIdRef.current ||
                                draggingCalendarPostId ||
                                e.dataTransfer?.getData("text/plain");
                              clearCalendarDragState();
                              if (droppedId) {
                                if (cell.isOutsideMonth && !isPast) {
                                  navigateCalendarMonth(cell.cellYear, cell.cellMonth);
                                }
                                safeDropOnDate(droppedId, cell.dateStr);
                              }
                            }}
                            className={cn(
                              "flex min-h-14 flex-col justify-between rounded-[4px] border p-1.5 text-left transition-colors sm:min-h-24",
                              dragOverDateStr === cell.dateStr
                                ? "border-primary bg-primary/25 ring-2 ring-primary/60"
                                : isSelected
                                  ? "border-primary/75 bg-primary/16"
                                  : isToday
                                    ? "border-primary/60 bg-primary/12"
                                    : cell.isOutsideMonth
                                      ? "border-border/45 bg-well/45 hover:border-border"
                                      : isCadenceDay && !isPast
                                        ? "border-border bg-card/60 hover:border-rule-strong"
                                        : "border-border/65 bg-well/80 hover:border-border",
                            )}
                          >
                            <button
                              type="button"
                              aria-label={dayAriaLabel}
                              aria-pressed={isSelected}
                              onClick={() => {
                                if (cell.isOutsideMonth) {
                                  navigateCalendarMonth(cell.cellYear, cell.cellMonth);
                                  setSelectedDateStr(cell.dateStr);
                                  return;
                                }
                                setSelectedDateStr((prev) =>
                                  prev === cell.dateStr ? null : cell.dateStr,
                                );
                              }}
                              className="flex w-full cursor-pointer items-center justify-between gap-1 rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            >
                              <span
                                className={cn(
                                  "font-mono text-xs font-semibold tabular-nums",
                                  isToday
                                    ? "text-violet-200"
                                    : cell.isOutsideMonth
                                      ? "text-muted-foreground"
                                      : isPast
                                        ? "text-foreground/75"
                                        : "text-foreground",
                                )}
                              >
                                {cell.outsideMonthPrefix
                                  ? `${cell.outsideMonthPrefix} ${cell.dayNumber}`
                                  : cell.dayNumber}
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
                                      draggingCalendarPostIdRef.current = p.id;
                                      setDraggingCalendarPostId(p.id);
                                      if (e.dataTransfer) {
                                        e.dataTransfer.effectAllowed = "move";
                                        e.dataTransfer.setData("text/plain", p.id);
                                      }
                                    }}
                                    onDragEnd={() => clearCalendarDragState()}
                                    title={
                                      canDrag
                                        ? `${p.title} (click to inspect or drag to reschedule)`
                                        : p.title
                                    }
                                    className={cn(
                                      "flex items-center gap-1 truncate rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium transition-all",
                                      canDrag
                                        ? "cursor-grab active:cursor-grabbing"
                                        : "cursor-pointer",
                                      draggingCalendarPostId === p.id && "opacity-45",
                                      recentlyMovedPostId === p.id &&
                                        "ring-2 ring-primary/80 shadow-[0_0_16px_oklch(0.6_0.25_293/0.45)]",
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
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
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
      </MotionConfig>

      {/* ====================================================================
          4. RECENTLY PUBLISHED
          ==================================================================== */}
      <section className="space-y-3 border-t border-border pt-6">
        <h3 className="text-base font-semibold tracking-tight text-foreground">
          Recently Published ({publishedPosts.length})
        </h3>
        {publishedPosts.length === 0 ? (
          <p className="text-xs text-muted-foreground">No published posts yet.</p>
        ) : (
          <div className="divide-y divide-border border-y border-border">
            {publishedPosts.map((post) => {
              const displayPlatforms = resolveDisplayPlatforms(post.platforms ?? []);
              const failedRecent = displayPlatforms
                .map((p) => ({ platform: p, deliv: post.platformDeliveries?.[p] }))
                .filter((x) => x.deliv?.status === "failed");

              return (
                <div
                  key={post.id}
                  className="space-y-2 py-3 text-xs"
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
              Edit schedule, title, caption, or hashtags inline. Press{" "}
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

              {quickEditPost.status === "posted" ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/55 px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-mono text-emerald-300">
                    <IconCheck className="size-3.5" />
                    <span>
                      Published{" "}
                      {formatStudioDateTime(
                        quickEditPost.postedAt || quickEditPost.scheduledFor,
                        studioTz,
                      )}
                    </span>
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
              ) : (
                <div className="space-y-2 rounded-lg border border-border/70 bg-background/55 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label
                      htmlFor="inspector-date-trigger"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Scheduled Date &amp; Time ({studioTz})
                    </Label>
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
                  <ScheduleDatePicker
                    idPrefix="inspector"
                    dateStr={quickEditDateStr}
                    timeStr={quickEditTimeStr}
                    minDateStr={todayStr}
                    studioTz={studioTz}
                    onChangeDate={(next) => {
                      setQuickEditDateStr(next);
                      if (quickEditError) setQuickEditError(null);
                    }}
                    onChangeTime={(next) => {
                      setQuickEditTimeStr(next);
                      if (quickEditError) setQuickEditError(null);
                    }}
                    disabled={isSavingQuickEdit}
                  />
                  {quickEditError ? (
                    <p
                      id="inspector-schedule-error"
                      role="alert"
                      className="text-xs text-rose-300"
                    >
                      {quickEditError}
                    </p>
                  ) : null}
                </div>
              )}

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
                  aria-invalid={quickEditCaption.length > 2200 ? true : undefined}
                  aria-describedby={
                    quickEditCaption.length > 2200 ? "inspector-caption-error" : undefined
                  }
                  onChange={(e) => setQuickEditCaption(e.target.value)}
                />
                {quickEditCaption.length > 2200 ? (
                  <p id="inspector-caption-error" className="text-xs text-rose-300">
                    Instagram captions truncate above 2,200 characters.
                  </p>
                ) : null}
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
