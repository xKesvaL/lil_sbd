import {
  IconBrandInstagram,
  IconCalendarEvent,
  IconCheck,
  IconClock,
  IconCopy,
  IconDisc,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconLink,
  IconLoader2,
  IconPhotoSpark,
  IconPlus,
  IconRefresh,
  IconRocket,
  IconSend,
  IconTrash,
  IconUsers,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog";
import { Switch } from "#/components/ui/switch";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  CampaignType,
  GeneratedStoryAsset,
  ReleaseCampaignRecord,
  SocialPostRecord,
} from "#/db/schema";
import { cn } from "#/lib/utils";
import {
  deleteCampaignServerFn,
  generatePromoStoryCardServerFn,
  generateReleaseCampaignServerFn,
  publishPromoStoryToInstagramServerFn,
  syncLilSbdCatalogServerFn,
  toggleCampaignChecklistItemServerFn,
  updateCampaignStatusServerFn,
  updateTrackReleaseMetaServerFn,
} from "#/server/socials";
import type { SafeSocialConnection } from "./social-constants";
import { ConfirmActionDialog, StudioSelect } from "./studio-ui";

interface ReleasesTabProps {
  profile: ArtistProfileRecord;
  catalog: ArtistCatalogItemRecord[];
  campaigns: ReleaseCampaignRecord[];
  posts: SocialPostRecord[];
  connections: SafeSocialConnection[];
  onRefresh: () => Promise<void>;
}

type PromoStoryTheme = "dark_purple" | "minimal_dark" | "raw_violet";

const BADGE_PRESETS = [
  { value: "", label: "Auto (from Release Date)" },
  { value: "OUT NOW", label: "OUT NOW" },
  { value: "3 DAYS", label: "3 DAYS" },
  { value: "TOMORROW", label: "TOMORROW" },
  { value: "FREE DL", label: "FREE DL" },
  { value: "NEW ID", label: "NEW ID" },
];

const STORY_THEMES: Array<{ value: PromoStoryTheme; label: string }> = [
  { value: "dark_purple", label: "Dark Purple (Signature)" },
  { value: "minimal_dark", label: "Minimal Obsidian" },
  { value: "raw_violet", label: "Raw Violet Contrast" },
];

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

function formatDateShort(dateLike: Date | string): string {
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function toDateInputValue(dateLike: Date | string): string {
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function toDateTimeLocalValue(dateLike: Date | string, defaultHour = 18): string {
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) {
    const now = new Date(Date.now() + 3600_000);
    return now.toISOString().slice(0, 16);
  }
  const copy = new Date(d);
  copy.setHours(defaultHour, 0, 0, 0);
  const offset = copy.getTimezoneOffset();
  const local = new Date(copy.getTime() - offset * 60_000);
  return local.toISOString().slice(0, 16);
}

function isTrackFreeBootleg(track: ArtistCatalogItemRecord): boolean {
  if (track.isFreeDownload) return true;
  const links = track.streamingLinks ?? {};
  return !links.spotify && !links.appleMusic && Boolean(links.soundcloud || links.youtube);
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

function computeClientPhaseBadge(releaseDate: Date | string, isFree: boolean): {
  label: string;
  toneClass: string;
} {
  const rel = new Date(releaseDate);
  const now = new Date();
  const relDay = Date.UTC(rel.getUTCFullYear(), rel.getUTCMonth(), rel.getUTCDate());
  const nowDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const diffDays = Math.round((relDay - nowDay) / 86_400_000);

  if (diffDays >= 4) {
    return {
      label: `Teaser • T-${diffDays}d`,
      toneClass: "border-violet-400/45 bg-primary/15 text-violet-200",
    };
  }
  if (diffDays >= 1) {
    return {
      label: diffDays === 1 ? "Drops Tomorrow" : `Countdown • ${diffDays}d`,
      toneClass: "border-amber-500/45 bg-amber-500/15 text-amber-200",
    };
  }
  if (diffDays === 0) {
    return {
      label: isFree ? "Release Day • Free DL" : "Release Day • Out Now",
      toneClass: "border-emerald-400/50 bg-emerald-500/20 text-emerald-200",
    };
  }
  return {
    label: isFree ? "Free DL Live" : "Released",
    toneClass: "border-emerald-500/35 bg-emerald-500/10 text-emerald-300",
  };
}

export function ReleasesTab({
  profile,
  catalog,
  campaigns,
  posts,
  connections,
  onRefresh,
}: ReleasesTabProps) {
  const siteOrigin = useMemo(
    () => getBaseSiteOrigin(profile.defaultBioLink),
    [profile.defaultBioLink],
  );
  const igConnection = connections.find((c) => c.platform === "instagram_reels") ?? null;

  // Sync catalog state
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  // Create Rollout Dialog state
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [rolloutTrackId, setRolloutTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [rolloutType, setRolloutType] = useState<CampaignType>("single_release");
  const [rolloutTitle, setRolloutTitle] = useState("");
  const [rolloutDate, setRolloutDate] = useState(() => {
    const nextWeek = new Date(Date.now() + 10 * 86_400_000);
    return nextWeek.toISOString().slice(0, 10);
  });
  const [rolloutNotes, setRolloutNotes] = useState("");
  const [creatingRollout, setCreatingRollout] = useState(false);

  // Delete campaign confirmation
  const [deleteTarget, setDeleteTarget] = useState<ReleaseCampaignRecord | null>(null);
  const [deletingCampaign, setDeletingCampaign] = useState(false);

  // Promo Story Studio state
  const [storyTrackId, setStoryTrackId] = useState<string>(catalog[0]?.id ?? "");
  const [storyCampaignId, setStoryCampaignId] = useState<string>("");
  const [storyBadgePreset, setStoryBadgePreset] = useState<string>("");
  const [storyCustomBadge, setStoryCustomBadge] = useState<string>("");
  const [storyTheme, setStoryTheme] = useState<PromoStoryTheme>("dark_purple");
  const [storyFooterOverride, setStoryFooterOverride] = useState<string>("");
  const [generatingStory, setGeneratingStory] = useState(false);
  const [latestStory, setLatestStory] = useState<GeneratedStoryAsset | null>(null);
  const [publishingStory, setPublishingStory] = useState(false);
  const [storyScheduleInput, setStoryScheduleInput] = useState<string>(() =>
    toDateTimeLocalValue(new Date(Date.now() + 24 * 3600_000), 18),
  );
  const [schedulingStory, setSchedulingStory] = useState(false);

  // Track Release & Collab Editor Dialog
  const [editingTrack, setEditingTrack] = useState<ArtistCatalogItemRecord | null>(null);
  const [editReleaseDate, setEditReleaseDate] = useState("");
  const [editArtistsText, setEditArtistsText] = useState("");
  const [editHandlesText, setEditHandlesText] = useState("");
  const [editIsFreeDownload, setEditIsFreeDownload] = useState(false);
  const [editPreSaveUrl, setEditPreSaveUrl] = useState("");
  const [editSpotifyUrl, setEditSpotifyUrl] = useState("");
  const [editSoundcloudUrl, setEditSoundcloudUrl] = useState("");
  const [editYoutubeMusicUrl, setEditYoutubeMusicUrl] = useState("");
  const [editAppleMusicUrl, setEditAppleMusicUrl] = useState("");
  const [editYoutubeUrl, setEditYoutubeUrl] = useState("");
  const [savingTrackMeta, setSavingTrackMeta] = useState(false);

  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  const selectedStoryTrack = catalog.find((t) => t.id === storyTrackId) ?? catalog[0] ?? null;

  // Keep selected story track in sync when catalog populates or changes
  useEffect(() => {
    if ((!storyTrackId || !catalog.some((t) => t.id === storyTrackId)) && catalog[0]) {
      setStoryTrackId(catalog[0].id);
    }
  }, [catalog, storyTrackId]);

  const openCreateRollout = (preselectTrack?: ArtistCatalogItemRecord) => {
    const track = preselectTrack ?? catalog[0] ?? null;
    if (track) {
      setRolloutTrackId(track.id);
      setRolloutTitle(`${track.title} Release Rollout`);
      setRolloutDate(toDateInputValue(track.releaseDate));
      setRolloutType(isTrackFreeBootleg(track) ? "free_bootleg_drop" : "single_release");
    } else {
      setRolloutTrackId("");
      setRolloutTitle("");
      setRolloutDate(new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10));
      setRolloutType("single_release");
    }
    setRolloutNotes("");
    setCreateDialogOpen(true);
  };

  const handleSelectRolloutTrack = (nextId: string) => {
    setRolloutTrackId(nextId);
    const track = catalog.find((t) => t.id === nextId);
    if (track) {
      setRolloutTitle(`${track.title} Release Rollout`);
      setRolloutDate(toDateInputValue(track.releaseDate));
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

  const handleCreateRollout = async () => {
    if (!rolloutTitle.trim()) {
      toast.error("Enter a campaign title.");
      return;
    }
    setCreatingRollout(true);
    try {
      const res = await generateReleaseCampaignServerFn({
        data: {
          catalogItemId: rolloutTrackId || null,
          campaignType: rolloutType,
          title: rolloutTitle.trim(),
          releaseDate: `${rolloutDate}T18:00:00.000Z`,
          notes: rolloutNotes.trim() || undefined,
        },
      });
      setCreateDialogOpen(false);
      await onRefresh();
      toast.success(`Rollout created with ${res.generatedPostsCount} phase-aware scheduled slots.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create rollout.");
    } finally {
      setCreatingRollout(false);
    }
  };

  const handleToggleChecklist = async (campaignId: string, itemId: string, completed: boolean) => {
    try {
      await toggleCampaignChecklistItemServerFn({
        data: { campaignId, itemId, completed },
      });
      await onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update checklist.");
    }
  };

  const handleUpdateCampaignStatus = async (
    campaignId: string,
    status: "planning" | "active" | "completed",
  ) => {
    try {
      await updateCampaignStatusServerFn({ data: { campaignId, status } });
      await onRefresh();
      toast.success(`Campaign marked as ${status}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update status.");
    }
  };

  const handleDeleteCampaign = async (deletePosts: boolean) => {
    if (!deleteTarget) return;
    setDeletingCampaign(true);
    try {
      await deleteCampaignServerFn({ data: { id: deleteTarget.id, deletePosts } });
      setDeleteTarget(null);
      await onRefresh();
      toast.success("Campaign removed.");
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
    setGeneratingStory(true);
    try {
      const badgeText = storyCustomBadge.trim() || storyBadgePreset || undefined;
      const res = await generatePromoStoryCardServerFn({
        data: {
          catalogItemId: targetTrackId,
          campaignId: overrideCampaignId ?? (storyCampaignId || null),
          badgeText,
          footerText: storyFooterOverride.trim() || undefined,
          themeVariant: storyTheme,
        },
      });
      setLatestStory(res.asset);
      const track = catalog.find((t) => t.id === targetTrackId);
      if (track) {
        setStoryScheduleInput(toDateTimeLocalValue(track.releaseDate, 18));
      }
      await onRefresh();
      toast.success(`Generated 1080×1920 Promo Story (${res.asset.badgeText}).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Story generation failed.");
    } finally {
      setGeneratingStory(false);
    }
  };

  const handlePublishStoryNow = async (asset: GeneratedStoryAsset, campaignId?: string) => {
    if (!igConnection) {
      toast.error("Connect Instagram Business in Settings first.");
      return;
    }
    setPublishingStory(true);
    try {
      await publishPromoStoryToInstagramServerFn({
        data: {
          imageUrl: asset.url,
          title: `${selectedStoryTrack?.title || "Release"} — ${asset.badgeText} IG Story`,
          catalogItemId: selectedStoryTrack?.id ?? null,
          campaignId: campaignId ?? (storyCampaignId || null),
          storyAssetId: asset.id,
        },
      });
      await onRefresh();
      toast.success("Published directly to Instagram Stories!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "IG Story publish failed.");
    } finally {
      setPublishingStory(false);
    }
  };

  const handleScheduleStory = async (asset: GeneratedStoryAsset, campaignId?: string) => {
    if (!igConnection) {
      toast.error("Connect Instagram Business in Settings first.");
      return;
    }
    if (!storyScheduleInput) {
      toast.error("Pick a date & time to schedule the Story.");
      return;
    }
    setSchedulingStory(true);
    try {
      const scheduledIso = new Date(storyScheduleInput).toISOString();
      await publishPromoStoryToInstagramServerFn({
        data: {
          imageUrl: asset.url,
          title: `${selectedStoryTrack?.title || "Release"} — ${asset.badgeText} IG Story`,
          catalogItemId: selectedStoryTrack?.id ?? null,
          campaignId: campaignId ?? (storyCampaignId || null),
          storyAssetId: asset.id,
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

  const openTrackMetaEditor = (track: ArtistCatalogItemRecord) => {
    setEditingTrack(track);
    setEditReleaseDate(toDateInputValue(track.releaseDate));
    setEditArtistsText((track.artists?.length ? track.artists : ["LIL SBD"]).join(", "));
    setEditHandlesText((track.collaboratorHandles ?? []).join(", "));
    setEditIsFreeDownload(isTrackFreeBootleg(track));
    setEditPreSaveUrl(track.streamingLinks?.preSaveUrl ?? "");
    setEditSpotifyUrl(track.streamingLinks?.spotify ?? "");
    setEditSoundcloudUrl(track.streamingLinks?.soundcloud ?? "");
    setEditYoutubeMusicUrl(track.streamingLinks?.youtubeMusic ?? "");
    setEditAppleMusicUrl(track.streamingLinks?.appleMusic ?? "");
    setEditYoutubeUrl(track.streamingLinks?.youtube ?? "");
  };

  const handleSaveTrackMeta = async () => {
    if (!editingTrack) return;
    setSavingTrackMeta(true);
    try {
      await updateTrackReleaseMetaServerFn({
        data: {
          catalogItemId: editingTrack.id,
          releaseDate: `${editReleaseDate}T00:00:00.000Z`,
          artists: editArtistsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          collaboratorHandles: editHandlesText
            .split(/[,\s]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          isFreeDownload: editIsFreeDownload,
          preSaveUrl: editPreSaveUrl,
          spotify: editSpotifyUrl,
          soundcloud: editSoundcloudUrl,
          youtubeMusic: editYoutubeMusicUrl,
          appleMusic: editAppleMusicUrl,
          youtube: editYoutubeUrl,
        },
      });
      setEditingTrack(null);
      await onRefresh();
      toast.success("Updated release metadata, collaborator handles & Smart Link.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save track metadata.");
    } finally {
      setSavingTrackMeta(false);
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

  const activeCampaignsCount = campaigns.filter((c) => c.status !== "completed").length;

  return (
    <div className="space-y-6">
      {/* Header / Summary */}
      <section className="space-y-4 border border-violet-400/35 bg-card/55 p-4 backdrop-blur-md sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="border-violet-400/45 bg-primary/20 text-[0.68rem] text-violet-200">
                Release Hub
              </Badge>
              <span className="text-xs text-muted-foreground">
                {activeCampaignsCount} active rollout{activeCampaignsCount === 1 ? "" : "s"} •{" "}
                {catalog.length} live Smart Link{catalog.length === 1 ? "" : "s"}
              </span>
            </div>
            <h2 className="text-lg font-bold tracking-tight text-foreground sm:text-xl">
              Release Rollouts, Smart Links &amp; 9:16 IG Stories
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
              Plan phase-aware rollouts (Gemini never says &ldquo;Out now&rdquo; before release day
              and automatically tags collaborators &amp; free bootleg links), share built-in{" "}
              <code className="text-violet-300">/listen/&lt;slug&gt;</code> fan links, and generate
              or publish 1080×1920 IG Story cards.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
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
            <Button size="xs" onClick={() => openCreateRollout()}>
              <IconPlus className="size-3.5" />
              <span>New Release Rollout</span>
            </Button>
          </div>
        </div>
      </section>

      {/* Main 2-Column Top Grid: Release Rollouts + 9:16 Promo Story Studio */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        {/* Section A: Release Rollout Planner */}
        <section className="space-y-4 border border-border/75 bg-card/45 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
                <IconCalendarEvent className="size-4 text-violet-300" />
                <span>Release Rollout Planner</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                Structured Teaser → Countdown → Release Day → Post-Release timelines synced to your
                track dates.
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
                const track = catalog.find((t) => t.id === camp.catalogItemId) ?? null;
                const campPosts = posts
                  .filter((p) => p.campaignId === camp.id)
                  .sort(
                    (a, b) =>
                      new Date(a.scheduledFor ?? a.createdAt).getTime() -
                      new Date(b.scheduledFor ?? b.createdAt).getTime(),
                  );
                const phaseInfo = computeClientPhaseBadge(
                  camp.releaseDate,
                  camp.campaignType === "free_bootleg_drop" ||
                    (track ? isTrackFreeBootleg(track) : false),
                );
                const checklist = camp.checklist ?? [];
                const completedCount = checklist.filter((c) => c.completed).length;

                return (
                  <div
                    key={camp.id}
                    className="space-y-3 border border-border/80 bg-background/75 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {track?.artworkUrl ? (
                          <img
                            src={track.artworkUrl}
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
                            <Badge variant="outline" className={cn("text-[0.64rem]", phaseInfo.toneClass)}>
                              {phaseInfo.label}
                            </Badge>
                            {camp.status === "completed" ? (
                              <Badge
                                variant="outline"
                                className="border-border bg-muted/40 text-[0.62rem] text-muted-foreground"
                              >
                                Completed
                              </Badge>
                            ) : null}
                          </div>
                          <p className="text-[0.72rem] text-muted-foreground">
                            Release: <strong className="text-foreground">{formatDateShort(camp.releaseDate)}</strong> •{" "}
                            {campPosts.length} planned post{campPosts.length === 1 ? "" : "s"}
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
                            onClick={() => {
                              setStoryTrackId(track.id);
                              setStoryCampaignId(camp.id);
                              void handleGenerateStory(track.id, camp.id);
                            }}
                          >
                            <IconPhotoSpark className="size-3.5" />
                            <span>Story Card</span>
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            handleUpdateCampaignStatus(
                              camp.id,
                              camp.status === "completed" ? "active" : "completed",
                            )
                          }
                        >
                          <IconCheck className="size-3.5" />
                          <span>{camp.status === "completed" ? "Reopen" : "Complete"}</span>
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(camp)}
                          title="Delete campaign"
                        >
                          <IconTrash className="size-3.5" />
                        </Button>
                      </div>
                    </div>

                    {/* Interactive Checklist */}
                    {checklist.length > 0 ? (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <p className="text-[0.66rem] font-semibold uppercase tracking-wider text-muted-foreground">
                          Rollout Checklist
                        </p>
                        <div className="grid gap-1.5">
                          {checklist.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                handleToggleChecklist(camp.id, item.id, !item.completed)
                              }
                              className={cn(
                                "flex items-center gap-2 border px-2.5 py-1.5 text-left text-xs transition-colors",
                                item.completed
                                  ? "border-emerald-500/30 bg-emerald-500/8 text-muted-foreground line-through"
                                  : "border-border/65 bg-card/50 text-foreground hover:border-violet-400/50",
                              )}
                            >
                              <span
                                className={cn(
                                  "flex size-4 shrink-0 items-center justify-center border",
                                  item.completed
                                    ? "border-emerald-400 bg-emerald-500/20 text-emerald-300"
                                    : "border-border/80 bg-background",
                                )}
                              >
                                {item.completed ? <IconCheck className="size-3" /> : null}
                              </span>
                              <span className="min-w-0 flex-1 truncate">{item.label}</span>
                              <span className="shrink-0 font-mono text-[0.64rem] text-muted-foreground">
                                {item.dayOffset === 0
                                  ? "T-0"
                                  : item.dayOffset > 0
                                    ? `T+${item.dayOffset}d`
                                    : `T${item.dayOffset}d`}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Linked Timeline Posts */}
                    {campPosts.length > 0 ? (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <div className="flex items-center justify-between">
                          <p className="text-[0.66rem] font-semibold uppercase tracking-wider text-muted-foreground">
                            Scheduled Rollout Posts ({campPosts.length})
                          </p>
                          <Link
                            to="/admin/socials/queue"
                            className="text-[0.68rem] text-violet-300 hover:underline"
                          >
                            Open Queue →
                          </Link>
                        </div>
                        <div className="divide-y divide-border/50 border border-border/65 bg-card/35">
                          {campPosts.map((p) => (
                            <div
                              key={p.id}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[0.72rem]"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium text-foreground">{p.title}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <Badge variant="outline" className="text-[0.6rem] capitalize">
                                  {p.status}
                                </Badge>
                                <span className="font-mono text-[0.64rem] text-muted-foreground">
                                  {p.scheduledFor ? formatDateShort(p.scheduledFor) : "Unscheduled"}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {/* Saved Story Assets on Campaign */}
                    {(camp.storyAssets?.length ?? 0) > 0 ? (
                      <div className="space-y-1.5 border-t border-border/55 pt-3">
                        <p className="text-[0.66rem] font-semibold uppercase tracking-wider text-muted-foreground">
                          Saved Promo Stories ({camp.storyAssets.length})
                        </p>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {camp.storyAssets.map((asset) => (
                            <button
                              key={asset.id}
                              type="button"
                              onClick={() => {
                                setLatestStory(asset);
                                if (track) setStoryTrackId(track.id);
                                setStoryCampaignId(camp.id);
                              }}
                              className="group relative w-16 shrink-0 overflow-hidden border border-border/75 bg-black transition-colors hover:border-violet-400"
                            >
                              <img
                                src={asset.url}
                                alt={asset.badgeText}
                                className="aspect-[9/16] w-full object-cover"
                              />
                              <span className="absolute inset-x-0 bottom-0 truncate bg-black/80 px-1 py-0.5 text-[0.55rem] font-semibold text-white">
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

        {/* Section B: 9:16 Promo Story Card Studio + IG Story Publishing */}
        <section className="space-y-4 border border-border/75 bg-card/45 p-4 sm:p-5">
          <div>
            <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
              <IconPhotoSpark className="size-4 text-violet-300" />
              <span>9:16 Promo Story Studio</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Generate crisp 1080×1920 dark-purple IG Story cards from track artwork, download PNG,
              or publish/schedule straight to Instagram Stories.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_175px]">
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-[0.7rem] font-semibold text-muted-foreground">Track</label>
                <StudioSelect
                  value={storyTrackId || (catalog[0]?.id ?? "")}
                  onChange={(e) => setStoryTrackId(e.target.value)}
                  disabled={catalog.length === 0}
                >
                  {catalog.length === 0 ? (
                    <option value="">No tracks synced yet</option>
                  ) : (
                    catalog.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                        {t.bpm ? ` (${t.bpm} BPM)` : ""}
                      </option>
                    ))
                  )}
                </StudioSelect>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-[0.7rem] font-semibold text-muted-foreground">
                    Release Badge
                  </label>
                  <StudioSelect
                    value={storyBadgePreset}
                    onChange={(e) => {
                      setStoryBadgePreset(e.target.value);
                      setStoryCustomBadge("");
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
                  <label className="text-[0.7rem] font-semibold text-muted-foreground">
                    Visual Style
                  </label>
                  <StudioSelect
                    value={storyTheme}
                    onChange={(e) => setStoryTheme(e.target.value as PromoStoryTheme)}
                  >
                    {STORY_THEMES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </StudioSelect>
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-[0.7rem] font-semibold text-muted-foreground">
                    Custom Badge (optional)
                  </label>
                  <input
                    type="text"
                    value={storyCustomBadge}
                    onChange={(e) => setStoryCustomBadge(e.target.value)}
                    placeholder="e.g. OUT FRIDAY"
                    maxLength={28}
                    className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs text-foreground outline-none focus:border-violet-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[0.7rem] font-semibold text-muted-foreground">
                    Footer Link Text (optional)
                  </label>
                  <input
                    type="text"
                    value={storyFooterOverride}
                    onChange={(e) => setStoryFooterOverride(e.target.value)}
                    placeholder={
                      selectedStoryTrack
                        ? `lilsbd.com/listen/${selectedStoryTrack.slug}`
                        : "lilsbd.com"
                    }
                    maxLength={46}
                    className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs text-foreground outline-none focus:border-violet-400"
                  />
                </div>
              </div>

              <Button
                size="sm"
                className="w-full"
                onClick={() => handleGenerateStory()}
                disabled={generatingStory || catalog.length === 0}
              >
                {generatingStory ? (
                  <>
                    <IconLoader2 className="size-4 animate-spin" />
                    <span>Rendering 1080×1920 PNG...</span>
                  </>
                ) : (
                  <>
                    <IconPhotoSpark className="size-4" />
                    <span>Generate 9:16 Story Card</span>
                  </>
                )}
              </Button>

              {/* Export / IG Story Publish Controls */}
              {latestStory ? (
                <div className="space-y-2.5 border border-violet-400/35 bg-background/75 p-3">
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
                      onClick={() => handlePublishStoryNow(latestStory)}
                      disabled={publishingStory || !igConnection}
                      title={
                        igConnection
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

                  <div className="flex flex-wrap items-center gap-2 border-t border-border/55 pt-2.5">
                    <input
                      type="datetime-local"
                      value={storyScheduleInput}
                      onChange={(e) => setStoryScheduleInput(e.target.value)}
                      className="h-7 min-w-0 flex-1 border border-border/75 bg-card px-2 text-[0.7rem] text-foreground outline-none focus:border-violet-400"
                    />
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => handleScheduleStory(latestStory)}
                      disabled={schedulingStory || !igConnection}
                    >
                      {schedulingStory ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconSend className="size-3.5" />
                      )}
                      <span>Schedule Story</span>
                    </Button>
                  </div>

                  {!igConnection ? (
                    <p className="text-[0.68rem] text-amber-300">
                      Instagram not connected — download PNG now or connect IG in{" "}
                      <Link
                        to="/admin/socials/settings"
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

            {/* 9:16 Live Preview Frame */}
            <div className="flex flex-col items-center">
              <div className="relative aspect-[9/16] w-full max-w-[175px] overflow-hidden border border-violet-400/40 bg-black/80">
                {latestStory ? (
                  <img
                    src={latestStory.url}
                    alt={latestStory.badgeText}
                    className="size-full object-cover"
                  />
                ) : (
                  <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center">
                    <IconPhotoSpark className="size-7 text-violet-300/70" />
                    <p className="text-[0.68rem] text-muted-foreground">
                      1080×1920 preview will appear here
                    </p>
                  </div>
                )}
              </div>
              {latestStory ? (
                <span className="mt-1.5 text-[0.65rem] text-muted-foreground">
                  {latestStory.badgeText} • 1080×1920 PNG
                </span>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* Section C: Smart Links & Collab Directory */}
      <section className="space-y-3 border border-border/75 bg-card/45 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="inline-flex items-center gap-1.5 text-base font-bold text-foreground">
              <IconLink className="size-4 text-violet-300" />
              <span>Smart Links &amp; Collaborators ({catalog.length})</span>
            </h3>
            <p className="text-xs text-muted-foreground">
              Every track automatically gets a mobile-first{" "}
              <code className="text-violet-300">/listen/&lt;slug&gt;</code> page (with countdown
              mode before release day) and powers Gemini&apos;s collab tags &amp; free-download
              CTAs.
            </p>
          </div>
          <Button
            size="xs"
            variant="outline"
            nativeButton={false}
            render={<Link to="/admin/socials/settings" search={{ section: "catalog" }} />}
          >
            <IconDisc className="size-3.5" />
            <span>Audio Brain &amp; Masters</span>
          </Button>
        </div>

        {catalog.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-border/70 bg-background/40 px-4 py-8 text-center">
            <IconDisc className="size-6 text-muted-foreground" />
            <p className="text-sm font-semibold text-foreground">No tracks in catalog yet</p>
            <Button size="xs" onClick={handleSyncCatalog} disabled={syncingCatalog}>
              Import Catalog from lilsbd.com
            </Button>
          </div>
        ) : (
          <div className="divide-y divide-border/60 border border-border/75 bg-background/75">
            {catalog.map((track) => {
              const isFree = isTrackFreeBootleg(track);
              const phaseInfo = computeClientPhaseBadge(track.releaseDate, isFree);
              const artists = track.artists?.length ? track.artists : ["LIL SBD"];
              const handles = track.collaboratorHandles ?? [];
              const smartPath = `/listen/${track.slug}`;
              const postCount = posts.filter((p) => p.catalogItemId === track.id).length;

              return (
                <div
                  key={track.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {track.artworkUrl ? (
                      <img
                        src={track.artworkUrl}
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
                        <Badge variant="outline" className={cn("text-[0.62rem]", phaseInfo.toneClass)}>
                          {phaseInfo.label}
                        </Badge>
                        {isFree ? (
                          <Badge
                            variant="outline"
                            className="border-violet-400/45 bg-primary/15 text-[0.62rem] text-violet-200"
                          >
                            Free Bootleg / Tool
                          </Badge>
                        ) : null}
                        {track.streamingLinks?.preSaveUrl ? (
                          <Badge
                            variant="outline"
                            className="border-amber-400/40 text-[0.6rem] text-amber-200"
                          >
                            <IconClock className="mr-0.5 size-2.5" />
                            Pre-Save Set
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.7rem] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <IconUsers className="size-3 text-violet-300/80" />
                          {artists.join(" & ")}
                        </span>
                        {handles.length > 0 ? (
                          <span className="font-mono text-violet-300">{handles.join(" ")}</span>
                        ) : null}
                        <span>• {formatDateShort(track.releaseDate)}</span>
                        <span>• {track.bpm ?? 200} BPM</span>
                        <span>• {postCount} post{postCount === 1 ? "" : "s"}</span>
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
                          <IconCheck className="size-3 text-emerald-400" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <IconCopy className="size-3" />
                          <span>{isFree ? "Copy DL Link" : "Copy Smart Link"}</span>
                        </>
                      )}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      nativeButton={false}
                      render={<a href={smartPath} target="_blank" rel="noreferrer" />}
                    >
                      <span>/listen</span>
                      <IconExternalLink className="size-3" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => openTrackMetaEditor(track)}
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

      {/* Dialog: Create Release Rollout */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="max-w-lg border-border/80 bg-card text-foreground">
          <DialogHeader>
            <DialogTitle>Plan Release Rollout</DialogTitle>
            <DialogDescription>
              Generates phase-aware rollout posts &amp; checklist synced to your release date.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-muted-foreground">Track</label>
              <StudioSelect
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
                <label className="text-xs font-semibold text-muted-foreground">
                  Campaign Title
                </label>
                <input
                  type="text"
                  value={rolloutTitle}
                  onChange={(e) => setRolloutTitle(e.target.value)}
                  placeholder="e.g. PHONKYZAAG Release Rollout"
                  className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground">Release Date</label>
                <input
                  type="date"
                  value={rolloutDate}
                  onChange={(e) => setRolloutDate(e.target.value)}
                  className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-muted-foreground">Rollout Blueprint</label>
              <div className="grid gap-1.5">
                {ROLLOUT_TYPES.map((rt) => (
                  <button
                    key={rt.value}
                    type="button"
                    onClick={() => setRolloutType(rt.value)}
                    className={cn(
                      "border p-2.5 text-left transition-colors",
                      rolloutType === rt.value
                        ? "border-violet-400 bg-primary/15"
                        : "border-border/70 bg-background/60 hover:border-border",
                    )}
                  >
                    <p className="text-xs font-bold text-foreground">{rt.label}</p>
                    <p className="text-[0.68rem] text-muted-foreground">{rt.desc}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-muted-foreground">
                Notes (optional)
              </label>
              <input
                type="text"
                value={rolloutNotes}
                onChange={(e) => setRolloutNotes(e.target.value)}
                placeholder="Label, pre-save notes, collab coordination..."
                className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setCreateDialogOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleCreateRollout} disabled={creatingRollout}>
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
        </DialogContent>
      </Dialog>

      {/* Dialog: Edit Track Collaborators & Smart Links */}
      <Dialog
        open={Boolean(editingTrack)}
        onOpenChange={(open) => {
          if (!open) setEditingTrack(null);
        }}
      >
        <DialogContent className="max-w-lg border-border/80 bg-card text-foreground">
          <DialogHeader>
            <DialogTitle>Release Meta, Collaborators &amp; Smart Links</DialogTitle>
            <DialogDescription>
              {editingTrack?.title} — feeds directly into <code className="text-violet-300">/listen/{editingTrack?.slug}</code> and
              Gemini AI captions.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground">Release Date</label>
                <input
                  type="date"
                  value={editReleaseDate}
                  onChange={(e) => setEditReleaseDate(e.target.value)}
                  className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="flex items-center justify-between border border-border/70 bg-background/60 px-3 py-2">
                <div>
                  <p className="text-xs font-semibold text-foreground">Free Bootleg / DJ Tool</p>
                  <p className="text-[0.65rem] text-muted-foreground">
                    Use /download CTA instead of Spotify
                  </p>
                </div>
                <Switch checked={editIsFreeDownload} onCheckedChange={setEditIsFreeDownload} />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground">
                  Artists (comma-separated)
                </label>
                <input
                  type="text"
                  value={editArtistsText}
                  onChange={(e) => setEditArtistsText(e.target.value)}
                  placeholder="LIL SBD, Nitram"
                  className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-muted-foreground">
                  Collaborator @handles
                </label>
                <input
                  type="text"
                  value={editHandlesText}
                  onChange={(e) => setEditHandlesText(e.target.value)}
                  placeholder="@nitramkrach, @infliction"
                  className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-muted-foreground">
                Pre-Save URL (shown before release day)
              </label>
              <input
                type="url"
                value={editPreSaveUrl}
                onChange={(e) => setEditPreSaveUrl(e.target.value)}
                placeholder="https://..."
                className="h-8 w-full border border-border/75 bg-background px-2.5 text-xs outline-none focus:border-violet-400"
              />
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[0.68rem] font-semibold text-muted-foreground">Spotify</label>
                <input
                  type="url"
                  value={editSpotifyUrl}
                  onChange={(e) => setEditSpotifyUrl(e.target.value)}
                  placeholder="https://open.spotify.com/..."
                  className="h-8 w-full border border-border/75 bg-background px-2 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[0.68rem] font-semibold text-muted-foreground">
                  SoundCloud
                </label>
                <input
                  type="url"
                  value={editSoundcloudUrl}
                  onChange={(e) => setEditSoundcloudUrl(e.target.value)}
                  placeholder="https://soundcloud.com/..."
                  className="h-8 w-full border border-border/75 bg-background px-2 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[0.68rem] font-semibold text-muted-foreground">
                  YouTube Music
                </label>
                <input
                  type="url"
                  value={editYoutubeMusicUrl}
                  onChange={(e) => setEditYoutubeMusicUrl(e.target.value)}
                  placeholder="https://music.youtube.com/..."
                  className="h-8 w-full border border-border/75 bg-background px-2 text-xs outline-none focus:border-violet-400"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[0.68rem] font-semibold text-muted-foreground">
                  Apple Music
                </label>
                <input
                  type="url"
                  value={editAppleMusicUrl}
                  onChange={(e) => setEditAppleMusicUrl(e.target.value)}
                  placeholder="https://music.apple.com/..."
                  className="h-8 w-full border border-border/75 bg-background px-2 text-xs outline-none focus:border-violet-400"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[0.68rem] font-semibold text-muted-foreground">
                YouTube Video
              </label>
              <input
                type="url"
                value={editYoutubeUrl}
                onChange={(e) => setEditYoutubeUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=..."
                className="h-8 w-full border border-border/75 bg-background px-2 text-xs outline-none focus:border-violet-400"
              />
            </div>
          </div>

          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setEditingTrack(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSaveTrackMeta} disabled={savingTrackMeta}>
              {savingTrackMeta ? (
                <>
                  <IconLoader2 className="size-4 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save Release Meta</span>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm Delete Campaign */}
      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete Release Rollout?"
        description={`Delete "${deleteTarget?.title ?? ""}" and remove its associated unposted rollout drafts.`}
        confirmLabel="Delete Rollout & Drafts"
        variant="destructive"
        isPending={deletingCampaign}
        onConfirm={() => handleDeleteCampaign(true)}
      />
    </div>
  );
}
