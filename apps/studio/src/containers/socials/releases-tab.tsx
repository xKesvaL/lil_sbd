import {
  IconAlertTriangle,
  IconBrandApple,
  IconBrandInstagram,
  IconBrandSoundcloud,
  IconBrandSpotify,
  IconBrandYoutube,
  IconCalendarEvent,
  IconCamera,
  IconCheck,
  IconClock,
  IconCopy,
  IconDisc,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconEye,
  IconLink,
  IconLoader2,
  IconNote,
  IconPhotoSpark,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSearch,
  IconSend,
  IconTrash,
  IconUsers,
  IconWand,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@lilsbd/ui/components/badge";
import { Button } from "@lilsbd/ui/components/button";
import { Progress } from "@lilsbd/ui/components/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@lilsbd/ui/components/dialog";
import { resolvePublicAssetUrl } from "@lilsbd/catalog/urls";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobRecord,
  CampaignType,
  GeneratedStoryAsset,
  ReleaseCampaignRecord,
  SocialBrollClipRecord,
  SocialPostRecord,
  VisualizerTemplate,
} from "@lilsbd/db/schema";
import { cn } from "@lilsbd/ui/lib/utils";
import { uploadMediaWithOptimization } from "#/lib/chunked-uploader";
import { captureStudioError, trackStudioEvent } from "#/lib/posthog";
import {
  autoFillCampaignPostsServerFn,
  createAutoEditPostServerFn,
  deleteCampaignServerFn,
  generatePromoStoryCardServerFn,
  generateReleaseCampaignServerFn,
  publishPromoStoryToInstagramServerFn,
  syncLilSbdCatalogServerFn,
  toggleCampaignChecklistItemServerFn,
  updateCampaignDetailsServerFn,
  updateCampaignStatusServerFn,
} from "#/server/socials";
import { type BatchRolloutItem, InAppCameraStudio } from "./in-app-camera-studio";
import { PromoKitManager } from "./promo-kit-manager";
import type { PromoKitWithStats } from "#/server/promo-kits.server";
import {
  formatStudioDateShort,
  formatStudioInputDateTime,
  formatStudioMonthDay,
  getStudioDateKey,
  getStudioTimeZone,
  parseStudioDateTimeLocalToIso,
  type ReleasesSection,
  type SafeSocialConnection,
  type SettingsSection,
} from "./social-constants";
import { ConfirmActionDialog, StudioSelect, StudioStamp, useRegisterStudioDirty } from "./studio-ui";
import {
  isTrackFreeBootleg,
  TrackCatalogSection,
  UnifiedTrackEditorModal,
} from "./track-catalog-section";

interface ReleasesTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  campaigns: ReleaseCampaignRecord[];
  posts: SocialPostRecord[];
  brollClips?: SocialBrollClipRecord[];
  promoKits?: PromoKitWithStats[];
  connections: SafeSocialConnection[];
  recentJobs?: BackgroundJobRecord[];
  activeSection?: ReleasesSection;
  onChangeSection?: (section: ReleasesSection) => void;
  onNavigateTab?: (
    tab: "create" | "queue" | "vault" | "releases" | "settings",
    section?: SettingsSection | ReleasesSection,
  ) => void;
  onRefresh: () => Promise<void>;
}

type PromoStoryTheme = "dark_purple" | "minimal_dark" | "raw_violet";
type SmartLinkFilter = "all" | "upcoming" | "free_bootleg" | "needs_links";

const CUSTOM_BADGE_VALUE = "__custom__";

const BADGE_PRESETS = [
  { value: "", label: "Auto (from Release Date)" },
  { value: "OUT NOW", label: "OUT NOW" },
  { value: "3 DAYS", label: "3 DAYS" },
  { value: "TOMORROW", label: "TOMORROW" },
  { value: "FREE DL", label: "FREE DL" },
  { value: "NEW ID", label: "NEW ID" },
  { value: CUSTOM_BADGE_VALUE, label: "Custom badge..." },
];

const STORY_THEMES: Array<{
  value: PromoStoryTheme;
  label: string;
  swatchClass: string;
  canvasClass: string;
}> = [
  {
    value: "dark_purple",
    label: "Dark Purple (Signature)",
    swatchClass: "from-violet-600 via-purple-900 to-black",
    canvasClass: "bg-gradient-to-b from-[#2b124d] via-[#130a22] to-[#08060e]",
  },
  {
    value: "minimal_dark",
    label: "Minimal Obsidian",
    swatchClass: "from-zinc-700 via-zinc-900 to-black",
    canvasClass: "bg-gradient-to-b from-zinc-900 via-neutral-950 to-black",
  },
  {
    value: "raw_violet",
    label: "Raw Violet Contrast",
    swatchClass: "from-fuchsia-500 via-violet-700 to-indigo-950",
    canvasClass: "bg-gradient-to-br from-fuchsia-950 via-[#240d44] to-[#0a0614]",
  },
];

const ROLLOUT_MILESTONES = [
  { key: "teaser", label: "Teaser", offsetLabel: "T-10d", dayOffset: -10 },
  { key: "countdown", label: "Countdown", offsetLabel: "T-3d", dayOffset: -3 },
  { key: "release", label: "Release Day", offsetLabel: "T-0", dayOffset: 0 },
  { key: "post", label: "Post-Release", offsetLabel: "T+7d", dayOffset: 7 },
] as const;

const ROLLOUT_TYPES: Array<{ value: CampaignType; label: string; desc: string }> = [
  {
    value: "single_release",
    label: "Single Release Rollout (7 posts)",
    desc: "T-10 Teaser → T-3/T-1 Countdown → T-0 Out Now → Post-Release Cuts",
  },
  {
    value: "ep_rollout",
    label: "EP / Multi-Track Rollout (6 posts)",
    desc: "T-10 Lead Teaser → Contrast Cut → Countdown → Launch → Follow-ups",
  },
  {
    value: "free_bootleg_drop",
    label: "Free Bootleg / DJ Tool Drop (4 posts)",
    desc: "T-4 ID Teaser → Tomorrow → Free Download Live (/download) → 2nd Drop",
  },
];

function toDateInputValue(dateLike: Date | string, timeZone?: string | null): string {
  const key = getStudioDateKey(dateLike, timeZone);
  if (key) return key;
  return new Date().toISOString().slice(0, 10);
}

function getBaseSiteOrigin(defaultBioLink?: string): string {
  const raw = (defaultBioLink || "https://lilsbd.com").trim();
  try {
    const u = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "https://lilsbd.com";
  }
}

function computeClientPhaseBadge(
  releaseDate: Date | string,
  isFree: boolean,
  timeZone?: string | null,
): {
  label: string;
  toneClass: string;
  diffDays: number;
} {
  const relKey = getStudioDateKey(releaseDate, timeZone);
  const nowKey = getStudioDateKey(new Date(), timeZone);
  const [ry = 2026, rm = 1, rd = 1] = relKey.split("-").map(Number);
  const [ny = 2026, nm = 1, nd = 1] = nowKey.split("-").map(Number);
  const relDay = Date.UTC(ry, rm - 1, rd);
  const nowDay = Date.UTC(ny, nm - 1, nd);
  const diffDays = Math.round((relDay - nowDay) / 86_400_000);

  if (diffDays >= 4) {
    return {
      label: `Teaser • T-${diffDays}d`,
      toneClass: "border-violet-400/45 bg-primary/15 text-violet-200",
      diffDays,
    };
  }
  if (diffDays >= 1) {
    return {
      label: diffDays === 1 ? "Drops Tomorrow" : `Countdown • ${diffDays}d`,
      toneClass: "border-amber-500/45 bg-amber-500/15 text-amber-200",
      diffDays,
    };
  }
  if (diffDays === 0) {
    return {
      label: isFree ? "Release Day • Free DL" : "Release Day • Out Now",
      toneClass: "border-emerald-400/50 bg-emerald-500/20 text-emerald-200",
      diffDays,
    };
  }
  return {
    label: isFree ? "Free DL Live" : "Released",
    toneClass: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
    diffDays,
  };
}

function resolveChecklistDateLabel(
  releaseDate: Date | string,
  dayOffset: number,
  timeZone?: string | null,
): string {
  const key = getStudioDateKey(releaseDate, timeZone);
  if (!key) return "";
  const [y = 2026, m = 1, d = 1] = key.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1, d + dayOffset, 12, 0, 0));
  return formatStudioMonthDay(target, timeZone);
}

interface StoryPreviewMeta {
  catalogItemId: string;
  trackTitle: string;
  campaignId: string;
  badgeText: string;
  theme: PromoStoryTheme;
  footerText: string;
}

export function ReleasesTab({
  profile,
  catalog,
  campaigns,
  posts,
  brollClips = [],
  promoKits = [],
  connections,
  recentJobs = [],
  activeSection,
  onChangeSection,
  onRefresh,
}: ReleasesTabProps) {
  const idPrefix = useId();
  const studioTz = getStudioTimeZone(profile.timezone);
  const siteOrigin = useMemo(
    () => getBaseSiteOrigin(profile.defaultBioLink),
    [profile.defaultBioLink],
  );
  const igConnection = useMemo(
    () => connections.find((c) => c.platform === "instagram_reels") ?? null,
    [connections],
  );
  const catalogById = useMemo(() => new Map(catalog.map((t) => [t.id, t])), [catalog]);
  const { postsByCampaignId, postCountByTrackId } = useMemo(() => {
    const byCamp = new Map<string, Array<{ post: SocialPostRecord; sortMs: number }>>();
    const countByTrack = new Map<string, number>();
    for (const p of posts) {
      if (p.catalogItemId) {
        countByTrack.set(p.catalogItemId, (countByTrack.get(p.catalogItemId) ?? 0) + 1);
      }
      if (p.campaignId) {
        const list = byCamp.get(p.campaignId) ?? [];
        list.push({ post: p, sortMs: new Date(p.scheduledFor ?? p.createdAt).getTime() });
        byCamp.set(p.campaignId, list);
      }
    }
    const sortedMap = new Map<string, SocialPostRecord[]>();
    for (const [campId, list] of byCamp.entries()) {
      list.sort((a, b) => a.sortMs - b.sortMs);
      sortedMap.set(
        campId,
        list.map((entry) => entry.post),
      );
    }
    return { postsByCampaignId: sortedMap, postCountByTrackId: countByTrack };
  }, [posts]);

  const [localSection, setLocalSection] = useState<ReleasesSection>(activeSection ?? "rollouts");
  const currentSection = onChangeSection ? (activeSection ?? "rollouts") : localSection;
  const setSection = (next: ReleasesSection) => {
    if (onChangeSection) onChangeSection(next);
    else setLocalSection(next);
  };
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Sync catalog state
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  // Unified Add/Edit Track Modal state (also used by Smart Links & empty Story CTA)
  const [trackEditorOpen, setTrackEditorOpen] = useState(false);
  const [editingTrack, setEditingTrack] = useState<ArtistCatalogItemRecord | null>(null);
  const [trackEditorExpandLinks, setTrackEditorExpandLinks] = useState(false);

  // Create Rollout Dialog state
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [rolloutTrackId, setRolloutTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [rolloutType, setRolloutType] = useState<CampaignType>("single_release");
  const [rolloutTitle, setRolloutTitle] = useState("");
  const [rolloutDate, setRolloutDate] = useState(() =>
    toDateInputValue(new Date(Date.now() + 10 * 86_400_000), studioTz),
  );
  const [rolloutNotes, setRolloutNotes] = useState("");
  const [rolloutDirty, setRolloutDirty] = useState(false);
  const [creatingRollout, setCreatingRollout] = useState(false);

  // Edit Rollout Dialog state (REC-45)
  const [editingCampaign, setEditingCampaign] = useState<ReleaseCampaignRecord | null>(null);
  const [editCampTitle, setEditCampTitle] = useState("");
  const [editCampDate, setEditCampDate] = useState("");
  const [editCampNotes, setEditCampNotes] = useState("");
  const [editCampDirty, setEditCampDirty] = useState(false);
  const [savingCampaignDetails, setSavingCampaignDetails] = useState(false);

  // Campaign status / checklist optimistic state (REC-46)
  const [updatingCampaignId, setUpdatingCampaignId] = useState<string | null>(null);
  const [optimisticChecklist, setOptimisticChecklist] = useState<Record<string, boolean>>({});
  const [generatingStoryForCampaignId, setGeneratingStoryForCampaignId] = useState<string | null>(
    null,
  );

  // Delete campaign confirmation
  const [deleteTarget, setDeleteTarget] = useState<ReleaseCampaignRecord | null>(null);
  const [deletingCampaign, setDeletingCampaign] = useState(false);

  // Auto-Fill Rollout & Batch-Film Session state
  const [autoFillTarget, setAutoFillTarget] = useState<{
    campaign: ReleaseCampaignRecord;
    emptyCount: number;
  } | null>(null);
  const [autoFillSource, setAutoFillSource] = useState<"visualizer" | "vault">("visualizer");
  const [autoFillTemplate, setAutoFillTemplate] = useState<VisualizerTemplate>("pulse_cover");
  const [isAutoFilling, setIsAutoFilling] = useState(false);

  const [batchFilmSession, setBatchFilmSession] = useState<{
    campaign: ReleaseCampaignRecord;
    track: ArtistCatalogItemRecord;
    items: BatchRolloutItem[];
  } | null>(null);
  const [batchUploadStatus, setBatchUploadStatus] = useState<string | null>(null);

  // Promo Story Studio state
  const [storyTrackId, setStoryTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [storyCampaignId, setStoryCampaignId] = useState<string>("");
  const [storyBadgePreset, setStoryBadgePreset] = useState<string>("");
  const [storyCustomBadge, setStoryCustomBadge] = useState<string>("");
  const [storyTheme, setStoryTheme] = useState<PromoStoryTheme>("dark_purple");
  const [storyFooterOverride, setStoryFooterOverride] = useState<string>("");
  const [generatingStory, setGeneratingStory] = useState(false);
  const [latestStory, setLatestStory] = useState<GeneratedStoryAsset | null>(null);
  const [latestStoryMeta, setLatestStoryMeta] = useState<StoryPreviewMeta | null>(null);
  const [confirmPublishStoryOpen, setConfirmPublishStoryOpen] = useState(false);
  const [publishingStory, setPublishingStory] = useState(false);
  const [storyScheduleInput, setStoryScheduleInput] = useState<string>(() => {
    const roundedHourMs = Math.floor(Date.now() / 3600_000) * 3600_000 + 24 * 3600_000;
    return formatStudioInputDateTime(new Date(roundedHourMs), studioTz);
  });
  const [schedulingStory, setSchedulingStory] = useState(false);

  // Smart Links search & filters (REC-47)
  const [linksSearch, setLinksSearch] = useState("");
  const [linksFilter, setLinksFilter] = useState<SmartLinkFilter>("all");
  const [storySafeZoneVisible, setStorySafeZoneVisible] = useState(false);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  useRegisterStudioDirty("create-rollout-modal", createDialogOpen && rolloutDirty, "New Rollout");
  useRegisterStudioDirty(
    "edit-rollout-modal",
    Boolean(editingCampaign) && editCampDirty,
    "Edit Rollout",
  );

  const selectedStoryTrack = (storyTrackId ? catalogById.get(storyTrackId) : undefined) ?? catalog[0] ?? null;

  useEffect(() => {
    if ((!storyTrackId || !catalog.some((t) => t.id === storyTrackId)) && catalog[0]) {
      setStoryTrackId(catalog[0].id);
    }
  }, [catalog, storyTrackId]);

  const effectiveStoryBadge =
    storyBadgePreset === CUSTOM_BADGE_VALUE ? storyCustomBadge.trim() : storyBadgePreset;

  const isStoryPreviewStale = Boolean(
    latestStory &&
      latestStoryMeta &&
      (latestStoryMeta.catalogItemId !== (selectedStoryTrack?.id ?? "") ||
        latestStoryMeta.theme !== storyTheme ||
        latestStoryMeta.badgeText !== effectiveStoryBadge ||
        latestStoryMeta.footerText !== storyFooterOverride.trim()),
  );

  const openCreateRollout = (preselectTrack?: ArtistCatalogItemRecord) => {
    const track = preselectTrack ?? catalog[0] ?? null;
    if (track) {
      setRolloutTrackId(track.id);
      setRolloutTitle(`${track.title} Release Rollout`);
      setRolloutDate(toDateInputValue(track.releaseDate, studioTz));
      setRolloutType(isTrackFreeBootleg(track) ? "free_bootleg_drop" : "single_release");
    } else {
      setRolloutTrackId("");
      setRolloutTitle("");
      setRolloutDate(toDateInputValue(new Date(Date.now() + 10 * 86_400_000), studioTz));
      setRolloutType("single_release");
    }
    setRolloutNotes("");
    setRolloutDirty(false);
    setCreateDialogOpen(true);
  };

  const openEditCampaign = (camp: ReleaseCampaignRecord) => {
    setEditingCampaign(camp);
    setEditCampTitle(camp.title);
    setEditCampDate(toDateInputValue(camp.releaseDate, studioTz));
    setEditCampNotes(camp.notes ?? "");
    setEditCampDirty(false);
  };

  const handleSelectRolloutTrack = (nextId: string) => {
    setRolloutTrackId(nextId);
    setRolloutDirty(true);
    const track = catalog.find((t) => t.id === nextId);
    if (track) {
      setRolloutTitle(`${track.title} Release Rollout`);
      setRolloutDate(toDateInputValue(track.releaseDate, studioTz));
      setRolloutType(isTrackFreeBootleg(track) ? "free_bootleg_drop" : "single_release");
    }
  };

  const handleSyncCatalog = async () => {
    setSyncingCatalog(true);
    try {
      const res = await syncLilSbdCatalogServerFn();
      await onRefresh();
      toast.success(
        res.syncedCount > 0
          ? `Synced ${res.syncedCount} new track(s) & updated collab/bootleg metadata.`
          : "Catalog metadata refreshed (artists, YouTube links & bootleg flags synced).",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Catalog sync failed.");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handleCreateRollout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rolloutTitle.trim()) {
      toast.error("Enter a campaign title.");
      return;
    }
    setCreatingRollout(true);
    try {
      const releaseIso =
        parseStudioDateTimeLocalToIso(`${rolloutDate}T18:00`, studioTz) ??
        `${rolloutDate}T18:00:00.000Z`;
      const res = await generateReleaseCampaignServerFn({
        data: {
          catalogItemId: rolloutTrackId || null,
          campaignType: rolloutType,
          title: rolloutTitle.trim(),
          releaseDate: releaseIso,
          notes: rolloutNotes.trim() || undefined,
        },
      });
      setRolloutDirty(false);
      setCreateDialogOpen(false);
      setSection("rollouts");
      await onRefresh();
      trackStudioEvent("studio_release_campaign_created", {
        campaign_type: rolloutType,
        post_count: res.generatedPostsCount,
      });
      toast.success(`Rollout created with ${res.generatedPostsCount} phase-aware scheduled slots.`);
    } catch (err) {
      captureStudioError(err, { source: "releases", action: "create_rollout" });
      toast.error(err instanceof Error ? err.message : "Could not create rollout.");
    } finally {
      setCreatingRollout(false);
    }
  };

  const handleSaveCampaignDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCampaign) return;
    if (!editCampTitle.trim()) {
      toast.error("Enter a rollout title.");
      return;
    }
    setSavingCampaignDetails(true);
    try {
      const releaseIso =
        parseStudioDateTimeLocalToIso(`${editCampDate}T18:00`, studioTz) ??
        `${editCampDate}T18:00:00.000Z`;
      await updateCampaignDetailsServerFn({
        data: {
          campaignId: editingCampaign.id,
          title: editCampTitle.trim(),
          releaseDate: releaseIso,
          notes: editCampNotes.trim(),
        },
      });
      setEditCampDirty(false);
      setEditingCampaign(null);
      await onRefresh();
      toast.success("Updated rollout details.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update rollout.");
    } finally {
      setSavingCampaignDetails(false);
    }
  };

  const handleToggleChecklist = async (campaignId: string, itemId: string, completed: boolean) => {
    const key = `${campaignId}:${itemId}`;
    setOptimisticChecklist((prev) => ({ ...prev, [key]: completed }));
    try {
      await toggleCampaignChecklistItemServerFn({
        data: { campaignId, itemId, completed },
      });
      await onRefresh();
    } catch (err) {
      setOptimisticChecklist((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      toast.error(err instanceof Error ? err.message : "Could not update checklist.");
    } finally {
      setOptimisticChecklist((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleUpdateCampaignStatus = async (
    campaignId: string,
    status: "planning" | "active" | "completed",
  ) => {
    setUpdatingCampaignId(campaignId);
    try {
      await updateCampaignStatusServerFn({ data: { campaignId, status } });
      await onRefresh();
      toast.success(`Rollout marked as ${status}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setUpdatingCampaignId(null);
    }
  };

  const handleDeleteCampaign = async (deletePosts: boolean) => {
    if (!deleteTarget) return;
    setDeletingCampaign(true);
    try {
      await deleteCampaignServerFn({ data: { id: deleteTarget.id, deletePosts } });
      setDeleteTarget(null);
      await onRefresh();
      toast.success(
        deletePosts
          ? "Rollout and unposted drafts removed (published posts preserved)."
          : "Rollout removed (all drafts kept in your queue/inbox).",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingCampaign(false);
    }
  };

  const handleGenerateStory = async (overrideTrackId?: string, overrideCampaignId?: string) => {
    const targetTrackId = overrideTrackId || selectedStoryTrack?.id;
    if (!targetTrackId) {
      toast.error("Select a catalog track first.");
      return;
    }
    const targetCampaignId = overrideCampaignId ?? (storyCampaignId || "");
    setGeneratingStory(true);
    if (overrideCampaignId) setGeneratingStoryForCampaignId(overrideCampaignId);
    try {
      const badgeText = effectiveStoryBadge || undefined;
      const footerText = storyFooterOverride.trim();
      const res = await generatePromoStoryCardServerFn({
        data: {
          catalogItemId: targetTrackId,
          campaignId: targetCampaignId || null,
          badgeText,
          footerText: footerText || undefined,
          themeVariant: storyTheme,
        },
      });
      const track = catalog.find((t) => t.id === targetTrackId);
      setLatestStory(res.asset);
      setLatestStoryMeta({
        catalogItemId: targetTrackId,
        trackTitle: track?.title ?? "Track",
        campaignId: targetCampaignId,
        badgeText: effectiveStoryBadge,
        theme: storyTheme,
        footerText,
      });
      if (track) {
        const relKey = toDateInputValue(track.releaseDate, studioTz);
        setStoryScheduleInput(`${relKey}T18:00`);
      }
      if (overrideCampaignId) {
        setSection("stories");
      }
      await onRefresh();
      trackStudioEvent("studio_promo_story_generated", {
        catalog_item_id: targetTrackId,
        theme: storyTheme,
      });
      toast.success(`Generated 1080×1920 Promo Story (${res.asset.badgeText}).`);
    } catch (err) {
      captureStudioError(err, { source: "releases", action: "generate_promo_story" });
      toast.error(err instanceof Error ? err.message : "Story generation failed.");
    } finally {
      setGeneratingStory(false);
      setGeneratingStoryForCampaignId(null);
    }
  };

  const handleLoadSavedStory = (
    asset: GeneratedStoryAsset,
    camp: ReleaseCampaignRecord,
    track: ArtistCatalogItemRecord | null,
  ) => {
    const matchingPreset = BADGE_PRESETS.find(
      (p) => p.value && p.value !== CUSTOM_BADGE_VALUE && p.value === asset.badgeText,
    );
    const nextTrackId = track?.id ?? storyTrackId;
    setStoryTrackId(nextTrackId);
    setStoryCampaignId(camp.id);
    setStoryTheme(asset.themeVariant);
    if (matchingPreset) {
      setStoryBadgePreset(matchingPreset.value);
      setStoryCustomBadge("");
    } else if (asset.badgeText) {
      setStoryBadgePreset(CUSTOM_BADGE_VALUE);
      setStoryCustomBadge(asset.badgeText);
    } else {
      setStoryBadgePreset("");
      setStoryCustomBadge("");
    }
    setStoryFooterOverride("");
    setLatestStory(asset);
    setLatestStoryMeta({
      catalogItemId: nextTrackId,
      trackTitle: track?.title ?? camp.title,
      campaignId: camp.id,
      badgeText: asset.badgeText || "",
      theme: asset.themeVariant,
      footerText: "",
    });
    setSection("stories");
  };

  const handlePublishStoryNow = async () => {
    if (!latestStory) return;
    if (!igConnection) {
      toast.error("Connect Instagram Business in Settings first.");
      return;
    }
    if (isStoryPreviewStale) {
      toast.error("Regenerate the Story preview before publishing.");
      return;
    }
    setPublishingStory(true);
    try {
      await publishPromoStoryToInstagramServerFn({
        data: {
          imageUrl: latestStory.url,
          title: `${selectedStoryTrack?.title || "Release"} — ${latestStory.badgeText} IG Story`,
          catalogItemId: selectedStoryTrack?.id ?? null,
          campaignId: storyCampaignId || null,
          storyAssetId: latestStory.id,
        },
      });
      setConfirmPublishStoryOpen(false);
      await onRefresh();
      trackStudioEvent("studio_promo_story_published", {
        catalog_item_id: selectedStoryTrack?.id ?? "unknown",
      });
      toast.success("Published directly to Instagram Stories!");
    } catch (err) {
      captureStudioError(err, { source: "releases", action: "publish_promo_story" });
      toast.error(err instanceof Error ? err.message : "IG Story publish failed.");
    } finally {
      setPublishingStory(false);
    }
  };

  const handleScheduleStory = async () => {
    if (!latestStory) return;
    if (!igConnection) {
      toast.error("Connect Instagram Business in Settings first.");
      return;
    }
    if (isStoryPreviewStale) {
      toast.error("Regenerate the Story preview before scheduling.");
      return;
    }
    if (!storyScheduleInput) {
      toast.error("Pick a date & time to schedule the Story.");
      return;
    }
    const scheduledIso = parseStudioDateTimeLocalToIso(storyScheduleInput, studioTz);
    if (!scheduledIso) {
      toast.error("Invalid schedule date/time.");
      return;
    }
    setSchedulingStory(true);
    try {
      await publishPromoStoryToInstagramServerFn({
        data: {
          imageUrl: latestStory.url,
          title: `${selectedStoryTrack?.title || "Release"} — ${latestStory.badgeText} IG Story`,
          catalogItemId: selectedStoryTrack?.id ?? null,
          campaignId: storyCampaignId || null,
          storyAssetId: latestStory.id,
          scheduledFor: scheduledIso,
        },
      });
      await onRefresh();
      toast.success("Instagram Story scheduled on Autopilot!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not schedule Story.");
    } finally {
      setSchedulingStory(false);
    }
  };

  const handleCopySmartLink = async (slug: string, isFree: boolean) => {
    const url = isFree
      ? `${siteOrigin}/download?track=${encodeURIComponent(slug)}`
      : `${siteOrigin}/listen/${encodeURIComponent(slug)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSlug(slug);
      toast.success(`Copied ${url}`);
      window.setTimeout(() => setCopiedSlug(null), 1800);
    } catch {
      toast.error("Clipboard unavailable.");
    }
  };

  const { activeCampaignsCount, totalSavedStories } = useMemo(() => {
    let active = 0;
    let stories = 0;
    for (const c of campaigns) {
      if (c.status !== "completed") active++;
      stories += c.storyAssets?.length ?? 0;
    }
    return { activeCampaignsCount: active, totalSavedStories: stories };
  }, [campaigns]);

  const tracksNeedingV3 = useMemo(
    () =>
      catalog.filter(
        (item) =>
          Boolean(item.masterAudioPath || item.audioPreviewUrl) &&
          (!item.audioAnalysis || (item.audioAnalysis.version ?? 1) < 3),
      ).length,
    [catalog],
  );

  const filteredSmartLinks = useMemo(() => {
    const q = linksSearch.trim().toLowerCase();
    return catalog.filter((track) => {
      const isFree = isTrackFreeBootleg(track);
      const phase = computeClientPhaseBadge(track.releaseDate, isFree, studioTz);
      const links = track.streamingLinks ?? {};
      const missingLinks = isFree
        ? !links.soundcloud && !links.youtube
        : !links.spotify && !links.preSaveUrl;

      if (linksFilter === "upcoming" && phase.diffDays < 0) return false;
      if (linksFilter === "free_bootleg" && !isFree) return false;
      if (linksFilter === "needs_links" && !missingLinks) return false;

      if (!q) return true;
      const hay = [
        track.title,
        track.slug,
        ...(track.artists ?? []),
        ...(track.collaboratorHandles ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [catalog, linksSearch, linksFilter, studioTz]);

  const releaseSubTabs: Array<{
    id: ReleasesSection;
    label: string;
    Icon: typeof IconDisc;
    meta?: string;
    warning?: boolean;
  }> = [
    {
      id: "tracks",
      label: "Tracks & Audio Brain",
      Icon: IconDisc,
      meta: tracksNeedingV3 > 0 ? `${tracksNeedingV3}!` : String(catalog.length),
      warning: tracksNeedingV3 > 0,
    },
    {
      id: "rollouts",
      label: "Release Rollouts",
      Icon: IconCalendarEvent,
      meta: String(activeCampaignsCount),
    },
    {
      id: "stories",
      label: "Promo Stories",
      Icon: IconPhotoSpark,
      meta: totalSavedStories > 0 ? String(totalSavedStories) : "9:16",
    },
    {
      id: "links",
      label: "Smart Links & Collabs",
      Icon: IconLink,
      meta: String(catalog.length),
    },
    {
      id: "promos",
      label: "Promo Kits",
      Icon: IconSend,
      meta: promoKits.length > 0 ? String(promoKits.length) : "EPK",
    },
  ];

  const handleSubTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const count = releaseSubTabs.length;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % count;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + count) % count;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = count - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setSection(releaseSubTabs[nextIdx]!.id);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="space-y-6">
      {/* Unified WAI-ARIA Underline Sub-Navigation + Compact Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <div
          role="tablist"
          aria-label="Music and Releases sections"
          className="-mb-px flex items-center gap-1 overflow-x-auto"
        >
          {releaseSubTabs.map((tab, idx) => {
            const active = currentSection === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabButtonRefs.current[idx] = el;
                }}
                id={`${idPrefix}-rel-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`${idPrefix}-rel-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setSection(tab.id)}
                onKeyDown={(e) => handleSubTabKeyDown(e, idx)}
                className={cn(
                  "flex shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3 py-2.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none focus-visible:ring-inset",
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                <tab.Icon className={cn("size-4 shrink-0", active && "text-violet-300")} />
                <span className="truncate">{tab.label}</span>
                {tab.meta ? (
                  <span
                    className={cn(
                      "shrink-0 rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
                      tab.warning
                        ? "bg-amber-500/18 text-amber-200"
                        : active
                          ? "bg-primary/22 text-violet-200"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {tab.meta}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          <StudioStamp tone="neutral" className="hidden xl:inline-flex">
            {catalog.length} track{catalog.length === 1 ? "" : "s"} · {activeCampaignsCount} rollout
            {activeCampaignsCount === 1 ? "" : "s"}
          </StudioStamp>
          <Button
            size="sm"
            variant="outline"
            onClick={handleSyncCatalog}
            disabled={syncingCatalog}
          >
            {syncingCatalog ? (
              <IconLoader2 className="size-3.5 animate-spin" />
            ) : (
              <IconRefresh className="size-3.5" />
            )}
            <span>Sync Catalog &amp; Collabs</span>
          </Button>
          <Button size="sm" onClick={() => openCreateRollout()}>
            <IconPlus className="size-3.5" />
            <span>New Release Rollout</span>
          </Button>
        </div>
      </div>

      {/* ====================================================================
          SUB-TAB 1: TRACKS & AUDIO BRAIN v2
          ==================================================================== */}
      {currentSection === "tracks" ? (
        <div
          id={`${idPrefix}-rel-panel-tracks`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-rel-tab-tracks`}
        >
          <TrackCatalogSection
            profile={profile}
            catalog={catalog}
            recentJobs={recentJobs}
            onRefresh={onRefresh}
            onCreateRolloutForTrack={(track) => openCreateRollout(track)}
            onOpenStoryForTrack={(track) => {
              setStoryTrackId(track.id);
              setStoryCampaignId("");
              setSection("stories");
            }}
          />
        </div>
      ) : null}

      {/* ====================================================================
          SUB-TAB 2: RELEASE ROLLOUT PLANNER
          ==================================================================== */}
      {currentSection === "rollouts" ? (
        <section
          id={`${idPrefix}-rel-panel-rollouts`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-rel-tab-rollouts`}
          className="space-y-4 border border-border/75 bg-card/45 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
                <IconCalendarEvent className="size-4 text-violet-300" />
                <span>Release Rollout Planner</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                Structured Teaser → Countdown → Release Day → Post-Release timelines synced to your
                track dates ({studioTz}).
              </p>
            </div>
            <Button size="xs" variant="outline" onClick={() => openCreateRollout()}>
              <IconRocket className="size-3.5" />
              <span>Plan Release</span>
            </Button>
          </div>

          {campaigns.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 border border-dashed border-border/70 bg-background/40 px-4 py-10 text-center">
              <IconCalendarEvent className="size-6 text-violet-300" />
              <p className="text-sm font-semibold text-foreground">No release rollouts yet</p>
              <p className="max-w-sm text-xs text-muted-foreground">
                Pick an upcoming track or free bootleg to auto-generate its teaser, countdown,
                release-day, and post-release schedule.
              </p>
              <Button size="xs" onClick={() => openCreateRollout()}>
                <IconPlus className="size-3.5" />
                <span>Create First Rollout</span>
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              {campaigns.map((camp) => {
                const track = camp.catalogItemId ? (catalogById.get(camp.catalogItemId) ?? null) : null;
                const campPosts = postsByCampaignId.get(camp.id) ?? [];
                const phaseInfo = computeClientPhaseBadge(
                  camp.releaseDate,
                  camp.campaignType === "free_bootleg_drop" ||
                    (track ? isTrackFreeBootleg(track) : false),
                  studioTz,
                );
                const checklist = camp.checklist ?? [];
                const completedCount = checklist.filter((c) => {
                  const key = `${camp.id}:${c.id}`;
                  return key in optimisticChecklist ? optimisticChecklist[key] : c.completed;
                }).length;
                const isUpdatingStatus = updatingCampaignId === camp.id;
                const isGeneratingThisStory = generatingStoryForCampaignId === camp.id;
                const checklistPct =
                  checklist.length > 0 ? Math.round((completedCount / checklist.length) * 100) : 0;
                const releaseMs = new Date(camp.releaseDate).getTime();
                const deltaDaysFromRelease = Math.round((Date.now() - releaseMs) / 86_400_000);

                return (
                  <div
                    key={camp.id}
                    className="space-y-4 rounded-xl border border-border/80 bg-background/75 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {track?.artworkUrl ? (
                          <img
                            src={resolvePublicAssetUrl(track.artworkUrl)}
                            alt={camp.title}
                            className="size-12 shrink-0 border border-border/80 object-cover"
                          />
                        ) : (
                          <div className="flex size-12 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/15 text-violet-200">
                            <IconDisc className="size-5" />
                          </div>
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h4 className="truncate text-sm font-bold text-foreground">
                              {camp.title}
                            </h4>
                            <Badge variant="outline" className={cn("text-xs", phaseInfo.toneClass)}>
                              {phaseInfo.label}
                            </Badge>
                            {camp.status === "completed" ? (
                              <Badge
                                variant="outline"
                                className="border-border bg-muted/40 text-xs text-muted-foreground"
                              >
                                Completed
                              </Badge>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Release:{" "}
                            <strong className="text-foreground">
                              {formatStudioDateShort(camp.releaseDate, studioTz)}
                            </strong>{" "}
                            • {campPosts.length} planned post{campPosts.length === 1 ? "" : "s"}
                            {checklist.length > 0
                              ? ` • Checklist ${completedCount}/${checklist.length}`
                              : ""}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {track ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isGeneratingThisStory || generatingStory}
                            onClick={() => {
                              setStoryTrackId(track.id);
                              setStoryCampaignId(camp.id);
                              void handleGenerateStory(track.id, camp.id);
                            }}
                          >
                            {isGeneratingThisStory ? (
                              <IconLoader2 className="size-3.5 animate-spin" />
                            ) : (
                              <IconPhotoSpark className="size-3.5" />
                            )}
                            <span>{isGeneratingThisStory ? "Rendering..." : "Story Card"}</span>
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => openEditCampaign(camp)}
                        >
                          <IconEdit className="size-3.5" />
                          <span>Edit</span>
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={isUpdatingStatus}
                          onClick={() =>
                            handleUpdateCampaignStatus(
                              camp.id,
                              camp.status === "completed" ? "active" : "completed",
                            )
                          }
                        >
                          {isUpdatingStatus ? (
                            <IconLoader2 className="size-3.5 animate-spin" />
                          ) : (
                            <IconCheck className="size-3.5" />
                          )}
                          <span>{camp.status === "completed" ? "Reopen" : "Complete"}</span>
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(camp)}
                          aria-label={`Delete rollout ${camp.title}`}
                          title="Delete rollout"
                        >
                          <IconTrash className="size-4" />
                        </Button>
                      </div>
                    </div>

                    {/* Rollout Notes (REC-45) */}
                    {camp.notes?.trim() ? (
                      <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-card/50 px-3 py-2 text-xs text-muted-foreground">
                        <IconNote className="mt-0.5 size-3.5 shrink-0 text-violet-300" />
                        <p className="min-w-0 flex-1 whitespace-pre-wrap">{camp.notes}</p>
                      </div>
                    ) : null}

                    {/* Visual Milestone Timeline (T-10d -> T-3d -> T-0 -> T+7d) */}
                    <div className="space-y-2.5 rounded-lg border border-border/65 bg-card/45 p-3">
                      <div className="grid grid-cols-4 gap-2">
                        {ROLLOUT_MILESTONES.map((step, idx) => {
                          const nextOffset = ROLLOUT_MILESTONES[idx + 1]?.dayOffset ?? 999;
                          const isDone =
                            camp.status === "completed" || deltaDaysFromRelease > nextOffset - 1;
                          const isCurrent =
                            camp.status !== "completed" &&
                            deltaDaysFromRelease >= step.dayOffset &&
                            deltaDaysFromRelease < nextOffset;
                          return (
                            <div key={step.key} className="space-y-1.5">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "size-2 shrink-0 rounded-full",
                                    isCurrent
                                      ? "bg-primary shadow-[0_0_8px_rgba(167,139,250,0.9)]"
                                      : isDone
                                        ? "bg-emerald-400"
                                        : "bg-muted-foreground/35",
                                  )}
                                />
                                <div
                                  className={cn(
                                    "h-1 flex-1 rounded-full",
                                    isCurrent
                                      ? "bg-primary"
                                      : isDone
                                        ? "bg-emerald-400/70"
                                        : "bg-muted",
                                  )}
                                />
                              </div>
                              <div>
                                <p
                                  className={cn(
                                    "font-mono text-[0.65rem] font-semibold",
                                    isCurrent
                                      ? "text-violet-200"
                                      : isDone
                                        ? "text-emerald-300"
                                        : "text-muted-foreground",
                                  )}
                                >
                                  {step.offsetLabel}
                                </p>
                                <p className="truncate text-[0.6875rem] text-foreground/85">
                                  {step.label}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {checklist.length > 0 ? (
                        <div className="space-y-1 border-t border-border/50 pt-2">
                          <div className="flex items-center justify-between text-[0.7rem]">
                            <span className="text-muted-foreground">Rollout checklist</span>
                            <span className="font-mono text-foreground">
                              {completedCount}/{checklist.length} ({checklistPct}%)
                            </span>
                          </div>
                          <Progress value={checklistPct} className="h-1.5" />
                        </div>
                      ) : null}
                    </div>

                    {/* Interactive Checklist (REC-46) */}
                    {checklist.length > 0 ? (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Rollout Checklist
                        </p>
                        <div className="grid gap-1.5">
                          {checklist.map((item) => {
                            const key = `${camp.id}:${item.id}`;
                            const isChecked =
                              key in optimisticChecklist
                                ? Boolean(optimisticChecklist[key])
                                : item.completed;
                            const resolvedDate = resolveChecklistDateLabel(
                              camp.releaseDate,
                              item.dayOffset,
                              studioTz,
                            );
                            return (
                              <button
                                key={item.id}
                                type="button"
                                role="checkbox"
                                aria-checked={isChecked}
                                onClick={() => handleToggleChecklist(camp.id, item.id, !isChecked)}
                                className={cn(
                                  "flex min-h-9 cursor-pointer items-center gap-2.5 border px-3 py-1.5 text-left text-xs transition-colors",
                                  isChecked
                                    ? "border-emerald-500/30 bg-emerald-500/8 text-muted-foreground line-through"
                                    : "border-border/65 bg-card/50 text-foreground hover:border-violet-400/50",
                                )}
                              >
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "flex size-4 shrink-0 items-center justify-center border",
                                    isChecked
                                      ? "border-emerald-400 bg-emerald-500/20 text-emerald-300"
                                      : "border-border/80 bg-background",
                                  )}
                                >
                                  {isChecked ? <IconCheck className="size-3" /> : null}
                                </span>
                                <span className="min-w-0 flex-1 line-clamp-2">{item.label}</span>
                                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                  {item.dayOffset === 0
                                    ? "T-0"
                                    : item.dayOffset > 0
                                      ? `T+${item.dayOffset}d`
                                      : `T${item.dayOffset}d`}
                                  {resolvedDate ? ` · ${resolvedDate}` : ""}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                        {/* Linked Timeline Posts (REC-46) */}
                    {campPosts.length > 0 ? (() => {
                      const emptyRolloutPosts = campPosts.filter(
                        (p) => !p.videoUrl && p.status !== "posted" && p.reviewStatus !== "processing",
                      );
                      const trackHasAudio = Boolean(
                        track && (track.masterAudioPath || track.audioPreviewUrl),
                      );
                      return (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              Rollout Posts ({campPosts.length})
                            </p>
                            {emptyRolloutPosts.length > 0 && track && trackHasAudio ? (
                              <>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => {
                                    setAutoFillSource(brollClips.length > 0 ? "vault" : "visualizer");
                                    setAutoFillTarget({
                                      campaign: camp,
                                      emptyCount: emptyRolloutPosts.length,
                                    });
                                  }}
                                >
                                  <IconWand className="size-3.5 text-violet-300" />
                                  <span>Auto-Fill ({emptyRolloutPosts.length})</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => {
                                    const drops = track.audioAnalysis?.drops ?? [];
                                    const items: BatchRolloutItem[] = emptyRolloutPosts.map(
                                      (p, idx) => {
                                        const drop = drops[idx % Math.max(1, drops.length)];
                                        const startSec = drop
                                          ? Math.max(0, Number((drop.dropImpactSec - 3.2).toFixed(1)))
                                          : idx * 15;
                                        const hookText = p.onScreenHookEn?.trim() || p.title;
                                        const shots = (p.shotList ?? [])
                                          .map((s) => `• ${s.text}`)
                                          .join("\n");
                                        return {
                                          postId: p.id,
                                          title: p.title,
                                          startSec,
                                          hookText,
                                          teleprompterScript: shots
                                            ? `${hookText}\n\n${shots}`
                                            : hookText,
                                        };
                                      },
                                    );
                                    setBatchFilmSession({ campaign: camp, track, items });
                                  }}
                                >
                                  <IconCamera className="size-3.5 text-violet-300" />
                                  <span>Batch-Film ({emptyRolloutPosts.length})</span>
                                </Button>
                              </>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-3 text-xs">
                            <Link
                              to="/socials"
                              className="text-violet-300 hover:underline"
                            >
                              Open in Review →
                            </Link>
                            <Link
                              to="/socials/queue"
                              className="text-violet-300 hover:underline"
                            >
                              Open Queue →
                            </Link>
                          </div>
                        </div>
                        <div className="divide-y divide-border/50 border border-border/65 bg-card/35">
                          {campPosts.map((p) => {
                            const isPosted = p.status === "posted";
                            const needsFootage = !p.videoUrl && !isPosted;
                            const isApproved = p.reviewStatus === "approved" || isPosted;
                            const badgeLabel = isPosted
                              ? "Posted"
                              : needsFootage
                                ? "Needs Footage"
                                : isApproved
                                  ? "Queued"
                                  : "In Review";
                            const badgeTone = isPosted
                              ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                              : needsFootage
                                ? "border-amber-500/45 bg-amber-500/15 text-amber-200"
                                : isApproved
                                  ? "border-sky-400/45 bg-sky-500/15 text-sky-200"
                                  : "border-violet-400/45 bg-primary/15 text-violet-200";
                            const targetRoute = isApproved
                              ? ("/socials/queue" as const)
                              : ("/socials" as const);
                            const actionLabel = isApproved ? "Queue →" : "Review →";

                            return (
                              <div
                                key={p.id}
                                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-medium text-foreground">{p.title}</p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  <Badge variant="outline" className={cn("text-[0.68rem]", badgeTone)}>
                                    {badgeLabel}
                                  </Badge>
                                  <span className="font-mono text-xs text-muted-foreground">
                                    {p.scheduledFor
                                      ? formatStudioDateShort(p.scheduledFor, studioTz)
                                      : "Unscheduled"}
                                  </span>
                                  <Link
                                    to={targetRoute}
                                    className="font-semibold text-violet-300 hover:underline"
                                  >
                                    {actionLabel}
                                  </Link>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                      );
                    })() : null}

                    {/* Saved Story Assets on Campaign (REC-43) */}
                    {(camp.storyAssets?.length ?? 0) > 0 ? (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Saved Promo Stories ({camp.storyAssets.length})
                        </p>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {camp.storyAssets.map((asset) => (
                            <button
                              key={asset.id}
                              type="button"
                              onClick={() => handleLoadSavedStory(asset, camp, track)}
                              className="group relative w-16 shrink-0 cursor-pointer overflow-hidden border border-border/75 bg-black transition-colors hover:border-violet-400"
                            >
                              <img
                                src={asset.url}
                                alt={asset.badgeText}
                                className="aspect-[9/16] w-full object-cover"
                              />
                              <span className="absolute inset-x-0 bottom-0 truncate bg-black/80 px-1 py-0.5 text-[0.6rem] font-semibold text-white">
                                {asset.badgeText}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* ====================================================================
          SUB-TAB 3: 9:16 PROMO STORY STUDIO
          ==================================================================== */}
      {currentSection === "stories" ? (
        <section
          id={`${idPrefix}-rel-panel-stories`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-rel-tab-stories`}
          className="space-y-4 border border-border/75 bg-card/45 p-4 sm:p-5"
        >
          <div>
            <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
              <IconPhotoSpark className="size-4 text-violet-300" />
              <span>9:16 Promo Story Studio</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Generate crisp 1080×1920 dark-purple IG Story cards from track artwork, download PNG,
              or publish/schedule straight to Instagram Stories ({studioTz}).
            </p>
          </div>

          {catalog.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 border border-dashed border-border/70 bg-background/40 px-4 py-10 text-center">
              <IconDisc className="size-6 text-violet-300" />
              <p className="text-sm font-semibold text-foreground">No tracks synced yet</p>
              <p className="max-w-sm text-xs text-muted-foreground">
                Sync your catalog or add a track with artwork to render 9:16 Promo Story cards.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="xs" variant="outline" onClick={handleSyncCatalog} disabled={syncingCatalog}>
                  Sync Catalog
                </Button>
                <Button
                  size="xs"
                  onClick={() => {
                    setEditingTrack(null);
                    setTrackEditorExpandLinks(false);
                    setTrackEditorOpen(true);
                  }}
                >
                  <IconPlus className="size-3.5" />
                  <span>Add Track</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_220px]">
              <div className="space-y-3.5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-story-track`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Track
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-story-track`}
                      value={storyTrackId || (catalog[0]?.id ?? "")}
                      onChange={(e) => setStoryTrackId(e.target.value)}
                    >
                      {catalog.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                          {t.bpm ? ` (${t.bpm} BPM)` : ""}
                        </option>
                      ))}
                    </StudioSelect>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-story-campaign`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Attach to Rollout (optional)
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-story-campaign`}
                      value={storyCampaignId}
                      onChange={(e) => setStoryCampaignId(e.target.value)}
                    >
                      <option value="">Standalone Story (no rollout)</option>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </StudioSelect>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-story-badge`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Release Badge
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-story-badge`}
                      value={storyBadgePreset}
                      onChange={(e) => {
                        setStoryBadgePreset(e.target.value);
                        if (e.target.value !== CUSTOM_BADGE_VALUE) {
                          setStoryCustomBadge("");
                        }
                      }}
                    >
                      {BADGE_PRESETS.map((opt) => (
                        <option key={opt.value || "auto"} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </StudioSelect>
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-story-theme`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Visual Style
                    </label>
                    <StudioSelect
                      id={`${idPrefix}-story-theme`}
                      value={storyTheme}
                      onChange={(e) => setStoryTheme(e.target.value as PromoStoryTheme)}
                    >
                      {STORY_THEMES.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </StudioSelect>
                    <div className="flex items-center gap-1.5 pt-1">
                      {STORY_THEMES.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setStoryTheme(opt.value)}
                          title={opt.label}
                          aria-label={`Select ${opt.label} theme`}
                          className={cn(
                            "h-5 flex-1 cursor-pointer rounded-md border bg-gradient-to-r transition-all",
                            opt.swatchClass,
                            storyTheme === opt.value
                              ? "border-violet-300 ring-2 ring-primary/40"
                              : "border-border/70 opacity-75 hover:opacity-100",
                          )}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  {storyBadgePreset === CUSTOM_BADGE_VALUE ? (
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-story-custom-badge`}
                        className="block text-xs font-semibold text-muted-foreground"
                      >
                        Custom Badge Text
                      </label>
                      <input
                        id={`${idPrefix}-story-custom-badge`}
                        type="text"
                        value={storyCustomBadge}
                        onChange={(e) => setStoryCustomBadge(e.target.value)}
                        placeholder="e.g. OUT FRIDAY"
                        maxLength={28}
                        className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs text-foreground outline-none focus:border-violet-400"
                      />
                    </div>
                  ) : null}

                  <div
                    className={cn(
                      "space-y-1",
                      storyBadgePreset !== CUSTOM_BADGE_VALUE && "sm:col-span-2",
                    )}
                  >
                    <label
                      htmlFor={`${idPrefix}-story-footer`}
                      className="block text-xs font-semibold text-muted-foreground"
                    >
                      Footer Link Text (optional)
                    </label>
                    <input
                      id={`${idPrefix}-story-footer`}
                      type="text"
                      value={storyFooterOverride}
                      onChange={(e) => setStoryFooterOverride(e.target.value)}
                      placeholder={
                        selectedStoryTrack
                          ? `lilsbd.com/listen/${selectedStoryTrack.slug}`
                          : "lilsbd.com"
                      }
                      maxLength={46}
                      className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs text-foreground outline-none focus:border-violet-400"
                    />
                  </div>
                </div>

                <Button
                  size="sm"
                  className="w-full"
                  onClick={() => void handleGenerateStory()}
                  disabled={generatingStory}
                >
                  {generatingStory ? (
                    <>
                      <IconLoader2 className="size-4 animate-spin" />
                      <span>Rendering 1080×1920 PNG...</span>
                    </>
                  ) : (
                    <>
                      <IconPhotoSpark className="size-4" />
                      <span>
                        {isStoryPreviewStale
                          ? "Regenerate 9:16 Story Card"
                          : "Generate 9:16 Story Card"}
                      </span>
                    </>
                  )}
                </Button>

                {/* Stale Preview Guard Banner (REC-43 P0) */}
                {isStoryPreviewStale && latestStoryMeta ? (
                  <div
                    role="status"
                    className="flex items-start gap-2 border border-amber-500/50 bg-amber-500/12 px-3 py-2.5 text-xs text-amber-200"
                  >
                    <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
                    <p>
                      Preview is for <strong>{latestStoryMeta.trackTitle}</strong> with earlier
                      options — click <strong>Regenerate 9:16 Story Card</strong> before publishing
                      or scheduling.
                    </p>
                  </div>
                ) : null}

                {/* Export / IG Story Publish Controls */}
                {latestStory ? (
                  <div className="space-y-3 border border-violet-400/35 bg-background/75 p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="xs"
                        variant="outline"
                        nativeButton={false}
                        render={
                          <a
                            href={latestStory.url}
                            download={`${selectedStoryTrack?.slug || "lilsbd"}-story.png`}
                          />
                        }
                      >
                        <IconDownload className="size-3.5" />
                        <span>Download PNG</span>
                      </Button>
                      <Button
                        size="xs"
                        onClick={() => setConfirmPublishStoryOpen(true)}
                        disabled={publishingStory || !igConnection || isStoryPreviewStale}
                        title={
                          isStoryPreviewStale
                            ? "Regenerate the Story preview to match your current selection"
                            : igConnection
                              ? `Publish directly to ${igConnection.accountName}`
                              : "Connect Instagram Business in Settings first"
                        }
                      >
                        {publishingStory ? (
                          <IconLoader2 className="size-3.5 animate-spin" />
                        ) : (
                          <IconBrandInstagram className="size-3.5" />
                        )}
                        <span>Publish IG Story Now</span>
                      </Button>
                    </div>

                    <div className="space-y-1.5 border-t border-border/55 pt-2.5">
                      <label
                        htmlFor={`${idPrefix}-story-schedule`}
                        className="block text-xs font-medium text-muted-foreground"
                      >
                        Schedule IG Story ({studioTz})
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id={`${idPrefix}-story-schedule`}
                          type="datetime-local"
                          value={storyScheduleInput}
                          onChange={(e) => setStoryScheduleInput(e.target.value)}
                          className="h-8 min-w-0 flex-1 border border-border/75 bg-card px-2.5 text-xs text-foreground outline-none focus:border-violet-400"
                        />
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void handleScheduleStory()}
                          disabled={schedulingStory || !igConnection || isStoryPreviewStale}
                        >
                          {schedulingStory ? (
                            <IconLoader2 className="size-3.5 animate-spin" />
                          ) : (
                            <IconSend className="size-3.5" />
                          )}
                          <span>Schedule Story</span>
                        </Button>
                      </div>
                    </div>

                    {!igConnection ? (
                      <p className="text-xs text-amber-300">
                        Instagram not connected — download PNG now or connect IG in{" "}
                        <Link
                          to="/socials/settings"
                          search={{ section: "channels" }}
                          className="underline"
                        >
                          Settings
                        </Link>
                        .
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* 9:16 Live Preview Frame with Instant CSS Mockup + IG Safe-Zone Overlay */}
              <div className="flex flex-col items-center gap-2">
                <div className="flex w-full max-w-[240px] items-center justify-between text-[0.7rem]">
                  <span className="font-medium text-muted-foreground">
                    {latestStory && !isStoryPreviewStale ? "Rendered PNG" : "Live Draft Preview"}
                  </span>
                  <button
                    type="button"
                    aria-pressed={storySafeZoneVisible}
                    onClick={() => setStorySafeZoneVisible((v) => !v)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[0.6875rem] font-medium transition-colors",
                      storySafeZoneVisible
                        ? "border-primary/50 bg-primary/18 text-violet-200"
                        : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <IconEye className="size-3" />
                    <span>IG Safe Zones</span>
                  </button>
                </div>

                <div className="relative aspect-[9/16] w-full max-w-[240px] overflow-hidden rounded-2xl border border-primary/40 bg-black shadow-2xl shadow-black/50">
                  {latestStory && !isStoryPreviewStale ? (
                    <img
                      src={latestStory.url}
                      alt={latestStory.badgeText}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div
                      className={cn(
                        "relative flex size-full flex-col items-center justify-between px-4 py-8 text-center",
                        STORY_THEMES.find((t) => t.value === storyTheme)?.canvasClass ??
                          "bg-gradient-to-b from-[#2b124d] via-[#130a22] to-[#08060e]",
                      )}
                    >
                      <span className="rounded-full border border-violet-300/45 bg-primary/30 px-3 py-0.5 font-mono text-[0.65rem] font-bold tracking-widest text-violet-100 uppercase">
                        {(storyBadgePreset === CUSTOM_BADGE_VALUE
                          ? storyCustomBadge.trim()
                          : storyBadgePreset) || "OUT NOW"}
                      </span>

                      <div className="flex flex-col items-center gap-3">
                        {selectedStoryTrack?.artworkUrl ? (
                          <img
                            src={resolvePublicAssetUrl(selectedStoryTrack.artworkUrl)}
                            alt={selectedStoryTrack.title}
                            className="size-32 rounded-xl border border-white/15 object-cover shadow-2xl shadow-black/70"
                          />
                        ) : (
                          <div className="flex size-32 items-center justify-center rounded-xl border border-white/15 bg-white/5 text-violet-300">
                            <IconDisc className="size-10" />
                          </div>
                        )}
                        <div className="space-y-0.5">
                          <p className="line-clamp-2 text-sm font-bold tracking-tight text-white">
                            {selectedStoryTrack?.title || "Select a track"}
                          </p>
                          <p className="text-[0.6875rem] font-medium text-violet-200/80">
                            {selectedStoryTrack?.artists?.join(" & ") || profile.stageName}
                          </p>
                        </div>
                      </div>

                      <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[0.65rem] font-semibold text-white/90 backdrop-blur-md">
                        {storyFooterOverride.trim() ||
                          (selectedStoryTrack
                            ? `${siteOrigin.replace(/^https?:\/\//, "")}/listen/${selectedStoryTrack.slug}`
                            : "Listen via Link in Bio")}
                      </span>
                    </div>
                  )}

                  {storySafeZoneVisible ? (
                    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                      <div className="flex h-[13%] items-center justify-center border-b border-dashed border-amber-400/70 bg-amber-500/15 text-[0.625rem] font-semibold tracking-wider text-amber-200 uppercase">
                        IG Header Safe Zone
                      </div>
                      <div className="flex h-[18%] items-center justify-center border-t border-dashed border-amber-400/70 bg-amber-500/15 text-[0.625rem] font-semibold tracking-wider text-amber-200 uppercase">
                        Reply &amp; Sticker Safe Zone
                      </div>
                    </div>
                  ) : null}
                </div>

                {latestStory ? (
                  <span className="font-mono text-[0.7rem] text-muted-foreground">
                    {latestStory.badgeText} · 1080×1920 PNG
                  </span>
                ) : (
                  <span className="text-[0.7rem] text-muted-foreground">
                    Click Generate to render crisp 1080×1920 PNG
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      ) : null}

      {/* ====================================================================
          SUB-TAB 4: SMART LINKS & COLLABORATORS
          ==================================================================== */}
      {currentSection === "links" ? (
        <section
          id={`${idPrefix}-rel-panel-links`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-rel-tab-links`}
          className="space-y-4 border border-border/75 bg-card/45 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
                <IconLink className="size-4 text-violet-300" />
                <span>Smart Links &amp; Collaborators ({catalog.length})</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                Every track automatically gets a mobile-first{" "}
                <code className="text-violet-300">/listen/&lt;slug&gt;</code> page (with countdown
                mode before release day) and powers AI collab tags &amp; free-download CTAs.
              </p>
            </div>
            <Button size="xs" variant="outline" onClick={() => setSection("tracks")}>
              <IconDisc className="size-3.5" />
              <span>Tracks &amp; Audio Brain</span>
            </Button>
          </div>

          {catalog.length > 0 ? (
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:max-w-xs">
                <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  aria-label="Filter smart links"
                  value={linksSearch}
                  onChange={(e) => setLinksSearch(e.target.value)}
                  placeholder="Search track, artist, @handle..."
                  className="h-9 w-full border border-border/80 bg-background/85 pr-3 pl-8 text-xs text-foreground focus-visible:border-violet-400 focus-visible:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", "All"],
                    ["upcoming", "Upcoming"],
                    ["free_bootleg", "Free Bootleg"],
                    ["needs_links", "Needs Links"],
                  ] as const
                ).map(([key, label]) => {
                  const active = linksFilter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setLinksFilter(key)}
                      className={cn(
                        "inline-flex min-h-8 cursor-pointer items-center border px-2.5 text-xs font-semibold transition-colors",
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/75 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {catalog.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-border/70 bg-background/40 px-4 py-8 text-center">
              <IconDisc className="size-6 text-muted-foreground" />
              <p className="text-sm font-semibold text-foreground">No tracks in catalog yet</p>
              <Button size="xs" onClick={handleSyncCatalog} disabled={syncingCatalog}>
                Import Catalog from lilsbd.com
              </Button>
            </div>
          ) : filteredSmartLinks.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-border/70 bg-background/40 px-4 py-8 text-center">
              <p className="text-sm font-semibold text-foreground">No matching tracks</p>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setLinksSearch("");
                  setLinksFilter("all");
                }}
              >
                Reset Filters
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-border/60 border border-border/75 bg-background/75">
              {filteredSmartLinks.map((track) => {
                const isFree = isTrackFreeBootleg(track);
                const phaseInfo = computeClientPhaseBadge(track.releaseDate, isFree, studioTz);
                const artists = track.artists?.length
                  ? track.artists
                  : [profile.stageName || "Artist"];
                const handles = track.collaboratorHandles ?? [];
                const smartUrl = isFree
                  ? `${siteOrigin}/download?track=${encodeURIComponent(track.slug)}`
                  : `${siteOrigin}/listen/${encodeURIComponent(track.slug)}`;
                const postCount = postCountByTrackId.get(track.id) ?? 0;
                const links = track.streamingLinks ?? {};
                const missingUrl = isFree
                  ? !links.soundcloud && !links.youtube
                  : !links.spotify && !links.preSaveUrl;

                const coverageItems = [
                  { key: "spotify", label: "Spotify", active: Boolean(links.spotify), Icon: IconBrandSpotify },
                  { key: "apple", label: "Apple Music", active: Boolean(links.appleMusic), Icon: IconBrandApple },
                  { key: "soundcloud", label: "SoundCloud", active: Boolean(links.soundcloud), Icon: IconBrandSoundcloud },
                  { key: "youtube", label: "YouTube", active: Boolean(links.youtube || links.youtubeMusic), Icon: IconBrandYoutube },
                ];

                return (
                  <div
                    key={track.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {track.artworkUrl ? (
                        <img
                          src={resolvePublicAssetUrl(track.artworkUrl)}
                          alt={track.title}
                          className="size-12 shrink-0 border border-border/80 object-cover"
                        />
                      ) : (
                        <div className="flex size-12 shrink-0 items-center justify-center border border-violet-400/35 bg-primary/15 text-violet-200">
                          <IconDisc className="size-5" />
                        </div>
                      )}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-foreground">
                            {track.title}
                          </span>
                          <Badge variant="outline" className={cn("text-xs", phaseInfo.toneClass)}>
                            {phaseInfo.label}
                          </Badge>
                          {isFree ? (
                            <Badge
                              variant="outline"
                              className="border-violet-400/45 bg-primary/15 text-xs text-violet-200"
                            >
                              Free Bootleg / Tool
                            </Badge>
                          ) : null}
                          {links.preSaveUrl ? (
                            <Badge
                              variant="outline"
                              className="border-amber-400/40 text-xs text-amber-200"
                            >
                              <IconClock className="mr-0.5 size-3" />
                              Pre-Save Set
                            </Badge>
                          ) : null}
                          {missingUrl ? (
                            <Badge
                              variant="outline"
                              className="border-rose-400/45 bg-rose-500/12 text-xs text-rose-200"
                            >
                              Missing Links
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <IconUsers className="size-3.5 text-violet-300/80" />
                            {artists.join(" & ")}
                          </span>
                          {handles.length > 0 ? (
                            <span className="font-mono text-violet-300">{handles.join(" ")}</span>
                          ) : null}
                          <span>• {formatStudioDateShort(track.releaseDate, studioTz)}</span>
                          <span>• {track.bpm ?? 200} BPM</span>
                          <span>
                            • {postCount} post{postCount === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <div className="inline-flex items-center gap-1 rounded-md border border-border/65 bg-card/70 px-1.5 py-0.5">
                            {coverageItems.map((cov) => (
                              <span
                                key={cov.key}
                                title={`${cov.label}: ${cov.active ? "Linked" : "Missing"}`}
                                className={cn(
                                  "inline-flex items-center",
                                  cov.active ? "text-violet-300" : "text-muted-foreground/30",
                                )}
                              >
                                <cov.Icon className="size-3.5" />
                              </span>
                            ))}
                          </div>
                          <code className="max-w-[260px] truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground">
                            {smartUrl.replace(/^https?:\/\//, "")}
                          </code>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => handleCopySmartLink(track.slug, isFree)}
                      >
                        {copiedSlug === track.slug ? (
                          <>
                            <IconCheck className="size-3.5 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <IconCopy className="size-3.5" />
                            <span>{isFree ? "Copy DL Link" : "Copy Smart Link"}</span>
                          </>
                        )}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        nativeButton={false}
                        render={<a href={smartUrl} target="_blank" rel="noreferrer" />}
                      >
                        <span>{isFree ? "Open DL" : "Open /listen"}</span>
                        <IconExternalLink className="size-3.5" />
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setEditingTrack(track);
                          setTrackEditorExpandLinks(true);
                          setTrackEditorOpen(true);
                        }}
                      >
                        <IconEdit className="size-3.5" />
                        <span>Collabs &amp; Links</span>
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => openCreateRollout(track)}
                      >
                        <IconRocket className="size-3.5 text-violet-300" />
                        <span>Rollout</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* ====================================================================
          SUB-TAB 5: DJ, LABEL & CURATOR PROMO KITS
          ==================================================================== */}
      {currentSection === "promos" ? (
        <div
          id={`${idPrefix}-rel-panel-promos`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-rel-tab-promos`}
        >
          <PromoKitManager
            catalog={catalog}
            campaigns={campaigns}
            promoKits={promoKits}
            studioTz={studioTz}
            onRefresh={onRefresh}
          />
        </div>
      ) : null}

      {/* Dialog: Create Release Rollout (REC-02, REC-44) */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="max-w-lg border-border/80 bg-card text-foreground">
          <DialogHeader>
            <DialogTitle>Plan Release Rollout</DialogTitle>
            <DialogDescription>
              Generates phase-aware rollout posts &amp; checklist synced to your release date (
              {studioTz}).
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateRollout} className="space-y-3 py-1">
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-rollout-track`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Track
              </label>
              <StudioSelect
                id={`${idPrefix}-rollout-track`}
                value={rolloutTrackId}
                onChange={(e) => handleSelectRolloutTrack(e.target.value)}
              >
                <option value="">Custom / Standalone Release</option>
                {catalog.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                    {isTrackFreeBootleg(t) ? " [Free DL]" : ""}
                  </option>
                ))}
              </StudioSelect>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label
                  htmlFor={`${idPrefix}-rollout-title`}
                  className="block text-xs font-semibold text-muted-foreground"
                >
                  Campaign Title *
                </label>
                <input
                  id={`${idPrefix}-rollout-title`}
                  type="text"
                  required
                  value={rolloutTitle}
                  onChange={(e) => {
                    setRolloutTitle(e.target.value);
                    setRolloutDirty(true);
                  }}
                  placeholder="e.g. PHONKYZAAG Release Rollout"
                  className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={`${idPrefix}-rollout-date`}
                  className="block text-xs font-semibold text-muted-foreground"
                >
                  Release Date *
                </label>
                <input
                  id={`${idPrefix}-rollout-date`}
                  type="date"
                  required
                  value={rolloutDate}
                  onChange={(e) => {
                    setRolloutDate(e.target.value);
                    setRolloutDirty(true);
                  }}
                  className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground">
                Rollout Blueprint
              </span>
              <div className="grid gap-1.5">
                {ROLLOUT_TYPES.map((rt) => (
                  <button
                    key={rt.value}
                    type="button"
                    aria-pressed={rolloutType === rt.value}
                    onClick={() => {
                      setRolloutType(rt.value);
                      setRolloutDirty(true);
                    }}
                    className={cn(
                      "cursor-pointer border p-2.5 text-left transition-colors",
                      rolloutType === rt.value
                        ? "border-violet-400 bg-primary/15"
                        : "border-border/70 bg-background/60 hover:border-border",
                    )}
                  >
                    <p className="text-xs font-bold text-foreground">{rt.label}</p>
                    <p className="text-xs text-muted-foreground">{rt.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-rollout-notes`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Notes (optional)
              </label>
              <input
                id={`${idPrefix}-rollout-notes`}
                type="text"
                value={rolloutNotes}
                onChange={(e) => {
                  setRolloutNotes(e.target.value);
                  setRolloutDirty(true);
                }}
                placeholder="Label, pre-save notes, collab coordination..."
                className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={creatingRollout}>
                {creatingRollout ? (
                  <>
                    <IconLoader2 className="size-4 animate-spin" />
                    <span>Creating...</span>
                  </>
                ) : (
                  <>
                    <IconRocket className="size-4" />
                    <span>Generate Rollout</span>
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: Edit Rollout Details (REC-45) */}
      <Dialog
        open={Boolean(editingCampaign)}
        onOpenChange={(open) => {
          if (!open) setEditingCampaign(null);
        }}
      >
        <DialogContent className="max-w-md border-border/80 bg-card text-foreground">
          <DialogHeader>
            <DialogTitle>Edit Rollout Details</DialogTitle>
            <DialogDescription>
              Update the rollout title, target release date, or coordination notes.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveCampaignDetails} className="space-y-3 py-1">
            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-edit-camp-title`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Campaign Title *
              </label>
              <input
                id={`${idPrefix}-edit-camp-title`}
                type="text"
                required
                value={editCampTitle}
                onChange={(e) => {
                  setEditCampTitle(e.target.value);
                  setEditCampDirty(true);
                }}
                className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-edit-camp-date`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Release Date *
              </label>
              <input
                id={`${idPrefix}-edit-camp-date`}
                type="date"
                required
                value={editCampDate}
                onChange={(e) => {
                  setEditCampDate(e.target.value);
                  setEditCampDirty(true);
                }}
                className="h-9 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${idPrefix}-edit-camp-notes`}
                className="block text-xs font-semibold text-muted-foreground"
              >
                Notes
              </label>
              <textarea
                id={`${idPrefix}-edit-camp-notes`}
                rows={3}
                value={editCampNotes}
                onChange={(e) => {
                  setEditCampNotes(e.target.value);
                  setEditCampDirty(true);
                }}
                placeholder="Label deadlines, collab coordination, pre-save link notes..."
                className="w-full border border-border/75 bg-background p-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setEditingCampaign(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={savingCampaignDetails}>
                {savingCampaignDetails ? (
                  <IconLoader2 className="size-4 animate-spin" />
                ) : (
                  <IconCheck className="size-4" />
                )}
                <span>Save Rollout</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Unified Add / Edit Track & Smart Links Modal */}
      <UnifiedTrackEditorModal
        open={trackEditorOpen}
        onOpenChange={setTrackEditorOpen}
        editingItem={editingTrack}
        profile={profile}
        defaultExpandLinks={trackEditorExpandLinks}
        onSaved={onRefresh}
      />

      {/* Confirm Publish IG Story Now (REC-43) */}
      <ConfirmActionDialog
        open={confirmPublishStoryOpen}
        onOpenChange={setConfirmPublishStoryOpen}
        title="Publish Instagram Story now?"
        description={`This will immediately publish "${selectedStoryTrack?.title ?? "Release"} (${latestStory?.badgeText ?? ""})" live to ${igConnection?.accountName ?? "Instagram Stories"}.`}
        confirmLabel="Publish Live Now"
        variant="default"
        isPending={publishingStory}
        onConfirm={handlePublishStoryNow}
      />

      {/* Dialog: 1-Click Auto-Fill Empty Rollout Posts */}
      <Dialog
        open={Boolean(autoFillTarget)}
        onOpenChange={(open) => {
          if (!open && !isAutoFilling) setAutoFillTarget(null);
        }}
      >
        <DialogContent className="max-w-md border-border bg-card text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base">Auto-Fill Release Rollout</DialogTitle>
            <DialogDescription className="text-xs">
              Automatically render videos for {autoFillTarget?.emptyCount ?? 0} empty rollout
              post{(autoFillTarget?.emptyCount ?? 0) === 1 ? "" : "s"} in &ldquo;
              {autoFillTarget?.campaign.title ?? ""}&rdquo; across distinct drops.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                aria-pressed={autoFillSource === "visualizer"}
                onClick={() => setAutoFillSource("visualizer")}
                className={cn(
                  "cursor-pointer rounded-[4px] border p-3 text-left transition-colors",
                  autoFillSource === "visualizer"
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-well text-muted-foreground hover:text-foreground",
                )}
              >
                <p className="text-xs font-semibold text-foreground">Audio Visualizer (9:16)</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Zero footage required — beat-reactive cover art &amp; waveform.
                </p>
              </button>
              <button
                type="button"
                aria-pressed={autoFillSource === "vault"}
                disabled={brollClips.length === 0}
                onClick={() => setAutoFillSource("vault")}
                className={cn(
                  "cursor-pointer rounded-[4px] border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  autoFillSource === "vault"
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-well text-muted-foreground hover:text-foreground",
                )}
              >
                <p className="text-xs font-semibold text-foreground">
                  B-Roll Vault ({brollClips.length} clip{brollClips.length === 1 ? "" : "s"})
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Anti-repeat Vault clips synced to each rollout drop.
                </p>
              </button>
            </div>

            {autoFillSource === "visualizer" ? (
              <div className="space-y-1">
                <label
                  htmlFor={`${idPrefix}-autofill-tpl`}
                  className="block text-xs font-medium text-muted-foreground"
                >
                  Visualizer Style
                </label>
                <StudioSelect
                  id={`${idPrefix}-autofill-tpl`}
                  value={autoFillTemplate}
                  onChange={(e) => setAutoFillTemplate(e.target.value as VisualizerTemplate)}
                >
                  <option value="pulse_cover">Pulse Cover (Artwork + Spectrum)</option>
                  <option value="vinyl_spin">Vinyl Spin (Rotating Disc)</option>
                  <option value="kinetic_drop_card">Pressing Sheet Card (Editorial Waveform)</option>
                </StudioSelect>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isAutoFilling}
              onClick={() => setAutoFillTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isAutoFilling || !autoFillTarget}
              onClick={async () => {
                if (!autoFillTarget) return;
                setIsAutoFilling(true);
                try {
                  const res = await autoFillCampaignPostsServerFn({
                    data: {
                      campaignId: autoFillTarget.campaign.id,
                      source: autoFillSource,
                      visualizerTemplate: autoFillTemplate,
                      preset: profile.defaultEditPreset ?? "punchy",
                    },
                  });
                  toast.success(
                    `Queued ${res.filledCount} rollout render${res.filledCount === 1 ? "" : "s"}`,
                    {
                      description:
                        "Track live progress in Review Inbox as each post finishes rendering.",
                    },
                  );
                  setAutoFillTarget(null);
                  await onRefresh();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not auto-fill rollout");
                } finally {
                  setIsAutoFilling(false);
                }
              }}
            >
              {isAutoFilling ? <IconLoader2 className="size-3.5 animate-spin" /> : null}
              <span>Auto-Fill Rollout</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Batch-Film Rollout Camera Session */}
      {batchFilmSession ? (
        <InAppCameraStudio
          track={batchFilmSession.track}
          defaultCreatorMic={false}
          preset={profile.defaultEditPreset ?? "punchy"}
          multiFileBehavior="separate"
          uploadStatusText={batchUploadStatus}
          batchRolloutItems={batchFilmSession.items}
          onSubmitBatchRollout={async (captured) => {
            try {
              for (let i = 0; i < captured.length; i++) {
                const entry = captured[i]!;
                setBatchUploadStatus(
                  `Uploading rollout shot ${i + 1}/${captured.length}...`,
                );
                const file = new File([entry.take.blob], entry.take.fileName, {
                  type: entry.take.blob.type || "video/mp4",
                });
                const up = await uploadMediaWithOptimization<{
                  storageKey: string;
                  fileName?: string;
                  sizeBytes?: number;
                  durationSec?: number;
                  width?: number | null;
                  height?: number | null;
                  fps?: number | null;
                }>({
                  file,
                  purpose: "raw",
                  clientDurationSec: entry.take.durationSec,
                });
                await createAutoEditPostServerFn({
                  data: {
                    catalogItemId: batchFilmSession.track.id,
                    existingPostId: entry.postId,
                    rawClips: [
                      {
                        storageKey: up.storageKey,
                        fileName: up.fileName ?? file.name,
                        sizeBytes: up.sizeBytes ?? file.size,
                        durationSec: up.durationSec ?? entry.take.durationSec,
                        width: up.width ?? entry.take.width ?? null,
                        height: up.height ?? entry.take.height ?? null,
                        fps: up.fps ?? null,
                        detectedOffsetSec: entry.take.detectedOffsetSec,
                        syncConfidence: 1,
                      },
                    ],
                    preset: profile.defaultEditPreset ?? "punchy",
                  },
                });
              }
              toast.success(
                `Queued ${captured.length} batch-filmed rollout cut${captured.length === 1 ? "" : "s"} for Auto-Edit!`,
              );
              await onRefresh();
            } finally {
              setBatchUploadStatus(null);
            }
          }}
          onSubmitTakes={async () => {}}
          onClose={() => {
            setBatchUploadStatus(null);
            setBatchFilmSession(null);
          }}
        />
      ) : null}

      {/* Confirm Delete Campaign with Dual-Option Choice (REC-45) */}
      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete Release Rollout?"
        description={`Choose whether to delete "${deleteTarget?.title ?? ""}" along with its unposted drafts, or keep all drafts in your Review Inbox / Queue. Already-published posts are always preserved.`}
        confirmLabel="Delete Rollout & Unposted Drafts"
        variant="destructive"
        isPending={deletingCampaign}
        onConfirm={() => handleDeleteCampaign(true)}
        secondaryAction={{
          label: "Keep Drafts & Delete Rollout",
          variant: "outline",
          onClick: () => handleDeleteCampaign(false),
        }}
      />
    </div>
  );
}
