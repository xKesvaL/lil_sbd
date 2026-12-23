import {
  IconAlertTriangle,
  IconArrowRight,
  IconBolt,
  IconCalendarClock,
  IconCheck,
  IconDisc,
  IconEdit,
  IconFolder,
  IconHistory,
  IconLoader2,
  IconPlayerPlay,
  IconRecycle,
  IconShieldCheck,
  IconSparkles,
  IconTag,
  IconTrash,
  IconUpload,
  IconVideo,
  IconWand,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { Checkbox } from "@lilsbd/ui/components/checkbox";
import { Input } from "@lilsbd/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@lilsbd/ui/components/sheet";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BrollEnergyLevel,
  BrollVibeTag,
  EditPreset,
  PublishablePlatform,
  SocialBrollClipRecord,
  SocialPostRecord,
  SocialRawClipRecord,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  isUploadAbortError,
  type UploadController,
  uploadMediaWithOptimization,
} from "#/lib/chunked-uploader";
import { type StagedUploadFile, stageFilesForBatchUpload } from "#/lib/file-staging";
import {
  formatUploadBytes,
  MAX_VIDEO_DURATION_SEC,
  MAX_VIDEO_INGEST_BYTES,
} from "#/lib/upload-policy";
import {
  bulkUpdateBrollClipsServerFn,
  deleteBrollClipServerFn,
  generateVaultFillBatchServerFn,
  recycleEvergreenPostServerFn,
  updateBrollClipServerFn,
} from "#/server/socials";
import {
  BROLL_ENERGY_META,
  BROLL_VIBE_LIST,
  BROLL_VIBE_META,
  formatRelativeTime,
  formatStudioDateTime,
  PLATFORM_META,
  PUBLISHABLE_PLATFORMS,
  type ReleasesSection,
  type SafeSocialConnection,
  type SettingsSection,
} from "./social-constants";
import { ConfirmActionDialog, StudioSelect } from "./studio-ui";

interface BrollVaultTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  posts: SocialPostRecord[];
  rawClips: SocialRawClipRecord[];
  brollClips: SocialBrollClipRecord[];
  openSlotsNext14Days: string[];
  connections: SafeSocialConnection[];
  onRefresh: () => Promise<void>;
  onNavigateTab: (
    tab: "create" | "queue" | "releases" | "settings",
    section?: SettingsSection | ReleasesSection,
  ) => void;
}

const PRESET_LABELS: Record<EditPreset, string> = {
  subtle: "Subtle",
  punchy: "Punchy",
  hard: "Hard",
};

function formatDuration(sec?: number | null): string {
  if (!sec || !Number.isFinite(sec)) return "—";
  const rounded = Math.max(1, Math.round(sec));
  if (rounded < 60) return `${rounded}s`;
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveVaultVideoUrl(storageKey: string): string {
  if (storageKey.startsWith("/") || storageKey.startsWith("http://") || storageKey.startsWith("https://")) {
    return storageKey;
  }
  return `/api/socials/media/${storageKey}`;
}

interface ClientRecycleItem {
  id: string;
  kind: "published_post" | "dormant_track";
  catalogItemId: string;
  trackTitle: string;
  bpm: number;
  artworkUrl: string | null;
  sourcePostId?: string;
  sourcePostTitle?: string;
  sourceThumbnailUrl?: string | null;
  daysSinceLastPost: number;
  hasSurvivingRawClips: boolean;
  recommendedDropLabel: string;
  reason: string;
}

function VaultClipCard({
  clip,
  onRefresh,
  onRequestDelete,
}: {
  clip: SocialBrollClipRecord;
  onRefresh: () => Promise<void>;
  onRequestDelete: (clip: SocialBrollClipRecord) => void;
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isEditingLabel, setIsEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState(clip.label || clip.fileName);
  const [isUpdating, setIsUpdating] = useState(false);

  const tags = (clip.tags ?? []) as BrollVibeTag[];
  const energy = (clip.energyLevel || "high") as BrollEnergyLevel;

  const toggleTag = async (tag: BrollVibeTag) => {
    if (tags.includes(tag) && tags.length <= 1) {
      toast.info("Keep at least 1 vibe tag on each Vault clip.");
      return;
    }
    const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
    setIsUpdating(true);
    try {
      await updateBrollClipServerFn({ data: { id: clip.id, tags: next } });
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update tags");
    } finally {
      setIsUpdating(false);
    }
  };

  const setEnergyLevel = async (next: BrollEnergyLevel) => {
    if (next === energy) return;
    setIsUpdating(true);
    try {
      await updateBrollClipServerFn({ data: { id: clip.id, energyLevel: next } });
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update energy level");
    } finally {
      setIsUpdating(false);
    }
  };

  const saveLabel = async () => {
    const trimmed = labelDraft.trim();
    if (!trimmed || trimmed === clip.label) {
      setIsEditingLabel(false);
      return;
    }
    setIsUpdating(true);
    try {
      await updateBrollClipServerFn({ data: { id: clip.id, label: trimmed } });
      await onRefresh();
      setIsEditingLabel(false);
      toast.success("Updated clip label");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rename clip");
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="flex flex-col justify-between gap-3 border border-border/75 bg-card/55 p-3 backdrop-blur-md">
      <div className="space-y-2.5">
        {/* Preview Media */}
        <div className="relative overflow-hidden border border-border/80 bg-black">
          {isPlaying ? (
            <>
              <video
                src={resolveVaultVideoUrl(clip.storageKey)}
                controls
                autoPlay
                loop
                playsInline
                className="aspect-9/16 max-h-[260px] w-full object-contain"
              />
              <button
                type="button"
                onClick={() => setIsPlaying(false)}
                aria-label="Close video preview"
                title="Close preview"
                className="absolute top-2 right-2 z-20 flex size-8 cursor-pointer items-center justify-center border border-white/25 bg-black/80 text-white hover:bg-black"
              >
                <IconX className="size-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setIsPlaying(true)}
              className="group relative flex aspect-[3/4] w-full cursor-pointer items-center justify-center overflow-hidden bg-black/90"
              title="Click to preview clip"
            >
              {clip.thumbnailUrl ? (
                <img
                  src={clip.thumbnailUrl}
                  alt={clip.label || clip.fileName}
                  className="h-full w-full object-cover opacity-90 transition-transform duration-300 group-hover:scale-105"
                />
              ) : (
                <IconVideo className="size-8 text-muted-foreground" />
              )}
              <span className="absolute inset-0 flex items-center justify-center bg-black/25 transition-colors group-hover:bg-black/40">
                <span className="flex size-10 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white backdrop-blur-sm">
                  <IconPlayerPlay className="size-5" />
                </span>
              </span>
            </button>
          )}

          {/* Bottom-left duration & resolution (clear of top-left selection checkbox) */}
          {!isPlaying ? (
            <div className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1">
              <span className="rounded border border-white/15 bg-black/75 px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold text-white">
                {formatDuration(clip.durationSec)}
              </span>
              {clip.width && clip.height ? (
                <span className="rounded border border-white/15 bg-black/75 px-1.5 py-0.5 font-mono text-[0.62rem] text-white/80">
                  {clip.width}×{clip.height}
                </span>
              ) : null}
            </div>
          ) : null}

          {!isPlaying ? (
            <div className="pointer-events-none absolute top-2 right-2">
              <span
                className={cn(
                  "rounded border px-1.5 py-0.5 text-[0.64rem] font-semibold",
                  (clip.usageCount ?? 0) === 0
                    ? "border-emerald-500/45 bg-emerald-950/85 text-emerald-200"
                    : "border-white/15 bg-black/75 text-white/90",
                )}
              >
                {(clip.usageCount ?? 0) === 0 ? "Fresh" : `Used ${clip.usageCount}×`}
              </span>
            </div>
          ) : null}
        </div>

        {/* Label & Delete Header */}
        <div className="flex items-start justify-between gap-2">
          {isEditingLabel ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <input
                type="text"
                aria-label="Clip name"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveLabel();
                  if (e.key === "Escape") {
                    setLabelDraft(clip.label || clip.fileName);
                    setIsEditingLabel(false);
                  }
                }}
                autoFocus
                className="h-8 min-w-0 flex-1 border border-violet-400 bg-background/90 px-2 text-xs text-foreground focus:outline-none"
              />
              <Button
                size="icon-sm"
                aria-label="Save clip name"
                disabled={isUpdating}
                onClick={() => void saveLabel()}
              >
                <IconCheck className="size-3.5" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Cancel rename"
                onClick={() => {
                  setLabelDraft(clip.label || clip.fileName);
                  setIsEditingLabel(false);
                }}
              >
                <IconX className="size-3.5" />
              </Button>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <p
                className="truncate text-sm font-bold text-foreground"
                title={clip.label || clip.fileName}
              >
                {clip.label || clip.fileName}
              </p>
              <p className="truncate text-xs text-muted-foreground" suppressHydrationWarning>
                {formatBytes(clip.sizeBytes)}
                {clip.lastUsedAt ? ` • Used ${formatRelativeTime(clip.lastUsedAt)}` : " • Unused"}
              </p>
            </div>
          )}

          {!isEditingLabel ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Rename clip"
                title="Rename clip"
                onClick={() => {
                  setLabelDraft(clip.label || clip.fileName);
                  setIsEditingLabel(true);
                }}
              >
                <IconEdit className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Delete vault clip"
                title="Delete from Vault"
                onClick={() => onRequestDelete(clip)}
                className="hover:bg-destructive/15"
              >
                <IconTrash className="size-4 text-destructive" />
              </Button>
            </div>
          ) : null}
        </div>

        {/* Vibe Tag Pills */}
        <div className="flex flex-wrap items-center gap-1">
          {BROLL_VIBE_LIST.map((tag) => {
            const active = tags.includes(tag);
            const isLastActive = active && tags.length <= 1;
            const meta = BROLL_VIBE_META[tag];
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                disabled={isUpdating}
                onClick={() => void toggleTag(tag)}
                title={isLastActive ? "Keep at least 1 vibe tag" : meta.hint}
                className={cn(
                  "min-h-7 cursor-pointer border px-2 py-0.5 text-xs font-medium transition-colors disabled:opacity-50",
                  active
                    ? meta.badgeClass
                    : "border-border/50 bg-background/40 text-muted-foreground/80 hover:border-border hover:text-foreground",
                )}
              >
                {meta.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Footer: Explicit 3-Segment Energy Control */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
        <span className="inline-flex items-center gap-1 text-emerald-300/90">
          <IconShieldCheck className="size-3.5" />
          <span>Protected</span>
        </span>
        <div
          role="group"
          aria-label="Clip energy level"
          className="inline-flex border border-border/65 bg-background/60 p-0.5"
        >
          {(
            [
              { id: "high", label: "High" },
              { id: "medium", label: "Mid" },
              { id: "low", label: "Chill" },
            ] as const
          ).map((lvl) => {
            const active = energy === lvl.id;
            return (
              <button
                key={lvl.id}
                type="button"
                aria-pressed={active}
                disabled={isUpdating}
                onClick={() => void setEnergyLevel(lvl.id)}
                className={cn(
                  "min-h-7 cursor-pointer px-2 text-xs font-semibold transition-colors disabled:opacity-50",
                  active
                    ? BROLL_ENERGY_META[lvl.id].badgeClass
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {lvl.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function BrollVaultTab({
  profile,
  catalog,
  posts,
  rawClips,
  brollClips,
  openSlotsNext14Days,
  connections,
  onRefresh,
  onNavigateTab,
}: BrollVaultTabProps) {
  const controlId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tracksWithAudio = useMemo(
    () => catalog.filter((t) => Boolean(t.masterAudioPath || t.audioPreviewUrl)),
    [catalog],
  );

  // Fill Next 2 Weeks Generator state
  const [slotCountOption, setSlotCountOption] = useState<"auto" | number>("auto");
  const [clipStyle, setClipStyle] = useState<"auto" | "mashup" | "single">("auto");
  const [preset, setPreset] = useState<EditPreset>(profile.defaultEditPreset || "punchy");
  const [genVibeTags, setGenVibeTags] = useState<BrollVibeTag[]>([]);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>([]);
  const [selectedPlatforms, setSelectedPlatforms] = useState<PublishablePlatform[]>(() => {
    const connected = connections.map((c) => c.platform);
    if (connected.length > 0) return connected;
    const fromProfile = (profile.targetPlatforms ?? []).filter((p): p is PublishablePlatform =>
      PUBLISHABLE_PLATFORMS.includes(p as PublishablePlatform),
    );
    return fromProfile.length > 0 ? fromProfile : ["youtube_shorts", "instagram_reels", "tiktok"];
  });
  const [isGenerating, setIsGenerating] = useState(false);
  const [trackSearch, setTrackSearch] = useState("");
  const [showAllTracks, setShowAllTracks] = useState(false);
  const [lastQueuedBanner, setLastQueuedBanner] = useState<string | null>(null);

  // Vault Upload state
  const [uploadTags, setUploadTags] = useState<BrollVibeTag[]>(["rave"]);
  const [uploadEnergy, setUploadEnergy] = useState<BrollEnergyLevel>("high");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState("");
  const [uploadProgressPct, setUploadProgressPct] = useState<number | null>(null);
  const [uploadSubtext, setUploadSubtext] = useState("");
  const [canSkipDeviceOpt, setCanSkipDeviceOpt] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const uploadControllerRef = useRef<UploadController | null>(null);
  const [uploadResults, setUploadResults] = useState<
    Array<{ name: string; ok: boolean; error?: string }>
  >([]);
  const [filterTag, setFilterTag] = useState<BrollVibeTag | "all">("all");
  const [vaultSearch, setVaultSearch] = useState("");
  const [filterEnergy, setFilterEnergy] = useState<BrollEnergyLevel | "all">("all");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [vaultSort, setVaultSort] = useState<"newest" | "least_used" | "longest">("newest");
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [isBulkUpdatingVault, setIsBulkUpdatingVault] = useState(false);
  const [clipToDelete, setClipToDelete] = useState<SocialBrollClipRecord | null>(null);
  const [isDeletingClip, setIsDeletingClip] = useState(false);

  const toggleSelectClip = (clipId: string) => {
    setSelectedClipIds((prev) =>
      prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId],
    );
  };

  const handleBulkTagClips = async (addTag: BrollVibeTag) => {
    if (selectedClipIds.length === 0) return;
    setIsBulkUpdatingVault(true);
    try {
      const res = await bulkUpdateBrollClipsServerFn({
        data: { clipIds: selectedClipIds, addTag },
      });
      await onRefresh();
      toast.success(`Tagged ${res.affectedCount} clip(s) as ${BROLL_VIBE_META[addTag].label}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not bulk update clips");
    } finally {
      setIsBulkUpdatingVault(false);
    }
  };

  const handleBulkDeleteClips = async () => {
    if (selectedClipIds.length === 0) return;
    setIsBulkUpdatingVault(true);
    try {
      const res = await bulkUpdateBrollClipsServerFn({
        data: { clipIds: selectedClipIds, deleteAll: true },
      });
      setSelectedClipIds([]);
      await onRefresh();
      toast.success(`Deleted ${res.affectedCount} vault clip(s)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete selected clips");
    } finally {
      setIsBulkUpdatingVault(false);
    }
  };

  // DAM sub-view + Fill Next 2 Weeks Sheet + Bulk Delete Confirmation
  const [vaultViewTab, setVaultViewTab] = useState<"library" | "evergreen">("library");
  const [fillSheetOpen, setFillSheetOpen] = useState(false);
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);

  // Escape clears multi-selection
  useEffect(() => {
    if (selectedClipIds.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedClipIds([]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedClipIds.length]);

  // Evergreen Recycle state
  const [recycleAgeDays, setRecycleAgeDays] = useState<14 | 30 | 60>(30);
  const [recyclingId, setRecyclingId] = useState<string | null>(null);

  const visibleTracksWithAudio = useMemo(() => {
    const q = trackSearch.trim().toLowerCase();
    const list = q
      ? tracksWithAudio.filter((t) => t.title.toLowerCase().includes(q))
      : tracksWithAudio;
    if (q || showAllTracks) return list;
    return list.slice(0, 10);
  }, [tracksWithAudio, trackSearch, showAllTracks]);

  const effectiveSlotCount =
    slotCountOption === "auto"
      ? Math.max(1, Math.min(8, openSlotsNext14Days.length || 4))
      : slotCountOption;

  const filteredVaultClips = useMemo(() => {
    const q = vaultSearch.trim().toLowerCase();
    const list = brollClips.filter((c) => {
      if (filterTag !== "all" && !(c.tags ?? []).includes(filterTag)) return false;
      if (filterEnergy !== "all" && c.energyLevel !== filterEnergy) return false;
      if (unusedOnly && (c.usageCount ?? 0) > 0) return false;
      if (q) {
        const hay = `${c.label || ""} ${c.fileName || ""} ${(c.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (vaultSort === "least_used") return (a.usageCount ?? 0) - (b.usageCount ?? 0);
      if (vaultSort === "longest") return (b.durationSec ?? 0) - (a.durationSec ?? 0);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [brollClips, filterTag, filterEnergy, unusedOnly, vaultSearch, vaultSort]);

  // Compute Evergreen Recycle candidates dynamically so 14d / 30d / 60d tabs respond instantly
  const recycleItems = useMemo<ClientRecycleItem[]>(() => {
    const nowMs = Date.now();
    const cutoffMs = nowMs - recycleAgeDays * 86_400_000;
    const trackById = new Map(catalog.map((t) => [t.id, t]));
    const rawPostSet = new Set(rawClips.map((c) => c.postId));

    const latestByTrack = new Map<string, number>();
    for (const p of posts) {
      if (!p.catalogItemId) continue;
      const ts = Math.max(
        p.postedAt ? new Date(p.postedAt).getTime() : 0,
        p.scheduledFor ? new Date(p.scheduledFor).getTime() : 0,
        new Date(p.createdAt).getTime(),
      );
      if (ts > (latestByTrack.get(p.catalogItemId) ?? 0)) {
        latestByTrack.set(p.catalogItemId, ts);
      }
    }

    const out: ClientRecycleItem[] = [];
    const seenTracks = new Set<string>();

    const oldPosted = posts
      .filter((p) => {
        if (p.status !== "posted" || !p.catalogItemId) return false;
        const postedMs = p.postedAt ? new Date(p.postedAt).getTime() : new Date(p.updatedAt).getTime();
        if (postedMs > cutoffMs) return false;
        const track = trackById.get(p.catalogItemId);
        if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) return false;
        return (latestByTrack.get(p.catalogItemId) ?? 0) <= cutoffMs;
      })
      .sort((a, b) => {
        const da = a.postedAt ? new Date(a.postedAt).getTime() : 0;
        const db = b.postedAt ? new Date(b.postedAt).getTime() : 0;
        return da - db;
      });

    for (const post of oldPosted) {
      if (!post.catalogItemId || seenTracks.has(post.catalogItemId)) continue;
      const track = trackById.get(post.catalogItemId)!;
      const postedMs = post.postedAt ? new Date(post.postedAt).getTime() : new Date(post.updatedAt).getTime();
      const days = Math.max(1, Math.round((nowMs - postedMs) / 86_400_000));
      const drops = track.audioAnalysis?.drops ?? [];
      const prevStart = post.editRecipe?.masterStartSec;
      const altDrop =
        prevStart !== undefined
          ? (drops.find((d) => Math.abs(d.dropImpactSec - 3.5 - prevStart) >= 8) ?? drops[0])
          : drops[0];

      out.push({
        id: `post-${post.id}`,
        kind: "published_post",
        catalogItemId: track.id,
        trackTitle: track.title,
        bpm: track.bpm ?? Math.round(track.audioAnalysis?.bpm ?? 200),
        artworkUrl: track.artworkUrl ?? null,
        sourcePostId: post.id,
        sourcePostTitle: post.title,
        sourceThumbnailUrl: post.thumbnailUrl ?? null,
        daysSinceLastPost: days,
        hasSurvivingRawClips: rawPostSet.has(post.id) && !post.rawCleanedAt,
        recommendedDropLabel: altDrop?.label || "Alternate Drop",
        reason: `Posted ${days}d ago — fresh cut on ${altDrop?.label || "alternate drop"}`,
      });
      seenTracks.add(track.id);
    }

    for (const track of tracksWithAudio) {
      if (seenTracks.has(track.id)) continue;
      const lastTs = latestByTrack.get(track.id) ?? 0;
      if (lastTs > cutoffMs) continue;
      const days = lastTs > 0 ? Math.max(1, Math.round((nowMs - lastTs) / 86_400_000)) : 999;
      const firstDrop = track.audioAnalysis?.drops?.[0];
      out.push({
        id: `track-${track.id}`,
        kind: "dormant_track",
        catalogItemId: track.id,
        trackTitle: track.title,
        bpm: track.bpm ?? Math.round(track.audioAnalysis?.bpm ?? 200),
        artworkUrl: track.artworkUrl ?? null,
        daysSinceLastPost: days,
        hasSurvivingRawClips: false,
        recommendedDropLabel: firstDrop?.label || "Main Drop",
        reason:
          lastTs === 0
            ? `Never promoted yet — launch with ${firstDrop?.label || "Main Drop"}`
            : `Quiet for ${days}d — revive with ${firstDrop?.label || "Main Drop"}`,
      });
      seenTracks.add(track.id);
    }

    return out;
  }, [catalog, posts, rawClips, recycleAgeDays, tracksWithAudio]);

  const togglePlatform = (p: PublishablePlatform) => {
    setSelectedPlatforms((prev) =>
      prev.includes(p) ? (prev.length > 1 ? prev.filter((x) => x !== p) : prev) : [...prev, p],
    );
  };

  const toggleGenTag = (tag: BrollVibeTag) => {
    setGenVibeTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const toggleUploadTag = (tag: BrollVibeTag) => {
    setUploadTags((prev) =>
      prev.includes(tag) ? (prev.length > 1 ? prev.filter((t) => t !== tag) : prev) : [...prev, tag],
    );
  };

  const toggleTrackSelection = (trackId: string) => {
    setSelectedTrackIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId],
    );
  };

  const handleUploadVaultFiles = async (files: FileList | File[]) => {
    const videoFiles = Array.from(files).filter(
      (f) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(f.name),
    );
    if (videoFiles.length === 0) {
      toast.error("Drop or select .MP4, .MOV, or .WEBM video files.");
      return;
    }

    const abortController = new AbortController();
    uploadAbortRef.current = abortController;
    setIsUploading(true);
    setUploadProgressPct(0);
    setUploadSubtext("");
    setCanSkipDeviceOpt(false);
    setUploadResults([]);
    let uploaded = 0;
    let failed = 0;
    let cancelled = false;
    const perFileResults: Array<{ name: string; ok: boolean; error?: string }> = [];
    let stagedFiles: StagedUploadFile[] = [];

    try {
      if (videoFiles.length > 1) {
        setUploadProgressText(`Preparing ${videoFiles.length} clips for batch upload...`);
        setUploadSubtext("Locking queued files so mobile browsers keep access between clips...");
      }
      stagedFiles = await stageFilesForBatchUpload(videoFiles);

      for (let i = 0; i < stagedFiles.length; i++) {
        if (abortController.signal.aborted) {
          cancelled = true;
          break;
        }
        const staged = stagedFiles[i]!;
        const file = staged.file;
        const prefix =
          stagedFiles.length > 1
            ? `${i + 1}/${stagedFiles.length} ${staged.originalName}`
            : staged.originalName;
        setUploadProgressPct(0);
        setUploadProgressText(`${prefix} — Checking video...`);

        try {
          if (file.size > MAX_VIDEO_INGEST_BYTES) {
            throw new Error(
              `Exceeds ${formatUploadBytes(MAX_VIDEO_INGEST_BYTES)} limit (${formatUploadBytes(file.size)})`,
            );
          }
          await uploadMediaWithOptimization({
            file,
            purpose: "vault",
            vault: {
              tags: uploadTags,
              energyLevel: uploadEnergy,
            },
            signal: abortController.signal,
            onController: (ctrl) => {
              uploadControllerRef.current = ctrl;
            },
            onProgress: (ev) => {
              setUploadProgressPct(ev.stagePct);
              setUploadProgressText(`${prefix} — ${ev.label}`);
              setCanSkipDeviceOpt(ev.canSkipDeviceOptimization);
              if (ev.stage === "optimizing_device") {
                setUploadSubtext("Optimizing video on your device for faster upload...");
              } else if (ev.stage === "optimizing_server") {
                setUploadSubtext("Optimizing on server & generating preview thumbnail...");
              } else if (ev.stage === "uploading" && ev.uploadSizeBytes < ev.originalSizeBytes) {
                setUploadSubtext(
                  `Optimized ${formatUploadBytes(ev.originalSizeBytes)} → ${formatUploadBytes(ev.uploadSizeBytes)} • Uploading in chunks...`,
                );
              } else {
                setUploadSubtext("Probing resolution & generating preview thumbnail...");
              }
            },
          });
          uploaded++;
          perFileResults.push({ name: staged.originalName, ok: true });
        } catch (err) {
          if (isUploadAbortError(err)) {
            cancelled = true;
            break;
          }
          failed++;
          perFileResults.push({
            name: staged.originalName,
            ok: false,
            error: err instanceof Error ? err.message : "Upload failed",
          });
        } finally {
          await staged.cleanup();
        }
        setUploadResults([...perFileResults]);
      }

      if (cancelled) {
        toast.info(
          uploaded > 0
            ? `Upload cancelled (${uploaded} clip${uploaded > 1 ? "s" : ""} already added to Vault).`
            : "Upload cancelled.",
        );
      } else if (uploaded > 0 && failed === 0) {
        toast.success(
          `Added ${uploaded} clip${uploaded > 1 ? "s" : ""} to B-Roll Vault (protected from auto-cleanup).`,
        );
      } else if (uploaded > 0 && failed > 0) {
        toast.warning(`Uploaded ${uploaded} clip(s); ${failed} failed — see details below.`);
      } else {
        toast.error(perFileResults[0]?.error || "Vault upload failed");
      }
    } finally {
      await Promise.all(stagedFiles.map((s) => s.cleanup()));
      uploadAbortRef.current = null;
      uploadControllerRef.current = null;
      if (uploaded > 0) {
        await onRefresh().catch(() => {});
      }
      setIsUploading(false);
      setUploadProgressText("");
      setUploadProgressPct(null);
      setUploadSubtext("");
      setCanSkipDeviceOpt(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleGenerateFillBatch = async () => {
    if (brollClips.length === 0) {
      toast.error("Upload at least 1 B-Roll clip to your Vault first.");
      return;
    }
    if (tracksWithAudio.length === 0) {
      toast.error("Add or sync at least 1 track with master audio first.", {
        action: {
          label: "Open Track Catalog",
          onClick: () => onNavigateTab("releases", "tracks"),
        },
      });
      return;
    }

    setIsGenerating(true);
    try {
      const res = await generateVaultFillBatchServerFn({
        data: {
          slotCount: effectiveSlotCount,
          horizonDays: 14,
          ...(selectedTrackIds.length > 0 ? { trackIds: selectedTrackIds } : {}),
          ...(genVibeTags.length > 0 ? { vibeTags: genVibeTags } : {}),
          clipStyle,
          preset,
          platforms: selectedPlatforms,
        },
      });
      await onRefresh();
      const msg = `Queued ${res.createdCount} Vault draft${res.createdCount > 1 ? "s" : ""} into Review Inbox.`;
      setLastQueuedBanner(msg);
      toast.success(msg, {
        action: {
          label: "Open Review Inbox →",
          onClick: () => onNavigateTab("create"),
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate Vault batch");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRecycleItem = async (item: ClientRecycleItem, useOriginalClips: boolean) => {
    if (!useOriginalClips && brollClips.length === 0) {
      toast.error("Upload at least 1 B-Roll clip to your Vault to recycle this track.");
      return;
    }
    setRecyclingId(item.id);
    try {
      const res = await recycleEvergreenPostServerFn({
        data: {
          catalogItemId: item.catalogItemId,
          sourcePostId: item.sourcePostId,
          preset,
          platforms: selectedPlatforms,
          useOriginalClips,
        },
      });
      await onRefresh();
      const msg = `Queued fresh "${item.trackTitle}" (${res.dropLabel}) cut into Review Inbox.`;
      setLastQueuedBanner(msg);
      toast.success(msg, {
        action: {
          label: "Open Review Inbox →",
          onClick: () => onNavigateTab("create"),
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not recycle track");
    } finally {
      setRecyclingId(null);
    }
  };

  const confirmDeleteClip = async () => {
    if (!clipToDelete) return;
    setIsDeletingClip(true);
    try {
      await deleteBrollClipServerFn({ data: { id: clipToDelete.id } });
      await onRefresh();
      setClipToDelete(null);
      toast.success("Removed clip from B-Roll Vault");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete clip");
    } finally {
      setIsDeletingClip(false);
    }
  };

  const canGenerate = brollClips.length > 0 && tracksWithAudio.length > 0;
  return (
    <div className="flex flex-col gap-6">
      {/* In-Place Generation Confirmation Banner (no forced tab redirect) */}
      {lastQueuedBanner ? (
        <div
          role="status"
          className="order-first flex flex-wrap items-center justify-between gap-2 border border-emerald-500/45 bg-emerald-500/12 px-4 py-3 text-xs text-emerald-100"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <IconCheck className="size-4 shrink-0 text-emerald-300" />
            <span>{lastQueuedBanner}</span>
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => onNavigateTab("create")}>
              <span>Open Review Inbox</span>
              <IconArrowRight className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Dismiss notification"
              onClick={() => setLastQueuedBanner(null)}
            >
              <IconX className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* ====================================================================
          TOP DAM BAR: LIBRARY / EVERGREEN TABS + FILL NEXT 2 WEEKS SHEET CTA
          ==================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-card/75 px-4 py-3">
        <div className="inline-flex rounded-lg border border-border/75 bg-background/70 p-0.5">
          <button
            type="button"
            onClick={() => setVaultViewTab("library")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              vaultViewTab === "library"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <IconFolder className="size-3.5" />
            <span>Footage Library ({brollClips.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setVaultViewTab("evergreen")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              vaultViewTab === "evergreen"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <IconRecycle className="size-3.5" />
            <span>Evergreen Recycle ({recycleItems.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setVaultViewTab("library");
              fileInputRef.current?.click();
            }}
          >
            <IconUpload className="size-3.5" />
            <span>Upload Clips</span>
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setFillSheetOpen(true)}
            className="shadow-md shadow-primary/20"
          >
            <IconSparkles className="size-3.5" />
            <span>
              Fill Next 2 Weeks
              {openSlotsNext14Days.length > 0 ? ` (${openSlotsNext14Days.length})` : ""}
            </span>
          </Button>
        </div>
      </div>

      {/* ====================================================================
          1. ON-DEMAND "FILL NEXT 2 WEEKS" BATCH GENERATOR SHEET
          ==================================================================== */}
      <Sheet open={fillSheetOpen} onOpenChange={setFillSheetOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-y-auto border-border/80 bg-popover p-0 sm:max-w-2xl"
        >
          <SheetHeader className="border-b border-border/70 px-5 py-4">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold">
              <IconSparkles className="size-4.5 text-violet-300" />
              <span>Fill Next 2 Weeks from B-Roll Vault</span>
            </SheetTitle>
            <SheetDescription className="text-xs">
              Pairs unused drops &amp; kick switches from your catalog with non-repeating Vault clips,
              swaps clean master audio, renders Beat FX, and drops drafts into Review Inbox.
            </SheetDescription>
          </SheetHeader>
          <section className="space-y-4 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge className="border-primary/45 bg-primary/20 text-[0.68rem] text-violet-200">
              <IconCalendarClock className="mr-1 size-3" />
              {openSlotsNext14Days.length} Open Slot{openSlotsNext14Days.length === 1 ? "" : "s"} (Next 14d)
            </Badge>
            <Badge variant="outline" className="text-[0.68rem]">
              <IconFolder className="mr-1 size-3 text-violet-300" />
              {brollClips.length} Vault Clip{brollClips.length === 1 ? "" : "s"}
            </Badge>
            <Badge variant="outline" className="text-[0.68rem]">
              <IconDisc className="mr-1 size-3 text-violet-300" />
              {tracksWithAudio.length} Track{tracksWithAudio.length === 1 ? "" : "s"} Ready
            </Badge>
          </div>

          <Button
            type="button"
            size="sm"
            disabled={!canGenerate || isGenerating}
            onClick={() => void handleGenerateFillBatch()}
            className="shrink-0 shadow-lg shadow-primary/20"
          >
            {isGenerating ? (
              <IconLoader2 className="size-4 animate-spin" />
            ) : (
              <IconSparkles className="size-4" />
            )}
            <span>
              {isGenerating
                ? "Queuing Batch..."
                : `Generate ${effectiveSlotCount} Draft${effectiveSlotCount > 1 ? "s" : ""}`}
            </span>
          </Button>
        </div>

        {/* Inline Warnings if Prerequisites Missing */}
        {!canGenerate ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
            <div className="flex items-center gap-2">
              <IconAlertTriangle className="size-4 shrink-0 text-amber-300" />
              <span>
                {brollClips.length === 0
                  ? "Drop at least 1 reusable video clip into your Vault below to enable batch generation."
                  : "Upload or sync at least 1 track with master audio in Settings first."}
              </span>
            </div>
            {tracksWithAudio.length === 0 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onNavigateTab("releases", "tracks")}
              >
                Manage Tracks
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* Controls Grid */}
        <div className="grid gap-3 border-t border-border/50 pt-4 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
          {/* Slot Count */}
          <div className="space-y-1.5">
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Slots to Fill
            </span>
            <div
              role="group"
              aria-label="Slots to fill"
              className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5"
            >
              {(["auto", 2, 4, 6, 8] as const).map((cnt) => (
                <button
                  key={String(cnt)}
                  type="button"
                  aria-pressed={slotCountOption === cnt}
                  onClick={() => setSlotCountOption(cnt)}
                  className={cn(
                    "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
                    slotCountOption === cnt
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {cnt === "auto"
                    ? `Auto (${Math.max(1, Math.min(8, openSlotsNext14Days.length || 4))})`
                    : cnt}
                </button>
              ))}
            </div>
          </div>

          {/* Clip Pairing Style */}
          <div className="space-y-1.5">
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Cut Style
            </span>
            <div
              role="group"
              aria-label="Cut style"
              className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5"
            >
              {(
                [
                  { id: "auto", label: "Smart Mix" },
                  { id: "mashup", label: "Beat-Cut" },
                  { id: "single", label: "Single Clip" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={clipStyle === opt.id}
                  onClick={() => setClipStyle(opt.id)}
                  className={cn(
                    "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
                    clipStyle === opt.id
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Beat FX Preset */}
          <div className="space-y-1.5">
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Beat FX
            </span>
            <div
              role="group"
              aria-label="Beat FX preset"
              className="inline-flex h-9 items-center border border-border/80 bg-background/80 p-0.5"
            >
              {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={preset === p}
                  onClick={() => setPreset(p)}
                  className={cn(
                    "h-full cursor-pointer px-2.5 text-xs font-semibold transition-colors",
                    preset === p
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {PRESET_LABELS[p]}
                </button>
              ))}
            </div>
          </div>

          {/* Target Channels */}
          <div className="space-y-1.5">
            <span className="block text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Channels
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {PUBLISHABLE_PLATFORMS.map((p) => {
                const meta = PLATFORM_META[p];
                const active = selectedPlatforms.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePlatform(p)}
                    className={cn(
                      "inline-flex h-9 cursor-pointer items-center gap-1.5 border px-2.5 text-xs font-semibold transition-colors",
                      active
                        ? meta.badgeClass
                        : "border-border/75 bg-background/60 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {active ? <IconCheck className="size-3" /> : null}
                    <meta.Icon className="size-3.5" />
                    <span>{meta.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Optional Vibe & Track Scope Row */}
        <div className="grid gap-3 border-t border-border/45 pt-3 text-xs lg:grid-cols-2">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1 text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
              <IconTag className="size-3" />
              <span>
                Vibe Filter {genVibeTags.length === 0 ? "(All Vault Clips)" : `(${genVibeTags.length} selected)`}
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {BROLL_VIBE_LIST.map((tag) => {
                const active = genVibeTags.includes(tag);
                const meta = BROLL_VIBE_META[tag];
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleGenTag(tag)}
                    className={cn(
                      "cursor-pointer border px-2 py-1 text-[0.7rem] font-medium transition-colors",
                      active
                        ? meta.badgeClass
                        : "border-border/65 bg-background/50 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {meta.label}
                  </button>
                );
              })}
              {genVibeTags.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setGenVibeTags([])}
                  className="cursor-pointer px-1.5 py-1 text-[0.7rem] text-muted-foreground hover:text-foreground"
                >
                  Reset
                </button>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                <IconDisc className="size-3" />
                <span>
                  Tracks{" "}
                  {selectedTrackIds.length === 0
                    ? `(Rotating All ${tracksWithAudio.length})`
                    : `(${selectedTrackIds.length} selected)`}
                </span>
              </span>
              {tracksWithAudio.length > 8 ? (
                <input
                  type="search"
                  aria-label="Filter catalog tracks"
                  value={trackSearch}
                  onChange={(e) => setTrackSearch(e.target.value)}
                  placeholder="Filter tracks..."
                  className="h-7 w-40 border border-border/75 bg-background/80 px-2 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleTracksWithAudio.map((t) => {
                const active = selectedTrackIds.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTrackSelection(t.id)}
                    className={cn(
                      "min-h-7 cursor-pointer border px-2 py-0.5 text-xs font-medium transition-colors",
                      active
                        ? "border-violet-400/60 bg-primary/25 text-foreground"
                        : "border-border/65 bg-background/50 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t.title}
                  </button>
                );
              })}
              {!trackSearch.trim() && tracksWithAudio.length > 10 ? (
                <button
                  type="button"
                  onClick={() => setShowAllTracks((v) => !v)}
                  className="cursor-pointer px-2 py-0.5 text-xs font-medium text-violet-300 hover:underline"
                >
                  {showAllTracks ? "Show fewer" : `Show all ${tracksWithAudio.length} tracks`}
                </button>
              ) : null}
              {selectedTrackIds.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setSelectedTrackIds([])}
                  className="cursor-pointer px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  Clear
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {openSlotsNext14Days.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border/45 pt-2.5 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground/85">Next open slots:</span>
            {openSlotsNext14Days.slice(0, effectiveSlotCount).map((iso) => (
              <span
                key={iso}
                className="border border-border/60 bg-background/60 px-2 py-0.5 font-mono text-xs"
              >
                {formatStudioDateTime(iso, profile.timezone)}
              </span>
            ))}
          </div>
        ) : (
          <div className="border-t border-border/45 pt-2.5 text-xs text-amber-200">
            Next 14 days are fully scheduled — new drafts will queue into the next open slots after
            Day 14.
          </div>
        )}
          </section>
        </SheetContent>
      </Sheet>

      {/* ====================================================================
          2. TAGGED GLOBAL B-ROLL VAULT LIBRARY
          ==================================================================== */}
      {vaultViewTab === "library" ? (
      <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-foreground">
              B-Roll Footage Vault ({brollClips.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Upload studio, rave, night, crowd, or performance takes once — protected forever from
              raw-clip retention cleanup.
            </p>
          </div>
          <Badge className="border-emerald-500/40 bg-emerald-500/12 text-[0.68rem] text-emerald-300">
            <IconShieldCheck className="mr-1 size-3.5" />
            Auto-Cleanup Exempt
          </Badge>
        </div>

        {/* Upload Dropzone + Default Tags */}
        <div className="space-y-2.5 border border-border/70 bg-background/55 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                Tag uploads as:
              </span>
              {BROLL_VIBE_LIST.map((tag) => {
                const active = uploadTags.includes(tag);
                const meta = BROLL_VIBE_META[tag];
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleUploadTag(tag)}
                    className={cn(
                      "min-h-7 cursor-pointer border px-2 py-0.5 text-xs font-medium transition-colors",
                      active
                        ? meta.badgeClass
                        : "border-border/60 bg-background/60 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center gap-1">
              <span className="text-[0.68rem] font-semibold uppercase tracking-wider text-muted-foreground">
                Energy:
              </span>
              {(["high", "medium", "low"] as BrollEnergyLevel[]).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  aria-pressed={uploadEnergy === lvl}
                  onClick={() => setUploadEnergy(lvl)}
                  className={cn(
                    "min-h-7 cursor-pointer border px-2 py-0.5 text-xs font-semibold transition-colors",
                    uploadEnergy === lvl
                      ? BROLL_ENERGY_META[lvl].badgeClass
                      : "border-border/60 bg-background/60 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {BROLL_ENERGY_META[lvl].label}
                </button>
              ))}
            </div>
          </div>

          <input
            id={`${controlId}-vault-upload`}
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/mp4,video/quicktime,video/webm,video/*"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void handleUploadVaultFiles(e.target.files);
            }}
          />
          <div
            role="button"
            tabIndex={0}
            aria-label="Upload B-Roll video files"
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
                void handleUploadVaultFiles(e.dataTransfer.files);
              }
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 border border-dashed px-4 py-6 text-center transition-all",
              isDragging
                ? "border-violet-400 bg-primary/18"
                : "border-border/80 bg-card/35 hover:border-violet-400/65 hover:bg-card/55",
              isUploading && "cursor-wait opacity-90",
            )}
          >
            {isUploading ? (
              <>
                <IconLoader2 className="size-7 animate-spin text-violet-300" />
                <p className="text-sm font-bold text-foreground">{uploadProgressText}</p>
                {uploadProgressPct !== null ? (
                  <div className="h-1.5 w-full max-w-xs overflow-hidden bg-muted">
                    <div
                      className="h-full bg-primary transition-all duration-150"
                      style={{ width: `${Math.max(4, uploadProgressPct)}%` }}
                    />
                  </div>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {uploadSubtext || "Probing resolution & generating preview thumbnail..."}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {canSkipDeviceOpt ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={(e) => {
                        e.stopPropagation();
                        uploadControllerRef.current?.skipDeviceOptimization();
                      }}
                    >
                      Skip &amp; upload raw
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={(e) => {
                      e.stopPropagation();
                      uploadControllerRef.current?.cancel();
                      uploadAbortRef.current?.abort();
                    }}
                  >
                    Cancel Upload
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex size-10 items-center justify-center border border-violet-400/35 bg-primary/18 text-violet-200">
                  <IconUpload className="size-5" />
                </div>
                <p className="text-sm font-semibold text-foreground">
                  Drop reusable B-Roll clip(s) here or click to browse
                </p>
                <p className="text-xs text-muted-foreground">
                  MP4 / MOV / WebM up to {MAX_VIDEO_DURATION_SEC / 60} min (auto-optimized) • Tip: you can also click &ldquo;Save to Vault&rdquo; on any
                  raw take in Create &amp; Review
                </p>
              </>
            )}
          </div>

          {uploadResults.length > 0 ? (
            <div className="space-y-1 border border-border/65 bg-card/50 p-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">Upload Results</span>
                <button
                  type="button"
                  onClick={() => setUploadResults([])}
                  className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                >
                  Dismiss
                </button>
              </div>
              {uploadResults.map((r, idx) => (
                <div key={`${r.name}-${idx}`} className="flex items-center justify-between gap-2">
                  <span className="truncate text-foreground/90">{r.name}</span>
                  <span className={r.ok ? "text-emerald-300" : "text-rose-300"}>
                    {r.ok ? "Uploaded" : r.error || "Failed"}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {/* DAM Search, Multi-Facet Filters & Bulk Actions */}
        {brollClips.length > 0 ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="search"
                aria-label="Search B-Roll Vault"
                value={vaultSearch}
                onChange={(e) => setVaultSearch(e.target.value)}
                placeholder="Search clip label, filename, or tag..."
                className="h-9 min-w-48 flex-1"
              />
              <StudioSelect
                aria-label="Filter by energy level"
                value={filterEnergy}
                onChange={(e) => setFilterEnergy(e.target.value as BrollEnergyLevel | "all")}
                wrapperClassName="w-36"
              >
                <option value="all">All Energy</option>
                <option value="high">High Energy</option>
                <option value="medium">Medium Energy</option>
                <option value="low">Low Energy</option>
              </StudioSelect>
              <StudioSelect
                aria-label="Sort vault clips"
                value={vaultSort}
                onChange={(e) =>
                  setVaultSort(e.target.value as "newest" | "least_used" | "longest")
                }
                wrapperClassName="w-40"
              >
                <option value="newest">Newest First</option>
                <option value="least_used">Least Used First</option>
                <option value="longest">Longest Clips First</option>
              </StudioSelect>
              <button
                type="button"
                aria-pressed={unusedOnly}
                onClick={() => setUnusedOnly((v) => !v)}
                className={cn(
                  "h-9 cursor-pointer rounded-md border px-3 text-xs font-medium transition-colors",
                  unusedOnly
                    ? "border-primary/60 bg-primary/18 text-foreground"
                    : "border-border/75 bg-background/70 text-muted-foreground hover:text-foreground",
                )}
              >
                Unused Only
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedClipIds((prev) =>
                    prev.length === filteredVaultClips.length
                      ? []
                      : filteredVaultClips.map((c) => c.id),
                  )
                }
                className="h-9 cursor-pointer rounded-md border border-border/75 bg-background/70 px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {selectedClipIds.length > 0 && selectedClipIds.length === filteredVaultClips.length
                  ? "Deselect All"
                  : "Select Visible"}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterTag("all")}
                className={cn(
                  "cursor-pointer border px-2.5 py-1 text-xs font-semibold transition-colors",
                  filterTag === "all"
                    ? "border-violet-400 bg-primary/20 text-foreground"
                    : "border-border/60 bg-background/50 text-muted-foreground hover:text-foreground",
                )}
              >
                All ({brollClips.length})
              </button>
              {BROLL_VIBE_LIST.map((tag) => {
                const count = brollClips.filter((c) => (c.tags ?? []).includes(tag)).length;
                if (count === 0 && filterTag !== tag) return null;
                const meta = BROLL_VIBE_META[tag];
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setFilterTag(tag)}
                    className={cn(
                      "cursor-pointer border px-2.5 py-1 text-xs font-semibold transition-colors",
                      filterTag === tag
                        ? meta.badgeClass
                        : "border-border/60 bg-background/50 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {meta.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Vault Grid */}
        {filteredVaultClips.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border/70 bg-background/35 px-4 py-10 text-center">
            <IconVideo className="size-6 text-muted-foreground" />
            <p className="text-sm font-semibold text-foreground">
              {brollClips.length === 0
                ? "Your B-Roll Vault is empty"
                : "No clips match the current filters"}
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              {brollClips.length === 0
                ? "Upload 3–5 studio, live, or dark-aesthetic clips once and you can fill 2 weeks of posts in a single click."
                : "Try resetting your search or vibe filters to view all vault footage."}
            </p>
            {brollClips.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  setVaultSearch("");
                  setFilterTag("all");
                  setFilterEnergy("all");
                  setUnusedOnly(false);
                }}
              >
                Clear Filters
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredVaultClips.map((clip) => {
              const isSelected = selectedClipIds.includes(clip.id);
              return (
                <div
                  key={clip.id}
                  className={cn(
                    "relative overflow-hidden rounded-xl transition-all",
                    isSelected && "ring-2 ring-primary",
                  )}
                >
                  <label className="absolute top-2 left-2 z-20 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-white/15 bg-black/75 px-2 py-1 text-[0.6875rem] font-medium text-white backdrop-blur-md">
                    <Checkbox
                      checked={isSelected}
                      onCheckedChange={() => toggleSelectClip(clip.id)}
                      aria-label={`Select ${clip.label || clip.fileName}`}
                    />
                    <span>Select</span>
                  </label>
                  <VaultClipCard
                    clip={clip}
                    onRefresh={onRefresh}
                    onRequestDelete={(c) => setClipToDelete(c)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </section>
      ) : null}

      {/* ====================================================================
          3. EVERGREEN REPOST / RECYCLE ENGINE
          ==================================================================== */}
      {vaultViewTab === "evergreen" ? (
      <section className="space-y-4 rounded-xl border border-border/80 bg-card/75 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-foreground">
              <IconRecycle className="size-4.5 text-violet-300" />
              <span>Evergreen Recycle &amp; Back-Catalog ({recycleItems.length})</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Resurface older posts &amp; quiet tracks with an alternate drop, fresh B-roll cut, and a
              brand-new AI hook.
            </p>
          </div>

          <div
            role="group"
            aria-label="Recycle age threshold"
            className="inline-flex h-8 items-center border border-border/80 bg-background/80 p-0.5 text-xs"
          >
            {([14, 30, 60] as const).map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={recycleAgeDays === days}
                onClick={() => setRecycleAgeDays(days)}
                className={cn(
                  "h-full cursor-pointer px-2.5 font-semibold transition-colors",
                  recycleAgeDays === days
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {days}d+
              </button>
            ))}
          </div>
        </div>

        {/* Inline Beat FX & Target Channels Summary synced with Generator Settings */}
        <div className="flex flex-wrap items-center justify-between gap-2 border border-border/60 bg-background/60 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-muted-foreground">Recycle settings:</span>
            <div className="inline-flex border border-border/70 bg-background/70 p-0.5">
              {(["subtle", "punchy", "hard"] as EditPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={preset === p}
                  onClick={() => setPreset(p)}
                  className={cn(
                    "cursor-pointer px-2 py-0.5 text-xs font-semibold transition-colors",
                    preset === p
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {PRESET_LABELS[p]}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {PUBLISHABLE_PLATFORMS.map((p) => {
              const meta = PLATFORM_META[p];
              const active = selectedPlatforms.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={active}
                  onClick={() => togglePlatform(p)}
                  className={cn(
                    "inline-flex min-h-7 cursor-pointer items-center gap-1 border px-2 text-xs font-medium transition-colors",
                    active
                      ? meta.badgeClass
                      : "border-border/60 bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <meta.Icon className="size-3" />
                  <span>{meta.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {recycleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 border border-dashed border-border/70 bg-background/35 px-4 py-8 text-center">
            <IconHistory className="size-6 text-muted-foreground" />
            {tracksWithAudio.length === 0 ? (
              <>
                <p className="text-sm font-semibold text-foreground">
                  No tracks with master audio yet
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                  Sync your catalog or upload a master WAV/MP3 so Evergreen Recycle can resurface
                  tracks automatically.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onNavigateTab("releases", "tracks")}
                >
                  Sync / Add Track
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-foreground">
                  All catalog tracks have been active within the last {recycleAgeDays} days
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                  Lower the age window above or check back once older releases cool down.
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border/60 border border-border/75 bg-background/75">
            {recycleItems.map((item) => {
              const isBusy = recyclingId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 transition-colors hover:bg-card/45"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {item.sourceThumbnailUrl || item.artworkUrl ? (
                      <img
                        src={resolvePublicAssetUrl(item.sourceThumbnailUrl || item.artworkUrl || "")}
                        alt={item.trackTitle}
                        className="size-12 shrink-0 border border-border/80 bg-black object-cover"
                      />
                    ) : (
                      <div className="flex size-12 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/15 text-violet-200">
                        <IconDisc className="size-5" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-bold text-foreground">
                          {item.trackTitle}
                        </span>
                        <Badge variant="outline" className="text-[0.64rem]">
                          {item.bpm} BPM
                        </Badge>
                        <Badge className="border-violet-400/40 bg-primary/18 text-[0.64rem] text-violet-200">
                          <IconBolt className="mr-0.5 size-3" />
                          {item.recommendedDropLabel}
                        </Badge>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">{item.reason}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {item.hasSurvivingRawClips ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleRecycleItem(item, true)}
                        title="Re-cut the original phone take onto a different drop with fresh AI copy"
                      >
                        {isBusy ? (
                          <IconLoader2 className="size-3.5 animate-spin" />
                        ) : (
                          <IconWand className="size-3.5 text-violet-300" />
                        )}
                        <span>Re-Cut Original</span>
                      </Button>
                    ) : null}

                    <Button
                      size="xs"
                      disabled={isBusy || brollClips.length === 0}
                      onClick={() => void handleRecycleItem(item, false)}
                      title={
                        brollClips.length === 0
                          ? "Upload at least 1 B-Roll clip above first"
                          : "Pair with fresh B-Roll Vault footage and generate new AI copy"
                      }
                    >
                      {isBusy ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconRecycle className="size-3.5" />
                      )}
                      <span>Re-Cut &amp; Re-Hook</span>
                      <IconArrowRight className="size-3" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      ) : null}

      {/* Sticky Floating Bottom Bulk Action Bar (Esc to clear, Confirmed Delete) */}
      {selectedClipIds.length > 0 ? (
        <div
          role="region"
          aria-label="Bulk vault actions"
          className="fixed bottom-20 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-primary/50 bg-popover/95 px-4 py-2.5 text-xs shadow-2xl shadow-black/60 backdrop-blur-xl lg:bottom-6"
        >
          <span className="font-mono font-semibold text-foreground">
            {selectedClipIds.length} selected
          </span>
          <span className="h-4 w-px bg-border/80" />
          <div className="flex flex-wrap items-center gap-1">
            {BROLL_VIBE_LIST.map((tag) => (
              <Button
                key={tag}
                size="xs"
                variant="outline"
                disabled={isBulkUpdatingVault}
                onClick={() => void handleBulkTagClips(tag)}
              >
                + {BROLL_VIBE_META[tag].label}
              </Button>
            ))}
          </div>
          <span className="h-4 w-px bg-border/80" />
          <Button
            size="xs"
            variant="destructive"
            disabled={isBulkUpdatingVault}
            onClick={() => setConfirmBulkDeleteOpen(true)}
          >
            <IconTrash className="size-3.5" />
            <span>Delete</span>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setSelectedClipIds([])}
            title="Clear selection (Esc)"
          >
            <IconX className="size-3.5" />
            <span>Clear</span>
          </Button>
        </div>
      ) : null}

      <ConfirmActionDialog
        open={confirmBulkDeleteOpen}
        onOpenChange={setConfirmBulkDeleteOpen}
        title={`Delete ${selectedClipIds.length} selected clip${selectedClipIds.length === 1 ? "" : "s"}?`}
        description="Selected clips will be permanently removed from your B-Roll Vault. Previously rendered posts will not be affected."
        confirmLabel={`Delete ${selectedClipIds.length} Clip${selectedClipIds.length === 1 ? "" : "s"}`}
        variant="destructive"
        isPending={isBulkUpdatingVault}
        onConfirm={async () => {
          setConfirmBulkDeleteOpen(false);
          await handleBulkDeleteClips();
        }}
      />

      <ConfirmActionDialog
        open={Boolean(clipToDelete)}
        onOpenChange={(open) => {
          if (!open) setClipToDelete(null);
        }}
        title="Delete clip from B-Roll Vault?"
        description={`"${clipToDelete?.label || clipToDelete?.fileName || "This clip"}" will be removed from your reusable Vault. Previously rendered posts will not be affected.`}
        confirmLabel="Remove Clip"
        variant="destructive"
        isPending={isDeletingClip}
        onConfirm={confirmDeleteClip}
      />
    </div>
  );
}
