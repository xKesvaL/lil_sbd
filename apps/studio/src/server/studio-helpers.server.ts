import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BackgroundJobType,
  PlatformDeliveries,
  PublishablePlatform,
  SocialPlatform,
  WorkspaceRecord,
} from "@lilsbd/db/schema";
import type { DirectorTrackContext } from "./gemini-director.server";
import {
  buildTrackDownloadLink,
  buildTrackSmartLink,
  isFreeDownloadBootleg,
} from "./release-campaigns.server";
import { isPublishablePlatform } from "./social-publisher.server";

export const DEFAULT_PUBLISHABLE_PLATFORMS: PublishablePlatform[] = [
  "instagram_reels",
  "tiktok",
  "youtube_shorts",
];

export function isRenderJobType(jobType: BackgroundJobType): boolean {
  return (
    jobType === "render_video" ||
    jobType === "render_visualizer" ||
    jobType === "render_creator_video"
  );
}

/**
 * Resolves the target publishable platforms for a new/auto-generated post, falling back
 * to the workspace profile defaults and finally all 3 core short-form platforms.
 */
export function resolveTargetPlatforms(
  requested?: SocialPlatform[] | null,
  profile?: Pick<ArtistProfileRecord, "targetPlatforms"> | null,
): PublishablePlatform[] {
  const fromReq = (requested ?? []).filter(isPublishablePlatform);
  if (fromReq.length > 0) return Array.from(new Set(fromReq));
  const fromProfile = (profile?.targetPlatforms ?? []).filter(isPublishablePlatform);
  if (fromProfile.length > 0) return Array.from(new Set(fromProfile));
  return [...DEFAULT_PUBLISHABLE_PLATFORMS];
}

/**
 * Marks all publishable platforms whose current delivery state is idle/failed/unset as `scheduled`.
 */
export function markPendingDeliveriesScheduled(
  existing: PlatformDeliveries | null | undefined,
  platforms: SocialPlatform[] | null | undefined,
  timestampIso = new Date().toISOString(),
): PlatformDeliveries {
  const next: PlatformDeliveries = { ...existing };
  for (const p of (platforms ?? []).filter(isPublishablePlatform)) {
    const cur = next[p]?.status;
    if (!cur || cur === "idle" || cur === "failed") {
      next[p] = { status: "scheduled", updatedAt: timestampIso };
    }
  }
  return next;
}

/**
 * Canonical builder for `TrackContextForDirector` used across template copy,
 * Gemini AI Director, Auto-Replenish, and background renders.
 */
export function buildDirectorTrackContext(params: {
  track: ArtistCatalogItemRecord;
  profile?: Partial<ArtistProfileRecord> | null;
  workspace?: Pick<WorkspaceRecord, "name" | "primaryGenre" | "brandVoice"> | null;
  scheduledFor?: Date | string | null;
}): DirectorTrackContext {
  const { track, profile, workspace, scheduledFor } = params;
  const bio = profile?.defaultBioLink || "";
  return {
    title: track.title,
    slug: track.slug ?? null,
    bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 128),
    albumOrChapter: track.albumOrChapter,
    releaseDate: track.releaseDate,
    scheduledFor: scheduledFor ?? null,
    stageName: profile?.stageName || workspace?.name || "Artist",
    genre: track.genreTag || profile?.genre || workspace?.primaryGenre || "Electronic",
    tagline: profile?.tagline,
    brandVoice: profile?.brandVoice || workspace?.brandVoice,
    defaultBioLink: bio,
    streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
    smartLinkUrl: track.slug ? buildTrackSmartLink(track.slug, bio) : null,
    downloadUrl: track.slug ? buildTrackDownloadLink(track.slug, bio) : null,
    artists: track.artists ?? [],
    collaboratorHandles: track.collaboratorHandles ?? [],
    isFreeDownload: isFreeDownloadBootleg(track),
    copyTemplates: profile?.copyTemplates,
  };
}
