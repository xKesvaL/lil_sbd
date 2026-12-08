import {
  IconAlertTriangle,
  IconArrowRight,
  IconArrowsShuffle,
  IconBolt,
  IconBookmarkPlus,
  IconCalendarClock,
  IconCamera,
  IconCheck,
  IconChevronDown,
  IconDeviceFloppy,
  IconDisc,
  IconEdit,
  IconFrame,
  IconKeyboard,
  IconLoader2,
  IconPalette,
  IconPhoto,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconShieldCheck,
  IconSparkles,
  IconTrash,
  IconUpload,
  IconVideo,
  IconWand,
  IconWaveSine,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  ColorGradePreset,
  EditPreset,
  HashtagPresetRecord,
  PlatformCopyVariants,
  PublishablePlatform,
  SocialBrollClipRecord,
  SocialPostRecord,
  SocialRawClipRecord,
} from "#/db/schema";
import { cn } from "#/lib/utils";
import {
  approveAllReviewPostsServerFn,
  approveReviewPostServerFn,
  createAutoEditPostServerFn,
  createAutopilotDraftServerFn,
  createContentPackServerFn,
  deleteSocialPostServerFn,
  publishPostNowServerFn,
  rerenderPostServerFn,
  rerollPostCopyServerFn,
  rerollPostEditServerFn,
  saveRawClipToVaultServerFn,
  updateReviewPostServerFn,
} from "#/server/socials";
import {
  COLOR_GRADE_LIST,
  COLOR_GRADE_META,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type SafeSocialConnection,
  type SettingsSection,
} from "./social-constants";
import {
  CoverFramePicker,
  SafeZoneOverlay,
  type SafeZoneMode,
  WaveformTrimScrubber,
} from "./review-visual-tools";
import { ConfirmActionDialog, StudioSelect } from "./studio-ui";
import {
  InAppCameraStudio,
  type PackCountOption,
  type RecordedTakePayload,
  type StudioOutputBehavior,
} from "./in-app-camera-studio";

interface CreateReviewTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  posts: SocialPostRecord[];
  rawClips: SocialRawClipRecord[];
  brollClips?: SocialBrollClipRecord[];
  connections: SafeSocialConnection[];
  hashtagPresets: HashtagPresetRecord[];
  recentJobs: BackgroundJobRecord[];
  nextAvailableSlot: string;
  geminiStatus?: { configured: boolean; model: string };
  initialQuickAction?: "record" | "upload";
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: "queue" | "vault" | "releases" | "settings", section?: SettingsSection) => void;
}

const PRESET_LABELS: Record<EditPreset, { label: string; hint: string }> = {
  subtle: { label: "Subtle", hint: "Light beat zoom + clean grade" },
  punchy: { label: "Punchy", hint: "Beat zooms + kick shakes + drop flash" },
  hard: { label: "Hard", hint: "Half-bar zaag shakes + heavy drop punch" },
};

function formatSlot(dateLike?: Date | string | null): string {
  if (!dateLike) return "Auto-slot pending";
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return "Auto-slot pending";
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSec(sec?: number | null): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return "0:00";
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function toDateTimeLocal(dateLike?: Date | string | null): string {
  const d = dateLike ? new Date(dateLike) : new Date(Date.now() + 3600_000);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ActiveReviewCardActions {
  togglePlay: () => void;
  approve: () => void;
  rerollCopy: () => void;
  rerollEdit: () => void;
  openDiscard: () => void;
}

function ReviewInboxCard({
  post,
  postRawClips,
  vaultStorageKeys,
  catalog,
  connections,
  hashtagPresets,
  activeJob,
  lastFailedJob,
  isActiveCard,
  onFocusCard,
  registerActiveActions,
  onRefresh,
}: {
  post: SocialPostRecord;
  postRawClips: SocialRawClipRecord[];
  vaultStorageKeys: Set<string>;
  catalog: ArtistCatalogItemRecord[];
  connections: SafeSocialConnection[];
  hashtagPresets: HashtagPresetRecord[];
  activeJob?: BackgroundJobRecord;
  lastFailedJob?: BackgroundJobRecord;
  isActiveCard: boolean;
  onFocusCard: () => void;
  registerActiveActions: (actions: ActiveReviewCardActions | null) => void;
  onRefresh: () => Promise<void>;
}) {
  const idPrefix = useId();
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
  const [copyTab, setCopyTab] = useState<"all" | "youtube_shorts" | "instagram_reels" | "tiktok">(
    "all",
  );
  const [autoFirstComment, setAutoFirstComment] = useState<boolean>(post.autoFirstComment ?? true);
  const [firstCommentText, setFirstCommentText] = useState<string>(post.firstCommentText ?? "");
  const [customTag, setCustomTag] = useState("");
  const [platforms, setPlatforms] = useState<PublishablePlatform[]>(initialPlatforms);
  const [catalogItemId, setCatalogItemId] = useState(post.catalogItemId ?? "");
  const [scheduledForLocal, setScheduledForLocal] = useState(() =>
    toDateTimeLocal(post.scheduledFor),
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const primaryClip = postRawClips[0] ?? null;
  const [editPreset, setEditPreset] = useState<EditPreset>(post.editRecipe?.preset ?? "punchy");
  const [colorGrade, setColorGrade] = useState<ColorGradePreset>(
    post.editRecipe?.colorGrade ?? "clean_natural",
  );
  const [safeZoneMode, setSafeZoneMode] = useState<SafeZoneMode>("off");
  const [showCoverPicker, setShowCoverPicker] = useState(false);
  const [tweakOffsetSec, setTweakOffsetSec] = useState<string>(
    primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined
      ? primaryClip.detectedOffsetSec.toFixed(2)
      : "",
  );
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

  const [showTweak, setShowTweak] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRerendering, setIsRerendering] = useState(false);
  const [isRerollingCopy, setIsRerollingCopy] = useState(false);
  const [isSavingToVault, setIsSavingToVault] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);

  const isDirty =
    title !== post.title ||
    caption !== initialCaption ||
    JSON.stringify(hashtags) !== JSON.stringify(initialHashtags) ||
    JSON.stringify(platformCopy) !== JSON.stringify(post.platformCopy ?? {}) ||
    autoFirstComment !== (post.autoFirstComment ?? true) ||
    firstCommentText !== (post.firstCommentText ?? "") ||
    JSON.stringify([...platforms].sort()) !== JSON.stringify([...initialPlatforms].sort()) ||
    catalogItemId !== (post.catalogItemId ?? "") ||
    scheduledForLocal !== toDateTimeLocal(post.scheduledFor);

  // Sync only when server copy genuinely changes (e.g. AI Director or Re-roll finished)
  useEffect(() => {
    if (serverCopySnapshot !== lastServerSnapshotRef.current) {
      lastServerSnapshotRef.current = serverCopySnapshot;
      setTitle(post.title);
      setCaption(post.captionEn || post.captionFr || "");
      setHashtags(post.hashtags ?? []);
      setPlatformCopy(post.platformCopy ?? {});
    }
  }, [serverCopySnapshot, post.title, post.captionEn, post.captionFr, post.hashtags, post.platformCopy]);

  useEffect(() => {
    if (post.editRecipe) {
      setEditPreset(post.editRecipe.preset);
      if (post.editRecipe.colorGrade) {
        setColorGrade(post.editRecipe.colorGrade);
      }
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
  }, [post.editRecipe]);

  useEffect(() => {
    if (primaryClip?.detectedOffsetSec !== null && primaryClip?.detectedOffsetSec !== undefined) {
      setTweakOffsetSec(primaryClip.detectedOffsetSec.toFixed(2));
    }
  }, [primaryClip?.detectedOffsetSec]);

  const track = catalog.find((c) => c.id === catalogItemId) ?? null;
  const connectedPlatforms = new Set(connections.map((c) => c.platform));
  const linkedSelectedTargets = platforms.filter((p) => connectedPlatforms.has(p));
  const isProcessing = post.reviewStatus === "processing" || Boolean(activeJob);
  const isFailed = post.reviewStatus === "failed";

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
          scheduledFor: scheduledForLocal ? new Date(scheduledForLocal).toISOString() : null,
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
    setIsRerendering(true);
    try {
      const targetPreset = overridePreset ?? editPreset;
      const targetColorGrade = overrideColorGrade ?? colorGrade;
      setEditPreset(targetPreset);
      setColorGrade(targetColorGrade);
      const parsedOffset = tweakOffsetSec.trim() !== "" ? Number(tweakOffsetSec) : undefined;
      const parsedStart = tweakStartSec.trim() !== "" ? Number(tweakStartSec) : undefined;
      const parsedDuration =
        tweakDurationSec.trim() !== "" ? Number(tweakDurationSec) : undefined;

      await rerenderPostServerFn({
        data: {
          postId: post.id,
          preset: targetPreset,
          colorGrade: targetColorGrade,
          ...(parsedOffset !== undefined && Number.isFinite(parsedOffset)
            ? { overrideOffsetSec: parsedOffset }
            : {}),
          ...(overridePreset === undefined &&
          overrideColorGrade === undefined &&
          parsedStart !== undefined &&
          Number.isFinite(parsedStart)
            ? { overrideMasterStartSec: parsedStart }
            : {}),
          ...(overridePreset === undefined &&
          overrideColorGrade === undefined &&
          parsedDuration !== undefined &&
          Number.isFinite(parsedDuration)
            ? { overrideDurationSec: Math.max(4, Math.min(35, parsedDuration)) }
            : {}),
          burnHookOverlay,
          hookOverlayText,
        },
      });
      await onRefresh();
      toast.success(
        overrideColorGrade
          ? `Re-rendering with "${COLOR_GRADE_META[targetColorGrade].label}" look...`
          : `Re-rendering with "${PRESET_LABELS[targetPreset].label}" preset...`,
      );
    } catch (err) {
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
          scheduledFor: scheduledForLocal ? new Date(scheduledForLocal).toISOString() : null,
        },
      });
      await onRefresh();
      toast.success(`Approved! Auto-scheduled for ${formatSlot(res.scheduledFor)}`);
    } catch (err) {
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
        data: { postId: post.id, platforms: linkedSelectedTargets },
      });
      await onRefresh();
      setConfirmPublishOpen(false);
      if (res.allSucceeded) {
        toast.success(`Published "${title}" live!`);
      } else if (res.anySucceeded) {
        toast.success("Published to connected channel(s); check Queue for any errors.");
      } else {
        const firstErr = Object.values(res.deliveries).find((d) => d?.error)?.error;
        toast.error(firstErr || "Publishing failed");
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
      await onRefresh();
      setConfirmDiscardOpen(false);
      toast.success("Discarded draft");
    } catch {
      toast.error("Could not delete draft");
    } finally {
      setIsDiscarding(false);
    }
  };

  const handleRerollCopy = async () => {
    setIsRerollingCopy(true);
    try {
      const res = await rerollPostCopyServerFn({ data: { postId: post.id } });
      await onRefresh();
      toast.success(
        res.source === "gemini"
          ? "Generated fresh copy with AI Director"
          : "Generated fresh copy variation",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not re-roll copy");
    } finally {
      setIsRerollingCopy(false);
    }
  };

  const handleRerollEdit = async () => {
    setIsRerendering(true);
    try {
      await rerollPostEditServerFn({ data: { postId: post.id } });
      await onRefresh();
      toast.success("Picking an alternate cut & re-rendering...");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not re-roll edit");
    } finally {
      setIsRerendering(false);
    }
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
      toast.success("Shuffling multi-take angle cuts & re-rendering...");
    } catch (err) {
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
      toast.success(
        res.alreadyExisted
          ? "Clip is already saved & protected in your B-Roll Vault."
          : "Saved clip to B-Roll Vault (exempt from auto-cleanup).",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save clip to Vault");
    } finally {
      setIsSavingToVault(false);
    }
  };

  const primarySavedInVault = primaryClip ? vaultStorageKeys.has(primaryClip.storageKey) : false;
  const vaultSourceKind = post.editRecipe?.vaultSource?.kind;

  const isMultiTake = postRawClips.length > 1 || post.editMode === "multi_take";
  const cutCount = post.editRecipe?.segments?.length ?? 0;

  const syncPct =
    primaryClip?.syncConfidence !== null && primaryClip?.syncConfidence !== undefined
      ? Math.round(primaryClip.syncConfidence * 100)
      : null;

  // Register active card keyboard shortcut handlers (Space / A / R / E / D)
  useEffect(() => {
    if (!isActiveCard) return;
    registerActiveActions({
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
          void handleRerollCopy();
        }
      },
      rerollEdit: () => {
        if (primaryClip && !isProcessing && !isRerendering) {
          void handleRerollEdit();
        }
      },
      openDiscard: () => {
        setConfirmDiscardOpen(true);
      },
    });
    return () => registerActiveActions(null);
  });

  useEffect(() => {
    if (isActiveCard && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [isActiveCard]);

  return (
    <div
      ref={cardRef}
      onClick={onFocusCard}
      className={cn(
        "grid gap-5 border bg-card/55 p-4 backdrop-blur-md transition-colors md:grid-cols-[240px_1fr] lg:grid-cols-[270px_1fr]",
        isActiveCard
          ? "border-violet-400/75 ring-1 ring-violet-400/35"
          : "border-border/75 hover:border-border",
      )}
    >
      {/* Left: Vertical 9:16 Video Preview + Safe-Zone Guide */}
      <div className="flex flex-col gap-2">
        <div className="relative overflow-hidden border border-border/80 bg-black">
          {post.videoUrl && !isProcessing ? (
            <>
              <video
                ref={videoRef}
                key={post.videoUrl}
                src={post.videoUrl}
                poster={post.thumbnailUrl ?? undefined}
                controls
                playsInline
                loop
                preload="metadata"
                className="aspect-9/16 max-h-[420px] w-full object-contain"
              />
              <SafeZoneOverlay mode={safeZoneMode} />
            </>
          ) : (
            <div className="flex aspect-9/16 max-h-[360px] flex-col items-center justify-center gap-2.5 px-4 text-center text-xs text-muted-foreground">
              {isFailed ? (
                <>
                  <IconAlertTriangle className="size-8 text-rose-400" />
                  <p className="font-semibold text-rose-300">Auto-edit failed</p>
                  {lastFailedJob?.error ? (
                    <p className="line-clamp-3 text-[0.68rem] text-rose-200/80">
                      {lastFailedJob.error}
                    </p>
                  ) : null}
                  {primaryClip ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={isRerendering}
                      onClick={() => void handleRerender()}
                    >
                      <IconRefresh className="size-3.5" />
                      <span>Retry Render</span>
                    </Button>
                  ) : null}
                </>
              ) : (
                <>
                  <IconLoader2 className="size-8 animate-spin text-violet-300" />
                  <p className="font-semibold text-foreground">
                    {activeJob?.stageLabel || "Preparing auto-edit..."}
                  </p>
                  <p className="text-[0.68rem] text-muted-foreground">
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

        {/* Safe-Zone Guide Toggle Strip */}
        {post.videoUrl && !isProcessing ? (
          <div className="flex items-center justify-between gap-1 border border-border/60 bg-background/60 px-2 py-1">
            <span className="inline-flex items-center gap-1 text-[0.62rem] font-semibold uppercase tracking-wider text-muted-foreground">
              <IconFrame className="size-3 text-violet-300" />
              <span>Safe Zone</span>
            </span>
            <div className="inline-flex items-center gap-0.5 text-[0.62rem]">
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
                    "cursor-pointer px-1.5 py-0.5 font-semibold transition-colors",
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
          {/* Header Badges */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge className="border-amber-500/40 bg-amber-500/15 text-[0.68rem] text-amber-200">
                <IconCalendarClock className="mr-1 size-3" />
                Slot: {formatSlot(scheduledForLocal || post.scheduledFor)}
              </Badge>
              {track ? (
                <Badge variant="outline" className="text-[0.68rem]">
                  <IconDisc className="mr-1 size-3 text-violet-300" />
                  {track.title} ({track.bpm ?? 200} BPM)
                </Badge>
              ) : null}
              {primaryClip && primaryClip.detectedOffsetSec !== null ? (
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[0.65rem]",
                    (syncPct ?? 0) >= 35
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-200",
                  )}
                >
                  <IconWaveSine className="mr-1 size-3" />
                  {(syncPct ?? 0) >= 35
                    ? `Synced @ ${formatSec(primaryClip.detectedOffsetSec)} (${syncPct}%)`
                    : `Drop-Snap @ ${formatSec(primaryClip.detectedOffsetSec)}`}
                </Badge>
              ) : null}
              {isMultiTake ? (
                <Badge className="border-violet-400/40 bg-violet-500/15 text-[0.65rem] text-violet-200">
                  <IconArrowsShuffle className="mr-1 size-3" />
                  {postRawClips.length} Angles{cutCount > 1 ? ` · ${cutCount} Cuts` : ""}
                </Badge>
              ) : null}
              {vaultSourceKind ? (
                <Badge className="border-fuchsia-400/45 bg-fuchsia-500/15 text-[0.65rem] text-fuchsia-200">
                  {vaultSourceKind === "evergreen_recycle" ? "Recycled Cut" : "B-Roll Vault"}
                </Badge>
              ) : null}
              {post.editRecipe ? (
                <Badge
                  variant="outline"
                  className="border-violet-400/40 bg-primary/15 text-[0.65rem] text-violet-200"
                >
                  <IconBolt className="mr-0.5 size-3" />
                  {PRESET_LABELS[post.editRecipe.preset]?.label ?? post.editRecipe.preset} ·{" "}
                  {Math.round(post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)}s
                </Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-1">
              {post.videoUrl && !isProcessing ? (
                <Button
                  size="xs"
                  variant={showCoverPicker ? "secondary" : "ghost"}
                  onClick={() => setShowCoverPicker((v) => !v)}
                  title="Pick sharp cover frame for Instagram Reels & Shorts"
                >
                  <IconPhoto className="size-3.5 text-violet-300" />
                  <span>Cover</span>
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" onClick={() => setShowTweak((v) => !v)}>
                <IconEdit className="size-3.5" />
                <span>{showTweak ? "Hide Tweak" : "Tweak"}</span>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setConfirmDiscardOpen(true)}
                aria-label="Discard draft"
                title="Discard draft"
              >
                <IconTrash className="size-3.5 text-destructive" />
              </Button>
            </div>
          </div>

          {/* 1-Click Preset & AI Re-Roll Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 border border-border/55 bg-background/60 px-3 py-2 text-xs">
            {primaryClip ? (
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[0.7rem] font-semibold text-muted-foreground">
                    <IconWand className="size-3.5 text-violet-300" />
                    <span>Beat FX</span>
                  </span>
                  <div className="inline-flex border border-border/70 bg-background/70 p-0.5">
                    {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => {
                      const active = (post.editRecipe?.preset ?? editPreset) === p;
                      return (
                        <button
                          key={p}
                          type="button"
                          disabled={isProcessing || isRerendering}
                          onClick={() => void handleRerender(p)}
                          title={PRESET_LABELS[p].hint}
                          className={cn(
                            "cursor-pointer px-2 py-0.5 text-[0.7rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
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
                  <div className="inline-flex border border-border/70 bg-background/70 p-0.5">
                    {COLOR_GRADE_LIST.map((g) => {
                      const active = (post.editRecipe?.colorGrade ?? colorGrade) === g;
                      return (
                        <button
                          key={g}
                          type="button"
                          disabled={isProcessing || isRerendering}
                          onClick={() => void handleRerender(undefined, g)}
                          title={COLOR_GRADE_META[g].hint}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[0.7rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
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
            ) : (
              <span className="text-[0.7rem] font-medium text-muted-foreground">
                Direct Upload
              </span>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isProcessing || isRerollingCopy}
                onClick={() => void handleRerollCopy()}
              >
                {isRerollingCopy ? (
                  <IconLoader2 className="size-3 animate-spin" />
                ) : (
                  <IconSparkles className="size-3 text-violet-300" />
                )}
                <span>Re-roll Copy</span>
              </Button>
              {isMultiTake ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isProcessing || isRerendering}
                  onClick={() => void handleShuffleMultiTakeCuts()}
                >
                  <IconArrowsShuffle className="size-3 text-violet-300" />
                  <span>Shuffle Cuts</span>
                </Button>
              ) : null}
              {primaryClip ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isProcessing || isRerendering}
                  onClick={() => void handleRerollEdit()}
                >
                  <IconRefresh className={cn("size-3", isRerendering && "animate-spin")} />
                  <span>Re-roll Edit</span>
                </Button>
              ) : null}
              {primaryClip && !primarySavedInVault ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isSavingToVault}
                  onClick={() => void handleSavePrimaryToVault()}
                  title="Promote this raw take into your reusable B-Roll Vault (exempt from retention cleanup)"
                >
                  {isSavingToVault ? (
                    <IconLoader2 className="size-3 animate-spin" />
                  ) : (
                    <IconBookmarkPlus className="size-3 text-violet-300" />
                  )}
                  <span>Save to Vault</span>
                </Button>
              ) : primaryClip && primarySavedInVault ? (
                <span className="inline-flex items-center gap-1 border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[0.66rem] font-medium text-emerald-300">
                  <IconCheck className="size-3" />
                  <span>In Vault</span>
                </span>
              ) : null}
            </div>
          </div>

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
              <div className="inline-flex border border-border/75 bg-background/60 p-0.5 text-[0.68rem]">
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
                      onClick={() => setCopyTab(tab.id)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1 font-semibold transition-colors",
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
                  Tailored override (falls back to Shared if empty)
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
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Video / YouTube Shorts title..."
                    className="h-9 w-full border border-border/75 bg-background/80 px-3 text-sm font-semibold text-foreground transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none"
                  />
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
                    <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                      YouTube Shorts Title (searchable)
                    </label>
                    <span className="font-mono text-[0.65rem] text-muted-foreground/80">
                      {(platformCopy.youtube_shorts?.title ?? "").length}/100
                    </span>
                  </div>
                  <input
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
                  <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    YouTube Shorts Description
                  </label>
                  <textarea
                    rows={3}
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
                  <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    Instagram Reels Caption
                  </label>
                  <textarea
                    rows={3}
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
                  <label className="text-[0.66rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    IG Hashtags (space-separated)
                  </label>
                  <input
                    type="text"
                    value={(platformCopy.instagram_reels?.hashtags ?? []).join(" ")}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        instagram_reels: {
                          ...prev.instagram_reels,
                          hashtags: e.target.value
                            .split(/[\s,]+/)
                            .map((t) => t.trim())
                            .filter(Boolean)
                            .map((t) => (t.startsWith("#") ? t : `#${t}`)),
                        },
                      }))
                    }
                    placeholder={hashtags.join(" ")}
                    className="h-8 w-full border border-border/75 bg-background/80 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="space-y-1">
                  <label className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    TikTok Caption
                  </label>
                  <textarea
                    rows={3}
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
                    placeholder={caption}
                    className="w-full resize-y border border-border/75 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground transition-colors focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[0.66rem] font-semibold uppercase tracking-wider text-muted-foreground">
                    TikTok Hashtags (space-separated)
                  </label>
                  <input
                    type="text"
                    value={(platformCopy.tiktok?.hashtags ?? []).join(" ")}
                    onChange={(e) =>
                      setPlatformCopy((prev) => ({
                        ...prev,
                        tiktok: {
                          ...prev.tiktok,
                          hashtags: e.target.value
                            .split(/[\s,]+/)
                            .map((t) => t.trim())
                            .filter(Boolean)
                            .map((t) => (t.startsWith("#") ? t : `#${t}`)),
                        },
                      }))
                    }
                    placeholder={hashtags.slice(0, 4).join(" ")}
                    className="h-8 w-full border border-border/75 bg-background/80 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Auto First Comment Toggle (YT Shorts & IG Reels) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border border-border/60 bg-background/55 px-2.5 py-2 text-xs">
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
              <span className="hidden text-[0.66rem] text-muted-foreground sm:inline">
                (YT Shorts &amp; IG Reels — Track ID + link)
              </span>
            </label>
            {autoFirstComment ? (
              <input
                type="text"
                value={firstCommentText}
                onChange={(e) => setFirstCommentText(e.target.value)}
                placeholder={
                  track
                    ? `Auto: Track ID: ${track.title} (${track.bpm ?? 200} BPM) — lilsbd.com/listen/${track.slug}`
                    : "Auto: Track ID + smart link (optional custom override)"
                }
                maxLength={300}
                className="h-7 min-w-52 flex-1 border border-border/70 bg-card/60 px-2 text-[0.7rem] text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
              />
            ) : null}
          </div>

          {/* Target Platform Toggles */}
          <div className="space-y-1.5">
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Publish To
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {PUBLISHABLE_PLATFORMS.map((p) => {
                const meta = PLATFORM_META[p];
                const active = platforms.includes(p);
                const isLinked = connectedPlatforms.has(p);
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePlatform(p)}
                    title={
                      isLinked
                        ? `${meta.label} — Connected`
                        : `${meta.label} — Not connected yet (link in Settings)`
                    }
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 border px-2.5 text-xs font-medium transition-colors",
                      active
                        ? meta.badgeClass
                        : "border-border/65 bg-background/50 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    {active ? <IconCheck className="size-3 shrink-0" /> : null}
                    <meta.Icon className="size-3.5 shrink-0" />
                    <span>{meta.shortLabel}</span>
                    {!isLinked ? (
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-amber-400"
                        title="Account not connected yet"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hashtags Preview */}
          <div className="flex flex-wrap items-center gap-1.5">
            {hashtags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 border border-border/65 bg-background/65 px-2 py-0.5 text-[0.7rem] text-muted-foreground"
              >
                <span>{tag}</span>
                <button
                  type="button"
                  onClick={() => setHashtags((prev) => prev.filter((t) => t !== tag))}
                  aria-label={`Remove ${tag}`}
                  className="cursor-pointer p-0.5 transition-colors hover:text-foreground"
                >
                  <IconX className="size-2.5" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => {
                setShowTweak(true);
                setTimeout(() => tagInputRef.current?.focus(), 50);
              }}
              className="inline-flex cursor-pointer items-center gap-1 border border-dashed border-border/70 px-2 py-0.5 text-[0.7rem] text-muted-foreground transition-colors hover:border-violet-400/60 hover:text-foreground"
            >
              <IconPlus className="size-2.5" />
              <span>{hashtags.length === 0 ? "Add hashtags" : "Add"}</span>
            </button>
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
                      onChangeStartSec={(next) => setTweakStartSec(next.toFixed(1))}
                      onChangeDurationSec={(next) => setTweakDurationSec(String(next))}
                      onChangeOffsetSec={(next) => setTweakOffsetSec(next.toFixed(2))}
                      onSnapDrop={(dropStart) => {
                        setTweakStartSec(dropStart.toFixed(1));
                        setTweakOffsetSec(dropStart.toFixed(2));
                      }}
                    />
                  ) : null}

                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <div>
                      <label
                        htmlFor={`${idPrefix}-offset`}
                        className="block text-[0.68rem] font-semibold text-muted-foreground"
                      >
                        Sync Offset (sec)
                      </label>
                      <input
                        id={`${idPrefix}-offset`}
                        type="number"
                        step="0.05"
                        value={tweakOffsetSec}
                        onChange={(e) => setTweakOffsetSec(e.target.value)}
                        className="mt-1 h-8 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`${idPrefix}-start`}
                        className="block text-[0.68rem] font-semibold text-muted-foreground"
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
                    </div>
                    <div>
                      <label
                        htmlFor={`${idPrefix}-duration`}
                        className="block text-[0.68rem] font-semibold text-muted-foreground"
                      >
                        Length (4–35 sec)
                      </label>
                      <input
                        id={`${idPrefix}-duration`}
                        type="number"
                        min={4}
                        max={35}
                        value={tweakDurationSec}
                        onChange={(e) => setTweakDurationSec(e.target.value)}
                        className="mt-1 h-8 w-full border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
                    </div>
                  </div>

                  {track?.audioAnalysis?.drops?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[0.68rem]">
                      <span className="text-muted-foreground">Snap to drop:</span>
                      {track.audioAnalysis.drops.map((d, idx) => (
                        <button
                          key={d.id || idx}
                          type="button"
                          onClick={() => {
                            setTweakOffsetSec(d.startSec.toFixed(2));
                            setTweakStartSec(d.startSec.toFixed(1));
                          }}
                          className="cursor-pointer border border-violet-400/40 bg-primary/15 px-2 py-0.5 text-violet-200 transition-colors hover:bg-primary/30"
                        >
                          {d.label} ({formatSec(d.dropImpactSec)})
                        </button>
                      ))}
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
                      <input
                        type="text"
                        aria-label="On-screen hook text"
                        value={hookOverlayText}
                        onChange={(e) => setHookOverlayText(e.target.value)}
                        placeholder="On-screen safe-zone hook text..."
                        className="h-8 min-w-44 flex-1 border border-border/75 bg-card/60 px-2.5 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                      />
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/55 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={isProcessing || isPublishing || isApproving || !post.videoUrl}
              onClick={() => {
                if (linkedSelectedTargets.length === 0) {
                  toast.error("Connect at least one selected channel in Tracks & Settings first.");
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
              <span>{isPublishing ? "Publishing..." : "Publish Now"}</span>
            </Button>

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
        </div>
      </div>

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
        title="Publish live right now?"
        description={`This will immediately upload "${title || "this video"}" to ${linkedSelectedTargets
          .map((p) => PLATFORM_META[p].label)
          .join(", ")} without waiting for the scheduled slot.`}
        confirmLabel="Publish Now"
        variant="default"
        isPending={isPublishing}
        onConfirm={handlePublishNow}
      />
    </div>
  );
}

const DROP_PREFS_STORAGE_KEY = "lil-sbd:studio-drop-prefs:v1";

interface SavedDropPrefs {
  selectedTrackId?: string;
  ingestMode?: "auto_edit" | "record" | "direct_upload";
  multiFileBehavior?: StudioOutputBehavior;
  packCount?: PackCountOption;
  selectedPreset?: EditPreset;
  selectedPlatforms?: PublishablePlatform[];
  fullAutopilot?: boolean;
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
  connections,
  hashtagPresets,
  recentJobs,
  nextAvailableSlot,
  geminiStatus,
  initialQuickAction,
  onRefresh,
  onNavigateTab,
}: CreateReviewTabProps) {
  const vaultStorageKeys = new Set(brollClips.map((c) => c.storageKey));
  const dropZoneId = useId();
  const [selectedTrackId, setSelectedTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [ingestMode, setIngestMode] = useState<"auto_edit" | "record" | "direct_upload">(() =>
    catalog.some((c) => c.masterAudioPath || c.audioPreviewUrl) ? "auto_edit" : "direct_upload",
  );
  const [cameraStudioOpen, setCameraStudioOpen] = useState(false);
  const [multiFileBehavior, setMultiFileBehavior] = useState<StudioOutputBehavior>("mashup");
  const [packCount, setPackCount] = useState<PackCountOption>("auto");
  const [confirmApproveAllOpen, setConfirmApproveAllOpen] = useState(false);
  const [isApprovingAll, setIsApprovingAll] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<EditPreset>(
    profile.defaultEditPreset || "punchy",
  );
  const [fullAutopilot, setFullAutopilot] = useState<boolean>(Boolean(profile.fullAutopilot));
  const [selectedPlatforms, setSelectedPlatforms] = useState<PublishablePlatform[]>(() => {
    const connected = connections.map((c) => c.platform);
    if (connected.length > 0) return connected;
    const fromProfile = (profile.targetPlatforms ?? []).filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
    );
    return fromProfile.length > 0 ? fromProfile : ["youtube_shorts", "instagram_reels", "tiktok"];
  });

  const [showMobileOptions, setShowMobileOptions] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadCountText, setUploadCountText] = useState("");
  const [activeReviewIdx, setActiveReviewIdx] = useState(0);
  const activeCardActionsRef = useRef<ActiveReviewCardActions | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prefsHydratedRef = useRef(false);
  const quickActionHandledRef = useRef<string | undefined>(undefined);

  // Handle Mobile PWA Quick-Drop shortcuts (?quick=record | ?quick=upload)
  useEffect(() => {
    if (!initialQuickAction || quickActionHandledRef.current === initialQuickAction) return;
    quickActionHandledRef.current = initialQuickAction;
    if (initialQuickAction === "record") {
      setIngestMode("record");
      if (catalog.some((c) => c.masterAudioPath || c.audioPreviewUrl)) {
        setCameraStudioOpen(true);
      }
    } else if (initialQuickAction === "upload") {
      setIngestMode("auto_edit");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [initialQuickAction, catalog]);

  // Hydrate saved drop zone preferences client-side only (avoids SSR hydration mismatches)
  useEffect(() => {
    const saved = loadSavedDropPrefs();
    if (saved.selectedTrackId && catalog.some((c) => c.id === saved.selectedTrackId)) {
      setSelectedTrackId(saved.selectedTrackId);
    }
    if (
      saved.ingestMode === "auto_edit" ||
      saved.ingestMode === "record" ||
      saved.ingestMode === "direct_upload"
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
    if (
      saved.selectedPreset === "subtle" ||
      saved.selectedPreset === "punchy" ||
      saved.selectedPreset === "hard"
    ) {
      setSelectedPreset(saved.selectedPreset);
    }
    if (typeof saved.fullAutopilot === "boolean") {
      setFullAutopilot(saved.fullAutopilot);
    }
    const savedPlatforms = saved.selectedPlatforms?.filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p),
    );
    if (savedPlatforms && savedPlatforms.length > 0) {
      setSelectedPlatforms(savedPlatforms);
    }
    prefsHydratedRef.current = true;
  }, [catalog]);

  // Persist Drop Zone preferences after initial client hydration
  useEffect(() => {
    if (!prefsHydratedRef.current || typeof window === "undefined") return;
    try {
      const prefs: SavedDropPrefs = {
        selectedTrackId,
        ingestMode,
        multiFileBehavior,
        packCount,
        selectedPreset,
        selectedPlatforms,
        fullAutopilot,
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
    selectedPreset,
    selectedPlatforms,
    fullAutopilot,
  ]);

  const reviewPosts = posts.filter(
    (p) =>
      p.status !== "posted" &&
      (p.reviewStatus === "needs_review" ||
        p.reviewStatus === "processing" ||
        p.reviewStatus === "failed"),
  );

  // Clamp active rapid-triage index whenever review list length changes
  const clampedReviewIdx =
    reviewPosts.length > 0 ? Math.min(activeReviewIdx, reviewPosts.length - 1) : 0;

  // Rapid Review Triage keyboard shortcuts (ignored while typing inside inputs/modals)
  useEffect(() => {
    if (reviewPosts.length === 0 || cameraStudioOpen || confirmApproveAllOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setActiveReviewIdx((prev) => Math.min(reviewPosts.length - 1, prev + 1));
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setActiveReviewIdx((prev) => Math.max(0, prev - 1));
      } else if (e.key === " ") {
        e.preventDefault();
        activeCardActionsRef.current?.togglePlay();
      } else if (key === "a") {
        e.preventDefault();
        activeCardActionsRef.current?.approve();
      } else if (key === "r") {
        e.preventDefault();
        activeCardActionsRef.current?.rerollCopy();
      } else if (key === "e") {
        e.preventDefault();
        activeCardActionsRef.current?.rerollEdit();
      } else if (key === "d") {
        e.preventDefault();
        activeCardActionsRef.current?.openDiscard();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [reviewPosts.length, cameraStudioOpen, confirmApproveAllOpen]);

  // Live poll every 2.5s ONLY while an auto-edit render job is actively running/queued
  const hasActiveRender =
    reviewPosts.some((p) => p.reviewStatus === "processing") ||
    recentJobs.some(
      (j) => j.jobType === "render_video" && (j.status === "queued" || j.status === "running"),
    );

  useEffect(() => {
    if (!hasActiveRender) return;
    const timer = setInterval(() => {
      void onRefresh();
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveRender, onRefresh]);

  const selectedTrack = catalog.find((c) => c.id === selectedTrackId) ?? null;
  const trackHasMasterAudio = Boolean(
    selectedTrack?.masterAudioPath || selectedTrack?.audioPreviewUrl,
  );
  const needsMasterAudio = ingestMode === "auto_edit" || ingestMode === "record";
  const autoEditBlockedByTrack = needsMasterAudio && !trackHasMasterAudio;

  const handleSubmitRecordedTakes = async (
    takes: RecordedTakePayload[],
    options: {
      behavior: StudioOutputBehavior;
      packCount: PackCountOption;
      trimMode: "exact" | "ai";
    },
  ) => {
    if (!selectedTrack || !trackHasMasterAudio) {
      throw new Error("Select a track with master audio first.");
    }
    if (takes.length === 0) return;

    setIsUploading(true);
    try {
      const uploaded: Array<{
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

      for (let i = 0; i < takes.length; i++) {
        const take = takes[i]!;
        setUploadCountText(
          takes.length > 1
            ? `Uploading recorded take ${i + 1}/${takes.length}...`
            : "Uploading recorded take...",
        );
        const file = new File([take.blob], take.fileName, {
          type: take.blob.type || "video/webm",
        });
        const formData = new FormData();
        formData.append("video", file);
        formData.append("durationSec", String(take.durationSec));
        const res = await fetch("/api/socials/raw-upload", {
          method: "POST",
          body: formData,
        });
        const json = (await res.json()) as {
          storageKey?: string;
          fileName?: string;
          sizeBytes?: number;
          durationSec?: number;
          width?: number | null;
          height?: number | null;
          fps?: number | null;
          error?: string;
        };
        if (!res.ok || !json.storageKey) {
          throw new Error(json.error || `Failed to upload take ${i + 1}`);
        }
        uploaded.push({
          storageKey: json.storageKey,
          fileName: json.fileName || take.fileName,
          sizeBytes: json.sizeBytes ?? file.size,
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

      if (options.behavior === "pack") {
        const res = await createContentPackServerFn({
          data: {
            catalogItemId: selectedTrack.id,
            rawClips: uploaded.map(({ exactWindow: _ew, ...clip }) => clip),
            packCount: options.packCount,
            preset: selectedPreset,
            platforms: selectedPlatforms,
            fullAutopilot,
          },
        });
        await onRefresh();
        toast.success(
          `Queued Content Pack: ${res.count} distinct videos from ${uploaded.length} pre-synced take${uploaded.length > 1 ? "s" : ""} of ${selectedTrack.title}.`,
        );
        return;
      }

      const useMashup = uploaded.length >= 2 && options.behavior === "mashup";
      if (useMashup) {
        const minOffset = Math.min(...uploaded.map((u) => u.detectedOffsetSec));
        const minDur = Math.min(...uploaded.map((u) => u.durationSec));
        const preserveExact =
          options.trimMode === "exact" &&
          uploaded.every((u) => u.exactWindow) &&
          minDur >= 4 &&
          minDur <= 24;

        await createAutoEditPostServerFn({
          data: {
            catalogItemId: selectedTrack.id,
            rawClips: uploaded.map(({ exactWindow: _ew, ...clip }) => clip),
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
        await onRefresh();
        toast.success(
          `Queued ${uploaded.length}-angle pre-synced mashup (${PRESET_LABELS[selectedPreset].label}) for ${selectedTrack.title}.`,
        );
      } else {
        for (const u of uploaded) {
          const preserveExact =
            options.trimMode === "exact" && u.exactWindow && u.durationSec >= 4 && u.durationSec <= 24;
          const { exactWindow: _ew, ...clip } = u;
          await createAutoEditPostServerFn({
            data: {
              catalogItemId: selectedTrack.id,
              rawClips: [clip],
              preset: selectedPreset,
              platforms: selectedPlatforms,
              fullAutopilot,
              ...(preserveExact
                ? {
                    overrideMasterStartSec: u.detectedOffsetSec,
                    overrideDurationSec: Math.max(4, Math.min(24, Number(u.durationSec.toFixed(2)))),
                  }
                : {}),
            },
          });
        }
        await onRefresh();
        toast.success(
          uploaded.length > 1
            ? `Queued ${uploaded.length} pre-synced clips for ${selectedTrack.title}.`
            : `Queued clock-synced ${PRESET_LABELS[selectedPreset].label} edit for ${selectedTrack.title}.`,
        );
      }
    } finally {
      setIsUploading(false);
      setUploadCountText("");
    }
  };

  const handleApproveAllReady = async () => {
    setIsApprovingAll(true);
    try {
      const res = await approveAllReviewPostsServerFn();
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

    setIsUploading(true);
    let createdCount = 0;
    const isContentPack = useAutoEdit && multiFileBehavior === "pack" && videoFiles.length <= 6;
    const isMultiTakeMashup =
      useAutoEdit &&
      videoFiles.length >= 2 &&
      videoFiles.length <= 6 &&
      multiFileBehavior === "mashup";

    try {
      if ((isContentPack || isMultiTakeMashup) && selectedTrack) {
        const uploadedTakes: Array<{
          storageKey: string;
          fileName: string;
          sizeBytes: number;
          durationSec?: number | null;
          width?: number | null;
          height?: number | null;
          fps?: number | null;
        }> = [];

        for (let i = 0; i < videoFiles.length; i++) {
          const file = videoFiles[i]!;
          setUploadCountText(
            `Uploading take ${i + 1}/${videoFiles.length}${isContentPack ? " for Content Pack" : " for mashup"}: ${file.name}...`,
          );
          const formData = new FormData();
          formData.append("video", file);
          const res = await fetch("/api/socials/raw-upload", {
            method: "POST",
            body: formData,
          });
          const json = (await res.json()) as {
            storageKey?: string;
            fileName?: string;
            sizeBytes?: number;
            durationSec?: number;
            width?: number | null;
            height?: number | null;
            fps?: number | null;
            error?: string;
          };
          if (!res.ok || !json.storageKey) {
            throw new Error(json.error || `Failed to upload take ${file.name}`);
          }
          uploadedTakes.push({
            storageKey: json.storageKey,
            fileName: json.fileName || file.name,
            sizeBytes: json.sizeBytes ?? file.size,
            durationSec: json.durationSec ?? null,
            width: json.width ?? null,
            height: json.height ?? null,
            fps: json.fps ?? null,
          });
        }

        if (isContentPack) {
          const res = await createContentPackServerFn({
            data: {
              catalogItemId: selectedTrack.id,
              rawClips: uploadedTakes,
              packCount,
              preset: selectedPreset,
              platforms: selectedPlatforms,
              fullAutopilot,
            },
          });
          await onRefresh();
          toast.success(
            `Queued Content Pack: ${res.count} distinct videos from ${uploadedTakes.length} clip${uploadedTakes.length > 1 ? "s" : ""} of ${selectedTrack.title}.`,
          );
          return;
        }

        await createAutoEditPostServerFn({
          data: {
            catalogItemId: selectedTrack.id,
            rawClips: uploadedTakes,
            preset: selectedPreset,
            platforms: selectedPlatforms,
            fullAutopilot,
          },
        });
        await onRefresh();
        toast.success(
          fullAutopilot
            ? `Queued ${uploadedTakes.length}-angle mashup on Full Autopilot.`
            : `Queued ${uploadedTakes.length}-angle beat-cut mashup (${PRESET_LABELS[selectedPreset].label}) for ${selectedTrack.title}.`,
        );
        return;
      }

      for (let i = 0; i < videoFiles.length; i++) {
        const file = videoFiles[i]!;
        setUploadCountText(
          videoFiles.length > 1
            ? `Uploading ${i + 1}/${videoFiles.length}: ${file.name}...`
            : `Uploading ${file.name} (${formatBytes(file.size)})...`,
        );

        const formData = new FormData();
        formData.append("video", file);

        if (useAutoEdit && selectedTrack) {
          const res = await fetch("/api/socials/raw-upload", {
            method: "POST",
            body: formData,
          });
          const json = (await res.json()) as {
            storageKey?: string;
            fileName?: string;
            sizeBytes?: number;
            durationSec?: number;
            width?: number | null;
            height?: number | null;
            fps?: number | null;
            error?: string;
          };
          if (!res.ok || !json.storageKey) {
            throw new Error(json.error || `Failed to upload raw clip ${file.name}`);
          }

          await createAutoEditPostServerFn({
            data: {
              catalogItemId: selectedTrack.id,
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
              platforms: selectedPlatforms,
              fullAutopilot,
            },
          });
        } else {
          const res = await fetch("/api/socials/upload", {
            method: "POST",
            body: formData,
          });
          const json = (await res.json()) as {
            videoUrl?: string;
            videoFileName?: string;
            videoSizeBytes?: number;
            error?: string;
          };
          if (!res.ok || !json.videoUrl) {
            throw new Error(json.error || `Failed to upload ${file.name}`);
          }

          await createAutopilotDraftServerFn({
            data: {
              catalogItemId: selectedTrackId || null,
              videoUrl: json.videoUrl,
              videoFileName: json.videoFileName || file.name,
              videoSizeBytes: json.videoSizeBytes ?? file.size,
              platforms: selectedPlatforms,
              editMode: "manual",
            },
          });
        }
        createdCount++;
      }

      await onRefresh();
      toast.success(
        useAutoEdit
          ? fullAutopilot
            ? `Queued ${createdCount} clip(s) on Full Autopilot.`
            : `Queued auto-sync & ${PRESET_LABELS[selectedPreset].label} edit for ${createdCount} clip(s).`
          : `Added ${createdCount} clip(s) to Review Inbox.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setIsUploading(false);
      setUploadCountText("");
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-6">
      {/* ====================================================================
          1. FAST DROP ZONE (AUTO-EDIT OR DIRECT UPLOAD)
          ==================================================================== */}
      <section className="space-y-4 border border-border/80 bg-card/55 p-4 backdrop-blur-md sm:p-5">
        {/* Header Row: Context + Distinct Mode Controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                <IconCalendarClock className="size-3.5 text-violet-300" />
                <span>Next slot:</span>
                <strong className="text-foreground">{formatSlot(nextAvailableSlot)}</strong>
              </span>
              {geminiStatus ? (
                <>
                  <span className="text-border">•</span>
                  <span
                    title={
                      geminiStatus.configured
                        ? `Active AI model: ${geminiStatus.model}`
                        : "Set GEMINI_API_KEY in .env to enable AI Director"
                    }
                    className={cn(
                      "inline-flex items-center gap-1.5 text-[0.7rem] font-medium",
                      geminiStatus.configured ? "text-emerald-300" : "text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        geminiStatus.configured ? "bg-emerald-400" : "bg-slate-500",
                      )}
                    />
                    <span>{geminiStatus.configured ? "AI Director Ready" : "DSP Mode"}</span>
                  </span>
                </>
              ) : null}
            </div>

            <h2 className="text-lg font-bold tracking-tight text-foreground sm:text-xl">
              {ingestMode === "record"
                ? "Record Synced Clip In-App"
                : ingestMode === "auto_edit"
                  ? "Auto-Sync & Edit Raw Clips"
                  : "Direct Upload Edited Clips"}
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
              {ingestMode === "record"
                ? "Plays your track directly at full speaker loudness while capturing video-only takes with exact clock-locked sync — no room-mic detection errors."
                : ingestMode === "auto_edit"
                  ? `Matches room audio to your master track, swaps clean audio (${profile.audioHeadroomDb ?? -1.5} dB trim), and renders beat-synced zooms & shakes.`
                  : "Uploads your finished vertical videos directly into Review Inbox without re-encoding."}
            </p>
          </div>

          {/* Right Controls: Ingest Mode Switcher + Separate Auto-Approve Toggle */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              role="group"
              aria-label="Upload mode"
              className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={ingestMode === "auto_edit"}
                onClick={() => setIngestMode("auto_edit")}
                className={cn(
                  "inline-flex h-full cursor-pointer items-center gap-1.5 px-3 font-semibold transition-colors",
                  ingestMode === "auto_edit"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconWand className="size-3.5" />
                <span>Auto-Edit</span>
              </button>
              <button
                type="button"
                aria-pressed={ingestMode === "record"}
                onClick={() => setIngestMode("record")}
                className={cn(
                  "inline-flex h-full cursor-pointer items-center gap-1.5 px-3 font-semibold transition-colors",
                  ingestMode === "record"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconCamera className="size-3.5" />
                <span>Record</span>
              </button>
              <button
                type="button"
                aria-pressed={ingestMode === "direct_upload"}
                onClick={() => setIngestMode("direct_upload")}
                className={cn(
                  "inline-flex h-full cursor-pointer items-center gap-1.5 px-3 font-semibold transition-colors",
                  ingestMode === "direct_upload"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <IconVideo className="size-3.5" />
                <span>Direct Upload</span>
              </button>
            </div>

            {needsMasterAudio ? (
              <label
                htmlFor={`${dropZoneId}-autopilot`}
                title={
                  fullAutopilot
                    ? "Auto-Approve ON: skips Review and auto-schedules when sync ≥ 35% and AI succeeds; holds in Review otherwise"
                    : "Review First: every rendered edit lands in Review Inbox for approval"
                }
                className={cn(
                  "inline-flex h-9 cursor-pointer items-center gap-2 border px-3 text-xs font-medium transition-colors select-none",
                  fullAutopilot
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                    : "border-border/80 bg-background/70 text-muted-foreground hover:text-foreground",
                )}
              >
                {fullAutopilot ? (
                  <IconRocket className="size-3.5 text-emerald-300" />
                ) : (
                  <IconShieldCheck className="size-3.5 text-muted-foreground" />
                )}
                <span>{fullAutopilot ? "Full Autopilot" : "Review First"}</span>
                <Switch
                  id={`${dropZoneId}-autopilot`}
                  size="sm"
                  checked={fullAutopilot}
                  onCheckedChange={(checked) => setFullAutopilot(checked)}
                />
              </label>
            ) : null}
          </div>
        </div>

        {/* Track + FX Preset + Multi-Clip + Channels Row (Uniform h-9 Baseline) */}
        <div className="grid gap-3 border-t border-border/50 pt-4 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
          {/* Track Selector */}
          <div className="min-w-[220px] flex-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`${dropZoneId}-track`}
                className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Track / Demo {needsMasterAudio ? "(Required)" : "(Optional)"}
              </label>
              <button
                type="button"
                onClick={() => setShowMobileOptions((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 text-[0.7rem] font-semibold text-violet-300 hover:underline sm:hidden"
              >
                <span>
                  {showMobileOptions
                    ? "Hide options"
                    : `${PRESET_LABELS[selectedPreset].label} · ${selectedPlatforms.length} ch`}
                </span>
                <IconChevronDown
                  className={cn("size-3 transition-transform", showMobileOptions && "rotate-180")}
                />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <StudioSelect
                id={`${dropZoneId}-track`}
                value={selectedTrackId}
                onChange={(e) => setSelectedTrackId(e.target.value)}
                className="font-semibold"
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
                  onClick={() => onNavigateTab("settings", "catalog")}
                >
                  Sync Tracks
                </Button>
              ) : null}
            </div>
          </div>

          {needsMasterAudio ? (
            <>
              {/* Beat FX Preset */}
              <div
                className={cn(
                  "space-y-1.5",
                  showMobileOptions ? "block" : "hidden sm:block",
                )}
              >
                <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                  Beat FX Preset
                </span>
                <div
                  role="group"
                  aria-label="Beat FX Preset"
                  className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5"
                >
                  {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={selectedPreset === p}
                      title={PRESET_LABELS[p].hint}
                      onClick={() => setSelectedPreset(p)}
                      className={cn(
                        "h-full cursor-pointer px-3 text-xs font-semibold transition-colors",
                        selectedPreset === p
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {PRESET_LABELS[p].label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Output Mode (Single Edit / Content Pack / Separate) */}
              <div
                className={cn(
                  "space-y-1.5",
                  showMobileOptions ? "block" : "hidden sm:block",
                )}
              >
                <span
                  className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground"
                  title="Choose 1 edit, a multi-video Content Pack across drops & highlights, or separate posts per clip"
                >
                  Output Mode
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <div
                    role="group"
                    aria-label="Output mode"
                    className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={multiFileBehavior === "mashup"}
                      onClick={() => setMultiFileBehavior("mashup")}
                      title="1 clip = Single-Take edit; 2–6 clips = 1 Beat-Cut Mashup video"
                      className={cn(
                        "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
                        multiFileBehavior === "mashup"
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      1 Mashup
                    </button>
                    <button
                      type="button"
                      aria-pressed={multiFileBehavior === "pack"}
                      onClick={() => setMultiFileBehavior("pack")}
                      title="Mine 1–6 full-song takes into multiple distinct videos across drops & kick switches"
                      className={cn(
                        "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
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
                      title="Create one separate single-take post per uploaded video"
                      className={cn(
                        "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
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
                      className="inline-flex h-9 items-center border border-violet-400/50 bg-background/80 p-0.5"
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
                            "h-full cursor-pointer px-2 text-xs font-semibold transition-colors",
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
            </>
          ) : null}

          {/* Target Channels */}
          <div
            className={cn(
              "space-y-1.5 sm:col-span-2 lg:col-span-1",
              showMobileOptions ? "block" : "hidden sm:block",
            )}
          >
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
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
                      "inline-flex h-9 cursor-pointer items-center gap-1.5 border px-3 text-xs font-semibold transition-colors",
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
        </div>

        {/* Inline Warning when Auto-Edit / Record lacks master audio */}
        {autoEditBlockedByTrack ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
            <div className="flex items-center gap-2">
              <IconAlertTriangle className="size-4 shrink-0 text-amber-300" />
              <span>
                {ingestMode === "record"
                  ? "In-App Recording needs a track with master audio so you can dance along in sync."
                  : "Auto-Edit needs a track with master audio for acoustic sync."}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => onNavigateTab("settings", "catalog")}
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
          <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-violet-400/50 bg-background/55 px-4 py-8 text-center">
            {isUploading ? (
              <>
                <IconLoader2 className="size-8 animate-spin text-violet-300" />
                <p className="text-sm font-bold text-foreground">{uploadCountText}</p>
                <p className="text-xs text-muted-foreground">
                  Uploading pre-synced take(s) &amp; queuing beat-synced FFmpeg render...
                </p>
              </>
            ) : (
              <>
                <div className="flex size-12 items-center justify-center border border-rose-500/45 bg-rose-500/15 text-rose-300">
                  <IconCamera className="size-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-bold text-foreground">
                    {selectedTrack && trackHasMasterAudio
                      ? `Ready to film with ${selectedTrack.title}`
                      : "Select a track with audio above to start filming"}
                  </p>
                  <p className="max-w-lg text-xs text-muted-foreground">
                    Pick any drop or timestamp on the waveform, set a countdown with 2s music
                    lead-in, and capture 1–6 synced angles straight into Auto-Edit.
                  </p>
                </div>
                <Button
                  type="button"
                  size="lg"
                  disabled={!selectedTrack || !trackHasMasterAudio}
                  onClick={() => setCameraStudioOpen(true)}
                  className="mt-1 bg-rose-600 px-6 font-bold text-white hover:bg-rose-500 border-rose-500"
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
              tabIndex={0}
              aria-disabled={isUploading}
              onClick={() => !isUploading && fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !isUploading) {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (!isUploading && e.dataTransfer.files?.length) {
                  void handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-2 border border-dashed px-4 py-8 text-center transition-all focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/30 focus-visible:outline-none",
                isDragging
                  ? "border-violet-400 bg-primary/18"
                  : "border-border/80 bg-background/55 hover:border-violet-400/65 hover:bg-background/80",
                isUploading && "pointer-events-none opacity-80",
              )}
            >
              {isUploading ? (
                <>
                  <IconLoader2 className="size-8 animate-spin text-violet-300" />
                  <p className="text-sm font-bold text-foreground">{uploadCountText}</p>
                  <p className="text-xs text-muted-foreground">
                    {ingestMode === "auto_edit"
                      ? "Uploading raw clip & queuing acoustic auto-sync + FFmpeg render..."
                      : "Uploading video & reserving next Autopilot slot..."}
                  </p>
                </>
              ) : (
                <>
                  <div className="flex size-11 items-center justify-center border border-violet-400/35 bg-primary/18 text-violet-200">
                    <IconUpload className="size-5" />
                  </div>
                  <p className="text-sm font-semibold text-foreground">
                    {ingestMode === "auto_edit"
                      ? "Drop raw clip(s) here or click to browse"
                      : "Drop edited vertical video(s) here or click to browse"}
                  </p>
                  <p className="max-w-lg text-xs text-muted-foreground">
                    MP4 / MOV up to 250 MB •{" "}
                    {ingestMode === "auto_edit"
                      ? selectedTrack && trackHasMasterAudio
                        ? multiFileBehavior === "pack"
                          ? `Drop 1–6 takes of ${selectedTrack.title} to generate ${packCount === "auto" ? "an Auto Content Pack (2–8 videos)" : `${packCount} distinct videos`} across drops & kick switches`
                          : multiFileBehavior === "mashup"
                            ? `1 clip for Single-Take, or 2–6 takes of ${selectedTrack.title} for a Beat-Cut Mashup`
                            : `Auto-syncs each clip to ${selectedTrack.title} as separate posts`
                        : "Select a track with master audio above to enable Auto-Edit"
                      : "Adds directly to Review Inbox without re-encoding"}
                  </p>
                </>
              )}
            </div>
          </>
        )}
      </section>

      {/* ====================================================================
          2. 1-TAP VERTICAL REVIEW INBOX
          ==================================================================== */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-foreground">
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
                className="hidden items-center gap-1.5 border border-border/65 bg-background/60 px-2.5 py-1 text-[0.66rem] text-muted-foreground xl:inline-flex"
              >
                <IconKeyboard className="size-3.5 text-violet-300" />
                <span>Space Play · A Approve · R Copy · E Edit · J/K Nav</span>
              </span>
            ) : null}
            {hasActiveRender ? (
              <Badge className="border-violet-400/40 bg-primary/20 text-xs text-violet-200">
                <IconLoader2 className="mr-1.5 size-3.5 animate-spin" />
                Rendering in background...
              </Badge>
            ) : null}
            {(() => {
              const readyCount = reviewPosts.filter(
                (p) => p.reviewStatus === "needs_review" && Boolean(p.videoUrl),
              ).length;
              if (readyCount < 2) return null;
              return (
                <Button
                  type="button"
                  size="xs"
                  onClick={() => setConfirmApproveAllOpen(true)}
                >
                  <IconCheck className="size-3.5" />
                  <span>Approve All Ready ({readyCount})</span>
                </Button>
              );
            })()}
          </div>
        </div>

        {reviewPosts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-border/70 bg-card/30 px-4 py-10 text-center">
            <div className="flex size-10 items-center justify-center border border-emerald-500/35 bg-emerald-500/12 text-emerald-300">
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
            {reviewPosts.map((post, idx) => {
              const postClips = rawClips.filter((c) => c.postId === post.id);
              const activeJob = recentJobs.find(
                (j) =>
                  j.postId === post.id && (j.status === "queued" || j.status === "running"),
              );
              const lastFailedJob = recentJobs.find(
                (j) => j.postId === post.id && j.status === "failed",
              );
              return (
                <ReviewInboxCard
                  key={post.id}
                  post={post}
                  postRawClips={postClips}
                  vaultStorageKeys={vaultStorageKeys}
                  catalog={catalog}
                  connections={connections}
                  hashtagPresets={hashtagPresets}
                  activeJob={activeJob}
                  lastFailedJob={lastFailedJob}
                  isActiveCard={idx === clampedReviewIdx}
                  onFocusCard={() => setActiveReviewIdx(idx)}
                  registerActiveActions={(actions) => {
                    activeCardActionsRef.current = actions;
                  }}
                  onRefresh={onRefresh}
                />
              );
            })}
          </div>
        )}
      </section>

      {cameraStudioOpen && selectedTrack && trackHasMasterAudio ? (
        <InAppCameraStudio
          track={selectedTrack}
          preset={selectedPreset}
          multiFileBehavior={multiFileBehavior}
          packCount={packCount}
          onSubmitTakes={handleSubmitRecordedTakes}
          onClose={() => setCameraStudioOpen(false)}
        />
      ) : null}

      <ConfirmActionDialog
        open={confirmApproveAllOpen}
        onOpenChange={setConfirmApproveAllOpen}
        title="Approve all ready edits?"
        description="Every finished draft in your Review Inbox will be approved and staggered across your upcoming Autopilot cadence slots."
        confirmLabel="Approve All"
        variant="default"
        isPending={isApprovingAll}
        onConfirm={handleApproveAllReady}
      />
    </div>
  );
}
