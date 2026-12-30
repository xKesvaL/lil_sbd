import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconArrowRight,
  IconArrowsShuffle,
  IconBolt,
  IconBookmarkPlus,
  IconCalendarClock,
  IconCamera,
  IconCheck,
  IconDeviceFloppy,
  IconDisc,
  IconDots,
  IconEdit,
  IconFlask,
  IconFrame,
  IconKeyboard,
  IconLoader2,
  IconMessageCircle,
  IconMusic,
  IconPalette,
  IconPhoto,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSettings,
  IconShare,
  IconSparkles,
  IconTrash,
  IconUpload,
  IconVideo,
  IconWand,
  IconWaveSine,
  IconX,
} from "@tabler/icons-react";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { Popover, PopoverContent, PopoverTrigger } from "@lilsbd/ui/components/popover";
import { Switch } from "@lilsbd/ui/components/switch";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  ColorGradePreset,
  EditPreset,
  HashtagPresetRecord,
  HookOverlayStyle,
  PlatformCopyVariants,
  PublishablePlatform,
  ReviewCommentRecord,
  SocialBrollClipRecord,
  SocialPostRecord,
  SocialRawClipRecord,
  TrackAudioAnalysis,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  approveAllReviewPostsServerFn,
  approveReviewPostServerFn,
  createAutoEditPostServerFn,
  createAutopilotDraftServerFn,
  createContentPackServerFn,
  createHookVariantPackServerFn,
  createReviewLinkServerFn,
  createVisualizerPostServerFn,
  deleteSocialPostServerFn,
  previewSyncRawClipsServerFn,
  publishPostNowServerFn,
  renderCreatorVideoServerFn,
  rerenderPostServerFn,
  rerollPostCopyServerFn,
  rerollPostEditServerFn,
  saveRawClipToVaultServerFn,
  updateReviewPostServerFn,
} from "#/server/socials";
import {
  COLOR_GRADE_LIST,
  COLOR_GRADE_META,
  formatDurationSec,
  formatStudioDateTime,
  formatStudioInputDateTime,
  getStudioTimeZone,
  parseStudioDateTimeLocalToIso,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type ReleasesSection,
  type SafeSocialConnection,
  type SettingsSection,
} from "./social-constants";
import {
  CoverFramePicker,
  SafeZoneOverlay,
  type SafeZoneMode,
  WaveformTrimScrubber,
} from "./review-visual-tools";
import { ConfirmActionDialog, StudioSelect, StudioStamp, useRegisterStudioDirty } from "./studio-ui";
import { CreatorEditControls } from "./creator-edit-controls";
import { DailyShootBriefCard } from "./daily-shoot-brief";
import { PreEditSyncStudio, type StagedSyncClip } from "./pre-edit-sync-studio";
import { VisualizerModal } from "./visualizer-modal";
import type { DailyShootBrief } from "#/server/shoot-brief.server";
import {
  InAppCameraStudio,
  resolveTrackAudioUrl,
  type PackCountOption,
  type RecordedTakePayload,
  type StudioOutputBehavior,
} from "./in-app-camera-studio";
import { useStudioEventsContext } from "#/lib/use-studio-events";
import {
  isUploadAbortError,
  uploadMediaWithOptimization,
} from "#/lib/chunked-uploader";
import {
  type BatchUploadController,
  type BatchUploadSnapshot,
  runPipelinedBatchUpload,
} from "#/lib/batch-upload-pipeline";
import { UploadPipelinePanel } from "./upload-pipeline-panel";
import {
  formatUploadBytes,
  MAX_VIDEO_DURATION_SEC,
  MAX_VIDEO_INGEST_BYTES,
} from "#/lib/upload-policy";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";

interface RawUploadApiResult {
  storageKey: string;
  fileName?: string;
  sizeBytes?: number;
  durationSec?: number;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  normalizingInBackground?: boolean;
  sync?: {
    offsetSec: number;
    confidence: number;
    method: "acoustic_xcorr" | "drop_snap_fallback";
    audioRmsDb: number;
    needsManualSync: boolean;
  };
  trackAnalysis?: TrackAudioAnalysis;
}

interface DirectUploadApiResult {
  storageKey?: string;
  videoUrl: string;
  videoFileName?: string;
  videoSizeBytes?: number;
}

interface CreateReviewTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  posts: SocialPostRecord[];
  rawClips: SocialRawClipRecord[];
  brollClips?: SocialBrollClipRecord[];
  reviewComments?: ReviewCommentRecord[];
  connections: SafeSocialConnection[];
  hashtagPresets: HashtagPresetRecord[];
  recentJobs: BackgroundJobRecord[];
  dailyShootBriefs?: DailyShootBrief[];
  nextAvailableSlot: string;
  geminiStatus?: { configured: boolean; model: string };
  initialQuickAction?: "record" | "upload" | "visualizer";
  initialPostId?: string;
  onClearQuickAction?: () => void;
  onClearInitialPostId?: () => void;
  onRefresh: () => Promise<void>;
  onNavigateTab: (
    tab: "queue" | "vault" | "releases" | "settings",
    section?: SettingsSection | ReleasesSection,
  ) => void;
}

const PRESET_LABELS: Record<EditPreset, { label: string; hint: string }> = {
  subtle: { label: "Subtle", hint: "Clean bar punch-zooms, gentle handheld drift & soft vignette" },
  punchy: {
    label: "Punchy",
    hint: "Half-bar drop zooms, real kick shakes, Dutch-tilt hits & drop flash",
  },
  hard: {
    label: "Hard",
    hint: "Kinetic zooms, virtual lens punch-ins, Dutch-tilt kicks, shakes & lighting pump",
  },
};

function formatSlot(dateLike?: Date | string | null, timeZone?: string | null): string {
  if (!dateLike) return "Auto-slot pending";
  const formatted = formatStudioDateTime(dateLike, timeZone);
  return formatted === "Unscheduled" ? "Auto-slot pending" : formatted;
}

const formatSec = (sec?: number | null) => formatDurationSec(sec, { allowNegative: true });

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  return formatUploadBytes(bytes);
}

interface ActiveReviewCardActions {
  togglePlay: () => void;
  approve: () => void;
  rerollCopy: () => void;
  rerollEdit: () => void;
  openDiscard: () => void;
  saveIfDirty: () => Promise<void>;
}

function parseHashtagDraft(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith("#") ? t : `#${t}`));
}

const EMPTY_RAW_CLIPS: SocialRawClipRecord[] = [];
const EMPTY_REVIEW_COMMENTS: ReviewCommentRecord[] = [];

function formatPinTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${mins}:${String(secs).padStart(2, "0")}.${tenths}`;
}

const ReviewInboxCard = memo(function ReviewInboxCard({
  post,
  stageName,
  studioTz,
  postRawClips,
  postComments,
  brollClips,
  vaultStorageKeys,
  catalog,
  connections,
  hashtagPresets,
  activeJob,
  lastFailedJob,
  isActiveCard,
  scrollOnFocus,
  onFocusCard,
  registerCardActions,
  onDirtyChange,
  onOpenRecordForPost,
  onAttachUploadForPost,
  onAttachVaultClipForPost,
  onNavigateTab,
  onRefresh,
}: {
  post: SocialPostRecord;
  stageName: string;
  studioTz: string;
  postRawClips: SocialRawClipRecord[];
  postComments: ReviewCommentRecord[];
  brollClips: SocialBrollClipRecord[];
  vaultStorageKeys: Set<string>;
  catalog: ArtistCatalogItemRecord[];
  connections: SafeSocialConnection[];
  hashtagPresets: HashtagPresetRecord[];
  activeJob?: BackgroundJobRecord;
  lastFailedJob?: BackgroundJobRecord;
  isActiveCard: boolean;
  scrollOnFocus: boolean;
  onFocusCard: () => void;
  registerCardActions: (postId: string, actions: ActiveReviewCardActions | null) => void;
  onDirtyChange: (postId: string, dirty: boolean) => void;
  onOpenRecordForPost: (post: SocialPostRecord) => void;
  onAttachUploadForPost: (post: SocialPostRecord, file: File) => Promise<void>;
  onAttachVaultClipForPost: (post: SocialPostRecord, clip: SocialBrollClipRecord) => Promise<void>;
  onNavigateTab: (
    tab: "queue" | "vault" | "releases" | "settings",
    section?: SettingsSection | ReleasesSection,
  ) => void;
  onRefresh: () => Promise<void>;
}) {
  const idPrefix = useId();
  const isStoryPost = (post.platforms ?? []).includes("instagram_story");
  const initialCaption = post.captionEn || post.captionFr || "";
  const initialHashtags = post.hashtags ?? [];
  const initialPlatforms: PublishablePlatform[] = (() => {
    const valid = (post.platforms ?? []).filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
    );
    return valid.length > 0 ? valid : ["youtube_shorts", "instagram_reels", "tiktok"];
  })();

  const [title, setTitle] = useState(post.title);
  const [caption, setCaption] = useState(initialCaption);
  const [hashtags, setHashtags] = useState<string[]>(initialHashtags);
  const [platformCopy, setPlatformCopy] = useState<PlatformCopyVariants>(post.platformCopy ?? {});
  const [igTagsDraft, setIgTagsDraft] = useState(
    (post.platformCopy?.instagram_reels?.hashtags ?? []).join(" "),
  );
  const [ttTagsDraft, setTtTagsDraft] = useState(
    (post.platformCopy?.tiktok?.hashtags ?? []).join(" "),
  );
  const [copyTab, setCopyTab] = useState<"all" | "youtube_shorts" | "instagram_reels" | "tiktok">(
    "all",
  );
  const [autoFirstComment, setAutoFirstComment] = useState<boolean>(post.autoFirstComment ?? true);
  const [firstCommentText, setFirstCommentText] = useState<string>(post.firstCommentText ?? "");
  const [customTag, setCustomTag] = useState("");
  const [showInlineTags, setShowInlineTags] = useState(false);
  const [platforms, setPlatforms] = useState<PublishablePlatform[]>(initialPlatforms);
  const [catalogItemId, setCatalogItemId] = useState(post.catalogItemId ?? "");
  const [scheduledForLocal, setScheduledForLocal] = useState(() =>
    formatStudioInputDateTime(post.scheduledFor, studioTz),
  );

  // Track last server snapshot so background polling NEVER wipes unsaved user typing
  const serverCopySnapshot = JSON.stringify({
    title: post.title,
    caption: initialCaption,
    hashtags: initialHashtags,
    platformCopy: post.platformCopy ?? {},
  });
  const lastServerSnapshotRef = useRef(serverCopySnapshot);
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const advancedTagInputRef = useRef<HTMLInputElement | null>(null);
  const attachFileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const primaryClip = postRawClips[0] ?? null;
  const [editPreset, setEditPreset] = useState<EditPreset>(post.editRecipe?.preset ?? "punchy");
  const [colorGrade, setColorGrade] = useState<ColorGradePreset>(
    post.editRecipe?.colorGrade ?? "clean_natural",
  );
  const [safeZoneMode, setSafeZoneMode] = useState<SafeZoneMode>("off");
  const [showCoverPicker, setShowCoverPicker] = useState(false);
  const [showCustomFirstComment, setShowCustomFirstComment] = useState(
    Boolean(post.firstCommentText?.trim()),
  );
  const [tweakOffsetSec, setTweakOffsetSec] = useState<string>(
    primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined
      ? primaryClip.detectedOffsetSec.toFixed(2)
      : "",
  );
  const [tweakClipOffsets, setTweakClipOffsets] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const c of postRawClips) {
      map[c.id] =
        c.detectedOffsetSec !== null && c.detectedOffsetSec !== undefined
          ? c.detectedOffsetSec.toFixed(2)
          : "0.00";
    }
    return map;
  });
  const [tweakStartSec, setTweakStartSec] = useState<string>(
    post.editRecipe ? post.editRecipe.masterStartSec.toFixed(1) : "",
  );
  const [tweakDurationSec, setTweakDurationSec] = useState<string>(
    post.editRecipe
      ? Math.max(
          4,
          Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec),
        ).toString()
      : "18",
  );
  const [burnHookOverlay, setBurnHookOverlay] = useState<boolean>(
    post.editRecipe?.burnHookOverlay ?? false,
  );
  const [hookOverlayText, setHookOverlayText] = useState<string>(
    post.editRecipe?.hookOverlayText || post.onScreenHookEn || "",
  );
  const [hookOverlayStyle, setHookOverlayStyle] = useState<HookOverlayStyle>(
    post.editRecipe?.hookOverlayStyle ?? "clean_pill",
  );
  const [isCreatingHookPack, setIsCreatingHookPack] = useState(false);

  const [showTweak, setShowTweak] = useState(false);
  const [showVaultAttach, setShowVaultAttach] = useState(false);
  const [isAttachingFootage, setIsAttachingFootage] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRerendering, setIsRerendering] = useState(false);
  const [isRerollingCopy, setIsRerollingCopy] = useState(false);
  const [isSavingToVault, setIsSavingToVault] = useState(false);
  const [isSharingReviewLink, setIsSharingReviewLink] = useState(false);
  const [isRetryingNonClipRender, setIsRetryingNonClipRender] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);
  const [confirmRerollAction, setConfirmRerollAction] = useState<"copy" | "edit" | null>(null);

  const serverOffsetStr =
    primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined
      ? primaryClip.detectedOffsetSec.toFixed(2)
      : "";
  const serverStartStr = post.editRecipe ? post.editRecipe.masterStartSec.toFixed(1) : "";
  const serverDurStr = post.editRecipe
    ? Math.max(4, Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)).toString()
    : "18";
  const serverBurnHook = post.editRecipe?.burnHookOverlay ?? false;
  const serverHookText = post.editRecipe?.hookOverlayText || post.onScreenHookEn || "";
  const serverHookStyle: HookOverlayStyle = post.editRecipe?.hookOverlayStyle ?? "clean_pill";

  const isCopyDirty =
    title !== post.title ||
    caption !== initialCaption ||
    JSON.stringify(hashtags) !== JSON.stringify(initialHashtags) ||
    JSON.stringify(platformCopy) !== JSON.stringify(post.platformCopy ?? {}) ||
    autoFirstComment !== (post.autoFirstComment ?? true) ||
    firstCommentText !== (post.firstCommentText ?? "") ||
    JSON.stringify([...platforms].sort()) !== JSON.stringify([...initialPlatforms].sort()) ||
    catalogItemId !== (post.catalogItemId ?? "") ||
    scheduledForLocal !== formatStudioInputDateTime(post.scheduledFor, studioTz);

  const hasClipOffsetTweaks = postRawClips.some((c) => {
    const serverStr =
      c.detectedOffsetSec !== null && c.detectedOffsetSec !== undefined
        ? c.detectedOffsetSec.toFixed(2)
        : "0.00";
    const localStr = tweakClipOffsets[c.id];
    return localStr !== undefined && localStr !== serverStr;
  });

  const hasPendingRenderTweaks = Boolean(
    primaryClip &&
      (tweakOffsetSec !== serverOffsetStr ||
        hasClipOffsetTweaks ||
        tweakStartSec !== serverStartStr ||
        tweakDurationSec !== serverDurStr ||
        burnHookOverlay !== serverBurnHook ||
        (burnHookOverlay &&
          (hookOverlayText !== serverHookText || hookOverlayStyle !== serverHookStyle))),
  );

  const isDirty = isCopyDirty;

  useRegisterStudioDirty(
    `review-card-${post.id}`,
    isCopyDirty || hasPendingRenderTweaks,
    `Review draft "${title || post.title}"`,
  );

  useEffect(() => {
    onDirtyChange(post.id, isCopyDirty || hasPendingRenderTweaks);
    return () => onDirtyChange(post.id, false);
  }, [post.id, isCopyDirty, hasPendingRenderTweaks, onDirtyChange]);

  // Sync only when server copy genuinely changes (e.g. AI Director or Re-roll finished)
  useEffect(() => {
    if (serverCopySnapshot !== lastServerSnapshotRef.current) {
      lastServerSnapshotRef.current = serverCopySnapshot;
      setTitle(post.title);
      setCaption(post.captionEn || post.captionFr || "");
      setHashtags(post.hashtags ?? []);
      setPlatformCopy(post.platformCopy ?? {});
      setIgTagsDraft((post.platformCopy?.instagram_reels?.hashtags ?? []).join(" "));
      setTtTagsDraft((post.platformCopy?.tiktok?.hashtags ?? []).join(" "));
    }
  }, [serverCopySnapshot, post.title, post.captionEn, post.captionFr, post.hashtags, post.platformCopy]);

  useEffect(() => {
    if (post.reviewStatus === "processing" || Boolean(activeJob)) return;
    if (post.editRecipe) {
      setEditPreset(post.editRecipe.preset);
      setColorGrade(post.editRecipe.colorGrade ?? "clean_natural");
      setTweakStartSec(post.editRecipe.masterStartSec.toFixed(1));
      setTweakDurationSec(
        Math.max(
          4,
          Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec),
        ).toString(),
      );
      setBurnHookOverlay(post.editRecipe.burnHookOverlay);
      if (post.editRecipe.hookOverlayText) {
        setHookOverlayText(post.editRecipe.hookOverlayText);
      }
    }
  }, [post.editRecipe, post.reviewStatus, activeJob]);

  const clipOffsetsSignature = postRawClips
    .map((c) => `${c.id}:${c.detectedOffsetSec ?? ""}`)
    .join("|");

  useEffect(() => {
    if (primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined) {
      setTweakOffsetSec(primaryClip.detectedOffsetSec.toFixed(2));
    }
    const nextMap: Record<string, string> = {};
    for (const c of postRawClips) {
      nextMap[c.id] =
        c.detectedOffsetSec !== null && c.detectedOffsetSec !== undefined
          ? c.detectedOffsetSec.toFixed(2)
          : "0.00";
    }
    setTweakClipOffsets(nextMap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primaryClip?.detectedOffsetSec, clipOffsetsSignature]);

  const track = useMemo(
    () => catalog.find((c) => c.id === catalogItemId) ?? null,
    [catalog, catalogItemId],
  );
  const connectedPlatforms = useMemo(
    () => new Set(connections.map((c) => c.platform)),
    [connections],
  );
  const linkedSelectedTargets = platforms.filter((p) => connectedPlatforms.has(p));
  const pendingLinkedTargets = linkedSelectedTargets.filter((p) => {
    const st = post.platformDeliveries?.[p]?.status;
    return st !== "published" && st !== "inbox_ready";
  });
  const publishTargets =
    pendingLinkedTargets.length > 0 ? pendingLinkedTargets : linkedSelectedTargets;
  const deliveryEntries = platforms
    .map((p) => ({ platform: p, delivery: post.platformDeliveries?.[p] }))
    .filter(
      (entry): entry is { platform: PublishablePlatform; delivery: NonNullable<typeof entry.delivery> } =>
        Boolean(entry.delivery && entry.delivery.status !== "idle" && entry.delivery.status !== "scheduled"),
    );
  const failedDeliveryEntries = deliveryEntries.filter((e) => e.delivery.status === "failed");
  const hasPartialPublish =
    deliveryEntries.some((e) => e.delivery.status === "published" || e.delivery.status === "inbox_ready") &&
    pendingLinkedTargets.length > 0;
  const isProcessing = post.reviewStatus === "processing" || Boolean(activeJob);
  const isFailed = post.reviewStatus === "failed";
  const needsFootage = !isStoryPost && !post.videoUrl && !isProcessing && !isFailed;
  const onlyTikTokSelected =
    platforms.length > 0 &&
    !platforms.includes("instagram_reels") &&
    !platforms.includes("youtube_shorts");

  const togglePlatform = (p: PublishablePlatform) => {
    setPlatforms((prev) =>
      prev.includes(p)
        ? prev.length > 1
          ? prev.filter((x) => x !== p)
          : prev
        : [...prev, p],
    );
  };

  const addTags = () => {
    const raw = customTag.trim();
    if (!raw) return;
    const parsed = raw
      .split(/[\s,]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((t) => (t.startsWith("#") ? t : `#${t}`));
    setHashtags((prev) => Array.from(new Set([...prev, ...parsed])));
    setCustomTag("");
  };

  const saveChanges = async (silent = false) => {
    setIsSaving(true);
    try {
      await updateReviewPostServerFn({
        data: {
          postId: post.id,
          title,
          caption,
          onScreenHook: hookOverlayText,
          hashtags,
          platformCopy,
          autoFirstComment,
          firstCommentText,
          platforms,
          catalogItemId: catalogItemId || null,
          scheduledFor: scheduledForLocal
            ? parseStudioDateTimeLocalToIso(scheduledForLocal, studioTz)
            : null,
        },
      });
      if (!silent) {
        await onRefresh();
        toast.success("Saved changes");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save changes");
      throw err;
    } finally {
      setIsSaving(false);
    }
  };

  const handleRerender = async (
    overridePreset?: EditPreset,
    overrideColorGrade?: ColorGradePreset,
  ) => {
    const targetPreset = overridePreset ?? editPreset;
    const targetColorGrade = overrideColorGrade ?? colorGrade;
    const currentServerPreset = post.editRecipe?.preset ?? "punchy";
    const currentServerColorGrade = post.editRecipe?.colorGrade ?? "clean_natural";

    if (
      post.videoUrl &&
      !isFailed &&
      !hasPendingRenderTweaks &&
      ((overrideColorGrade !== undefined && targetColorGrade === currentServerColorGrade) ||
        (overridePreset !== undefined &&
          overrideColorGrade === undefined &&
          targetPreset === currentServerPreset))
    ) {
      return;
    }

    setIsRerendering(true);
    try {
      setEditPreset(targetPreset);
      setColorGrade(targetColorGrade);
      const offsetChanged = tweakOffsetSec !== serverOffsetStr;
      const parsedOffset =
        offsetChanged && tweakOffsetSec.trim() !== "" ? Number(tweakOffsetSec) : undefined;

      const startChanged = tweakStartSec !== serverStartStr;
      const parsedStart = startChanged
        ? tweakStartSec.trim() !== ""
          ? Number(tweakStartSec)
          : undefined
        : post.editRecipe?.masterStartSec;

      const durChanged = tweakDurationSec !== serverDurStr;
      const parsedDuration = durChanged
        ? tweakDurationSec.trim() !== ""
          ? Number(tweakDurationSec)
          : undefined
        : post.editRecipe
          ? Math.max(4, Math.min(45, post.editRecipe.masterEndSec - post.editRecipe.masterStartSec))
          : undefined;

      const overrideClipOffsets: Record<string, number> = {};
      if (postRawClips.length > 1 && hasClipOffsetTweaks) {
        for (const c of postRawClips) {
          const rawVal = tweakClipOffsets[c.id];
          if (rawVal !== undefined && rawVal.trim() !== "") {
            const num = Number(rawVal);
            if (Number.isFinite(num) && num >= -3600 && num <= 3600) {
              overrideClipOffsets[c.id] = num;
            }
          }
        }
      }

      await rerenderPostServerFn({
        data: {
          postId: post.id,
          preset: targetPreset,
          colorGrade: targetColorGrade,
          ...(parsedOffset !== undefined && Number.isFinite(parsedOffset)
            ? { overrideOffsetSec: parsedOffset }
            : {}),
          ...(Object.keys(overrideClipOffsets).length > 0 ? { overrideClipOffsets } : {}),
          ...(parsedStart !== undefined && Number.isFinite(parsedStart)
            ? { overrideMasterStartSec: parsedStart }
            : {}),
          ...(parsedDuration !== undefined && Number.isFinite(parsedDuration)
            ? { overrideDurationSec: Math.max(4, Math.min(45, parsedDuration)) }
            : {}),
          burnHookOverlay,
          hookOverlayText,
          hookOverlayStyle,
        },
      });
      trackStudioEvent("studio_post_rerender", {
        post_id: post.id,
        preset: targetPreset,
        color_grade: targetColorGrade,
        clip_count: postRawClips.length,
        has_offset_override:
          parsedOffset !== undefined || Object.keys(overrideClipOffsets).length > 0,
        has_negative_offset:
          (parsedOffset !== undefined && parsedOffset < 0) ||
          Object.values(overrideClipOffsets).some((v) => v < 0),
        burn_hook_overlay: burnHookOverlay,
      });
      await onRefresh();
      toast.success(
        overrideColorGrade
          ? `Re-rendering with "${COLOR_GRADE_META[targetColorGrade].label}" look...`
          : `Re-rendering with "${PRESET_LABELS[targetPreset].label}" preset...`,
      );
    } catch (err) {
      captureStudioError(err, {
        source: "review_card",
        action: "rerender",
        extra: { post_id: post.id },
      });
      toast.error(err instanceof Error ? err.message : "Could not start re-render");
    } finally {
      setIsRerendering(false);
    }
  };

  const handleApprove = async () => {
    setIsApproving(true);
    try {
      await saveChanges(true);
      const res = await approveReviewPostServerFn({
        data: {
          postId: post.id,
          scheduledFor: scheduledForLocal
            ? parseStudioDateTimeLocalToIso(scheduledForLocal, studioTz)
            : null,
        },
      });
      trackStudioEvent("studio_post_approved", {
        post_id: post.id,
        platforms: [...platforms],
        custom_slot: Boolean(scheduledForLocal),
      });
      await onRefresh();
      toast.success(`Approved! Auto-scheduled for ${formatSlot(res.scheduledFor, studioTz)}`);
    } catch (err) {
      captureStudioError(err, {
        source: "review_card",
        action: "approve",
        extra: { post_id: post.id },
      });
      toast.error(err instanceof Error ? err.message : "Could not approve post");
    } finally {
      setIsApproving(false);
    }
  };

  const handlePublishNow = async () => {
    if (linkedSelectedTargets.length === 0) {
      toast.error("Connect at least one selected channel in Tracks & Settings first.");
      setConfirmPublishOpen(false);
      return;
    }

    setIsPublishing(true);
    try {
      await saveChanges(true);
      const res = await publishPostNowServerFn({
        data: { postId: post.id, platforms: publishTargets },
      });
      trackStudioEvent("studio_post_publish_now", {
        post_id: post.id,
        platforms: [...publishTargets],
        outcome: res.allSucceeded ? "all_succeeded" : res.anySucceeded ? "partial" : "failed",
      });
      await onRefresh();
      setConfirmPublishOpen(false);
      if (res.allSucceeded) {
        const liveLabels = publishTargets.map((p) => PLATFORM_META[p].shortLabel).join(", ");
        toast.success(`Published "${title}" to ${liveLabels}!`);
      } else if (res.anySucceeded) {
        const succeededLabels = publishTargets
          .filter((p) => {
            const st = res.deliveries[p]?.status;
            return st === "published" || st === "inbox_ready";
          })
          .map((p) => PLATFORM_META[p].shortLabel);
        const failedDetails = publishTargets
          .filter((p) => res.deliveries[p]?.status === "failed")
          .map((p) => `${PLATFORM_META[p].shortLabel}: ${res.deliveries[p]?.error || "Failed"}`);
        toast.warning(
          `Published to ${succeededLabels.join(", ")}, but failed on ${failedDetails.join(" • ")}`,
          { duration: 9000 },
        );
      } else {
        const failedDetails = publishTargets
          .map((p) =>
            res.deliveries[p]?.error
              ? `${PLATFORM_META[p].shortLabel}: ${res.deliveries[p]?.error}`
              : null,
          )
          .filter(Boolean);
        toast.error(failedDetails.join(" • ") || "Publishing failed", { duration: 8000 });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Publish failed");
    } finally {
      setIsPublishing(false);
    }
  };

  const handleDiscard = async () => {
    setIsDiscarding(true);
    try {
      await deleteSocialPostServerFn({ data: { id: post.id } });
      trackStudioEvent("studio_post_discarded", { post_id: post.id, status: post.status });
      await onRefresh();
      setConfirmDiscardOpen(false);
      toast.success("Discarded draft");
    } catch (err) {
      captureStudioError(err, { source: "review_card", action: "discard", extra: { post_id: post.id } });
      toast.error("Could not delete draft");
    } finally {
      setIsDiscarding(false);
    }
  };

  const executeRerollCopy = async () => {
    const prevSnapshot = {
      title,
      caption,
      hashtags: [...hashtags],
      platformCopy: structuredClone(platformCopy),
      onScreenHook: hookOverlayText,
    };
    setIsRerollingCopy(true);
    try {
      const res = await rerollPostCopyServerFn({ data: { postId: post.id } });
      await onRefresh();
      trackStudioEvent("studio_post_reroll_copy", {
        post_id: post.id,
        source: res.source,
      });
      const undoAction = {
        label: "Undo",
        onClick: () => {
          void updateReviewPostServerFn({
            data: {
              postId: post.id,
              title: prevSnapshot.title,
              caption: prevSnapshot.caption,
              hashtags: prevSnapshot.hashtags,
              platformCopy: prevSnapshot.platformCopy,
              onScreenHook: prevSnapshot.onScreenHook,
            },
          }).then(() => {
            void onRefresh();
            toast.success("Restored previous copy");
          });
        },
      };
      toast.success("Applied copy template from Settings", {
        action: undoAction,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not apply copy template");
    } finally {
      setIsRerollingCopy(false);
    }
  };

  const handleCreateHookAbPack = async () => {
    setIsCreatingHookPack(true);
    try {
      const res = await createHookVariantPackServerFn({
        data: {
          sourcePostId: post.id,
          hookOverlayStyle: "kinetic_pop",
        },
      });
      toast.success("Created 3-Hook A/B Pack & active Growth Experiment", {
        description: `Queued ${res.postIds.length} kinetic-hook variants spaced across upcoming cadence slots.`,
      });
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate 3-Hook A/B Pack");
    } finally {
      setIsCreatingHookPack(false);
    }
  };

  const handleRerollCopy = () => {
    if (isCopyDirty) {
      setConfirmRerollAction("copy");
      return;
    }
    void executeRerollCopy();
  };

  const executeRerollEdit = async () => {
    setIsRerendering(true);
    try {
      await rerollPostEditServerFn({ data: { postId: post.id } });
      await onRefresh();
      trackStudioEvent("studio_post_reroll_edit", { post_id: post.id });
      toast.success("Picking an alternate cut & re-rendering...");
    } catch (err) {
      captureStudioError(err, {
        source: "review_card",
        action: "reroll_edit",
        extra: { post_id: post.id },
      });
      toast.error(err instanceof Error ? err.message : "Could not re-roll edit");
    } finally {
      setIsRerendering(false);
    }
  };

  const handleRerollEdit = () => {
    if (isCopyDirty || hasPendingRenderTweaks) {
      setConfirmRerollAction("edit");
      return;
    }
    void executeRerollEdit();
  };

  const handleShuffleMultiTakeCuts = async () => {
    setIsRerendering(true);
    try {
      await rerenderPostServerFn({
        data: {
          postId: post.id,
          preset: post.editRecipe?.preset ?? editPreset,
          variationSeed: Math.floor(Math.random() * 1000) + 1,
        },
      });
      await onRefresh();
      trackStudioEvent("studio_post_shuffle_cuts", { post_id: post.id });
      toast.success("Shuffling multi-take angle cuts & re-rendering...");
    } catch (err) {
      captureStudioError(err, {
        source: "review_card",
        action: "shuffle_cuts",
        extra: { post_id: post.id },
      });
      toast.error(err instanceof Error ? err.message : "Could not shuffle cuts");
    } finally {
      setIsRerendering(false);
    }
  };

  const handleSavePrimaryToVault = async () => {
    if (!primaryClip) return;
    setIsSavingToVault(true);
    try {
      const res = await saveRawClipToVaultServerFn({
        data: {
          rawClipId: primaryClip.id,
          label: title.trim() || undefined,
          tags: ["performance"],
          energyLevel: "high",
        },
      });
      await onRefresh();
      trackStudioEvent("studio_post_saved_to_vault", {
        post_id: post.id,
        already_existed: res.alreadyExisted,
      });
      toast.success(
        res.alreadyExisted
          ? "Clip is already saved & protected in your B-Roll Vault."
          : "Saved clip to B-Roll Vault (exempt from auto-cleanup).",
      );
    } catch (err) {
      captureStudioError(err, {
        source: "review_card",
        action: "save_to_vault",
        extra: { post_id: post.id },
      });
      toast.error(err instanceof Error ? err.message : "Could not save clip to Vault");
    } finally {
      setIsSavingToVault(false);
    }
  };

  const handleShareReviewLink = async () => {
    setIsSharingReviewLink(true);
    try {
      const link = await createReviewLinkServerFn({
        data: {
          postId: post.id,
          label: `${stageName || "Studio"} — Client / Label Review`,
          allowApproval: true,
          expiresInDays: 14,
        },
      });
      const url =
        typeof window !== "undefined"
          ? `${window.location.origin}/review/${link.token}`
          : `/review/${link.token}`;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        toast.success("Shareable client review link copied", { description: url });
      } else {
        toast.success("Shareable client review link created", { description: url });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create review link");
    } finally {
      setIsSharingReviewLink(false);
    }
  };

  const handleRetryFailedNonClipRender = async () => {
    setIsRetryingNonClipRender(true);
    try {
      if (post.contentMode === "creator_brand" && post.videoUrl) {
        const savedCreator = post.editRecipe?.creatorEdit;
        await renderCreatorVideoServerFn({
          data: {
            postId: post.id,
            silenceCutMode: savedCreator?.silenceCutMode ?? "natural",
            captionsEnabled: savedCreator?.captionsEnabled ?? true,
            captionStyle: savedCreator?.captionStyle ?? "studio_clean",
            backgroundTrackId: savedCreator?.backgroundTrackId ?? null,
            musicVolumeDb: savedCreator?.musicVolumeDb ?? -18,
          },
        });
        await onRefresh();
        toast.success("Re-queued Creator Retention Edit");
      } else if (post.editRecipe?.visualizerTemplate && post.catalogItemId) {
        await createVisualizerPostServerFn({
          data: {
            catalogItemId: post.catalogItemId,
            existingPostId: post.id,
            template: post.editRecipe.visualizerTemplate,
            preset: post.editRecipe.preset ?? editPreset,
            hookOverlayText: post.editRecipe.hookOverlayText || post.onScreenHookEn || undefined,
            overrideMasterStartSec: post.editRecipe.masterStartSec,
            overrideDurationSec: Math.max(
              4,
              Math.min(35, Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)),
            ),
            platforms,
          },
        });
        await onRefresh();
        toast.success("Re-queued Audio Visualizer render");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not retry render");
    } finally {
      setIsRetryingNonClipRender(false);
    }
  };

  const seekToReviewTimestamp = (sec: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.currentTime = Math.max(0, sec);
    void vid.play().catch(() => {});
  };

  const hasChangesRequested = postComments.some((c) => c.decision === "changes_requested");
  const primarySavedInVault = primaryClip ? vaultStorageKeys.has(primaryClip.storageKey) : false;
  const vaultSourceKind = post.editRecipe?.vaultSource?.kind;

  const isMultiTake = postRawClips.length > 1 || post.editMode === "multi_take";
  const cutCount = post.editRecipe?.segments?.length ?? 0;

  const syncPct =
    primaryClip?.syncConfidence !== null && primaryClip?.syncConfidence !== undefined
      ? Math.round(primaryClip.syncConfidence * 100)
      : null;

  // Register card actions in parent Map ref keyed by post.id (no registration race)
  const actionsRef = useRef<ActiveReviewCardActions | null>(null);
  actionsRef.current = {
    togglePlay: () => {
      const vid = videoRef.current;
      if (!vid) return;
      if (vid.paused) {
        void vid.play().catch(() => {});
      } else {
        vid.pause();
      }
    },
    approve: () => {
      if (!isProcessing && !isApproving && !isPublishing && post.videoUrl) {
        void handleApprove();
      }
    },
    rerollCopy: () => {
      if (!isProcessing && !isRerollingCopy) {
        handleRerollCopy();
      }
    },
    rerollEdit: () => {
      if (primaryClip && !isProcessing && !isRerendering) {
        handleRerollEdit();
      }
    },
    openDiscard: () => {
      setConfirmDiscardOpen(true);
    },
    saveIfDirty: async () => {
      if (isCopyDirty) {
        await saveChanges(true);
      }
    },
  };

  useEffect(() => {
    registerCardActions(post.id, {
      togglePlay: () => actionsRef.current?.togglePlay(),
      approve: () => actionsRef.current?.approve(),
      rerollCopy: () => actionsRef.current?.rerollCopy(),
      rerollEdit: () => actionsRef.current?.rerollEdit(),
      openDiscard: () => actionsRef.current?.openDiscard(),
      saveIfDirty: () => actionsRef.current?.saveIfDirty() ?? Promise.resolve(),
    });
    return () => registerCardActions(post.id, null);
  }, [post.id, registerCardActions]);

  useEffect(() => {
    if (isActiveCard && scrollOnFocus && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [isActiveCard, scrollOnFocus]);

  return (
    <div
      ref={cardRef}
      onClick={onFocusCard}
      className={cn(
        "grid gap-6 rounded-md border bg-card p-4 transition-colors sm:p-5 md:grid-cols-[248px_1fr] lg:grid-cols-[280px_1fr]",
        isActiveCard
          ? "border-primary/65 ring-1 ring-primary/30"
          : "border-border hover:border-rule-strong",
      )}
    >
      {/* Left: Unobstructed Vertical 9:16 Proof Stage + Safe-Zone Guide */}
      <div className="flex flex-col gap-2.5">
        <div className="relative overflow-hidden rounded-[4px] border border-rule-strong bg-black">
          {isStoryPost && post.thumbnailUrl ? (
            <div className="relative mx-auto aspect-9/16 max-h-[420px] w-[min(100%,calc(420px*9/16))] overflow-hidden">
              <img
                src={post.thumbnailUrl}
                alt={post.title}
                className="size-full object-cover"
              />
            </div>
          ) : post.videoUrl && !isProcessing ? (
            <div className="relative mx-auto aspect-9/16 max-h-[420px] w-[min(100%,calc(420px*9/16))] overflow-hidden">
              <video
                ref={videoRef}
                key={post.videoUrl}
                src={post.videoUrl}
                poster={post.thumbnailUrl ?? undefined}
                controls
                playsInline
                loop
                preload="metadata"
                className="size-full object-cover"
              />
              <SafeZoneOverlay
                mode={safeZoneMode}
                captionPreview={caption}
                handlePreview={
                  connections.find((c) => c.platform === "instagram_reels")?.accountName ||
                  undefined
                }
              />
            </div>
          ) : (
            <div className="mx-auto flex aspect-9/16 max-h-[420px] w-[min(100%,calc(420px*9/16))] flex-col items-center justify-center gap-2.5 px-4 text-center text-xs text-muted-foreground">
              {isFailed ? (
                <>
                  <IconAlertTriangle className="size-8 text-rose-400" />
                  <p className="font-semibold text-rose-300">Auto-edit failed</p>
                  {lastFailedJob?.error ? (
                    <p className="line-clamp-3 text-xs text-rose-200/80">
                      {lastFailedJob.error}
                    </p>
                  ) : null}
                  {primaryClip ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isRerendering}
                      onClick={() => void handleRerender()}
                    >
                      <IconRefresh className={cn("size-3.5", isRerendering && "animate-spin")} />
                      <span>Retry Render</span>
                    </Button>
                  ) : (post.contentMode === "creator_brand" && post.videoUrl) ||
                    (post.editRecipe?.visualizerTemplate && post.catalogItemId) ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isRetryingNonClipRender}
                      onClick={() => void handleRetryFailedNonClipRender()}
                    >
                      <IconRefresh
                        className={cn("size-3.5", isRetryingNonClipRender && "animate-spin")}
                      />
                      <span>Retry Render</span>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setShowTweak(true)}
                    >
                      <IconEdit className="size-3.5" />
                      <span>Inspect &amp; Edit</span>
                    </Button>
                  )}
                </>
              ) : needsFootage ? (
                <div className="flex w-full flex-col items-center gap-2.5 text-center">
                  <div className="flex size-10 items-center justify-center border border-amber-500/45 bg-amber-500/15 text-amber-300">
                    <IconVideo className="size-5" />
                  </div>
                  <p className="font-semibold text-foreground">Footage Needed — Rollout Slot</p>
                  {post.audioTimestamp ? (
                    <p className="font-mono text-xs text-violet-300">{post.audioTimestamp}</p>
                  ) : null}
                  {post.shotList && post.shotList.length > 0 ? (
                    <ul className="w-full space-y-1 border border-border/60 bg-background/60 p-2 text-left text-[0.7rem] text-muted-foreground">
                      {post.shotList.slice(0, 3).map((s) => (
                        <li key={s.id} className="line-clamp-2">
                          • {s.text}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <input
                    ref={attachFileInputRef}
                    type="file"
                    accept="video/mp4,video/quicktime,video/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      setIsAttachingFootage(true);
                      void onAttachUploadForPost(post, f).finally(() =>
                        setIsAttachingFootage(false),
                      );
                    }}
                  />
                  <div className="flex w-full flex-col gap-1.5 pt-1">
                    {track && (track.masterAudioPath || track.audioPreviewUrl) ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isAttachingFootage}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenRecordForPost(post);
                        }}
                        className="w-full"
                      >
                        <IconCamera className="size-3.5" />
                        <span>Record Take</span>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isAttachingFootage}
                      onClick={(e) => {
                        e.stopPropagation();
                        attachFileInputRef.current?.click();
                      }}
                      className="w-full"
                    >
                      {isAttachingFootage ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconUpload className="size-3.5" />
                      )}
                      <span>Upload Clip</span>
                    </Button>
                    {brollClips.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isAttachingFootage}
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowVaultAttach((v) => !v);
                        }}
                        className="w-full text-violet-300"
                      >
                        <span>{showVaultAttach ? "Hide Vault Clips" : "Pick from Vault"}</span>
                      </Button>
                    ) : null}
                    {showVaultAttach && brollClips.length > 0 ? (
                      <div className="max-h-28 w-full space-y-1 overflow-y-auto border border-border/70 bg-background/85 p-1.5 text-left">
                        {brollClips.slice(0, 8).map((clip) => (
                          <button
                            key={clip.id}
                            type="button"
                            disabled={isAttachingFootage}
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsAttachingFootage(true);
                              setShowVaultAttach(false);
                              void onAttachVaultClipForPost(post, clip).finally(() =>
                                setIsAttachingFootage(false),
                              );
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-2 py-1 text-left text-xs text-foreground hover:bg-primary/20"
                          >
                            <span className="truncate">{clip.label}</span>
                            <span className="shrink-0 font-mono text-[0.65rem] text-muted-foreground">
                              {clip.durationSec ? `${Math.round(clip.durationSec)}s` : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : (
                <>
                  <IconLoader2 className="size-8 animate-spin text-violet-300" />
                  <p className="font-semibold text-foreground">
                    {activeJob?.stageLabel || "Preparing auto-edit..."}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Syncing audio &amp; rendering beat-synced 1080×1920 video
                  </p>
                </>
              )}
            </div>
          )}

          {activeJob ? (
            <div className="absolute inset-x-0 bottom-0 bg-background/92 p-2.5 backdrop-blur-md">
              <div className="flex items-center justify-between text-[0.68rem]">
                <span className="truncate font-semibold text-foreground">
                  {activeJob.stageLabel}
                </span>
                <span className="ml-2 shrink-0 font-mono font-semibold text-violet-300">
                  {activeJob.progress}%
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden bg-muted">
                <div
                  className="h-full bg-primary transition-all duration-300"
                  style={{ width: `${Math.max(6, activeJob.progress)}%` }}
                />
              </div>
            </div>
          ) : null}
        </div>

        {/* Video Preview Controls: Safe-Zone Overlay + Cover Frame */}
        {post.videoUrl && !isProcessing ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1 rounded-[4px] border border-border bg-well px-2.5 py-1.5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <IconFrame className="size-3.5 text-violet-300" />
                <span>Safe Zone</span>
              </span>
              <div className="inline-flex items-center gap-0.5 font-mono text-[11px]">
                {(
                  [
                    { id: "off", label: "Off" },
                    { id: "instagram_reels", label: "IG" },
                    { id: "tiktok", label: "TT" },
                    { id: "youtube_shorts", label: "YT" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSafeZoneMode(opt.id);
                    }}
                    className={cn(
                      "cursor-pointer rounded-[3px] px-1.5 py-0.5 font-medium transition-colors",
                      safeZoneMode === opt.id
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <Button
              type="button"
              size="xs"
              variant={showCoverPicker ? "secondary" : "outline"}
              onClick={(e) => {
                e.stopPropagation();
                setShowCoverPicker((v) => !v);
              }}
              className="w-full justify-center"
              title="Pick a sharp cover frame for Instagram Reels & Shorts"
            >
              <IconPhoto className="size-3.5 text-violet-300" />
              <span>{showCoverPicker ? "Hide Cover Picker" : "Choose Cover Frame"}</span>
            </Button>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 text-[0.68rem] text-muted-foreground">
          <span className="truncate" title={post.videoFileName || primaryClip?.fileName || ""}>
            {post.videoFileName || primaryClip?.fileName || "Uploaded clip"}
          </span>
          {post.videoSizeBytes ? (
            <span className="shrink-0 font-mono">{formatBytes(post.videoSizeBytes)}</span>
          ) : null}
        </div>
      </div>

      {/* Right: Quick Review Controls & 1-Tap Approve */}
      <div className="flex min-w-0 flex-col justify-between gap-4">
        <div className="space-y-3.5">
          {/* Header Badges (consolidated + separated Discard action) */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge className="border-amber-500/40 bg-amber-500/15 text-xs text-amber-200">
                  <IconCalendarClock className="mr-1 size-3" />
                  Slot:{" "}
                  {formatSlot(
                    scheduledForLocal
                      ? parseStudioDateTimeLocalToIso(scheduledForLocal, studioTz)
                      : post.scheduledFor,
                    studioTz,
                  )}
                </Badge>
                {track ? (
                  <Badge variant="outline" className="text-xs">
                    <IconDisc className="mr-1 size-3 text-violet-300" />
                    {track.title} ({track.bpm ?? 200} BPM)
                  </Badge>
                ) : null}
                {vaultSourceKind ? (
                  <Badge className="border-fuchsia-400/45 bg-fuchsia-500/15 text-xs text-fuchsia-200">
                    {vaultSourceKind === "evergreen_recycle" ? "Recycled Cut" : "B-Roll Vault"}
                  </Badge>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                {!isStoryPost ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSharingReviewLink}
                    onClick={() => void handleShareReviewLink()}
                    title="Copy a no-login /review link for client or label A&R feedback"
                  >
                    {isSharingReviewLink ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconShare className="size-3.5 text-violet-300" />
                    )}
                    <span className="hidden sm:inline">Share Review</span>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant={showTweak ? "secondary" : "outline"}
                  onClick={() => setShowTweak((v) => !v)}
                >
                  <IconEdit className="size-3.5" />
                  <span>{showTweak ? "Close Edit & Sync" : "Edit & Sync"}</span>
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="More draft actions"
                        title="More actions"
                      />
                    }
                  >
                    <IconDots className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    {primaryClip ? (
                      <DropdownMenuItem
                        disabled={isProcessing || isRerendering}
                        onClick={handleRerollEdit}
                      >
                        <IconRefresh className={cn("size-4", isRerendering && "animate-spin")} />
                        <span>Re-roll Edit</span>
                      </DropdownMenuItem>
                    ) : null}
                    {isMultiTake ? (
                      <DropdownMenuItem
                        disabled={isProcessing || isRerendering}
                        onClick={() => void handleShuffleMultiTakeCuts()}
                      >
                        <IconArrowsShuffle className="size-4 text-violet-300" />
                        <span>Shuffle Angle Cuts</span>
                      </DropdownMenuItem>
                    ) : null}
                    {primaryClip || post.editRecipe?.visualizerTemplate ? (
                      <DropdownMenuItem
                        disabled={isProcessing || isRerendering || isCreatingHookPack}
                        onClick={() => void handleCreateHookAbPack()}
                      >
                        <IconFlask className="size-4 text-violet-300" />
                        <span>
                          {isCreatingHookPack
                            ? "Building 3-Hook A/B Pack..."
                            : "Generate 3-Hook A/B Pack"}
                        </span>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                      disabled={isProcessing || isRerollingCopy}
                      onClick={handleRerollCopy}
                    >
                      <IconSparkles className="size-4 text-violet-300" />
                      <span>Apply Copy Template</span>
                    </DropdownMenuItem>
                    {primaryClip ? (
                      <DropdownMenuItem
                        disabled={isSavingToVault || primarySavedInVault}
                        onClick={() => void handleSavePrimaryToVault()}
                      >
                        {primarySavedInVault ? (
                          <IconCheck className="size-4 text-emerald-300" />
                        ) : (
                          <IconBookmarkPlus className="size-4 text-violet-300" />
                        )}
                        <span>
                          {primarySavedInVault ? "Saved in B-Roll Vault" : "Save Raw Clip to Vault"}
                        </span>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => setConfirmDiscardOpen(true)}
                    >
                      <IconTrash className="size-4" />
                      <span>Discard Draft</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Compact 1-Line Technical Subtitle */}
            {(primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined) ||
            isMultiTake ||
            post.editRecipe ? (
              <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                {primaryClip && primaryClip.detectedOffsetSec !== null ? (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      (syncPct ?? 0) >= 35 ? "text-emerald-300" : "text-amber-200",
                    )}
                  >
                    <IconWaveSine className="size-3.5" />
                    {(syncPct ?? 0) >= 35
                      ? `Synced @ ${formatSec(primaryClip.detectedOffsetSec)} (${syncPct}%)`
                      : `Drop-Snap @ ${formatSec(primaryClip.detectedOffsetSec)}`}
                  </span>
                ) : null}
                {isMultiTake ? (
                  <span className="inline-flex items-center gap-1 text-violet-200">
                    <IconArrowsShuffle className="size-3.5" />
                    {postRawClips.length} Angles{cutCount > 1 ? ` · ${cutCount} Cuts` : ""}
                  </span>
                ) : null}
                {post.editRecipe ? (
                  <span className="inline-flex items-center gap-1 text-violet-200">
                    <IconBolt className="size-3.5" />
                    {PRESET_LABELS[post.editRecipe.preset]?.label ?? post.editRecipe.preset} ·{" "}
                    {COLOR_GRADE_META[post.editRecipe.colorGrade ?? "clean_natural"]?.shortLabel ??
                      "Natural"}{" "}
                    · {Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)}s
                  </span>
                ) : null}
              </p>
            ) : null}
          </div>

          {/* Clean Visual Style Strip (Beat FX & Color Look only) */}
          {primaryClip ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border/55 bg-background/60 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[0.7rem] font-semibold text-muted-foreground">
                  <IconWand className="size-3.5 text-violet-300" />
                  <span>Beat FX</span>
                </span>
                <div className="inline-flex rounded-md border border-border/70 bg-background/70 p-0.5">
                  {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => {
                    const displayedPreset =
                      (activeJob?.payload?.preset as EditPreset | undefined) ??
                      (isProcessing ? editPreset : (post.editRecipe?.preset ?? editPreset));
                    const active = displayedPreset === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        disabled={isProcessing || isRerendering}
                        onClick={() => void handleRerender(p)}
                        title={PRESET_LABELS[p].hint}
                        className={cn(
                          "cursor-pointer rounded px-2 py-0.5 text-[0.7rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {PRESET_LABELS[p].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[0.7rem] font-semibold text-muted-foreground">
                  <IconPalette className="size-3.5 text-violet-300" />
                  <span>Look</span>
                </span>
                <div className="inline-flex rounded-md border border-border/70 bg-background/70 p-0.5">
                  {COLOR_GRADE_LIST.map((g) => {
                    const displayedColorGrade =
                      (activeJob?.payload?.colorGrade as ColorGradePreset | undefined) ??
                      (isProcessing ? colorGrade : (post.editRecipe?.colorGrade ?? colorGrade));
                    const active = displayedColorGrade === g;
                    return (
                      <button
                        key={g}
                        type="button"
                        disabled={isProcessing || isRerendering}
                        onClick={() => void handleRerender(undefined, g)}
                        title={COLOR_GRADE_META[g].hint}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[0.7rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span
                          className={cn("size-1.5 rounded-full", COLOR_GRADE_META[g].swatchClass)}
                        />
                        <span>{COLOR_GRADE_META[g].shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {isMultiTake && postRawClips.length > 1 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[0.68rem]">
              {postRawClips.map((c, idx) => {
                const pct =
                  c.syncConfidence !== null && c.syncConfidence !== undefined
                    ? Math.round(c.syncConfidence * 100)
                    : null;
                return (
                  <span
                    key={c.id}
                    className="border border-border/60 bg-background/60 px-2 py-0.5 text-muted-foreground"
                  >
                    Take {idx + 1}
                    {c.detectedOffsetSec !== null && c.detectedOffsetSec !== undefined
                      ? ` @ ${formatSec(c.detectedOffsetSec)}${pct !== null ? ` (${pct}%)` : ""}`
                      : " (syncing...)"}
                  </span>
                );
              })}
            </div>
          ) : null}

          {post.editRecipe?.autopilotEvaluation?.requested &&
          !post.editRecipe.autopilotEvaluation.approved &&
          post.editRecipe.autopilotEvaluation.holdReason ? (
            <div className="flex items-start gap-2 border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-xs text-amber-100">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
              <div>
                <span className="font-semibold text-amber-200">
                  Held by Autopilot safety check:{" "}
                </span>
                <span>{post.editRecipe.autopilotEvaluation.holdReason}</span>
              </div>
            </div>
          ) : null}

          {postComments.length > 0 ? (
            <div className="space-y-2 border-y border-border bg-well/65 px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <IconMessageCircle className="size-3.5 text-violet-300" />
                  <span>Client / Label Feedback ({postComments.length})</span>
                </span>
                {hasChangesRequested ? (
                  <StudioStamp tone="danger" dot>
                    CHANGES REQUESTED
                  </StudioStamp>
                ) : null}
              </div>
              <div className="divide-y divide-border/70">
                {postComments.slice(0, 4).map((c) => (
                  <div key={c.id} className="space-y-1 py-1.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">{c.authorName}</span>
                      <div className="flex items-center gap-1.5">
                        {typeof c.timestampSec === "number" ? (
                          <button
                            type="button"
                            onClick={() => seekToReviewTimestamp(c.timestampSec!)}
                            className="cursor-pointer rounded-[3px] border border-primary/45 bg-primary/14 px-1.5 py-0.5 font-mono text-[11px] text-violet-200 tabular-nums transition-colors hover:bg-primary/24 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                            title="Jump video preview to this timestamp"
                          >
                            @{formatPinTimecode(c.timestampSec)}
                          </button>
                        ) : null}
                        {c.decision === "changes_requested" ? (
                          <StudioStamp tone="danger">EDITS</StudioStamp>
                        ) : c.decision === "approved" ? (
                          <StudioStamp tone="success">APPROVED</StudioStamp>
                        ) : null}
                      </div>
                    </div>
                    {c.body ? (
                      <p className="leading-relaxed text-muted-foreground">{c.body}</p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {post.editRecipe?.aiDirector?.directorNotes ? (
            <div className="flex items-start gap-2 border-l-2 border-violet-400/70 bg-primary/10 px-3 py-2 text-xs text-muted-foreground">
              <IconSparkles className="mt-0.5 size-3.5 shrink-0 text-violet-300" />
              <div>
                <span className="font-semibold text-foreground">
                  {post.editRecipe.aiDirector.source === "gemini"
                    ? "AI Director"
                    : "DSP Director"}
                  :{" "}
                </span>
                <span>{post.editRecipe.aiDirector.directorNotes}</span>
              </div>
            </div>
          ) : null}

          {/* Optional Per-Platform Copy Tabs (All / YT / IG / TikTok) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Platform copy variants"
                className="inline-flex rounded-[4px] border border-border/75 bg-well p-0.5 text-[0.68rem]"
              >
                {(
                  [
                    { id: "all", label: "All (Shared)" },
                    {
                      id: "youtube_shorts",
                      label: "YT Shorts",
                      hasCustom: Boolean(
                        platformCopy.youtube_shorts?.title || platformCopy.youtube_shorts?.description,
                      ),
                    },
                    {
                      id: "instagram_reels",
                      label: "IG Reels",
                      hasCustom: Boolean(platformCopy.instagram_reels?.caption),
                    },
                    {
                      id: "tiktok",
                      label: "TikTok",
                      hasCustom: Boolean(platformCopy.tiktok?.caption),
                    },
                  ] as const
                ).map((tab) => {
                  const active = copyTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCopyTab(tab.id)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none",
                        active
                          ? "bg-primary/25 text-violet-100"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span>{tab.label}</span>
                      {"hasCustom" in tab && tab.hasCustom ? (
                        <span className="size-1.5 rounded-full bg-violet-400" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {copyTab !== "all" ? (
                <span className="text-[0.64rem] text-muted-foreground">
                  {copyTab === "tiktok"
                    ? "Optional override (defaults to Title + hashtags if empty)"
                    : "Tailored override (falls back to Shared if empty)"}
                </span>
              ) : null}
            </div>

            {copyTab === "all" ? (
              <>
                {/* Title */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-title`}
                      className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Title
                    </label>
                    <span
                      className={cn(
                        "font-mono text-[0.65rem]",
                        title.length > 100
                          ? "text-rose-300"
                          : title.length > 85
                            ? "text-amber-300"
                            : "text-muted-foreground/80",
                      )}
                    >
                      {title.length}/100
                    </span>
                  </div>
                  <input
                    id={`${idPrefix}-title`}
                    type="text"
                    value={title}
                    aria-invalid={title.length > 100 ? true : undefined}
                    aria-describedby={title.length > 100 ? `${idPrefix}-title-error` : undefined}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Video / YouTube Shorts title..."
                    className="h-9 w-full rounded-[4px] border border-border/75 bg-well px-3 text-sm font-semibold text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none aria-invalid:border-rose-400"
                  />
                  {title.length > 100 ? (
                    <p id={`${idPrefix}-title-error`} className="text-xs text-rose-300">
                      YouTube Shorts titles truncate above 100 characters.
                    </p>
                  ) : null}
                </div>

                {/* Caption */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-caption`}
                      className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Caption
                    </label>
                    <span className="font-mono text-[0.65rem] text-muted-foreground/80">
                      {caption.length} chars
                    </span>
                  </div>
                  <textarea
                    id={`${idPrefix}-caption`}
                    rows={3}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    placeholder="Direct, human caption..."
                    className="w-full resize-y border border-border/75 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  />
                </div>
              </>
            ) : copyTab === "youtube_shorts" ? (
              <>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-yt-title`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      YouTube Shorts Title (searchable)
                    </label>
                    <span className="font-mono text-xs text-muted-foreground/80">
                      {(platformCopy.youtube_shorts?.title ?? "").length}/100
                    </span>
                  </div>
                  <input
                    id={`${idPrefix}-yt-title`}
                    type="text"
                    maxLength={100}
                    value={platformCopy.youtube_shorts?.title ?? ""}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        youtube_shorts: {
                          ...prev.youtube_shorts,
                          title: e.target.value,
                        },
                      }))
                    }
                    placeholder={title || "LIL SBD - Track Name (200 BPM Uptempo)"}
                    className="h-9 w-full border border-border/75 bg-background/80 px-3 text-sm font-semibold text-foreground transition-colors focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-yt-desc`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      YouTube Shorts Description
                    </label>
                    <span
                      className={cn(
                        "font-mono text-xs",
                        (platformCopy.youtube_shorts?.description ?? "").length > 820
                          ? "text-amber-300"
                          : "text-muted-foreground/80",
                      )}
                    >
                      {(platformCopy.youtube_shorts?.description ?? "").length}/900
                    </span>
                  </div>
                  <textarea
                    id={`${idPrefix}-yt-desc`}
                    rows={3}
                    maxLength={900}
                    value={platformCopy.youtube_shorts?.description ?? ""}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        youtube_shorts: {
                          ...prev.youtube_shorts,
                          description: e.target.value,
                        },
                      }))
                    }
                    placeholder={caption}
                    className="w-full resize-y border border-border/75 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground transition-colors focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
              </>
            ) : copyTab === "instagram_reels" ? (
              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-ig-caption`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Instagram Reels Caption
                    </label>
                    <span
                      className={cn(
                        "font-mono text-xs",
                        (platformCopy.instagram_reels?.caption ?? "").length > 540
                          ? "text-amber-300"
                          : "text-muted-foreground/80",
                      )}
                    >
                      {(platformCopy.instagram_reels?.caption ?? "").length}/600
                    </span>
                  </div>
                  <textarea
                    id={`${idPrefix}-ig-caption`}
                    rows={3}
                    maxLength={600}
                    value={platformCopy.instagram_reels?.caption ?? ""}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        instagram_reels: {
                          ...prev.instagram_reels,
                          caption: e.target.value,
                        },
                      }))
                    }
                    placeholder={caption}
                    className="w-full resize-y border border-border/75 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground transition-colors focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-ig-tags`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      IG Hashtags (space-separated)
                    </label>
                    <span className="font-mono text-xs text-muted-foreground/80">
                      {(platformCopy.instagram_reels?.hashtags ?? []).length} tags (3–6 ideal)
                    </span>
                  </div>
                  <input
                    id={`${idPrefix}-ig-tags`}
                    type="text"
                    value={igTagsDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setIgTagsDraft(raw);
                      setPlatformCopy((prev) => ({
                        ...prev,
                        instagram_reels: {
                          ...prev.instagram_reels,
                          hashtags: parseHashtagDraft(raw),
                        },
                      }));
                    }}
                    onBlur={() => {
                      const normalized = parseHashtagDraft(igTagsDraft);
                      setIgTagsDraft(normalized.join(" "));
                    }}
                    placeholder={hashtags.join(" ")}
                    className="h-8 w-full border border-border/75 bg-background/80 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-tt-caption`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      TikTok Caption
                    </label>
                    <span
                      className={cn(
                        "font-mono text-xs",
                        (platformCopy.tiktok?.caption ?? "").length > 360
                          ? "text-amber-300"
                          : "text-muted-foreground/80",
                      )}
                    >
                      {(platformCopy.tiktok?.caption ?? "").length}/400
                    </span>
                  </div>
                  <textarea
                    id={`${idPrefix}-tt-caption`}
                    rows={3}
                    maxLength={400}
                    value={platformCopy.tiktok?.caption ?? ""}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        tiktok: {
                          ...prev.tiktok,
                          caption: e.target.value,
                        },
                      }))
                    }
                    placeholder={
                      title.replace(/\s*#shorts\b/gi, "").trim() || caption || "Short TikTok caption..."
                    }
                    className="w-full resize-y border border-border/75 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground transition-colors focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor={`${idPrefix}-tt-tags`}
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      TikTok Hashtags (space-separated)
                    </label>
                    <span className="font-mono text-xs text-muted-foreground/80">
                      {(platformCopy.tiktok?.hashtags ?? []).length} tags (3–5 ideal)
                    </span>
                  </div>
                  <input
                    id={`${idPrefix}-tt-tags`}
                    type="text"
                    value={ttTagsDraft}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setTtTagsDraft(raw);
                      setPlatformCopy((prev) => ({
                        ...prev,
                        tiktok: {
                          ...prev.tiktok,
                          hashtags: parseHashtagDraft(raw),
                        },
                      }));
                    }}
                    onBlur={() => {
                      const normalized = parseHashtagDraft(ttTagsDraft);
                      setTtTagsDraft(normalized.join(" "));
                    }}
                    placeholder={hashtags.slice(0, 4).join(" ")}
                    className="h-8 w-full border border-border/75 bg-background/80 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Compact Auto First Comment Row (expands custom text only on demand) */}
          <div
            className={cn(
              "space-y-2 rounded-lg border border-border/60 bg-background/55 px-3 py-2 text-xs",
              onlyTikTokSelected && "opacity-65",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`${idPrefix}-first-comment`}
                className="inline-flex cursor-pointer items-center gap-2 text-foreground"
              >
                <Switch
                  id={`${idPrefix}-first-comment`}
                  size="sm"
                  checked={autoFirstComment}
                  onCheckedChange={setAutoFirstComment}
                />
                <span className="font-medium">Auto First Comment</span>
                <span className="text-xs text-muted-foreground">
                  {onlyTikTokSelected
                    ? "(Skipped — TikTok only)"
                    : firstCommentText.trim()
                      ? "(Custom)"
                      : "(Track ID + link on YT & IG)"}
                </span>
              </label>
              {autoFirstComment && !onlyTikTokSelected ? (
                <button
                  type="button"
                  onClick={() => setShowCustomFirstComment((v) => !v)}
                  className="cursor-pointer text-xs font-medium text-violet-300 hover:text-violet-200 hover:underline"
                >
                  {showCustomFirstComment ? "Hide" : "Customize"}
                </button>
              ) : null}
            </div>
            {autoFirstComment && !onlyTikTokSelected && showCustomFirstComment ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Custom Auto First Comment"
                  value={firstCommentText}
                  onChange={(e) => setFirstCommentText(e.target.value)}
                  placeholder={
                    track
                      ? `Auto: Track ID: ${track.title} (${track.bpm ?? 200} BPM) — lilsbd.com/listen/${track.slug}`
                      : "Auto: Track ID + smart link (optional custom override)"
                  }
                  maxLength={400}
                  className="h-8 flex-1 rounded-md border border-border/70 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {firstCommentText.length}/400
                </span>
              </div>
            ) : null}
          </div>

          {/* Target Platform Toggles */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Publish To
              </span>
              {linkedSelectedTargets.length === 0 && !isStoryPost ? (
                <button
                  type="button"
                  onClick={() => onNavigateTab("settings", "channels")}
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-amber-300 hover:underline"
                >
                  <IconAlertTriangle className="size-3.5" />
                  <span>No connected channels selected — Connect in Settings →</span>
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {PUBLISHABLE_PLATFORMS.map((p) => {
                const meta = PLATFORM_META[p];
                const active = platforms.includes(p);
                const isLinked = connectedPlatforms.has(p);
                const deliv = post.platformDeliveries?.[p];
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePlatform(p)}
                    title={
                      deliv?.error
                        ? `${meta.label} — Failed: ${deliv.error}`
                        : deliv?.status === "published" || deliv?.status === "inbox_ready"
                          ? `${meta.label} — Already delivered`
                          : isLinked
                            ? `${meta.label} — Connected`
                            : `${meta.label} — Not connected yet (link in Settings)`
                    }
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
                      active
                        ? meta.badgeClass
                        : "border-border/65 bg-background/50 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    {active ? <IconCheck className="size-3 shrink-0" /> : null}
                    <meta.Icon className="size-3.5 shrink-0" />
                    <span>{meta.shortLabel}</span>
                    {deliv?.status === "failed" ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-rose-400"
                        title={deliv.error || "Publish failed"}
                      />
                    ) : deliv?.status === "published" || deliv?.status === "inbox_ready" ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-emerald-400"
                        title={deliv.status === "inbox_ready" ? "Sent to TikTok Inbox" : "Published live"}
                      />
                    ) : !isLinked ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-amber-400"
                        title="Account not connected yet"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
            {failedDeliveryEntries.length > 0 ? (
              <div className="space-y-1 border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200">
                <p className="font-semibold">
                  {hasPartialPublish
                    ? "Partial publish — some channels failed (already-live channels won't be double-posted):"
                    : "Publish error:"}
                </p>
                {failedDeliveryEntries.map(({ platform, delivery }) => (
                  <p key={platform} className="text-rose-100/90">
                    <span className="font-semibold">{PLATFORM_META[platform].label}:</span>{" "}
                    {delivery.error || "Publishing failed"}
                  </p>
                ))}
              </div>
            ) : null}
          </div>

          {/* Hashtags Preview + Lightweight Inline Tag Editor */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {hashtags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-md border border-border/65 bg-background/65 px-2 py-0.5 text-xs text-muted-foreground"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    onClick={() => setHashtags((prev) => prev.filter((t) => t !== tag))}
                    aria-label={`Remove ${tag}`}
                    className="cursor-pointer p-0.5 transition-colors hover:text-foreground"
                  >
                    <IconX className="size-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                aria-expanded={showInlineTags}
                onClick={() => {
                  setShowInlineTags((v) => !v);
                  setTimeout(() => tagInputRef.current?.focus(), 40);
                }}
                className="inline-flex min-h-7 cursor-pointer items-center gap-1 border border-dashed border-border/70 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-violet-400/60 hover:text-foreground"
              >
                <IconPlus className="size-3" />
                <span>
                  {showInlineTags
                    ? "Done"
                    : hashtags.length === 0
                      ? "Add hashtags"
                      : "Add"}
                </span>
              </button>
            </div>

            {showInlineTags ? (
              <div className="flex flex-wrap items-center gap-1.5 border border-border/65 bg-background/65 p-2">
                <input
                  ref={tagInputRef}
                  type="text"
                  aria-label="Add hashtags"
                  value={customTag}
                  onChange={(e) => setCustomTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTags();
                    }
                  }}
                  placeholder="Add #hashtags (press Enter)..."
                  className="h-8 min-w-36 flex-1 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
                <Button type="button" size="sm" variant="outline" onClick={addTags}>
                  Add Tags
                </Button>
                {hashtagPresets.slice(0, 3).map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setHashtags((prev) => Array.from(new Set([...prev, ...preset.tags])))
                    }
                  >
                    + {preset.name}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Collapsible Cover Frame Picker */}
          {showCoverPicker && post.videoUrl && !isProcessing ? (
            <div className="border border-violet-400/35 bg-background/80 p-3.5">
              <CoverFramePicker
                postId={post.id}
                currentThumbnailUrl={post.thumbnailUrl}
                currentCoverOffsetSec={post.editRecipe?.coverOffsetSec}
                initialCoverTitleText={post.editRecipe?.coverTitleText}
                candidates={post.editRecipe?.coverCandidates ?? []}
                getVideoCurrentTime={() => videoRef.current?.currentTime ?? null}
                onRefresh={onRefresh}
              />
            </div>
          ) : null}

          {/* Collapsible Quick Tweak Section */}
          {showTweak ? (
            <div className="space-y-3.5 border border-violet-400/35 bg-background/80 p-3.5">
              {primaryClip ? (
                <div className="space-y-3 border-b border-border/55 pb-3.5">
                  <p className="text-[0.7rem] font-bold uppercase tracking-wider text-violet-300">
                    Visual Waveform Trim, Sync &amp; Re-Render
                  </p>

                  {track?.audioAnalysis ? (
                    <WaveformTrimScrubber
                      analysis={track.audioAnalysis}
                      startSec={Number(tweakStartSec) || post.editRecipe?.masterStartSec || 0}
                      durationSec={Number(tweakDurationSec) || 16}
                      offsetSec={
                        tweakOffsetSec.trim() !== "" && Number.isFinite(Number(tweakOffsetSec))
                          ? Number(tweakOffsetSec)
                          : null
                      }
                      initialOffsetSec={primaryClip.detectedOffsetSec ?? null}
                      onChangeStartSec={(next) => setTweakStartSec(next.toFixed(1))}
                      onChangeDurationSec={(next) => setTweakDurationSec(String(next))}
                      onChangeOffsetSec={(next) => setTweakOffsetSec(next.toFixed(2))}
                      onSnapDrop={(dropStart) => {
                        // Trim the edit window to the chosen drop without overwriting a locked acoustic sync offset
                        setTweakStartSec(dropStart.toFixed(1));
                        const hasConfidentSync =
                          primaryClip.detectedOffsetSec !== null &&
                          primaryClip.detectedOffsetSec !== undefined &&
                          (primaryClip.syncConfidence ?? 0) >= 0.35;
                        if (!hasConfidentSync) {
                          setTweakOffsetSec(dropStart.toFixed(2));
                        }
                      }}
                    />
                  ) : null}

                  {(() => {
                    const parsedOffset = Number(tweakOffsetSec);
                    const parsedStart = Number(tweakStartSec);
                    const parsedDur = Number(tweakDurationSec) || 16;
                    const clipDur = primaryClip.durationSec ?? null;
                    const hasConfidentSync =
                      primaryClip.detectedOffsetSec !== null &&
                      primaryClip.detectedOffsetSec !== undefined &&
                      (primaryClip.syncConfidence ?? 0) >= 0.35;
                    if (
                      !hasConfidentSync ||
                      !clipDur ||
                      !Number.isFinite(parsedOffset) ||
                      !Number.isFinite(parsedStart)
                    ) {
                      return null;
                    }
                    const clipEnd = parsedOffset + clipDur;
                    const outOfRange =
                      parsedStart < parsedOffset - 0.5 || parsedStart + parsedDur > clipEnd + 0.5;
                    if (!outOfRange) return null;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
                        <span>
                          Window ({formatSec(parsedStart)}–{formatSec(parsedStart + parsedDur)}) extends
                          outside your synced clip coverage ({formatSec(parsedOffset)}–
                          {formatSec(clipEnd)}). Acoustic sync was preserved.
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => setTweakOffsetSec(parsedStart.toFixed(2))}
                        >
                          Move Clip Offset to {formatSec(parsedStart)}
                        </Button>
                      </div>
                    );
                  })()}

                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <div>
                      <label
                        htmlFor={`${idPrefix}-offset`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        {postRawClips.length > 1 ? "Angle 1 Sync (sec)" : "Sync Offset (sec)"}
                      </label>
                      <input
                        id={`${idPrefix}-offset`}
                        type="number"
                        step="0.05"
                        value={tweakOffsetSec}
                        onChange={(e) => {
                          setTweakOffsetSec(e.target.value);
                          if (primaryClip) {
                            setTweakClipOffsets((prev) => ({
                              ...prev,
                              [primaryClip.id]: e.target.value,
                            }));
                          }
                        }}
                        className="mt-1 h-8 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                      <p className="mt-0.5 text-[0.68rem] text-muted-foreground">
                        Raw clip → master track alignment
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor={`${idPrefix}-start`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        Clip Start (sec)
                      </label>
                      <input
                        id={`${idPrefix}-start`}
                        type="number"
                        step="0.5"
                        value={tweakStartSec}
                        onChange={(e) => setTweakStartSec(e.target.value)}
                        className="mt-1 h-8 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                      <p className="mt-0.5 text-[0.68rem] text-muted-foreground">
                        Track section start
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor={`${idPrefix}-duration`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        Length (4–45 sec)
                      </label>
                      <input
                        id={`${idPrefix}-duration`}
                        type="number"
                        min={4}
                        max={45}
                        value={tweakDurationSec}
                        onChange={(e) => setTweakDurationSec(e.target.value)}
                        className="mt-1 h-8 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                      <p className="mt-0.5 text-[0.68rem] text-muted-foreground">
                        Final vertical cut duration
                      </p>
                    </div>
                  </div>

                  {postRawClips.length > 1 ? (
                    <div className="space-y-2 border border-border/60 bg-background/45 p-2.5">
                      <p className="text-[0.7rem] font-semibold text-muted-foreground">
                        Per-Angle Sync Offsets (adjust any low-volume angle &amp; Re-Render)
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {postRawClips.map((clip, idx) => {
                          const valStr =
                            tweakClipOffsets[clip.id] ??
                            (clip.detectedOffsetSec !== null && clip.detectedOffsetSec !== undefined
                              ? clip.detectedOffsetSec.toFixed(2)
                              : "0.00");
                          const confPct =
                            clip.syncConfidence !== null && clip.syncConfidence !== undefined
                              ? Math.round(clip.syncConfidence * 100)
                              : null;
                          const setClipVal = (nextStr: string) => {
                            setTweakClipOffsets((prev) => ({ ...prev, [clip.id]: nextStr }));
                            if (idx === 0) setTweakOffsetSec(nextStr);
                          };
                          return (
                            <div
                              key={clip.id}
                              className="flex flex-wrap items-center justify-between gap-1.5 border border-border/50 bg-card/50 px-2 py-1.5 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-foreground">
                                  Angle {idx + 1}
                                </span>
                                {confPct !== null ? (
                                  <span
                                    className={cn(
                                      "ml-1.5 font-mono text-[0.65rem]",
                                      confPct < 35 ? "text-amber-300" : "text-emerald-300",
                                    )}
                                  >
                                    ({confPct}%)
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = Number(valStr) || 0;
                                    const minClipOffset = -Math.max(300, clip.durationSec ?? 300);
                                    setClipVal(Math.max(minClipOffset, cur - 0.1).toFixed(2));
                                  }}
                                  className="h-6 cursor-pointer border border-border/75 bg-background/70 px-1.5 font-mono text-[0.65rem] hover:border-violet-400"
                                >
                                  -.1
                                </button>
                                <input
                                  type="number"
                                  aria-label={`Angle ${idx + 1} sync offset seconds`}
                                  step="0.05"
                                  value={valStr}
                                  onChange={(e) => setClipVal(e.target.value)}
                                  className="h-6 w-16 border border-border/75 bg-background px-1.5 font-mono text-[0.7rem] text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const cur = Number(valStr) || 0;
                                    setClipVal((cur + 0.1).toFixed(2));
                                  }}
                                  className="h-6 cursor-pointer border border-border/75 bg-background/70 px-1.5 font-mono text-[0.65rem] hover:border-violet-400"
                                >
                                  +.1
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {track?.audioAnalysis?.drops?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-muted-foreground">Snap to drop (3.5s buildup):</span>
                      {track.audioAnalysis.drops.map((d, idx) => {
                        const leadIn = Math.max(0, Number((d.dropImpactSec - 3.5).toFixed(1)));
                        return (
                          <button
                            key={d.id || idx}
                            type="button"
                            onClick={() => {
                              setTweakStartSec(leadIn.toFixed(1));
                              const hasConfidentSync =
                                primaryClip.detectedOffsetSec !== null &&
                                primaryClip.detectedOffsetSec !== undefined &&
                                (primaryClip.syncConfidence ?? 0) >= 0.35;
                              if (!hasConfidentSync) {
                                setTweakOffsetSec(leadIn.toFixed(2));
                              }
                            }}
                            className="min-h-7 cursor-pointer border border-violet-400/40 bg-primary/15 px-2 py-0.5 text-xs text-violet-200 transition-colors hover:bg-primary/30"
                          >
                            {d.label} ({formatSec(d.dropImpactSec)})
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {hasPendingRenderTweaks ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-xs text-amber-100">
                      <span>Re-render required to apply trim, sync, or hook overlay changes.</span>
                      <Button
                        type="button"
                        size="xs"
                        disabled={isProcessing || isRerendering}
                        onClick={() => void handleRerender()}
                      >
                        {isRerendering ? (
                          <IconLoader2 className="size-3.5 animate-spin" />
                        ) : (
                          <IconRefresh className="size-3.5" />
                        )}
                        <span>Apply &amp; Re-Render</span>
                      </Button>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <label
                      htmlFor={`${idPrefix}-burn-hook`}
                      className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground"
                    >
                      <Switch
                        id={`${idPrefix}-burn-hook`}
                        size="sm"
                        checked={burnHookOverlay}
                        onCheckedChange={(checked) => setBurnHookOverlay(checked)}
                      />
                      <span>Burn hook text</span>
                    </label>
                    {burnHookOverlay ? (
                      <>
                        <input
                          type="text"
                          aria-label="On-screen hook text"
                          value={hookOverlayText}
                          onChange={(e) => setHookOverlayText(e.target.value)}
                          placeholder="On-screen safe-zone hook text..."
                          className="h-8 min-w-44 flex-1 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                        />
                        <StudioSelect
                          aria-label="Hook overlay style"
                          value={hookOverlayStyle}
                          onChange={(e) =>
                            setHookOverlayStyle(e.target.value as HookOverlayStyle)
                          }
                          className="h-8 w-36 text-xs"
                        >
                          <option value="clean_pill">Clean Pill</option>
                          <option value="kinetic_pop">Kinetic Pop</option>
                          <option value="bold_headline">Bold Headline</option>
                        </StudioSelect>
                      </>
                    ) : null}
                    <Button
                      type="button"
                      size="xs"
                      disabled={isProcessing || isRerendering}
                      onClick={() => void handleRerender()}
                    >
                      {isRerendering ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconRefresh className="size-3.5" />
                      )}
                      <span>Re-Render Video</span>
                    </Button>
                  </div>
                </div>
              ) : null}

              {post.contentMode === "creator_brand" && post.videoUrl ? (
                <CreatorEditControls
                  post={post}
                  catalog={catalog}
                  disabled={isProcessing || isRerendering}
                  onQueued={onRefresh}
                />
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor={`${idPrefix}-slot`}
                    className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    Override Auto-Slot
                  </label>
                  <input
                    id={`${idPrefix}-slot`}
                    type="datetime-local"
                    value={scheduledForLocal}
                    onChange={(e) => setScheduledForLocal(e.target.value)}
                    className="mt-1 h-9 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${idPrefix}-track`}
                    className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    Linked Track
                  </label>
                  <StudioSelect
                    id={`${idPrefix}-track`}
                    value={catalogItemId}
                    onChange={(e) => setCatalogItemId(e.target.value)}
                    wrapperClassName="mt-1"
                    className="bg-card/60"
                  >
                    <option value="">No track linked</option>
                    {catalog.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title} ({item.bpm ?? 200} BPM)
                      </option>
                    ))}
                  </StudioSelect>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  ref={advancedTagInputRef}
                  type="text"
                  aria-label="Add hashtags"
                  value={customTag}
                  onChange={(e) => setCustomTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTags();
                    }
                  }}
                  placeholder="Add #hashtags (press Enter)..."
                  className="h-8 min-w-36 flex-1 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
                <Button type="button" size="xs" variant="outline" onClick={addTags}>
                  Add Tags
                </Button>
                {hashtagPresets.slice(0, 3).map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      setHashtags((prev) => Array.from(new Set([...prev, ...preset.tags])))
                    }
                  >
                    + {preset.name}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* Bottom Action Bar */}
        <div className="space-y-2 border-t border-border/55 pt-3">
          {hasPendingRenderTweaks ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
              <span>Un-rendered Quick Tweak changes won&apos;t appear in the video until you re-render.</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isProcessing || isRerendering}
                onClick={() => void handleRerender()}
              >
                Re-Render First
              </Button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {isStoryPost ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onNavigateTab("releases", "stories")}
                >
                  <span>Open Promo Story Studio</span>
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isProcessing || isPublishing || isApproving || !post.videoUrl}
                  onClick={() => {
                    if (linkedSelectedTargets.length === 0) {
                      toast.error("Connect at least one selected channel in Settings first.", {
                        action: {
                          label: "Open Channels",
                          onClick: () => onNavigateTab("settings", "channels"),
                        },
                      });
                      return;
                    }
                    setConfirmPublishOpen(true);
                  }}
                >
                  {isPublishing ? (
                    <IconLoader2 className="size-4 animate-spin" />
                  ) : (
                    <IconRocket className="size-4" />
                  )}
                  <span>
                    {isPublishing
                      ? "Publishing..."
                      : hasPartialPublish
                        ? "Publish Remaining"
                        : "Publish Now"}
                  </span>
                </Button>
              )}

              {isDirty ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isSaving}
                  onClick={() => void saveChanges(false)}
                  className="text-violet-300 hover:text-violet-200"
                >
                  {isSaving ? (
                    <IconLoader2 className="size-3.5 animate-spin" />
                  ) : (
                    <IconDeviceFloppy className="size-3.5" />
                  )}
                  <span>{isSaving ? "Saving..." : "Save Draft"}</span>
                </Button>
              ) : null}
            </div>

            {!isStoryPost ? (
              <Button
                size="sm"
                className="shadow-lg shadow-primary/20"
                disabled={isProcessing || isApproving || isPublishing || !post.videoUrl}
                onClick={handleApprove}
              >
                {isApproving ? (
                  <IconLoader2 className="size-4 animate-spin" />
                ) : (
                  <IconCheck className="size-4" />
                )}
                <span>{isApproving ? "Scheduling..." : "Approve for Autopilot"}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      <ConfirmActionDialog
        open={confirmRerollAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRerollAction(null);
        }}
        title={
          confirmRerollAction === "copy"
            ? "Replace unsaved copy changes?"
            : "Re-roll edit and discard unsaved tweaks?"
        }
        description={
          confirmRerollAction === "copy"
            ? "You have unsaved title, caption, or hashtag edits. Applying your copy template from Settings will overwrite them (you can still Undo right after)."
            : "Re-rolling the edit will pick a new cut and overwrite your unsaved copy or Quick Tweak changes."
        }
        confirmLabel={confirmRerollAction === "copy" ? "Apply Template" : "Re-roll Edit"}
        cancelLabel="Keep My Edits"
        variant="default"
        isPending={isRerollingCopy || isRerendering}
        onConfirm={async () => {
          const action = confirmRerollAction;
          setConfirmRerollAction(null);
          if (action === "copy") await executeRerollCopy();
          else if (action === "edit") await executeRerollEdit();
        }}
      />

      <ConfirmActionDialog
        open={confirmDiscardOpen}
        onOpenChange={setConfirmDiscardOpen}
        title="Discard this draft?"
        description={`"${title || "Untitled draft"}" and its rendered preview will be permanently removed from your Review Inbox.`}
        confirmLabel="Discard Draft"
        variant="destructive"
        isPending={isDiscarding}
        onConfirm={handleDiscard}
      />

      <ConfirmActionDialog
        open={confirmPublishOpen}
        onOpenChange={setConfirmPublishOpen}
        title={hasPartialPublish ? "Publish remaining channels now?" : "Publish live right now?"}
        description={`This will immediately upload "${title || "this video"}" to ${publishTargets
          .map((p) => PLATFORM_META[p].label)
          .join(", ")} without waiting for a scheduled slot.`}
        confirmLabel={hasPartialPublish ? "Publish Remaining" : "Publish Now"}
        variant="default"
        isPending={isPublishing}
        onConfirm={handlePublishNow}
      />
    </div>
  );
});

const DROP_PREFS_STORAGE_KEY = "lil-sbd:studio-drop-prefs:v1";

interface SavedDropPrefs {
  selectedTrackId?: string;
  ingestMode?: "auto_edit" | "record" | "direct_upload";
  multiFileBehavior?: StudioOutputBehavior;
  packCount?: PackCountOption;
  selectedPreset?: EditPreset;
  selectedPlatforms?: PublishablePlatform[];
  /** Connected platforms at the time preferences were last saved, so newly linked channels auto-enable */
  knownConnectedPlatforms?: PublishablePlatform[];
  fullAutopilot?: boolean;
  verifySyncBeforeEdit?: boolean;
}

const PACK_COUNT_OPTIONS: PackCountOption[] = ["auto", 2, 4, 6, 8];

function loadSavedDropPrefs(): SavedDropPrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DROP_PREFS_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as SavedDropPrefs;
  } catch {
    return {};
  }
}

export function CreateReviewTab({
  profile,
  catalog,
  posts,
  rawClips,
  brollClips = [],
  reviewComments = [],
  connections,
  hashtagPresets,
  recentJobs,
  dailyShootBriefs = [],
  nextAvailableSlot,
  geminiStatus: _geminiStatus,
  initialQuickAction,
  initialPostId,
  onClearQuickAction,
  onClearInitialPostId,
  onRefresh,
  onNavigateTab,
}: CreateReviewTabProps) {
  const { connected: sseConnected, liveJobProgress } = useStudioEventsContext();
  const studioTz = getStudioTimeZone(profile.timezone);
  const vaultStorageKeys = useMemo(
    () => new Set(brollClips.map((c) => c.storageKey)),
    [brollClips],
  );
  const commentsByPostId = useMemo(() => {
    const map = new Map<string, ReviewCommentRecord[]>();
    for (const c of reviewComments) {
      const list = map.get(c.postId);
      if (list) list.push(c);
      else map.set(c.postId, [c]);
    }
    return map;
  }, [reviewComments]);
  const rawClipsByPostId = useMemo(() => {
    const map = new Map<string, SocialRawClipRecord[]>();
    for (const clip of rawClips) {
      const list = map.get(clip.postId);
      if (list) list.push(clip);
      else map.set(clip.postId, [clip]);
    }
    return map;
  }, [rawClips]);
  const jobsByPostId = useMemo(() => {
    const map = new Map<
      string,
      { active?: BackgroundJobRecord; lastFailed?: BackgroundJobRecord }
    >();
    for (const j of recentJobs) {
      if (!j.postId) continue;
      let entry = map.get(j.postId);
      if (!entry) {
        entry = {};
        map.set(j.postId, entry);
      }
      if (!entry.active && (j.status === "queued" || j.status === "running")) {
        const live = liveJobProgress[j.id];
        entry.active = live
          ? { ...j, status: "running", progress: live.progress, stageLabel: live.stageLabel }
          : j;
      } else if (!entry.lastFailed && j.status === "failed") {
        entry.lastFailed = j;
      }
    }
    // Also surface freshly emitted SSE jobs before the next loader invalidation lands
    for (const live of Object.values(liveJobProgress)) {
      if (!live.postId) continue;
      let entry = map.get(live.postId);
      if (!entry) {
        entry = {};
        map.set(live.postId, entry);
      }
      if (entry.active) {
        entry.active = {
          ...entry.active,
          status: "running",
          progress: live.progress,
          stageLabel: live.stageLabel,
        };
      } else {
        const now = new Date();
        entry.active = {
          id: live.jobId,
          userId: profile.userId,
          workspaceId: profile.workspaceId ?? null,
          postId: live.postId,
          catalogItemId: null,
          jobType: live.jobType as BackgroundJobRecord["jobType"],
          status: "running",
          progress: live.progress,
          stageLabel: live.stageLabel,
          payload: {},
          result: null,
          error: null,
          attempts: 1,
          maxAttempts: 2,
          runAfter: now,
          lockedAt: null,
          startedAt: now,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        };
      }
    }
    return map;
  }, [recentJobs, liveJobProgress, profile.userId, profile.workspaceId]);
  const dropZoneId = useId();
  const [selectedTrackId, setSelectedTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [contentMode, setContentMode] = useState<"music" | "creator_brand">(() =>
    profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music",
  );
  const [ingestMode, setIngestMode] = useState<"auto_edit" | "record" | "direct_upload">(() =>
    profile.defaultContentMode === "creator_brand"
      ? "direct_upload"
      : catalog.some((c) => c.masterAudioPath || c.audioPreviewUrl)
        ? "auto_edit"
        : "direct_upload",
  );
  const [reviewFilter, setReviewFilter] = useState<
    "all" | "ready" | "needs_footage" | "processing" | "failed"
  >("all");
  const [inboxLayout, setInboxLayout] = useState<"split" | "list">("split");
  const [creatorTopicNote, setCreatorTopicNote] = useState("");
  const [useCreatorAiCopy, setUseCreatorAiCopy] = useState(true);
  const [cameraStudioOpen, setCameraStudioOpen] = useState(false);
  const [recordingForPost, setRecordingForPost] = useState<SocialPostRecord | null>(null);
  const [cameraInitialStartSec, setCameraInitialStartSec] = useState<number | null>(null);
  const [cameraInitialTeleprompter, setCameraInitialTeleprompter] = useState<string | null>(null);
  const [visualizerModalOpen, setVisualizerModalOpen] = useState(false);
  const [visualizerTarget, setVisualizerTarget] = useState<{
    trackId?: string | null;
    startSec?: number | null;
    hookText?: string | null;
    existingPostId?: string | null;
  }>({});
  const [multiFileBehavior, setMultiFileBehavior] = useState<StudioOutputBehavior>("mashup");
  const [packCount, setPackCount] = useState<PackCountOption>("auto");
  const [confirmApproveAllOpen, setConfirmApproveAllOpen] = useState(false);
  const [isApprovingAll, setIsApprovingAll] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<EditPreset>(
    profile.defaultEditPreset || "punchy",
  );
  const [fullAutopilot, setFullAutopilot] = useState<boolean>(Boolean(profile.fullAutopilot));
  const [verifySyncBeforeEdit, setVerifySyncBeforeEdit] = useState<boolean>(
    Boolean(profile.alwaysPreviewSync),
  );
  const [stagedSyncSession, setStagedSyncSession] = useState<{
    track: ArtistCatalogItemRecord;
    trackAnalysis: TrackAudioAnalysis;
    behavior: StudioOutputBehavior;
    clips: StagedSyncClip[];
  } | null>(null);
  const [isSubmittingStagedSync, setIsSubmittingStagedSync] = useState(false);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PublishablePlatform[]>(() => {
    const connected = connections.map((c) => c.platform);
    if (connected.length > 0) return connected;
    const fromProfile = (profile.targetPlatforms ?? []).filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
    );
    return fromProfile.length > 0 ? fromProfile : ["youtube_shorts", "instagram_reels", "tiktok"];
  });

  const [uploadOptionsOpen, setUploadOptionsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadCountText, setUploadCountText] = useState("");
  const [uploadSnapshot, setUploadSnapshot] = useState<BatchUploadSnapshot | null>(null);
  const [uploadFooterNote, setUploadFooterNote] = useState<string | null>(null);
  const [activeReviewIdx, setActiveReviewIdx] = useState(0);
  const [scrollOnFocus, setScrollOnFocus] = useState(false);
  const [dirtyCardIds, setDirtyCardIds] = useState<string[]>([]);
  const cardActionsMapRef = useRef<Map<string, ActiveReviewCardActions>>(new Map());
  const uploadAbortRef = useRef<AbortController | null>(null);
  const uploadControllerRef = useRef<BatchUploadController | null>(null);
  const localPreviewUrlsRef = useRef<string[]>([]);

  const clearStagedSyncSession = useCallback(() => {
    for (const url of localPreviewUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    localPreviewUrlsRef.current = [];
    setStagedSyncSession(null);
  }, []);

  useEffect(() => {
    return () => {
      for (const url of localPreviewUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      }
      localPreviewUrlsRef.current = [];
    };
  }, []);
  const submittedTakeIdsRef = useRef<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const auditionAudioRef = useRef<HTMLAudioElement | null>(null);
  const [isAuditioningTrack, setIsAuditioningTrack] = useState(false);
  const [auditionTimeSec, setAuditionTimeSec] = useState(0);
  const [auditionDurationSec, setAuditionDurationSec] = useState(0);
  const prefsHydratedRef = useRef(false);
  const quickActionHandledRef = useRef<string | undefined>(undefined);
  const initialPostHandledRef = useRef<string | undefined>(undefined);

  const registerCardActions = useCallback(
    (postId: string, actions: ActiveReviewCardActions | null) => {
      if (actions) cardActionsMapRef.current.set(postId, actions);
      else cardActionsMapRef.current.delete(postId);
    },
    [],
  );

  const handleCardDirtyChange = useCallback((postId: string, dirty: boolean) => {
    setDirtyCardIds((prev) => {
      const exists = prev.includes(postId);
      if (dirty && !exists) return [...prev, postId];
      if (!dirty && exists) return prev.filter((id) => id !== postId);
      return prev;
    });
  }, []);

  // Sync workspace defaults whenever Settings are updated
  const profileUpdatedKey = String(profile.updatedAt ?? "");
  const lastProfileSyncRef = useRef(profileUpdatedKey);
  useEffect(() => {
    if (profileUpdatedKey === lastProfileSyncRef.current) return;
    lastProfileSyncRef.current = profileUpdatedKey;
    const nextContentMode =
      profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music";
    setContentMode(nextContentMode);
    if (nextContentMode === "creator_brand" && ingestMode === "auto_edit") {
      setIngestMode("direct_upload");
    }
    setSelectedPreset(profile.defaultEditPreset || "punchy");
    setFullAutopilot(Boolean(profile.fullAutopilot));
    setVerifySyncBeforeEdit(Boolean(profile.alwaysPreviewSync));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileUpdatedKey]);

  // Hydrate saved session preferences FIRST, then apply ?quick=record|upload without overwriting it
  useEffect(() => {
    const saved = loadSavedDropPrefs();
    let resolvedTrackId = selectedTrackId;
    if (saved.selectedTrackId && catalog.some((c) => c.id === saved.selectedTrackId)) {
      resolvedTrackId = saved.selectedTrackId;
      setSelectedTrackId(saved.selectedTrackId);
    }
    if (
      !initialQuickAction &&
      profile.defaultContentMode !== "creator_brand" &&
      (saved.ingestMode === "auto_edit" ||
        saved.ingestMode === "record" ||
        saved.ingestMode === "direct_upload")
    ) {
      setIngestMode(saved.ingestMode);
    }
    if (
      saved.multiFileBehavior === "mashup" ||
      saved.multiFileBehavior === "pack" ||
      saved.multiFileBehavior === "separate"
    ) {
      setMultiFileBehavior(saved.multiFileBehavior);
    }
    if (
      saved.packCount === "auto" ||
      saved.packCount === 2 ||
      saved.packCount === 4 ||
      saved.packCount === 6 ||
      saved.packCount === 8
    ) {
      setPackCount(saved.packCount);
    }
    const savedPlatforms = saved.selectedPlatforms?.filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p),
    );
    const currentConnected = connections
      .map((c) => c.platform)
      .filter((p): p is PublishablePlatform => PUBLISHABLE_PLATFORMS.includes(p));
    if (savedPlatforms && savedPlatforms.length > 0) {
      // Auto-include any channel connected AFTER preferences were saved (and also upgrade
      // legacy localStorage snapshots that didn't record knownConnectedPlatforms).
      const prevKnown = Array.isArray(saved.knownConnectedPlatforms)
        ? new Set(saved.knownConnectedPlatforms)
        : null;
      const newlyConnected = prevKnown
        ? currentConnected.filter((p) => !prevKnown.has(p))
        : currentConnected;
      const merged = Array.from(new Set([...savedPlatforms, ...newlyConnected]));
      setSelectedPlatforms(merged);
    } else if (currentConnected.length > 0) {
      setSelectedPlatforms(currentConnected);
    }
    prefsHydratedRef.current = true;

    if (initialQuickAction && quickActionHandledRef.current !== initialQuickAction) {
      quickActionHandledRef.current = initialQuickAction;
      if (initialQuickAction === "record") {
        setIngestMode("record");
        const currentTrack = catalog.find((c) => c.id === resolvedTrackId);
        const firstAudioTrack = catalog.find((c) => c.masterAudioPath || c.audioPreviewUrl);
        if (currentTrack && (currentTrack.masterAudioPath || currentTrack.audioPreviewUrl)) {
          setCameraStudioOpen(true);
        } else if (firstAudioTrack) {
          setSelectedTrackId(firstAudioTrack.id);
          setCameraStudioOpen(true);
        } else {
          toast.error("Add or sync a track with master audio first to use Camera Studio.", {
            action: {
              label: "Open Track Catalog",
              onClick: () => onNavigateTab("releases", "tracks"),
            },
          });
        }
      } else if (initialQuickAction === "upload") {
        setIngestMode("auto_edit");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else if (initialQuickAction === "visualizer") {
        setVisualizerTarget({
          trackId: resolvedTrackId || catalog[0]?.id || null,
          startSec: null,
          hookText: null,
          existingPostId: null,
        });
        setVisualizerModalOpen(true);
      }
      onClearQuickAction?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuickAction, catalog]);

  // Persist transient Drop Zone session preferences (workspace defaults live in Settings)
  useEffect(() => {
    if (!prefsHydratedRef.current || typeof window === "undefined") return;
    try {
      const knownConnectedPlatforms = connections
        .map((c) => c.platform)
        .filter((p): p is PublishablePlatform => PUBLISHABLE_PLATFORMS.includes(p));
      const prefs: SavedDropPrefs = {
        selectedTrackId,
        ingestMode,
        multiFileBehavior,
        packCount,
        selectedPlatforms,
        knownConnectedPlatforms,
      };
      window.localStorage.setItem(DROP_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, [
    selectedTrackId,
    ingestMode,
    multiFileBehavior,
    packCount,
    selectedPlatforms,
    connections,
  ]);

  const {
    reviewPosts,
    readyCount,
    needsFootageCount,
    processingCount,
    failedCount,
  } = useMemo(() => {
    const list: SocialPostRecord[] = [];
    let ready = 0;
    let needsFootage = 0;
    let processing = 0;
    let failed = 0;
    for (const p of posts) {
      if (p.status === "posted") continue;
      if (
        p.reviewStatus !== "needs_review" &&
        p.reviewStatus !== "processing" &&
        p.reviewStatus !== "failed"
      ) {
        continue;
      }
      list.push(p);
      if (p.reviewStatus === "needs_review") {
        if (p.videoUrl) ready++;
        else needsFootage++;
      } else if (p.reviewStatus === "processing") {
        processing++;
      } else if (p.reviewStatus === "failed") {
        failed++;
      }
    }
    return {
      reviewPosts: list,
      readyCount: ready,
      needsFootageCount: needsFootage,
      processingCount: processing,
      failedCount: failed,
    };
  }, [posts]);

  const filteredReviewPosts = useMemo(
    () =>
      reviewPosts.filter((p) => {
        if (reviewFilter === "all") return true;
        if (reviewFilter === "ready") return p.reviewStatus === "needs_review" && Boolean(p.videoUrl);
        if (reviewFilter === "needs_footage") return p.reviewStatus === "needs_review" && !p.videoUrl;
        if (reviewFilter === "processing") return p.reviewStatus === "processing";
        if (reviewFilter === "failed") return p.reviewStatus === "failed";
        return true;
      }),
    [reviewPosts, reviewFilter],
  );

  // Clamp active rapid-triage index whenever review list length changes
  const clampedReviewIdx =
    filteredReviewPosts.length > 0
      ? Math.min(activeReviewIdx, filteredReviewPosts.length - 1)
      : 0;

  const pauseAllVideos = useCallback(() => {
    if (typeof document === "undefined") return;
    document.querySelectorAll("video").forEach((v) => {
      if (!v.paused) v.pause();
    });
  }, []);

  // Rapid Review Triage keyboard shortcuts (only ignored inside text inputs & open dialogs)
  useEffect(() => {
    if (filteredReviewPosts.length === 0 || cameraStudioOpen || confirmApproveAllOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector("[role='alertdialog'], [role='dialog']")) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }

      const activePost = filteredReviewPosts[clampedReviewIdx];
      const activeActions = activePost ? cardActionsMapRef.current.get(activePost.id) : undefined;
      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        pauseAllVideos();
        setScrollOnFocus(true);
        setActiveReviewIdx((prev) => Math.min(filteredReviewPosts.length - 1, prev + 1));
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        pauseAllVideos();
        setScrollOnFocus(true);
        setActiveReviewIdx((prev) => Math.max(0, prev - 1));
      } else if (e.key === " ") {
        if (target?.closest("button, a, [role='button'], [role='switch'], [role='tab']")) {
          return;
        }
        e.preventDefault();
        activeActions?.togglePlay();
      } else if (key === "a") {
        e.preventDefault();
        activeActions?.approve();
      } else if (key === "r") {
        e.preventDefault();
        activeActions?.rerollCopy();
      } else if (key === "e") {
        e.preventDefault();
        activeActions?.rerollEdit();
      } else if (key === "d" && e.shiftKey) {
        e.preventDefault();
        activeActions?.openDiscard();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredReviewPosts, clampedReviewIdx, cameraStudioOpen, confirmApproveAllOpen, pauseAllVideos]);

  // Deep-link support (?postId=...): focus the matching draft in Review Inbox
  useEffect(() => {
    if (!initialPostId || initialPostHandledRef.current === initialPostId) return;
    const matchIdx = reviewPosts.findIndex((p) => p.id === initialPostId);
    if (matchIdx === -1) return;
    initialPostHandledRef.current = initialPostId;
    setReviewFilter("all");
    setScrollOnFocus(true);
    setActiveReviewIdx(matchIdx);
    onClearInitialPostId?.();
  }, [initialPostId, reviewPosts, onClearInitialPostId]);

  // Live fallback poll: 2.5s when SSE is offline, 15s safety-net when SSE push is connected
  const hasActiveRender =
    reviewPosts.some((p) => p.reviewStatus === "processing") ||
    recentJobs.some(
      (j) => j.jobType === "render_video" && (j.status === "queued" || j.status === "running"),
    ) ||
    Object.values(liveJobProgress).some((j) => j.jobType === "render_video");

  useEffect(() => {
    if (!hasActiveRender) return;
    const intervalMs = sseConnected ? 15_000 : 2500;
    const timer = setInterval(() => {
      void onRefresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [hasActiveRender, sseConnected, onRefresh]);

  const selectedTrack = catalog.find((c) => c.id === selectedTrackId) ?? null;
  const [isHydrated, setIsHydrated] = useState(false);
  useEffect(() => {
    setIsHydrated(true);
  }, []);
  const selectedTrackAudioUrl = useMemo(
    () => (selectedTrack ? resolveTrackAudioUrl(selectedTrack) : null),
    [selectedTrack],
  );
  const selectedTrackWaveformBars = useMemo(() => {
    const env = selectedTrack?.audioAnalysis?.energyEnvelope;
    if (!env || env.length === 0) return [];
    const targetCount = 40;
    const result: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const s = Math.floor((i / targetCount) * env.length);
      const e = Math.max(s + 1, Math.floor(((i + 1) / targetCount) * env.length));
      let sum = 0;
      let count = 0;
      for (let j = s; j < e && j < env.length; j++) {
        sum += env[j] ?? 0;
        count++;
      }
      result.push(count > 0 ? sum / count : 0.2);
    }
    const maxVal = Math.max(0.05, ...result);
    return result.map((v) => Math.max(0.14, Math.min(1, v / maxVal)));
  }, [selectedTrack?.audioAnalysis?.energyEnvelope]);

  useEffect(() => {
    const a = auditionAudioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    setIsAuditioningTrack(false);
    setAuditionTimeSec(0);
    setAuditionDurationSec(selectedTrack?.audioAnalysis?.durationSec ?? 0);
  }, [selectedTrack?.id]);

  const toggleTrackAudition = useCallback(() => {
    const a = auditionAudioRef.current;
    if (!a || !selectedTrackAudioUrl) return;
    if (a.paused) {
      void a
        .play()
        .then(() => setIsAuditioningTrack(true))
        .catch(() => toast.error("Could not start track preview audio"));
    } else {
      a.pause();
      setIsAuditioningTrack(false);
    }
  }, [selectedTrackAudioUrl]);

  const auditionAtTimestamp = useCallback(
    (sec: number) => {
      const a = auditionAudioRef.current;
      if (!a || !selectedTrackAudioUrl) return;
      const clamped = Math.max(0, Math.min(auditionDurationSec || a.duration || 600, sec));
      a.currentTime = clamped;
      setAuditionTimeSec(clamped);
      void a
        .play()
        .then(() => setIsAuditioningTrack(true))
        .catch(() => {});
    },
    [selectedTrackAudioUrl, auditionDurationSec],
  );
  const trackHasMasterAudio = Boolean(
    selectedTrack?.masterAudioPath || selectedTrack?.audioPreviewUrl,
  );
  const isCreatorBrandMode = contentMode === "creator_brand";
  const needsMasterAudio =
    !isCreatorBrandMode && (ingestMode === "auto_edit" || ingestMode === "record");
  const autoEditBlockedByTrack = needsMasterAudio && !trackHasMasterAudio;

  const activeRecordTrack =
    (recordingForPost?.catalogItemId
      ? catalog.find((c) => c.id === recordingForPost.catalogItemId)
      : null) ?? (isCreatorBrandMode && !recordingForPost ? null : selectedTrack);

  const handleSubmitRecordedTakes = async (
    takes: RecordedTakePayload[],
    options: {
      behavior: StudioOutputBehavior;
      packCount: PackCountOption;
      trimMode: "exact" | "ai";
    },
  ) => {
    const targetTrack = activeRecordTrack;
    const isCreatorMicSubmit = isCreatorBrandMode && !recordingForPost;
    if (
      !isCreatorMicSubmit &&
      (!targetTrack || !(targetTrack.masterAudioPath || targetTrack.audioPreviewUrl))
    ) {
      throw new Error("Select a track with master audio first.");
    }
    if (takes.length === 0) return;

    const pendingTakes = takes.filter((t) => !t.id || !submittedTakeIdsRef.current.has(t.id));
    if (pendingTakes.length === 0) {
      await onRefresh();
      return;
    }

    setIsUploading(true);
    let createdCount = 0;
    try {
      if (isCreatorMicSubmit) {
        const directMicBatch = await runPipelinedBatchUpload<DirectUploadApiResult>({
          files: pendingTakes.map((take) => ({
            file: new File([take.blob], take.fileName, {
              type: take.blob.type || "video/webm",
            }),
            clientDurationSec: take.durationSec,
          })),
          purpose: "direct",
          onController: (ctrl) => {
            uploadControllerRef.current = ctrl;
          },
          onSnapshot: (snap) => {
            setUploadSnapshot(snap);
            setUploadCountText(
              snap.totalCount > 1
                ? `Uploading ${snap.completedCount}/${snap.totalCount} takes (${snap.overallPct}%)`
                : `Uploading take (${snap.overallPct}%)`,
            );
          },
        });
        if (directMicBatch.cancelled) return;
        for (let i = 0; i < pendingTakes.length; i++) {
          const take = pendingTakes[i]!;
          const outcome = directMicBatch.outcomes.find((o) => o.index === i);
          if (!outcome?.ok || !outcome.result?.videoUrl) {
            throw new Error(outcome?.error || `Failed to upload take ${i + 1}`);
          }
          const json = outcome.result;
          await createAutopilotDraftServerFn({
            data: {
              catalogItemId: null,
              contentMode: "creator_brand",
              creatorNotes: creatorTopicNote.trim() || undefined,
              useAiCopy: useCreatorAiCopy,
              videoUrl: json.videoUrl,
              videoFileName: json.videoFileName || take.fileName,
              videoSizeBytes: json.videoSizeBytes ?? take.blob.size,
              platforms: selectedPlatforms,
              editMode: "manual",
            },
          });
          if (take.id) submittedTakeIdsRef.current.add(take.id);
          createdCount++;
        }
        await onRefresh();
        toast.success(`Added ${createdCount} Creator Brand take(s) to Review Inbox.`);
        setCameraStudioOpen(false);
        return;
      }

      if (!targetTrack) {
        throw new Error("Select a track with master audio first.");
      }
      const uploaded: Array<{
        takeId?: string;
        storageKey: string;
        fileName: string;
        sizeBytes: number;
        durationSec: number;
        width?: number | null;
        height?: number | null;
        fps?: number | null;
        detectedOffsetSec: number;
        syncConfidence: number;
        exactWindow: boolean;
      }> = [];

      const batch = await runPipelinedBatchUpload<RawUploadApiResult>({
        files: pendingTakes.map((take) => ({
          file: new File([take.blob], take.fileName, {
            type: take.blob.type || "video/webm",
          }),
          clientDurationSec: take.durationSec,
        })),
        purpose: "raw",
        formatLabel: (idx, total, _name, ev) => {
          const prefix = total > 1 ? `Recorded take ${idx + 1}/${total}` : "Recorded take";
          return `${prefix}: ${ev.label}`;
        },
        onController: (ctrl) => {
          uploadControllerRef.current = ctrl;
        },
        onSnapshot: (snap) => {
          setUploadSnapshot(snap);
          setUploadCountText(
            snap.totalCount > 1
              ? `Uploading ${snap.completedCount}/${snap.totalCount} takes (${snap.overallPct}%)`
              : `Uploading take (${snap.overallPct}%)`,
          );
        },
      });
      if (batch.cancelled) return;
      for (let i = 0; i < pendingTakes.length; i++) {
        const take = pendingTakes[i]!;
        const outcome = batch.outcomes.find((o) => o.index === i);
        if (!outcome?.ok || !outcome.result?.storageKey) {
          throw new Error(outcome?.error || `Failed to upload take ${i + 1}`);
        }
        const json = outcome.result;
        uploaded.push({
          takeId: take.id,
          storageKey: json.storageKey,
          fileName: json.fileName || take.fileName,
          sizeBytes: json.sizeBytes ?? take.blob.size,
          durationSec:
            json.durationSec && json.durationSec > 0 ? json.durationSec : take.durationSec,
          width: json.width ?? take.width ?? null,
          height: json.height ?? take.height ?? null,
          fps: json.fps ?? null,
          detectedOffsetSec: take.detectedOffsetSec,
          syncConfidence: 1,
          exactWindow: take.exactWindow,
        });
      }

      // Attaching recorded takes directly into an existing rollout draft
      if (recordingForPost) {
        const minOffset = Math.max(0, Math.min(...uploaded.map((u) => u.detectedOffsetSec)));
        const minDur = Math.min(...uploaded.map((u) => u.durationSec));
        const preserveExact =
          options.trimMode === "exact" &&
          uploaded.every((u) => u.exactWindow) &&
          minDur >= 4 &&
          minDur <= 24;
        await createAutoEditPostServerFn({
          data: {
            catalogItemId: targetTrack.id,
            existingPostId: recordingForPost.id,
            rawClips: uploaded.map(({ exactWindow: _ew, takeId: _tid, ...clip }) => clip),
            preset: selectedPreset,
            platforms: selectedPlatforms,
            fullAutopilot: false,
            ...(preserveExact
              ? {
                  overrideMasterStartSec: minOffset,
                  overrideDurationSec: Math.max(4, Math.min(24, Number(minDur.toFixed(2)))),
                }
              : {}),
          },
        });
        for (const u of uploaded) {
          if (u.takeId) submittedTakeIdsRef.current.add(u.takeId);
        }
        createdCount++;
        setRecordingForPost(null);
        await onRefresh();
        toast.success(`Attached footage and queued render for "${recordingForPost.title}".`);
        return;
      }

      if (options.behavior === "pack") {
        const res = await createContentPackServerFn({
          data: {
            catalogItemId: targetTrack.id,
            rawClips: uploaded.map(({ exactWindow: _ew, takeId: _tid, ...clip }) => clip),
            packCount: options.packCount,
            preset: selectedPreset,
            platforms: selectedPlatforms,
            fullAutopilot,
          },
        });
        for (const u of uploaded) {
          if (u.takeId) submittedTakeIdsRef.current.add(u.takeId);
        }
        createdCount += res.count;
        await onRefresh();
        toast.success(
          `Queued Content Pack: ${res.count} distinct videos from ${uploaded.length} pre-synced take${uploaded.length > 1 ? "s" : ""} of ${targetTrack.title}.`,
        );
        return;
      }

      const useMashup = uploaded.length >= 2 && options.behavior === "mashup";
      if (useMashup) {
        const minOffset = Math.max(0, Math.min(...uploaded.map((u) => u.detectedOffsetSec)));
        const minDur = Math.min(...uploaded.map((u) => u.durationSec));
        const preserveExact =
          options.trimMode === "exact" &&
          uploaded.every((u) => u.exactWindow) &&
          minDur >= 4 &&
          minDur <= 24;

        await createAutoEditPostServerFn({
          data: {
            catalogItemId: targetTrack.id,
            rawClips: uploaded.map(({ exactWindow: _ew, takeId: _tid, ...clip }) => clip),
            preset: selectedPreset,
            platforms: selectedPlatforms,
            fullAutopilot,
            ...(preserveExact
              ? {
                  overrideMasterStartSec: minOffset,
                  overrideDurationSec: Math.max(4, Math.min(24, Number(minDur.toFixed(2)))),
                }
              : {}),
          },
        });
        for (const u of uploaded) {
          if (u.takeId) submittedTakeIdsRef.current.add(u.takeId);
        }
        createdCount++;
        await onRefresh();
        toast.success(
          `Queued ${uploaded.length}-angle pre-synced mashup (${PRESET_LABELS[selectedPreset].label}) for ${targetTrack.title}.`,
        );
      } else {
        for (const u of uploaded) {
          const preserveExact =
            options.trimMode === "exact" && u.exactWindow && u.durationSec >= 4 && u.durationSec <= 24;
          const { exactWindow: _ew, takeId, ...clip } = u;
          await createAutoEditPostServerFn({
            data: {
              catalogItemId: targetTrack.id,
              rawClips: [clip],
              preset: selectedPreset,
              platforms: selectedPlatforms,
              fullAutopilot,
              ...(preserveExact
                ? {
                    overrideMasterStartSec: Math.max(0, u.detectedOffsetSec),
                    overrideDurationSec: Math.max(4, Math.min(24, Number(u.durationSec.toFixed(2)))),
                  }
                : {}),
            },
          });
          if (takeId) submittedTakeIdsRef.current.add(takeId);
          createdCount++;
        }
        await onRefresh();
        toast.success(
          uploaded.length > 1
            ? `Queued ${uploaded.length} pre-synced clips for ${targetTrack.title}.`
            : `Queued clock-synced ${PRESET_LABELS[selectedPreset].label} edit for ${targetTrack.title}.`,
        );
      }
    } finally {
      uploadControllerRef.current = null;
      if (createdCount > 0) {
        await onRefresh().catch(() => {});
      }
      setIsUploading(false);
      setUploadCountText("");
      setUploadSnapshot(null);
      setUploadFooterNote(null);
    }
  };

  const handleAttachUploadForPost = async (targetPost: SocialPostRecord, file: File) => {
    if (file.size > MAX_VIDEO_INGEST_BYTES) {
      toast.error(
        `"${file.name}" is ${formatUploadBytes(file.size)} (max ${formatUploadBytes(MAX_VIDEO_INGEST_BYTES)} per clip).`,
      );
      return;
    }
    const targetTrack =
      (targetPost.catalogItemId ? catalog.find((c) => c.id === targetPost.catalogItemId) : null) ??
      catalog.find((c) => c.masterAudioPath || c.audioPreviewUrl);
    if (!targetTrack) {
      toast.error("Link a track with master audio to auto-edit this rollout slot.");
      return;
    }
    const toastId = toast.loading(`Preparing "${file.name}"...`);
    try {
      const json = await uploadMediaWithOptimization<RawUploadApiResult>({
        file,
        purpose: "raw",
        onProgress: (ev) => {
          toast.loading(`${file.name} — ${ev.label}`, { id: toastId });
        },
      });
      if (!json?.storageKey) {
        throw new Error(`Could not upload ${file.name}`);
      }
      await createAutoEditPostServerFn({
        data: {
          catalogItemId: targetTrack.id,
          existingPostId: targetPost.id,
          rawClips: [
            {
              storageKey: json.storageKey,
              fileName: json.fileName || file.name,
              sizeBytes: json.sizeBytes ?? file.size,
              durationSec: json.durationSec ?? null,
              width: json.width ?? null,
              height: json.height ?? null,
              fps: json.fps ?? null,
            },
          ],
          preset: selectedPreset,
          fullAutopilot: false,
        },
      });
      await onRefresh();
      toast.success(`Attached clip & queued render for "${targetPost.title}".`, { id: toastId });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not upload ${file.name}`, {
        id: toastId,
      });
    }
  };

  const handleAttachVaultClipForPost = async (
    targetPost: SocialPostRecord,
    clip: SocialBrollClipRecord,
  ) => {
    const targetTrack =
      (targetPost.catalogItemId ? catalog.find((c) => c.id === targetPost.catalogItemId) : null) ??
      catalog.find((c) => c.masterAudioPath || c.audioPreviewUrl);
    if (!targetTrack) {
      toast.error("Link a track with master audio to attach Vault footage.");
      return;
    }
    await createAutoEditPostServerFn({
      data: {
        catalogItemId: targetTrack.id,
        existingPostId: targetPost.id,
        rawClips: [
          {
            storageKey: clip.storageKey,
            fileName: clip.fileName,
            sizeBytes: clip.sizeBytes,
            durationSec: clip.durationSec ?? null,
            width: clip.width ?? null,
            height: clip.height ?? null,
            fps: clip.fps ?? null,
          },
        ],
        preset: selectedPreset,
        fullAutopilot: false,
      },
    });
    await onRefresh();
    toast.success(`Attached "${clip.label}" from Vault & queued render.`);
  };

  const handleApproveAllReady = async () => {
    setIsApprovingAll(true);
    try {
      // Save any locally dirty Review cards before bulk approving
      for (const dirtyId of dirtyCardIds) {
        const actions = cardActionsMapRef.current.get(dirtyId);
        if (actions) {
          await actions.saveIfDirty();
        }
      }
      const res = await approveAllReviewPostsServerFn();
      trackStudioEvent("studio_posts_approved_all", { approved_count: res.approvedCount });
      await onRefresh();
      setConfirmApproveAllOpen(false);
      toast.success(
        res.approvedCount > 0
          ? `Approved & scheduled ${res.approvedCount} post(s) into Autopilot Queue.`
          : "No finished drafts ready to approve.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not approve posts");
    } finally {
      setIsApprovingAll(false);
    }
  };

  const togglePlatform = (p: PublishablePlatform) => {
    setSelectedPlatforms((prev) =>
      prev.includes(p)
        ? prev.length > 1
          ? prev.filter((item) => item !== p)
          : prev
        : [...prev, p],
    );
  };

  const submitSyncedAutoEditClips = async (
    targetTrack: ArtistCatalogItemRecord,
    behavior: StudioOutputBehavior,
    clips: StagedSyncClip[],
  ): Promise<number> => {
    const rawClipPayloads = clips.map((c) => ({
      storageKey: c.storageKey,
      fileName: c.fileName,
      sizeBytes: c.sizeBytes,
      durationSec: c.durationSec ?? null,
      width: c.width ?? null,
      height: c.height ?? null,
      fps: c.fps ?? null,
      detectedOffsetSec: c.detectedOffsetSec,
      syncConfidence: c.syncConfidence,
    }));

    const hasNegativeOffset = rawClipPayloads.some(
      (c) => typeof c.detectedOffsetSec === "number" && c.detectedOffsetSec < 0,
    );

    if (behavior === "pack" && rawClipPayloads.length <= 6) {
      const res = await createContentPackServerFn({
        data: {
          catalogItemId: targetTrack.id,
          rawClips: rawClipPayloads,
          packCount,
          preset: selectedPreset,
          platforms: selectedPlatforms,
          fullAutopilot,
        },
      });
      trackStudioEvent("studio_content_pack_queued", {
        clip_count: rawClipPayloads.length,
        requested_pack_count: packCount,
        created_count: res.count,
        preset: selectedPreset,
        platforms: [...selectedPlatforms],
        full_autopilot: fullAutopilot,
        has_negative_offset: hasNegativeOffset,
        source: "upload",
      });
      toast.success(
        `Queued Content Pack: ${res.count} distinct videos from ${rawClipPayloads.length} synced clip${rawClipPayloads.length > 1 ? "s" : ""} of ${targetTrack.title}.`,
      );
      return res.count;
    }

    if (behavior === "mashup" && rawClipPayloads.length >= 2 && rawClipPayloads.length <= 6) {
      await createAutoEditPostServerFn({
        data: {
          catalogItemId: targetTrack.id,
          rawClips: rawClipPayloads,
          preset: selectedPreset,
          platforms: selectedPlatforms,
          fullAutopilot,
        },
      });
      trackStudioEvent("studio_auto_edit_queued", {
        mode: "mashup",
        clip_count: rawClipPayloads.length,
        preset: selectedPreset,
        platforms: [...selectedPlatforms],
        full_autopilot: fullAutopilot,
        has_negative_offset: hasNegativeOffset,
        source: "upload",
      });
      toast.success(
        fullAutopilot
          ? `Queued ${rawClipPayloads.length}-angle mashup on Full Autopilot.`
          : `Queued ${rawClipPayloads.length}-angle beat-cut mashup (${PRESET_LABELS[selectedPreset].label}) for ${targetTrack.title}.`,
      );
      return 1;
    }

    let created = 0;
    for (const clip of rawClipPayloads) {
      await createAutoEditPostServerFn({
        data: {
          catalogItemId: targetTrack.id,
          rawClips: [clip],
          preset: selectedPreset,
          platforms: selectedPlatforms,
          fullAutopilot,
        },
      });
      created++;
    }
    trackStudioEvent("studio_auto_edit_queued", {
      mode: "single_take",
      clip_count: created,
      preset: selectedPreset,
      platforms: [...selectedPlatforms],
      full_autopilot: fullAutopilot,
      has_negative_offset: hasNegativeOffset,
      source: "upload",
    });
    toast.success(
      fullAutopilot
        ? `Queued ${created} clip(s) on Full Autopilot.`
        : `Queued ${PRESET_LABELS[selectedPreset].label} edit for ${created} synced clip(s).`,
    );
    return created;
  };

  const handleConfirmStagedSync = async () => {
    if (!stagedSyncSession) return;
    setIsSubmittingStagedSync(true);
    try {
      await submitSyncedAutoEditClips(
        stagedSyncSession.track,
        stagedSyncSession.behavior,
        stagedSyncSession.clips,
      );
      trackStudioEvent("studio_pre_edit_sync_confirmed", {
        clip_count: stagedSyncSession.clips.length,
        behavior: stagedSyncSession.behavior,
        manual_adjusted_count: stagedSyncSession.clips.filter((c) => c.method === "manual").length,
        has_negative_offset: stagedSyncSession.clips.some((c) => c.detectedOffsetSec < 0),
      });
      clearStagedSyncSession();
      await onRefresh();
    } catch (err) {
      captureStudioError(err, {
        source: "pre_edit_sync",
        action: "confirm",
        extra: {
          clip_count: stagedSyncSession.clips.length,
          behavior: stagedSyncSession.behavior,
        },
      });
      toast.error(err instanceof Error ? err.message : "Could not queue synced edit");
    } finally {
      setIsSubmittingStagedSync(false);
    }
  };

  const handleFilesSelected = async (files: FileList | File[]) => {
    const videoFiles = Array.from(files).filter(
      (f) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(f.name),
    );
    if (videoFiles.length === 0) {
      toast.error("Drop or select an .MP4 or .MOV video file.");
      return;
    }

    const useAutoEdit = ingestMode === "auto_edit" && selectedTrack && trackHasMasterAudio;
    if (ingestMode === "auto_edit" && !useAutoEdit) {
      toast.error("Pick a track with master audio first (or switch to Direct Upload).");
      return;
    }

    // Client-side file size & batch-limit validation before starting uploads
    const oversized = videoFiles.find((f) => f.size > MAX_VIDEO_INGEST_BYTES);
    if (oversized) {
      toast.error(
        `"${oversized.name}" is ${formatUploadBytes(oversized.size)} (max ${formatUploadBytes(MAX_VIDEO_INGEST_BYTES)} per clip). Trim it under ${MAX_VIDEO_DURATION_SEC / 60} minutes before uploading.`,
      );
      return;
    }
    if (
      useAutoEdit &&
      (multiFileBehavior === "pack" || multiFileBehavior === "mashup") &&
      videoFiles.length > 6
    ) {
      toast.error(
        `${multiFileBehavior === "pack" ? "Content Pack" : "Mashup"} supports up to 6 clips at once (you selected ${videoFiles.length}). Switch Output Mode to Separate or select 6 or fewer clips.`,
      );
      return;
    }

    const abortController = new AbortController();
    uploadAbortRef.current = abortController;
    setIsUploading(true);
    setUploadSnapshot(null);
    setUploadFooterNote(null);
    let createdCount = 0;
    let hadFailures = false;
    const batchStartedAtMs = Date.now();
    const batchTotalBytes = videoFiles.reduce((acc, f) => acc + f.size, 0);
    const outputBehaviorForTrack = useAutoEdit ? multiFileBehavior : "direct";
    trackStudioEvent("studio_upload_batch_started", {
      ingest_mode: useAutoEdit ? "auto_edit" : "direct_upload",
      output_behavior: outputBehaviorForTrack,
      file_count: videoFiles.length,
      total_bytes: batchTotalBytes,
      track_id: useAutoEdit ? selectedTrack?.id ?? null : null,
      verify_sync_first: useAutoEdit ? verifySyncBeforeEdit : false,
    });
    const isContentPack = useAutoEdit && multiFileBehavior === "pack" && videoFiles.length <= 6;
    const isMultiTakeMashup =
      useAutoEdit &&
      videoFiles.length >= 2 &&
      videoFiles.length <= 6 &&
      multiFileBehavior === "mashup";

    try {
      if (useAutoEdit && selectedTrack) {
        // Zero-RTT inline acoustic sync runs inside upload finalize on the server!
        const batch = await runPipelinedBatchUpload<RawUploadApiResult>({
          files: videoFiles,
          purpose: "raw",
          syncTrackId: selectedTrack.id,
          signal: abortController.signal,
          formatLabel: (idx, total, name, ev) => {
            const prefix =
              total > 1
                ? `Take ${idx + 1}/${total}${isContentPack ? " (Content Pack)" : isMultiTakeMashup ? " (Mashup)" : ""}: ${name}`
                : name;
            return `${prefix} — ${ev.label}`;
          },
          onController: (ctrl) => {
            uploadControllerRef.current = ctrl;
          },
          onSnapshot: (snap) => {
            setUploadSnapshot(snap);
            setUploadCountText(
              snap.totalCount > 1
                ? `${snap.completedCount}/${snap.totalCount} clips (${snap.overallPct}%)`
                : `${snap.overallPct}%`,
            );
          },
        });

        if (batch.cancelled) {
          throw new DOMException("Upload cancelled", "AbortError");
        }

        const uploadedTakes: Array<{
          index: number;
          file: File;
          storageKey: string;
          fileName: string;
          sizeBytes: number;
          durationSec: number | null;
          width?: number | null;
          height?: number | null;
          fps?: number | null;
          inlineSync?: RawUploadApiResult["sync"];
          trackAnalysis?: TrackAudioAnalysis;
        }> = [];

        for (let i = 0; i < videoFiles.length; i++) {
          const outcome = batch.outcomes.find((o) => o.index === i);
          if (!outcome?.ok || !outcome.result?.storageKey) {
            hadFailures = true;
            throw new Error(outcome?.error || `Failed to upload clip ${videoFiles[i]!.name}`);
          }
          const json = outcome.result;
          uploadedTakes.push({
            index: i,
            file: videoFiles[i]!,
            storageKey: json.storageKey,
            fileName: json.fileName || outcome.originalName,
            sizeBytes: json.sizeBytes ?? videoFiles[i]!.size,
            durationSec: json.durationSec ?? null,
            width: json.width ?? null,
            height: json.height ?? null,
            fps: json.fps ?? null,
            inlineSync: json.sync,
            trackAnalysis: json.trackAnalysis,
          });
        }

        // Use zero-RTT inline sync results returned directly from finalize; only call server sync if any missed!
        const allInlineSynced = uploadedTakes.every((t) => Boolean(t.inlineSync && t.trackAnalysis));

        let trackAnalysis: TrackAudioAnalysis;
        let syncRows: Array<{
          offsetSec: number;
          confidence: number;
          method: "acoustic_xcorr" | "drop_snap_fallback";
          audioRmsDb: number;
          needsManualSync: boolean;
        }>;

        if (allInlineSynced) {
          trackAnalysis = uploadedTakes[0]!.trackAnalysis!;
          syncRows = uploadedTakes.map((t) => t.inlineSync!);
        } else {
          setUploadFooterNote(
            uploadedTakes.length > 1
              ? `Finalizing acoustic sync across ${uploadedTakes.length} angles...`
              : `Checking acoustic sync to ${selectedTrack.title}...`,
          );
          const syncCheck = await previewSyncRawClipsServerFn({
            data: {
              catalogItemId: selectedTrack.id,
              clips: uploadedTakes.map((t) => ({
                storageKey: t.storageKey,
                durationSec: t.durationSec,
              })),
            },
          });
          trackAnalysis = syncCheck.trackAnalysis;
          syncRows = syncCheck.results;
        }

        const stagedClips: StagedSyncClip[] = uploadedTakes.map((t, idx) => {
          const s = syncRows[idx];
          return {
            storageKey: t.storageKey,
            fileName: t.fileName,
            sizeBytes: t.sizeBytes,
            durationSec: t.durationSec,
            width: t.width,
            height: t.height,
            fps: t.fps,
            detectedOffsetSec: s?.offsetSec ?? 0,
            syncConfidence: s?.confidence ?? 0.15,
            method: s?.method ?? "drop_snap_fallback",
            audioRmsDb: s?.audioRmsDb ?? -60,
            needsManualSync: s?.needsManualSync ?? true,
          };
        });

        const lowAudioAngles = stagedClips
          .map((c, idx) => (c.needsManualSync ? `Angle ${idx + 1}` : null))
          .filter((v): v is string => Boolean(v));

        trackStudioEvent("studio_upload_batch_completed", {
          ingest_mode: "auto_edit",
          output_behavior: multiFileBehavior,
          file_count: uploadedTakes.length,
          total_bytes: batchTotalBytes,
          duration_ms: Date.now() - batchStartedAtMs,
          bg_norm_count: uploadedTakes.filter(
            (t) =>
              batch.outcomes.find((o) => o.index === t.index)?.result?.normalizingInBackground ===
              true,
          ).length,
          inline_sync_count: uploadedTakes.filter((t) => Boolean(t.inlineSync)).length,
          manual_sync_needed_count: lowAudioAngles.length,
          has_negative_offset: stagedClips.some((c) => c.detectedOffsetSec < 0),
        });

        if (verifySyncBeforeEdit || lowAudioAngles.length > 0) {
          // Attach instant 0ms local ObjectURLs for PreEditSyncStudio previews!
          clearStagedSyncSession();
          const previewClips: StagedSyncClip[] = stagedClips.map((clip, idx) => {
            let localPreviewUrl: string | null = null;
            if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
              try {
                localPreviewUrl = URL.createObjectURL(uploadedTakes[idx]!.file);
                localPreviewUrlsRef.current.push(localPreviewUrl);
              } catch {
                localPreviewUrl = null;
              }
            }
            return { ...clip, localPreviewUrl };
          });

          setStagedSyncSession({
            track: selectedTrack,
            trackAnalysis,
            behavior: multiFileBehavior,
            clips: previewClips,
          });
          trackStudioEvent("studio_pre_edit_sync_opened", {
            clip_count: previewClips.length,
            behavior: multiFileBehavior,
            unresolved_count: lowAudioAngles.length,
            has_negative_offset: previewClips.some((c) => c.detectedOffsetSec < 0),
          });
          toast.info(
            lowAudioAngles.length > 0
              ? `${lowAudioAngles.join(", ")} had low music audio — sync it to ${selectedTrack.title} below before starting the edit.`
              : `Sync preview ready — verify alignment below, then start your edit.`,
          );
          return;
        }

        setUploadFooterNote("Queuing beat-synced FFmpeg render...");
        createdCount += await submitSyncedAutoEditClips(
          selectedTrack,
          multiFileBehavior,
          stagedClips,
        );
        return;
      }

      const directBatch = await runPipelinedBatchUpload<DirectUploadApiResult>({
        files: videoFiles,
        purpose: "direct",
        signal: abortController.signal,
        onController: (ctrl) => {
          uploadControllerRef.current = ctrl;
        },
        onSnapshot: (snap) => {
          setUploadSnapshot(snap);
          setUploadCountText(
            snap.totalCount > 1
              ? `${snap.completedCount}/${snap.totalCount} clips (${snap.overallPct}%)`
              : `${snap.overallPct}%`,
          );
        },
      });

      if (directBatch.cancelled) {
        throw new DOMException("Upload cancelled", "AbortError");
      }

      setUploadFooterNote("Adding clip(s) to Review Inbox...");
      for (let i = 0; i < videoFiles.length; i++) {
        const outcome = directBatch.outcomes.find((o) => o.index === i);
        if (!outcome?.ok || !outcome.result?.videoUrl) {
          hadFailures = true;
          throw new Error(outcome?.error || `Failed to upload ${videoFiles[i]!.name}`);
        }
        const json = outcome.result;
        await createAutopilotDraftServerFn({
          data: {
            catalogItemId: isCreatorBrandMode ? null : selectedTrackId || null,
            contentMode,
            creatorNotes: creatorTopicNote.trim() || undefined,
            useAiCopy: useCreatorAiCopy,
            videoUrl: json.videoUrl,
            videoFileName: json.videoFileName || outcome.originalName,
            videoSizeBytes: json.videoSizeBytes ?? videoFiles[i]!.size,
            platforms: selectedPlatforms,
            editMode: "manual",
          },
        });
        createdCount++;
      }

      if (creatorTopicNote.trim()) {
        setCreatorTopicNote("");
      }
      trackStudioEvent("studio_direct_upload_created", {
        content_mode: contentMode,
        file_count: createdCount,
        use_ai_copy: useCreatorAiCopy,
      });
      toast.success(`Added ${createdCount} clip(s) to Review Inbox.`);
    } catch (err) {
      if (isUploadAbortError(err)) {
        trackStudioEvent("studio_upload_batch_cancelled", {
          ingest_mode: useAutoEdit ? "auto_edit" : "direct_upload",
          file_count: videoFiles.length,
          elapsed_ms: Date.now() - batchStartedAtMs,
        });
        toast.info(
          createdCount > 0
            ? `Upload cancelled (${createdCount} clip${createdCount > 1 ? "s" : ""} already queued).`
            : "Upload cancelled.",
        );
      } else {
        const message = err instanceof Error ? err.message : "Upload failed";
        trackStudioEvent("studio_upload_batch_failed", {
          ingest_mode: useAutoEdit ? "auto_edit" : "direct_upload",
          output_behavior: outputBehaviorForTrack,
          file_count: videoFiles.length,
          elapsed_ms: Date.now() - batchStartedAtMs,
          error: message,
        });
        captureStudioError(err, {
          source: "upload_batch",
          action: outputBehaviorForTrack,
          extra: { file_count: videoFiles.length, total_bytes: batchTotalBytes },
        });
        toast.error(message);
      }
    } finally {
      uploadAbortRef.current = null;
      if (createdCount > 0) {
        await onRefresh().catch(() => {});
      }
      setIsUploading(false);
      setUploadCountText("");
      setUploadFooterNote(null);
      if (!hadFailures) {
        uploadControllerRef.current = null;
        setUploadSnapshot(null);
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const defaultContentModeFromProfile: "music" | "creator_brand" =
    profile.defaultContentMode === "creator_brand" ? "creator_brand" : "music";
  const defaultPresetFromProfile: EditPreset = profile.defaultEditPreset || "punchy";
  const defaultAutopilotFromProfile = Boolean(profile.fullAutopilot);
  const defaultSyncCheckFromProfile = Boolean(profile.alwaysPreviewSync);

  const hasCustomUploadOverrides =
    contentMode !== defaultContentModeFromProfile ||
    (needsMasterAudio && selectedPreset !== defaultPresetFromProfile) ||
    (needsMasterAudio && fullAutopilot !== defaultAutopilotFromProfile) ||
    (ingestMode === "auto_edit" && verifySyncBeforeEdit !== defaultSyncCheckFromProfile);

  const resetUploadOptionsToDefaults = () => {
    setContentMode(defaultContentModeFromProfile);
    if (defaultContentModeFromProfile === "creator_brand" && ingestMode === "auto_edit") {
      setIngestMode("direct_upload");
    }
    setSelectedPreset(defaultPresetFromProfile);
    setFullAutopilot(defaultAutopilotFromProfile);
    setVerifySyncBeforeEdit(defaultSyncCheckFromProfile);
    const connected = connections
      .map((c) => c.platform)
      .filter((p): p is PublishablePlatform => PUBLISHABLE_PLATFORMS.includes(p));
    if (connected.length > 0) {
      setSelectedPlatforms(connected);
    } else {
      const fromProfile = (profile.targetPlatforms ?? []).filter((p): p is PublishablePlatform =>
        PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
      );
      setSelectedPlatforms(
        fromProfile.length > 0 ? fromProfile : ["youtube_shorts", "instagram_reels", "tiktok"],
      );
    }
  };

  const selectedChannelsSummary = selectedPlatforms
    .map((p) => PLATFORM_META[p].shortLabel)
    .join(", ");
  const hasUnlinkedSelectedChannel = selectedPlatforms.some(
    (p) => !connections.some((c) => c.platform === p),
  );

  const handleShootBrief = (brief: DailyShootBrief) => {
    setCameraInitialStartSec(brief.startSec);
    setCameraInitialTeleprompter(brief.teleprompterScript);
    if (brief.targetPostId) {
      const targetPost = posts.find((p) => p.id === brief.targetPostId) ?? null;
      setRecordingForPost(targetPost);
    } else {
      setRecordingForPost(null);
    }
    if (brief.contentMode === "creator_brand" || !brief.hasTrackAudio) {
      setContentMode("creator_brand");
      setIngestMode("record");
      setCameraStudioOpen(true);
      return;
    }
    if (brief.catalogItemId) {
      setSelectedTrackId(brief.catalogItemId);
    }
    setContentMode("music");
    setIngestMode("record");
    setCameraStudioOpen(true);
  };

  const handleOpenVisualizerForBrief = (brief: DailyShootBrief) => {
    setVisualizerTarget({
      trackId: brief.catalogItemId ?? selectedTrack?.id ?? null,
      startSec: brief.startSec,
      hookText: brief.hookText,
      existingPostId: brief.targetPostId,
    });
    setVisualizerModalOpen(true);
  };

  return (
    <div className="space-y-8">
      {/* ====================================================================
          0. TODAY'S 3-MINUTE SHOOT BRIEF (GUIDED CAPTURE + ZERO-FOOTAGE SHORTCUT)
          ==================================================================== */}
      {dailyShootBriefs.length > 0 ? (
        <DailyShootBriefCard
          briefs={dailyShootBriefs}
          onShootBrief={handleShootBrief}
          onGenerateVisualizer={handleOpenVisualizerForBrief}
        />
      ) : null}

      {/* ====================================================================
          1. CAPTURE WORKBENCH (LEFT INGEST SHEET + RIGHT 9:16 PROOF STAGE RAIL)
          ==================================================================== */}
      <section className="grid gap-6 border-b border-border pb-7 xl:grid-cols-[minmax(0,1fr)_268px] xl:items-start xl:divide-x xl:divide-border">
        <div className="min-w-0 space-y-4">
        {/* Header Row: Clean Title + Single Upload Mode Switcher */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
                {ingestMode === "record"
                  ? isCreatorBrandMode
                    ? "Record Video Clip"
                    : "Record Synced Clips"
                  : ingestMode === "auto_edit"
                    ? "Auto-Edit Raw Clips"
                    : isCreatorBrandMode
                      ? "Upload Video Clip"
                      : "Direct Upload"}
              </h2>
              <StudioStamp tone="neutral">
                <IconCalendarClock className="size-3 text-violet-300" />
                <span>Next slot: {formatSlot(nextAvailableSlot, studioTz)}</span>
              </StudioStamp>
              {isCreatorBrandMode ? <StudioStamp tone="info">CREATOR MODE</StudioStamp> : null}
            </div>
            <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
              {ingestMode === "record"
                ? isCreatorBrandMode
                  ? "Record talking-head or studio clips directly with your camera and mic."
                  : "Plays your track aloud while capturing clock-synced angles straight into Auto-Edit."
                : ingestMode === "auto_edit"
                  ? `Matches room audio to your master track, swaps in clean audio (${profile.audioHeadroomDb ?? -1.5} dB), and cuts zooms & shakes to the beat.`
                  : "Uploads finished, talking-head, or BTS videos directly to Review Inbox without re-editing."}
            </p>
          </div>

          {/* Single Primary Mode Switcher */}
          <div
            role="group"
            aria-label="Upload mode"
            className="flex w-full shrink-0 items-center rounded-[4px] border border-border bg-well p-0.5 text-[11px] sm:inline-flex sm:w-auto sm:text-xs"
          >
            {!isCreatorBrandMode ? (
              <button
                type="button"
                aria-pressed={ingestMode === "auto_edit"}
                onClick={() => setIngestMode("auto_edit")}
                className={cn(
                  "inline-flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[3px] px-2 py-1.5 font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-3",
                  ingestMode === "auto_edit"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconWand className="size-3.5 shrink-0" />
                <span>Auto-Edit</span>
              </button>
            ) : null}
            <button
              type="button"
              aria-pressed={ingestMode === "record"}
              onClick={() => setIngestMode("record")}
              className={cn(
                "inline-flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[3px] px-2 py-1.5 font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-3",
                ingestMode === "record"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <IconCamera className="size-3.5 shrink-0" />
              <span>{isCreatorBrandMode ? "Record Mic" : "Record"}</span>
            </button>
            <button
              type="button"
              aria-pressed={ingestMode === "direct_upload"}
              onClick={() => setIngestMode("direct_upload")}
              title="Upload finished vertical videos, talking-head, or BTS clips without re-editing"
              className={cn(
                "inline-flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[3px] px-2 py-1.5 font-medium whitespace-nowrap transition-colors sm:flex-none sm:px-3",
                ingestMode === "direct_upload"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <IconVideo className="size-3.5 shrink-0" />
              <span>{isCreatorBrandMode ? "Upload Clip" : "Direct Upload"}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setVisualizerTarget({
                  trackId: selectedTrack?.id ?? null,
                  startSec: null,
                  hookText: null,
                  existingPostId: null,
                });
                setVisualizerModalOpen(true);
              }}
              title="Generate a 9:16 beat-reactive Audio Visualizer Reel with zero video footage"
              className="inline-flex min-h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[3px] px-2 py-1.5 font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground sm:flex-none sm:px-3"
            >
              <IconWaveSine className="size-3.5 shrink-0 text-violet-300" />
              <span>Audio Reel</span>
            </button>
          </div>
        </div>

        {/* Focused Primary Controls: Only what actually changes per upload */}
        <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[minmax(0,1fr)_minmax(240px,1fr)] sm:items-end">
          {/* Track Selector (Music Mode) OR Topic Notes (Creator Mode) */}
          {!isCreatorBrandMode ? (
            <div className="min-w-0 space-y-1.5">
              <label
                htmlFor={`${dropZoneId}-track`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Track / Demo {needsMasterAudio ? "" : "(Optional)"}
              </label>
              <div className="flex items-center gap-2">
                <StudioSelect
                  id={`${dropZoneId}-track`}
                  value={selectedTrackId}
                  onChange={(e) => setSelectedTrackId(e.target.value)}
                  className="font-medium"
                >
                  <option value="">No track linked</option>
                  {catalog.map((item) => {
                    const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
                    return (
                      <option key={item.id} value={item.id}>
                        {item.title} ({item.bpm ?? 200} BPM)
                        {item.audioAnalysis
                          ? " — Analyzed"
                          : !hasAudio
                            ? " — No audio"
                            : ""}
                      </option>
                    );
                  })}
                </StudioSelect>
                {catalog.length === 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onNavigateTab("releases", "tracks")}
                  >
                    Sync Tracks
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Output Mode (only when Auto-Editing / Recording with a Track) */}
          {needsMasterAudio ? (
            <div className="space-y-1.5">
              <span
                className="block text-xs font-medium text-muted-foreground"
                title="Choose 1 edit/mashup, a multi-video Content Pack across drops & highlights, or separate posts per clip"
              >
                Output
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <div
                  role="group"
                  aria-label="Output mode"
                  className="inline-flex h-9 items-center rounded-[4px] border border-border bg-well p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={multiFileBehavior === "mashup"}
                    onClick={() => setMultiFileBehavior("mashup")}
                    title="1 clip = single edit; 2–6 clips = 1 beat-cut mashup video"
                    className={cn(
                      "h-full cursor-pointer rounded-[3px] px-2.5 text-xs font-medium transition-colors",
                      multiFileBehavior === "mashup"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    1 Edit / Mashup
                  </button>
                  <button
                    type="button"
                    aria-pressed={multiFileBehavior === "pack"}
                    onClick={() => setMultiFileBehavior("pack")}
                    title="Turn 1–6 takes into multiple distinct videos across drops & highlights"
                    className={cn(
                      "h-full cursor-pointer rounded-[3px] px-2.5 text-xs font-medium transition-colors",
                      multiFileBehavior === "pack"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Content Pack
                  </button>
                  <button
                    type="button"
                    aria-pressed={multiFileBehavior === "separate"}
                    onClick={() => setMultiFileBehavior("separate")}
                    title="Create one separate post per uploaded clip"
                    className={cn(
                      "h-full cursor-pointer rounded-[3px] px-2.5 text-xs font-medium transition-colors",
                      multiFileBehavior === "separate"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Separate
                  </button>
                </div>

                {multiFileBehavior === "pack" ? (
                  <div
                    role="group"
                    aria-label="Content Pack video count"
                    className="inline-flex h-9 items-center rounded-[4px] border border-primary/45 bg-well p-0.5"
                  >
                    {PACK_COUNT_OPTIONS.map((cnt) => (
                      <button
                        key={String(cnt)}
                        type="button"
                        aria-pressed={packCount === cnt}
                        onClick={() => setPackCount(cnt)}
                        title={
                          cnt === "auto"
                            ? "Auto-pick count from detected drops & highlights (2–8 videos)"
                            : `Generate ${cnt} distinct videos`
                        }
                        className={cn(
                          "h-full cursor-pointer rounded-[3px] px-2 font-mono text-xs font-medium transition-colors",
                          packCount === cnt
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {cnt === "auto" ? "Auto" : cnt}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* Topic / Notes (Direct Upload or Creator Brand Record) */}
          {ingestMode === "direct_upload" || isCreatorBrandMode ? (
            <div
              className={cn(
                "min-w-0 space-y-1.5",
                isCreatorBrandMode && "sm:col-span-2",
              )}
            >
              <label
                htmlFor={`${dropZoneId}-creator-notes`}
                className="block text-xs font-medium text-muted-foreground"
              >
                Topic / Notes (Optional)
              </label>
              <input
                id={`${dropZoneId}-creator-notes`}
                type="text"
                value={creatorTopicNote}
                onChange={(e) => setCreatorTopicNote(e.target.value)}
                placeholder="Studio BTS, tour recap, new kick..."
                className="h-9 w-full rounded-[4px] border border-input bg-well px-3 text-xs text-foreground focus-visible:border-ring focus-visible:outline-none"
              />
            </div>
          ) : null}
        </div>

        {/* Inline Warning when Auto-Edit / Record lacks master audio */}
        {autoEditBlockedByTrack ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
            <div className="flex items-center gap-2">
              <IconAlertTriangle className="size-4 shrink-0 text-amber-300" />
              <span>
                {ingestMode === "record"
                  ? "Synced recording needs a track with master audio so you can film along to it."
                  : "Auto-Edit needs a track with master audio to sync your footage."}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => onNavigateTab("releases", "tracks")}
              >
                Manage Tracks
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setIngestMode("direct_upload")}
              >
                Use Direct Upload
              </Button>
            </div>
          </div>
        ) : null}

        {ingestMode === "record" ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-rule-strong bg-well px-4 py-8 text-center">
            {uploadSnapshot ? (
              <UploadPipelinePanel
                snapshot={uploadSnapshot}
                controller={uploadControllerRef.current}
                footerNote={uploadFooterNote}
                onCancelAll={() => uploadAbortRef.current?.abort()}
                onDismiss={() => {
                  uploadControllerRef.current = null;
                  setUploadSnapshot(null);
                }}
              />
            ) : isUploading ? (
              <div className="flex flex-col items-center gap-2 py-4">
                <IconLoader2 className="size-8 animate-spin text-violet-300" />
                <p className="text-sm font-semibold text-foreground">
                  {uploadCountText || "Preparing recorded takes..."}
                </p>
              </div>
            ) : (
              <>
                <div className="flex size-11 items-center justify-center rounded-[4px] border border-rose-500/45 bg-rose-500/12 text-rose-300">
                  <IconCamera className="size-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-foreground">
                    {isCreatorBrandMode
                      ? "Ready to record with camera & mic"
                      : selectedTrack && trackHasMasterAudio
                        ? `Ready to film with ${selectedTrack.title}`
                        : "Select a track with audio above to start filming"}
                  </p>
                  <p className="max-w-lg text-xs text-muted-foreground">
                    {isCreatorBrandMode
                      ? "Capture talking-head or behind-the-scenes clips and send them straight to your Review Inbox."
                      : "Pick any drop or timestamp on the waveform, set a countdown with lead-in audio, and film 1–6 synced angles."}
                  </p>
                </div>
                <Button
                  type="button"
                  size="lg"
                  disabled={!isCreatorBrandMode && (!selectedTrack || !trackHasMasterAudio)}
                  onClick={() => setCameraStudioOpen(true)}
                  className="mt-1 rounded-[4px] border-rose-500 bg-rose-600 px-6 font-semibold text-white hover:bg-rose-500"
                >
                  <IconCamera className="size-4.5" />
                  <span>Open Camera Studio</span>
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            {/* Drag & Drop / Mobile Tap Target */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/mp4,video/quicktime,video/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void handleFilesSelected(e.target.files);
              }}
            />
            <div
              role="button"
              tabIndex={autoEditBlockedByTrack ? -1 : 0}
              aria-disabled={isUploading || autoEditBlockedByTrack}
              onClick={() => {
                if (!isUploading && !autoEditBlockedByTrack) fileInputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !isUploading && !autoEditBlockedByTrack) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (!autoEditBlockedByTrack) setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (!isUploading && !autoEditBlockedByTrack && e.dataTransfer.files?.length) {
                  void handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-9 text-center transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                autoEditBlockedByTrack
                  ? "cursor-not-allowed border-border/50 bg-well/45 opacity-60"
                  : isDragging
                    ? "cursor-pointer border-primary bg-primary/14"
                    : "cursor-pointer border-rule-strong bg-well hover:border-primary/60 hover:bg-card/55",
                (isUploading || uploadSnapshot) &&
                  "cursor-default border-none bg-transparent p-0 hover:bg-transparent",
              )}
            >
              {uploadSnapshot ? (
                <UploadPipelinePanel
                  snapshot={uploadSnapshot}
                  controller={uploadControllerRef.current}
                  footerNote={uploadFooterNote}
                  onCancelAll={() => {
                    uploadAbortRef.current?.abort();
                  }}
                  onDismiss={() => {
                    uploadControllerRef.current = null;
                    setUploadSnapshot(null);
                  }}
                />
              ) : isUploading ? (
                <div className="flex flex-col items-center gap-2 py-6">
                  <IconLoader2 className="size-8 animate-spin text-violet-300" />
                  <p className="text-sm font-semibold text-foreground">Preparing upload...</p>
                </div>
              ) : (
                <>
                  <div className="flex size-10 items-center justify-center rounded-[4px] border border-primary/45 bg-primary/14 text-violet-200">
                    <IconUpload className="size-5" />
                  </div>
                  <p className="text-sm font-semibold text-foreground">
                    {autoEditBlockedByTrack
                      ? "Select a track with master audio above first"
                      : ingestMode === "auto_edit"
                        ? "Drop raw clip(s) here or click to browse"
                        : "Drop video clip(s) here or click to browse"}
                  </p>
                  <p className="max-w-lg text-xs text-muted-foreground">
                    MP4, MOV, or WebM up to {MAX_VIDEO_DURATION_SEC / 60} min ·{" "}
                    {ingestMode === "auto_edit"
                      ? selectedTrack && trackHasMasterAudio
                        ? multiFileBehavior === "pack"
                          ? `1–6 takes of ${selectedTrack.title} → ${packCount === "auto" ? "2–8 distinct videos" : `${packCount} distinct videos`} across drops & highlights`
                          : multiFileBehavior === "mashup"
                            ? `1 clip for Single-Take, or 2–6 takes of ${selectedTrack.title} for a Beat-Cut Mashup`
                            : `Each clip becomes its own synced post for ${selectedTrack.title}`
                        : "Pick a track with audio above or switch to Direct Upload"
                      : "Adds straight to Review Inbox without re-encoding"}
                  </p>
                </>
              )}
            </div>
          </>
        )}

        {/* Quiet Active-Defaults Summary + Upload Options Popover */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            {needsMasterAudio ? (
              <>
                <span>
                  <strong className="font-medium text-foreground/90">
                    {PRESET_LABELS[selectedPreset].label}
                  </strong>{" "}
                  Beat FX
                </span>
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
              </>
            ) : null}
            <span className="inline-flex items-center gap-1.5">
              <span>{selectedChannelsSummary}</span>
              {hasUnlinkedSelectedChannel ? (
                <span
                  className="size-1.5 rounded-full bg-amber-400"
                  title="One or more selected channels are not connected yet"
                />
              ) : null}
            </span>
            {needsMasterAudio ? (
              <>
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                {fullAutopilot ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[0.7rem] font-medium text-emerald-200">
                    <IconRocket className="size-3" />
                    <span>Full Autopilot</span>
                  </span>
                ) : (
                  <span>Lands in Review Inbox</span>
                )}
              </>
            ) : null}
            {ingestMode === "auto_edit" && verifySyncBeforeEdit ? (
              <>
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/45 bg-primary/15 px-1.5 py-0.5 text-[0.7rem] font-medium text-violet-200">
                  <IconWaveSine className="size-3" />
                  <span>Check audio sync before editing</span>
                </span>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            <Popover open={uploadOptionsOpen} onOpenChange={setUploadOptionsOpen}>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="gap-1.5"
                    aria-label="Upload options"
                  />
                }
              >
                <IconAdjustmentsHorizontal className="size-3.5 text-violet-300" />
                <span>Options</span>
                {hasCustomUploadOverrides ? (
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-violet-400"
                  />
                ) : null}
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] space-y-4 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-foreground">Upload Options</p>
                    <p className="text-xs text-muted-foreground">
                      Fine-tune this upload without changing your workspace defaults.
                    </p>
                  </div>
                  {hasCustomUploadOverrides ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={resetUploadOptionsToDefaults}
                      className="text-violet-300 hover:text-violet-200"
                    >
                      Reset
                    </Button>
                  ) : null}
                </div>

                {/* Beat FX Intensity (Music Auto-Edit / Record) */}
                {needsMasterAudio ? (
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-foreground">
                      Beat FX Intensity
                    </span>
                    <div
                      role="group"
                      aria-label="Beat FX Preset"
                      className="grid grid-cols-3 rounded-lg border border-border/80 bg-background/80 p-0.5"
                    >
                      {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => (
                        <button
                          key={p}
                          type="button"
                          aria-pressed={selectedPreset === p}
                          onClick={() => setSelectedPreset(p)}
                          className={cn(
                            "h-8 cursor-pointer rounded-md text-xs font-semibold transition-colors",
                            selectedPreset === p
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {PRESET_LABELS[p].label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[0.7rem] text-muted-foreground">
                      {PRESET_LABELS[selectedPreset].hint}
                    </p>
                  </div>
                ) : null}

                {/* Target Channels */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-semibold text-foreground">
                    Target Channels
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PUBLISHABLE_PLATFORMS.map((p) => {
                      const meta = PLATFORM_META[p];
                      const active = selectedPlatforms.includes(p);
                      const isLinked = connections.some((c) => c.platform === p);
                      return (
                        <button
                          key={p}
                          type="button"
                          aria-pressed={active}
                          onClick={() => togglePlatform(p)}
                          title={
                            isLinked
                              ? `${meta.label} (${active ? "Selected" : "Click to include"} • Connected)`
                              : `${meta.label} (${active ? "Selected" : "Click to include"} • Not connected yet)`
                          }
                          className={cn(
                            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors",
                            active
                              ? meta.badgeClass
                              : "border-border/75 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground",
                          )}
                        >
                          {active ? <IconCheck className="size-3.5 shrink-0" /> : null}
                          <meta.Icon className="size-3.5 shrink-0" />
                          <span>{meta.shortLabel}</span>
                          {!isLinked ? (
                            <span
                              className="size-1.5 shrink-0 rounded-full bg-amber-400"
                              title="Not connected in Channels settings"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Sync & Autopilot Toggles with plain-English explanations */}
                {needsMasterAudio ? (
                  <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
                    {ingestMode === "auto_edit" ? (
                      <label
                        htmlFor={`${dropZoneId}-sync-first`}
                        className="flex cursor-pointer items-start justify-between gap-3 p-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <span className="block text-xs font-semibold text-foreground">
                            Check Audio Sync Before Editing
                          </span>
                          <span className="block text-[0.7rem] leading-relaxed text-muted-foreground">
                            Pause after upload to preview and adjust clip-to-track alignment before
                            rendering. Opens automatically if room audio is quiet.
                          </span>
                        </div>
                        <Switch
                          id={`${dropZoneId}-sync-first`}
                          size="sm"
                          checked={verifySyncBeforeEdit}
                          onCheckedChange={(checked) => setVerifySyncBeforeEdit(checked)}
                        />
                      </label>
                    ) : null}

                    <label
                      htmlFor={`${dropZoneId}-autopilot`}
                      className="flex cursor-pointer items-start justify-between gap-3 p-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <span className="block text-xs font-semibold text-foreground">
                          Skip Review (Full Autopilot)
                        </span>
                        <span className="block text-[0.7rem] leading-relaxed text-muted-foreground">
                          Auto-schedule edits straight into Autopilot Queue when audio sync is
                          confident; hold in Review Inbox otherwise.
                        </span>
                      </div>
                      <Switch
                        id={`${dropZoneId}-autopilot`}
                        size="sm"
                        checked={fullAutopilot}
                        onCheckedChange={(checked) => setFullAutopilot(checked)}
                      />
                    </label>
                  </div>
                ) : (
                  <label
                    htmlFor={`${dropZoneId}-template-copy`}
                    className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-border/70 bg-background/60 p-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <span className="block text-xs font-semibold text-foreground">
                        Auto-Fill Copy Template
                      </span>
                      <span className="block text-[0.7rem] leading-relaxed text-muted-foreground">
                        Generate initial title, caption, and hashtags from your Settings template.
                      </span>
                    </div>
                    <Switch
                      id={`${dropZoneId}-template-copy`}
                      size="sm"
                      checked={useCreatorAiCopy}
                      onCheckedChange={(checked) => setUseCreatorAiCopy(checked)}
                    />
                  </label>
                )}

                {/* Workflow Mode (Music vs Creator Brand) */}
                <div className="space-y-1.5 border-t border-border/60 pt-3">
                  <span className="block text-xs font-semibold text-foreground">
                    Workflow Mode
                  </span>
                  <div
                    role="group"
                    aria-label="Content mode"
                    className="grid grid-cols-2 rounded-lg border border-border/80 bg-background/80 p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={contentMode === "music"}
                      onClick={() => {
                        setContentMode("music");
                        if (
                          ingestMode === "direct_upload" &&
                          catalog.some((c) => c.masterAudioPath || c.audioPreviewUrl)
                        ) {
                          setIngestMode("auto_edit");
                        }
                      }}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors",
                        contentMode === "music"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <IconMusic className="size-3.5" />
                      <span>Music Mode</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={contentMode === "creator_brand"}
                      onClick={() => {
                        setContentMode("creator_brand");
                        if (ingestMode === "auto_edit") {
                          setIngestMode("direct_upload");
                        }
                      }}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-semibold transition-colors",
                        contentMode === "creator_brand"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <IconVideo className="size-3.5" />
                      <span>Creator Brand</span>
                    </button>
                  </div>
                  <p className="text-[0.7rem] text-muted-foreground">
                    {contentMode === "music"
                      ? "Syncs clips to your master tracks and edits to drops & beats."
                      : "Skips track selection for talking-head, BTS, or vlog clips."}
                  </p>
                </div>

                {/* Link to Settings for persistent defaults */}
                <div className="flex items-center justify-between border-t border-border/60 pt-3">
                  <span className="text-[0.7rem] text-muted-foreground">
                    Want to save permanently?
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setUploadOptionsOpen(false);
                      onNavigateTab("settings", "cadence");
                    }}
                    className="gap-1 text-violet-300 hover:text-violet-200"
                  >
                    <IconSettings className="size-3.5" />
                    <span>Studio Defaults</span>
                  </Button>
                </div>
              </PopoverContent>
            </Popover>

            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onNavigateTab("settings", "cadence")}
              className="hidden gap-1 text-muted-foreground hover:text-foreground sm:inline-flex"
            >
              <IconSettings className="size-3.5" />
              <span>Defaults</span>
            </Button>
          </div>
        </div>
        </div>

        {/* Right Rail: Unobstructed 9:16 Proof Stage & Output Spec */}
        {/* Right Rail: Live Track & Drop Audition Workbench (or 9:16 Proof Spec) */}
        <aside className="hidden space-y-3.5 xl:block xl:pl-6">
          {!isCreatorBrandMode && selectedTrack && selectedTrackAudioUrl ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">Track Audition</span>
                <StudioStamp tone="brand">
                  {Math.round(selectedTrack.audioAnalysis?.bpm || selectedTrack.bpm || 200)} BPM
                </StudioStamp>
              </div>

              <audio
                ref={auditionAudioRef}
                src={isHydrated ? selectedTrackAudioUrl : undefined}
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration;
                  if (Number.isFinite(dur) && dur > 0) setAuditionDurationSec(dur);
                }}
                onTimeUpdate={(e) => setAuditionTimeSec(e.currentTarget.currentTime)}
                onPause={() => setIsAuditioningTrack(false)}
                onEnded={() => setIsAuditioningTrack(false)}
              />

              <div className="space-y-3 rounded-[4px] border border-rule-strong bg-well p-3">
                <div className="flex items-center gap-2.5">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={isAuditioningTrack ? "default" : "outline"}
                    onClick={toggleTrackAudition}
                    aria-label={
                      isAuditioningTrack
                        ? `Pause ${selectedTrack.title} preview`
                        : `Play ${selectedTrack.title} preview`
                    }
                  >
                    {isAuditioningTrack ? (
                      <IconPlayerPause className="size-3.5" />
                    ) : (
                      <IconPlayerPlay className="size-3.5" />
                    )}
                  </Button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-foreground">
                      {selectedTrack.title}
                    </p>
                    <p className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {formatSec(auditionTimeSec)} /{" "}
                      {formatSec(
                        auditionDurationSec || selectedTrack.audioAnalysis?.durationSec || 0,
                      )}
                      {selectedTrack.keySignature ? ` · ${selectedTrack.keySignature}` : ""}
                    </p>
                  </div>
                </div>

                {selectedTrackWaveformBars.length > 0 ? (
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={`Audition ${selectedTrack.title} waveform`}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const dur =
                        auditionDurationSec || selectedTrack.audioAnalysis?.durationSec || 180;
                      const ratio = Math.max(
                        0,
                        Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                      );
                      auditionAtTimestamp(ratio * dur);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleTrackAudition();
                      }
                    }}
                    className="relative flex h-10 w-full cursor-pointer items-end gap-[2px] rounded-[3px] border border-border bg-card/60 px-1 py-1 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                  >
                    {selectedTrackWaveformBars.map((amp, idx) => {
                      const dur =
                        auditionDurationSec || selectedTrack.audioAnalysis?.durationSec || 180;
                      const barSec = ((idx + 0.5) / selectedTrackWaveformBars.length) * dur;
                      const played = auditionTimeSec > 0 && barSec <= auditionTimeSec;
                      return (
                        <span
                          key={idx}
                          aria-hidden="true"
                          style={{ height: `${Math.round(amp * 100)}%` }}
                          className={cn(
                            "flex-1 rounded-[1px]",
                            played ? "bg-primary" : "bg-muted-foreground/35",
                          )}
                        />
                      );
                    })}
                    {(selectedTrack.audioAnalysis?.drops ?? []).map((drop, idx) => {
                      const dur =
                        auditionDurationSec || selectedTrack.audioAnalysis?.durationSec || 180;
                      const pct = Math.max(2, Math.min(98, (drop.dropImpactSec / dur) * 100));
                      return (
                        <span
                          key={drop.id || idx}
                          aria-hidden="true"
                          style={{ left: `${pct}%` }}
                          className="pointer-events-none absolute inset-y-0 w-0.5 bg-amber-400/80"
                        />
                      );
                    })}
                  </div>
                ) : null}

                {selectedTrack.audioAnalysis?.drops?.length ? (
                  <div className="divide-y divide-border border-t border-border pt-1.5">
                    {selectedTrack.audioAnalysis.drops.slice(0, 3).map((drop, idx) => {
                      const cueSec = Math.max(0, Number((drop.dropImpactSec - 3.5).toFixed(1)));
                      return (
                        <div
                          key={drop.id || idx}
                          className="flex items-center justify-between gap-1.5 py-1.5 text-[11px]"
                        >
                          <button
                            type="button"
                            onClick={() => auditionAtTimestamp(cueSec)}
                            className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium text-foreground hover:text-violet-200 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                            title={`Audition ${drop.label} buildup @ ${formatSec(cueSec)}`}
                          >
                            <span>{drop.label}</span>
                            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                              {formatSec(drop.dropImpactSec)}
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                auditionAudioRef.current?.pause();
                                setCameraInitialStartSec(cueSec);
                                setCameraInitialTeleprompter(null);
                                setRecordingForPost(null);
                                setIngestMode("record");
                                setCameraStudioOpen(true);
                              }}
                              className="cursor-pointer rounded-[3px] border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-foreground transition-colors hover:border-primary/50 hover:text-violet-200"
                              title={`Record synced take starting at ${formatSec(cueSec)}`}
                            >
                              Film
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                auditionAudioRef.current?.pause();
                                setVisualizerTarget({
                                  trackId: selectedTrack.id,
                                  startSec: cueSec,
                                  hookText: null,
                                  existingPostId: null,
                                });
                                setVisualizerModalOpen(true);
                              }}
                              className="cursor-pointer rounded-[3px] border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-violet-200 transition-colors hover:border-primary/50"
                              title={`Generate 9:16 Audio Reel at ${drop.label}`}
                            >
                              Reel
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Analyze this track in Music &amp; Releases to unlock 1-click drop targets.
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">9:16 Proof Stage</span>
                <StudioStamp tone={needsMasterAudio ? "brand" : "neutral"}>1080×1920</StudioStamp>
              </div>
              <div className="relative mx-auto aspect-[9/16] max-h-[260px] w-[min(100%,calc(260px*9/16))] overflow-hidden rounded-[4px] border border-rule-strong bg-well">
                <div className="flex size-full flex-col justify-between p-3 text-left">
                  <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                    <span>9:16 VERTICAL</span>
                    <span>30 FPS</span>
                  </div>
                  <div className="space-y-1.5 border-y border-dashed border-border py-3 text-center">
                    <IconFrame className="mx-auto size-5 text-violet-300" />
                    <p className="text-xs font-medium text-foreground">
                      {reviewPosts.length > 0
                        ? `${reviewPosts.length} cut${reviewPosts.length === 1 ? "" : "s"} in Review`
                        : "Ready for capture"}
                    </p>
                    <p className="font-mono text-[10px] text-muted-foreground">
                      {isCreatorBrandMode ? "Creator Mic / Direct" : "Direct 9:16 Ingest"}
                    </p>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                    <span>IG · TT · YT</span>
                    <span className="text-violet-300">SAFE</span>
                  </div>
                </div>
              </div>
            </>
          )}

          <dl className="divide-y divide-border border-y border-border text-[11px]">
            <div className="flex items-center justify-between gap-2 py-1.5">
              <dt className="text-muted-foreground">Output</dt>
              <dd className="font-mono font-medium text-foreground">1080×1920 · 30fps</dd>
            </div>
            <div className="flex items-center justify-between gap-2 py-1.5">
              <dt className="text-muted-foreground">Mode</dt>
              <dd className="font-mono font-medium text-foreground">
                {ingestMode === "auto_edit"
                  ? "Beat-Sync"
                  : ingestMode === "record"
                    ? "Camera"
                    : "Direct"}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2 py-1.5">
              <dt className="text-muted-foreground">Inbox</dt>
              <dd className="font-mono text-foreground tabular-nums">
                {reviewPosts.length} pending
              </dd>
            </div>
          </dl>
        </aside>
      </section>

      {stagedSyncSession ? (
        <PreEditSyncStudio
          track={stagedSyncSession.track}
          trackAnalysis={stagedSyncSession.trackAnalysis}
          clips={stagedSyncSession.clips}
          outputModeLabel={
            stagedSyncSession.behavior === "pack"
              ? "Content Pack"
              : stagedSyncSession.clips.length > 1 && stagedSyncSession.behavior === "mashup"
                ? "Multi-Angle Mashup"
                : "Auto-Edit"
          }
          isSubmitting={isSubmittingStagedSync}
          onChangeClips={(nextClips) =>
            setStagedSyncSession((prev) => (prev ? { ...prev, clips: nextClips } : null))
          }
          onConfirm={() => void handleConfirmStagedSync()}
          onCancel={() => clearStagedSyncSession()}
        />
      ) : null}

      {/* ====================================================================
          2. 1-TAP VERTICAL REVIEW INBOX
          ==================================================================== */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3.5">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              Review Inbox ({reviewPosts.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Preview your finished beat-synced edit, adjust FX or copy if needed, and approve for
              Autopilot.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {reviewPosts.length > 0 ? (
              <span
                title="Keyboard shortcuts for the highlighted Review card"
                className="hidden items-center gap-1.5 rounded-[4px] border border-border bg-well px-2.5 py-1 font-mono text-[11px] text-muted-foreground xl:inline-flex"
              >
                <IconKeyboard className="size-3.5 text-violet-300" />
                <span>Space Play · A Approve · R Copy · E Edit · Shift+D Discard · J/K Nav</span>
              </span>
            ) : null}
            {hasActiveRender ? (
              <StudioStamp tone="brand" dot pulse>
                Rendering in background...
              </StudioStamp>
            ) : null}
            {readyCount >= 2 ? (
              <Button
                type="button"
                size="xs"
                onClick={() => setConfirmApproveAllOpen(true)}
              >
                <IconCheck className="size-3.5" />
                <span>Approve All Ready ({readyCount})</span>
              </Button>
            ) : null}
          </div>
        </div>

        {reviewPosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border bg-well/65 px-4 py-10 text-center">
            <div className="flex size-10 items-center justify-center rounded-[4px] border border-emerald-500/35 bg-emerald-500/12 text-emerald-300">
              <IconCheck className="size-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">Review Inbox is clear</p>
              <p className="max-w-md text-xs text-muted-foreground">
                Drop a clip above to create a new edit, or check your scheduled drops in the
                Autopilot Queue.
              </p>
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => onNavigateTab("queue")}
            >
              <span>View Autopilot Queue</span>
              <IconArrowRight className="size-3.5" />
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Filter Chips + Split-Pane / List Layout Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {(
                  [
                    { id: "all", label: `All (${reviewPosts.length})` },
                    { id: "ready", label: `Ready (${readyCount})` },
                    { id: "needs_footage", label: `Needs Footage (${needsFootageCount})` },
                    { id: "processing", label: `Rendering (${processingCount})` },
                    { id: "failed", label: `Failed (${failedCount})` },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={reviewFilter === chip.id}
                    onClick={() => {
                      pauseAllVideos();
                      setReviewFilter(chip.id);
                      setActiveReviewIdx(0);
                    }}
                    className={cn(
                      "cursor-pointer rounded-[4px] border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors",
                      reviewFilter === chip.id
                        ? "border-primary/55 bg-primary/16 text-foreground"
                        : "border-border bg-well/60 text-muted-foreground hover:border-rule-strong hover:text-foreground",
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {filteredReviewPosts.length > 1 ? (
                <div className="hidden items-center rounded-[4px] border border-border bg-well p-0.5 text-xs xl:inline-flex">
                  <button
                    type="button"
                    onClick={() => {
                      pauseAllVideos();
                      setInboxLayout("split");
                    }}
                    className={cn(
                      "cursor-pointer rounded-[3px] px-2.5 py-1 font-medium transition-colors",
                      inboxLayout === "split"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Split Inbox
                  </button>
                  <button
                    type="button"
                    onClick={() => setInboxLayout("list")}
                    className={cn(
                      "cursor-pointer rounded-[3px] px-2.5 py-1 font-medium transition-colors",
                      inboxLayout === "list"
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    All Cards
                  </button>
                </div>
              ) : null}
            </div>

            {filteredReviewPosts.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border bg-well/60 px-4 py-8 text-center">
                <p className="text-xs text-muted-foreground">
                  No drafts match this filter.
                </p>
                <Button size="xs" variant="outline" onClick={() => setReviewFilter("all")}>
                  Show All ({reviewPosts.length})
                </Button>
              </div>
            ) : inboxLayout === "split" && filteredReviewPosts.length > 1 ? (
              <div className="grid items-start gap-5 xl:grid-cols-[264px_minmax(0,1fr)]">
                {/* Left Review Queue Ledger Rail */}
                <aside className="flex gap-2 overflow-x-auto pb-1 xl:sticky xl:top-20 xl:max-h-[calc(100vh-7rem)] xl:flex-col xl:gap-0 xl:divide-y xl:divide-border xl:overflow-y-auto xl:rounded-[4px] xl:border xl:border-border xl:bg-card/55 xl:pb-0">
                  {filteredReviewPosts.map((item, idx) => {
                    const isSelected = idx === clampedReviewIdx;
                    const itemComments = commentsByPostId.get(item.id) ?? EMPTY_REVIEW_COMMENTS;
                    const itemChangesRequested = itemComments.some(
                      (c) => c.decision === "changes_requested",
                    );
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          pauseAllVideos();
                          setScrollOnFocus(false);
                          setActiveReviewIdx(idx);
                        }}
                        className={cn(
                          "flex w-56 shrink-0 cursor-pointer items-center gap-2.5 rounded-[4px] border p-2.5 text-left transition-colors xl:w-full xl:rounded-none xl:border-0",
                          isSelected
                            ? "border-primary/60 bg-primary/14 xl:bg-primary/14"
                            : "border-border bg-card/65 hover:bg-card xl:bg-transparent xl:hover:bg-foreground/[0.03]",
                        )}
                      >
                        <div className="relative h-14 w-10 shrink-0 overflow-hidden rounded-[3px] border border-rule-strong bg-black">
                          {item.thumbnailUrl ? (
                            <img
                              src={item.thumbnailUrl}
                              alt={item.title}
                              className="size-full object-cover"
                            />
                          ) : (
                            <span className="flex size-full items-center justify-center text-muted-foreground">
                              <IconVideo className="size-4" />
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="truncate text-xs font-semibold text-foreground">
                            {item.title}
                          </p>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                "inline-block size-1.5 rounded-full",
                                item.reviewStatus === "processing"
                                  ? "animate-pulse bg-amber-400"
                                  : item.reviewStatus === "failed" || itemChangesRequested
                                    ? "bg-rose-400"
                                    : item.videoUrl
                                      ? "bg-emerald-400"
                                      : "bg-violet-400",
                              )}
                            />
                            <span className="truncate font-mono text-[10px] text-muted-foreground">
                              {item.reviewStatus === "processing"
                                ? "Rendering..."
                                : item.reviewStatus === "failed"
                                  ? "Failed"
                                  : itemChangesRequested
                                    ? `Changes (${itemComments.length})`
                                    : itemComments.length > 0
                                      ? `${itemComments.length} note${itemComments.length === 1 ? "" : "s"}`
                                      : item.videoUrl
                                        ? "Ready to review"
                                        : "Needs footage"}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </aside>

                {/* Active Single Focused Review Stage */}
                {(() => {
                  const activePost = filteredReviewPosts[clampedReviewIdx];
                  if (!activePost) return null;
                  const postClips = rawClipsByPostId.get(activePost.id) ?? EMPTY_RAW_CLIPS;
                  const postComments =
                    commentsByPostId.get(activePost.id) ?? EMPTY_REVIEW_COMMENTS;
                  const postJobs = jobsByPostId.get(activePost.id);
                  const activeJob = postJobs?.active;
                  const lastFailedJob = postJobs?.lastFailed;
                  return (
                    <ReviewInboxCard
                      key={activePost.id}
                      post={activePost}
                      stageName={profile.stageName}
                      studioTz={studioTz}
                      postRawClips={postClips}
                      postComments={postComments}
                      brollClips={brollClips}
                      vaultStorageKeys={vaultStorageKeys}
                      catalog={catalog}
                      connections={connections}
                      hashtagPresets={hashtagPresets}
                      activeJob={activeJob}
                      lastFailedJob={lastFailedJob}
                      isActiveCard
                      scrollOnFocus={scrollOnFocus}
                      onFocusCard={() => {}}
                      registerCardActions={registerCardActions}
                      onDirtyChange={handleCardDirtyChange}
                      onOpenRecordForPost={(targetPost) => {
                        setRecordingForPost(targetPost);
                        setCameraStudioOpen(true);
                      }}
                      onAttachUploadForPost={handleAttachUploadForPost}
                      onAttachVaultClipForPost={handleAttachVaultClipForPost}
                      onNavigateTab={onNavigateTab}
                      onRefresh={onRefresh}
                    />
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-4">
                {filteredReviewPosts.map((post, idx) => {
                  const postClips = rawClipsByPostId.get(post.id) ?? EMPTY_RAW_CLIPS;
                  const postComments = commentsByPostId.get(post.id) ?? EMPTY_REVIEW_COMMENTS;
                  const postJobs = jobsByPostId.get(post.id);
                  const activeJob = postJobs?.active;
                  const lastFailedJob = postJobs?.lastFailed;
                  return (
                    <ReviewInboxCard
                      key={post.id}
                      post={post}
                      stageName={profile.stageName}
                      studioTz={studioTz}
                      postRawClips={postClips}
                      postComments={postComments}
                      brollClips={brollClips}
                      vaultStorageKeys={vaultStorageKeys}
                      catalog={catalog}
                      connections={connections}
                      hashtagPresets={hashtagPresets}
                      activeJob={activeJob}
                      lastFailedJob={lastFailedJob}
                      isActiveCard={idx === clampedReviewIdx}
                      scrollOnFocus={scrollOnFocus}
                      onFocusCard={() => {
                        setScrollOnFocus(false);
                        setActiveReviewIdx(idx);
                      }}
                      registerCardActions={registerCardActions}
                      onDirtyChange={handleCardDirtyChange}
                      onOpenRecordForPost={(targetPost) => {
                        setRecordingForPost(targetPost);
                        setCameraStudioOpen(true);
                      }}
                      onAttachUploadForPost={handleAttachUploadForPost}
                      onAttachVaultClipForPost={handleAttachVaultClipForPost}
                      onNavigateTab={onNavigateTab}
                      onRefresh={onRefresh}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {cameraStudioOpen &&
      ((isCreatorBrandMode && !recordingForPost) ||
        (activeRecordTrack &&
          (activeRecordTrack.masterAudioPath || activeRecordTrack.audioPreviewUrl))) ? (
        <InAppCameraStudio
          track={isCreatorBrandMode && !recordingForPost ? null : activeRecordTrack}
          defaultCreatorMic={isCreatorBrandMode && !recordingForPost}
          preset={selectedPreset}
          multiFileBehavior={multiFileBehavior}
          packCount={packCount}
          uploadStatusText={uploadCountText || null}
          initialStartSec={cameraInitialStartSec}
          initialTeleprompterText={cameraInitialTeleprompter}
          onSubmitTakes={handleSubmitRecordedTakes}
          onClose={() => {
            submittedTakeIdsRef.current.clear();
            setRecordingForPost(null);
            setCameraInitialStartSec(null);
            setCameraInitialTeleprompter(null);
            setCameraStudioOpen(false);
          }}
        />
      ) : null}

      <VisualizerModal
        open={visualizerModalOpen}
        onOpenChange={setVisualizerModalOpen}
        catalog={catalog}
        initialTrackId={visualizerTarget.trackId}
        initialStartSec={visualizerTarget.startSec}
        initialHookText={visualizerTarget.hookText}
        existingPostId={visualizerTarget.existingPostId}
        defaultPreset={selectedPreset}
        onCreated={onRefresh}
      />

      <ConfirmActionDialog
        open={confirmApproveAllOpen}
        onOpenChange={setConfirmApproveAllOpen}
        title="Approve all ready edits?"
        description={
          dirtyCardIds.length > 0
            ? `${dirtyCardIds.length} card(s) have unsaved edits. Approving will save your copy edits first, then schedule every finished draft across upcoming Autopilot slots.`
            : "Every finished draft in your Review Inbox will be approved and staggered across your upcoming Autopilot cadence slots."
        }
        confirmLabel={dirtyCardIds.length > 0 ? "Save & Approve All" : "Approve All"}
        variant="default"
        isPending={isApprovingAll}
        onConfirm={handleApproveAllReady}
      />
    </div>
  );
}
