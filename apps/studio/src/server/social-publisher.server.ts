import { and, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ArtistCatalogItemRecord,
  type ArtistProfileRecord,
  artistCatalogItems,
  artistProfiles,
  type PlatformDeliveries,
  type PlatformDeliveryState,
  type PublishablePlatform,
  type SocialConnectionRecord,
  type SocialPlatform,
  type SocialPostRecord,
  socialConnections,
  socialPosts,
} from "@lilsbd/db/schema";
import {
  getLegacySocialsDir,
  readMediaBuffer,
  tryNormalizeStorageKey,
} from "./media-storage.server";
import {
  computeReleasePhase,
  isFreeDownloadBootleg,
  resolvePrimaryTrackLink,
} from "./release-campaigns.server";
import {
  decryptOptionalSecret,
  decryptSecret,
  encryptOptionalSecret,
  encryptSecret,
  safeExternalFetchBuffer,
  signMediaUrl,
} from "./security.server";

export const SOCIAL_UPLOADS_DIR = getLegacySocialsDir();

export function ensureUploadsDir(): string {
  return getLegacySocialsDir();
}

export function isPublishablePlatform(p: SocialPlatform): p is PublishablePlatform {
  return p === "instagram_reels" || p === "tiktok" || p === "youtube_shorts";
}

export function isDirectlyDeliverablePlatform(
  p: SocialPlatform,
): p is PublishablePlatform | "instagram_story" {
  return isPublishablePlatform(p) || p === "instagram_story";
}

function normalizeHashtagsForAppend(body: string, hashtags?: string[] | null): string {
  const cleaned = (hashtags ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith("#") ? t : `#${t}`));
  if (cleaned.length === 0) return "";
  const lowerBody = body.toLowerCase();
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const tag of cleaned) {
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`(?:^|\\s)${escaped}(?=$|\\s|[.,!?;:])`, "i").test(lowerBody)) {
      missing.push(tag);
    }
  }
  return missing.join(" ").trim();
}

function appendMissingHashtags(body: string, hashtags?: string[] | null): string {
  const trimmedBody = body.trim();
  const missingTags = normalizeHashtagsForAppend(trimmedBody, hashtags);
  if (!trimmedBody) return missingTags;
  if (!missingTags) return trimmedBody;
  return `${trimmedBody}\n\n${missingTags}`;
}

function stripDuplicateLeadingTitle(description: string, title: string): string {
  const trimmedDesc = description.trim();
  const normalizedTitle = title
    .replace(/\s*#shorts\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!trimmedDesc || !normalizedTitle) return trimmedDesc;

  const lines = trimmedDesc.split(/\r?\n/);
  const firstLineNormalized = (lines[0] ?? "")
    .replace(/\s*#shorts\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  if (firstLineNormalized !== normalizedTitle) return trimmedDesc;
  const remaining = lines.slice(1).join("\n").trim();
  return remaining || trimmedDesc;
}

export function assemblePostCaption(post: {
  onScreenHookEn?: string | null;
  captionEn?: string | null;
  ctaEn?: string | null;
  hashtags?: string[] | null;
}): string {
  const hook = post.onScreenHookEn?.trim() || "";
  const body = post.captionEn?.trim() || "";
  const cta = post.ctaEn?.trim() || "";

  const sections: string[] = [];
  if (body) {
    sections.push(body);
  } else if (hook) {
    // Only fall back to the burned-in on-screen hook text if no caption was written at all
    sections.push(hook);
  }
  if (cta && !body.includes(cta)) {
    sections.push(cta);
  }
  const baseText = sections.join("\n\n").trim();
  return appendMissingHashtags(baseText, post.hashtags);
}

/**
 * Resolves platform-native title & caption/description from `post.platformCopy`,
 * falling back cleanly to platform-appropriate defaults when no per-platform override is set:
 * - YouTube Shorts: title (+ #Shorts) + shared caption (deduped against leading title & tags)
 * - Instagram Reels: shared caption + missing hashtags (never injects hidden video hook overlay)
 * - TikTok: concise title + hashtags (avoids dumping full multi-line descriptions)
 */
export function assemblePlatformPostCopy(
  post: Pick<
    SocialPostRecord,
    "title" | "onScreenHookEn" | "captionEn" | "ctaEn" | "hashtags" | "platformCopy"
  >,
  platform: PublishablePlatform,
): { title: string; caption: string } {
  const sharedCaption = assemblePostCaption(post);

  if (platform === "youtube_shorts") {
    const yt = post.platformCopy?.youtube_shorts;
    const rawTitle = (
      yt?.title?.trim() ||
      post.title.trim() ||
      post.onScreenHookEn?.trim() ||
      "New Short"
    ).replace(/[<>]/g, "");
    const titleWithShorts = rawTitle.toLowerCase().includes("#shorts")
      ? rawTitle.slice(0, 100)
      : `${rawTitle.slice(0, 91)} #Shorts`;
    const description = yt?.description?.trim()
      ? yt.description.trim()
      : stripDuplicateLeadingTitle(sharedCaption, rawTitle);
    return { title: titleWithShorts, caption: description };
  }

  if (platform === "instagram_reels") {
    const ig = post.platformCopy?.instagram_reels;
    const body = ig?.caption?.trim();
    const igTagsList = ig?.hashtags?.length ? ig.hashtags : post.hashtags;
    if (body) {
      return { title: post.title, caption: appendMissingHashtags(body, igTagsList) };
    }
    return {
      title: post.title,
      caption: ig?.hashtags?.length
        ? appendMissingHashtags(post.captionEn?.trim() || post.onScreenHookEn?.trim() || "", igTagsList)
        : sharedCaption,
    };
  }

  // TikTok
  const tt = post.platformCopy?.tiktok;
  const body = tt?.caption?.trim();
  const ttTagsList = tt?.hashtags?.length ? tt.hashtags : post.hashtags;
  if (body) {
    return {
      title: post.title,
      caption: appendMissingHashtags(body, ttTagsList).slice(0, 2200),
    };
  }

  const cleanTitle = post.title
    .replace(/\s*#shorts\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const firstCaptionLine =
    (post.captionEn ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || "";
  const tiktokBase = cleanTitle || firstCaptionLine || post.onScreenHookEn?.trim() || "";
  return {
    title: post.title,
    caption: appendMissingHashtags(tiktokBase, ttTagsList).slice(0, 2200),
  };
}

export function buildAutoFirstCommentText(params: {
  post: Pick<SocialPostRecord, "firstCommentText" | "scheduledFor">;
  track?: Pick<
    ArtistCatalogItemRecord,
    "title" | "slug" | "bpm" | "releaseDate" | "isFreeDownload" | "streamingLinks" | "audioAnalysis"
  > | null;
  profile?: Pick<ArtistProfileRecord, "defaultBioLink"> | null;
}): string {
  const custom = params.post.firstCommentText?.trim();
  if (custom) return custom.slice(0, 400);

  const track = params.track;
  const bioFallback = params.profile?.defaultBioLink?.trim() || "https://lilsbd.com";
  if (!track) {
    return `More music & releases: ${bioFallback}`;
  }

  const bpm = Math.round(track.audioAnalysis?.bpm || track.bpm || 200);
  const isFree = isFreeDownloadBootleg(track);
  const link = resolvePrimaryTrackLink(track, bioFallback);
  const phase = computeReleasePhase(track.releaseDate, new Date(), isFree);

  if (!phase.canSayOutNow) {
    const dateStr = new Date(track.releaseDate).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    return `Track ID: ${track.title} (${bpm} BPM) — drops ${dateStr}. Link: ${link}`;
  }

  if (isFree) {
    return `Track ID: ${track.title} (${bpm} BPM) — Free WAV/MP3 download: ${link}`;
  }

  return `Track ID: ${track.title} (${bpm} BPM) — Stream everywhere: ${link}`;
}

export async function postInstagramFirstComment(params: {
  mediaId: string;
  text: string;
  accessToken: string;
}): Promise<{ ok: boolean; commentId?: string; error?: string }> {
  try {
    const body = new URLSearchParams({
      message: params.text,
      access_token: params.accessToken,
    });
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(params.mediaId)}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
    );
    const json = (await res.json()) as { id?: string; error?: { message?: string } };
    if (!res.ok || !json.id) {
      return {
        ok: false,
        error: json.error?.message || `Instagram comment failed (${res.status})`,
      };
    }
    return { ok: true, commentId: json.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error posting IG comment",
    };
  }
}

export async function postYouTubeFirstComment(params: {
  videoId: string;
  text: string;
  accessToken: string;
}): Promise<{ ok: boolean; commentId?: string; error?: string }> {
  try {
    const res = await fetch(
      "https://www.googleapis.com/youtube/v3/commentThreads?part=snippet",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify({
          snippet: {
            videoId: params.videoId,
            topLevelComment: {
              snippet: {
                textOriginal: params.text,
              },
            },
          },
        }),
      },
    );
    const json = (await res.json()) as { id?: string; error?: { message?: string } };
    if (!res.ok || !json.id) {
      return {
        ok: false,
        error: json.error?.message || `YouTube comment failed (${res.status})`,
      };
    }
    return { ok: true, commentId: json.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error posting YouTube comment",
    };
  }
}

function getPublicBaseUrl(): string {
  return (
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/$/, "");
}

export function resolvePublicVideoUrl(videoUrl: string): string {
  const resolved =
    videoUrl.startsWith("http://") || videoUrl.startsWith("https://")
      ? videoUrl
      : `${getPublicBaseUrl()}${videoUrl.startsWith("/") ? "" : "/"}${videoUrl}`;

  // Attach short-lived HMAC signature when handing internal `/api/socials/media/*` URLs
  // to external platform ingestors (e.g. Meta Graph API) so the media route stays authenticated.
  try {
    const parsed = new URL(resolved);
    if (parsed.pathname.startsWith("/api/socials/media/") && !parsed.searchParams.has("sig")) {
      return signMediaUrl(resolved);
    }
  } catch {
    // keep resolved as-is
  }
  return resolved;
}

async function loadVideoBuffer(videoUrl: string): Promise<Uint8Array> {
  const trimmed = videoUrl.trim();
  const base = getPublicBaseUrl();
  const mediaPrefix = `${base}/api/socials/media/`;
  if (trimmed.startsWith("/api/socials/media/")) {
    return readMediaBuffer(trimmed.split("?")[0]!);
  }
  if (trimmed.startsWith(mediaPrefix)) {
    return readMediaBuffer(trimmed.slice(base.length).split("?")[0]!);
  }
  const ownStorageKey = tryNormalizeStorageKey(trimmed);
  if (ownStorageKey) {
    return readMediaBuffer(ownStorageKey);
  }

  const resolvedUrl = resolvePublicVideoUrl(trimmed);
  const { buffer } = await safeExternalFetchBuffer(resolvedUrl, {
    timeoutMs: 60_000,
    maxBytes: 512 * 1024 * 1024,
  });
  return buffer;
}

// ============================================================================
// 1. Instagram Reels Publisher (Meta Graph API v21.0)
// ============================================================================

export function buildInstagramReelCreateParams(params: {
  post: Pick<
    SocialPostRecord,
    "title" | "onScreenHookEn" | "captionEn" | "ctaEn" | "hashtags" | "platformCopy" | "thumbnailUrl" | "editRecipe"
  >;
  publicVideoUrl: string;
  accessToken: string;
}): URLSearchParams {
  const { caption } = assemblePlatformPostCopy(params.post, "instagram_reels");
  const createParams = new URLSearchParams({
    media_type: "REELS",
    video_url: params.publicVideoUrl,
    caption,
    share_to_feed: "true",
    access_token: params.accessToken,
  });

  if (params.post.thumbnailUrl) {
    const publicCoverUrl = resolvePublicVideoUrl(params.post.thumbnailUrl);
    const isPublicHttps =
      publicCoverUrl.startsWith("https://") &&
      !publicCoverUrl.includes("localhost") &&
      !publicCoverUrl.includes("127.0.0.1");
    if (isPublicHttps) {
      createParams.set("cover_url", publicCoverUrl);
    } else if (
      typeof params.post.editRecipe?.coverOffsetSec === "number" &&
      Number.isFinite(params.post.editRecipe.coverOffsetSec) &&
      params.post.editRecipe.coverOffsetSec >= 0
    ) {
      createParams.set("thumb_offset", String(Math.round(params.post.editRecipe.coverOffsetSec * 1000)));
    }
  } else if (
    typeof params.post.editRecipe?.coverOffsetSec === "number" &&
    Number.isFinite(params.post.editRecipe.coverOffsetSec) &&
    params.post.editRecipe.coverOffsetSec >= 0
  ) {
    createParams.set("thumb_offset", String(Math.round(params.post.editRecipe.coverOffsetSec * 1000)));
  }

  return createParams;
}

async function publishToInstagramReels(
  post: SocialPostRecord,
  connection: SocialConnectionRecord,
): Promise<PlatformDeliveryState> {
  if (!post.videoUrl) {
    throw new Error("Attach a video (.mp4) before publishing to Instagram Reels.");
  }

  const publicVideoUrl = resolvePublicVideoUrl(post.videoUrl);
  if (publicVideoUrl.includes("localhost") || publicVideoUrl.includes("127.0.0.1")) {
    throw new Error(
      "Instagram Graph API requires a public HTTPS URL to fetch the Reel video. Set PUBLIC_APP_URL or BETTER_AUTH_URL to your public domain, or paste a public video URL.",
    );
  }

  const igUserId = connection.externalAccountId.trim();
  const accessToken = await ensureFreshMetaToken(connection);

  // Step 1: Create Reel Media Container (includes custom cover_url or thumb_offset)
  const createParams = buildInstagramReelCreateParams({
    post,
    publicVideoUrl,
    accessToken,
  });

  const createRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: createParams.toString(),
    },
  );

  const createJson = (await createRes.json()) as {
    id?: string;
    error?: { message?: string };
  };

  if (!createRes.ok || !createJson.id) {
    throw new Error(
      createJson.error?.message || `Instagram container creation failed (${createRes.status})`,
    );
  }

  const creationId = createJson.id;

  // Step 2: Poll until container status_code === FINISHED
  let isReady = false;
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const statusJson = (await statusRes.json()) as {
      status_code?: string;
      status?: string;
      error?: { message?: string };
    };

    if (statusJson.status_code === "FINISHED") {
      isReady = true;
      break;
    }
    if (statusJson.status_code === "ERROR" || statusJson.status_code === "EXPIRED") {
      throw new Error(
        `Instagram video processing failed: ${statusJson.status || statusJson.status_code}`,
      );
    }
  }

  if (!isReady) {
    throw new Error("Instagram video container is still processing. Retry in 30 seconds.");
  }

  // Step 3: Publish Container
  const publishParams = new URLSearchParams({
    creation_id: creationId,
    access_token: accessToken,
  });

  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishParams.toString(),
    },
  );

  const publishJson = (await publishRes.json()) as {
    id?: string;
    error?: { message?: string };
  };

  if (!publishRes.ok || !publishJson.id) {
    throw new Error(
      publishJson.error?.message || `Instagram media_publish failed (${publishRes.status})`,
    );
  }

  // Step 4: Fetch Permalink
  let permalink = `https://www.instagram.com/`;
  try {
    const permRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(publishJson.id)}?fields=permalink`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const permJson = (await permRes.json()) as { permalink?: string };
    if (permJson.permalink) {
      permalink = permJson.permalink;
    }
  } catch {
    // Keep fallback URL
  }

  return {
    status: "published",
    externalPostId: publishJson.id,
    externalUrl: permalink,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 1b. Instagram Stories Publisher (Meta Graph API v21.0 — media_type=STORIES)
// ============================================================================

export function buildInstagramStoryCreateParams(params: {
  publicImageUrl: string;
  accessToken: string;
}): URLSearchParams {
  return new URLSearchParams({
    media_type: "STORIES",
    image_url: params.publicImageUrl,
    access_token: params.accessToken,
  });
}

export async function publishImageToInstagramStory(
  imageUrl: string,
  connection: SocialConnectionRecord,
): Promise<PlatformDeliveryState> {
  if (!imageUrl?.trim()) {
    throw new Error("Generate or attach a 9:16 promo story image before publishing to IG Stories.");
  }

  const publicImageUrl = resolvePublicVideoUrl(imageUrl);
  if (publicImageUrl.includes("localhost") || publicImageUrl.includes("127.0.0.1")) {
    throw new Error(
      "Instagram Graph API requires a public HTTPS URL to fetch the Story image. Set PUBLIC_APP_URL or BETTER_AUTH_URL to your public domain.",
    );
  }

  const igUserId = connection.externalAccountId.trim();
  const accessToken = await ensureFreshMetaToken(connection);

  const createParams = buildInstagramStoryCreateParams({
    publicImageUrl,
    accessToken,
  });

  const createRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: createParams.toString(),
    },
  );

  const createJson = (await createRes.json()) as {
    id?: string;
    error?: { message?: string };
  };

  if (!createRes.ok || !createJson.id) {
    throw new Error(
      createJson.error?.message || `Instagram Story container creation failed (${createRes.status})`,
    );
  }

  const creationId = createJson.id;

  // Poll container status until FINISHED (images typically finish in 1-2s)
  let isReady = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((r) => setTimeout(r, 1500));
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const statusJson = (await statusRes.json()) as {
      status_code?: string;
      status?: string;
    };
    if (statusJson.status_code === "FINISHED") {
      isReady = true;
      break;
    }
    if (statusJson.status_code === "ERROR" || statusJson.status_code === "EXPIRED") {
      throw new Error(
        `Instagram Story processing failed: ${statusJson.status || statusJson.status_code}`,
      );
    }
  }

  if (!isReady) {
    throw new Error("Instagram Story container is still processing. Retry in a few seconds.");
  }

  const publishParams = new URLSearchParams({
    creation_id: creationId,
    access_token: accessToken,
  });

  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishParams.toString(),
    },
  );

  const publishJson = (await publishRes.json()) as {
    id?: string;
    error?: { message?: string };
  };

  if (!publishRes.ok || !publishJson.id) {
    throw new Error(
      publishJson.error?.message || `Instagram Story media_publish failed (${publishRes.status})`,
    );
  }

  return {
    status: "published",
    externalPostId: publishJson.id,
    externalUrl: "https://www.instagram.com/",
    updatedAt: new Date().toISOString(),
  };
}

export async function publishVideoToInstagramStory(
  videoUrl: string,
  connection: SocialConnectionRecord,
  options?: { pollIntervalMs?: number; maxAttempts?: number },
): Promise<PlatformDeliveryState> {
  if (!videoUrl?.trim()) {
    throw new Error("Attach a 9:16 video (.mp4) before publishing a Video Story to Instagram.");
  }

  const publicVideoUrl = resolvePublicVideoUrl(videoUrl);
  if (publicVideoUrl.includes("localhost") || publicVideoUrl.includes("127.0.0.1")) {
    throw new Error(
      "Instagram Graph API requires a public HTTPS URL to fetch the Story video. Set PUBLIC_APP_URL or BETTER_AUTH_URL to your public domain.",
    );
  }

  const igUserId = connection.externalAccountId.trim();
  const accessToken = await ensureFreshMetaToken(connection);
  const createParams = new URLSearchParams({
    media_type: "STORIES",
    video_url: publicVideoUrl,
    access_token: accessToken,
  });

  const createRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: createParams.toString(),
    },
  );
  const createJson = (await createRes.json()) as {
    id?: string;
    error?: { message?: string };
  };
  if (!createRes.ok || !createJson.id) {
    throw new Error(
      createJson.error?.message ||
        `Instagram Video Story container creation failed (${createRes.status})`,
    );
  }

  const creationId = createJson.id;
  const pollIntervalMs = options?.pollIntervalMs ?? 3000;
  const maxAttempts = options?.maxAttempts ?? 15;
  let isReady = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const statusJson = (await statusRes.json()) as { status_code?: string; status?: string };
    if (statusJson.status_code === "FINISHED") {
      isReady = true;
      break;
    }
    if (statusJson.status_code === "ERROR" || statusJson.status_code === "EXPIRED") {
      throw new Error(
        `Instagram Video Story processing failed: ${statusJson.status || statusJson.status_code}`,
      );
    }
  }
  if (!isReady) {
    throw new Error("Instagram Video Story container is still processing. Retry shortly.");
  }

  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        creation_id: creationId,
        access_token: accessToken,
      }).toString(),
    },
  );
  const publishJson = (await publishRes.json()) as {
    id?: string;
    error?: { message?: string };
  };
  if (!publishRes.ok || !publishJson.id) {
    throw new Error(
      publishJson.error?.message || `Instagram Video Story media_publish failed (${publishRes.status})`,
    );
  }

  return {
    status: "published",
    externalPostId: publishJson.id,
    externalUrl: "https://www.instagram.com/",
    updatedAt: new Date().toISOString(),
  };
}

export interface InstagramCarouselItemInput {
  kind: "image" | "video";
  url: string;
}

export async function publishCarouselToInstagram(
  params: {
    items: InstagramCarouselItemInput[];
    caption: string;
    connection: SocialConnectionRecord;
  },
  options?: { pollIntervalMs?: number; maxAttempts?: number },
): Promise<PlatformDeliveryState> {
  if (params.items.length < 2 || params.items.length > 10) {
    throw new Error("Instagram Carousels require between 2 and 10 media items.");
  }

  const igUserId = params.connection.externalAccountId.trim();
  const accessToken = await ensureFreshMetaToken(params.connection);
  const childIds: string[] = [];

  for (const item of params.items) {
    const publicUrl = resolvePublicVideoUrl(item.url);
    if (publicUrl.includes("localhost") || publicUrl.includes("127.0.0.1")) {
      throw new Error("Instagram Carousel requires public HTTPS URLs for all media items.");
    }
    const childParams = new URLSearchParams({
      is_carousel_item: "true",
      access_token: accessToken,
    });
    if (item.kind === "video") {
      childParams.set("media_type", "VIDEO");
      childParams.set("video_url", publicUrl);
    } else {
      childParams.set("image_url", publicUrl);
    }

    const childRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: childParams.toString(),
      },
    );
    const childJson = (await childRes.json()) as { id?: string; error?: { message?: string } };
    if (!childRes.ok || !childJson.id) {
      throw new Error(
        childJson.error?.message || `Instagram Carousel child creation failed (${childRes.status})`,
      );
    }
    childIds.push(childJson.id);
  }

  const parentParams = new URLSearchParams({
    media_type: "CAROUSEL",
    children: childIds.join(","),
    caption: params.caption,
    access_token: accessToken,
  });
  const parentRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: parentParams.toString(),
    },
  );
  const parentJson = (await parentRes.json()) as { id?: string; error?: { message?: string } };
  if (!parentRes.ok || !parentJson.id) {
    throw new Error(
      parentJson.error?.message || `Instagram Carousel container failed (${parentRes.status})`,
    );
  }

  const pollIntervalMs = options?.pollIntervalMs ?? 2000;
  const maxAttempts = options?.maxAttempts ?? 15;
  let isReady = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    const statusRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(parentJson.id)}?fields=status_code,status`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const statusJson = (await statusRes.json()) as { status_code?: string; status?: string };
    if (statusJson.status_code === "FINISHED") {
      isReady = true;
      break;
    }
    if (statusJson.status_code === "ERROR" || statusJson.status_code === "EXPIRED") {
      throw new Error(
        `Instagram Carousel processing failed: ${statusJson.status || statusJson.status_code}`,
      );
    }
  }
  if (!isReady) {
    throw new Error("Instagram Carousel container is still processing. Retry shortly.");
  }

  const publishRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        creation_id: parentJson.id,
        access_token: accessToken,
      }).toString(),
    },
  );
  const publishJson = (await publishRes.json()) as { id?: string; error?: { message?: string } };
  if (!publishRes.ok || !publishJson.id) {
    throw new Error(
      publishJson.error?.message || `Instagram Carousel publish failed (${publishRes.status})`,
    );
  }

  let permalink = "https://www.instagram.com/";
  try {
    const permRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(publishJson.id)}?fields=permalink`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const permJson = (await permRes.json()) as { permalink?: string };
    if (permJson.permalink) permalink = permJson.permalink;
  } catch {
    // Keep fallback URL
  }

  return {
    status: "published",
    externalPostId: publishJson.id,
    externalUrl: permalink,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 1c. Rate-Limit Telemetry & Meta Long-Lived Token Auto-Refresh
// ============================================================================

export interface RateLimitAdvice {
  throttled: boolean;
  retryAfterMs: number | null;
  utilizationPercent: number | null;
}

/**
 * Parses standard HTTP Retry-After + Meta x-app-usage / x-business-use-case-usage headers
 * so publishers and worker queues can back off gracefully before hard 429 bans.
 */
export function parseRateLimitAdvice(headers: Headers, status = 200): RateLimitAdvice {
  const retryAfterHeader = headers.get("retry-after");
  let retryAfterMs: number | null = null;
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs) && secs >= 0) {
      retryAfterMs = Math.round(secs * 1000);
    } else {
      const parsedDate = Date.parse(retryAfterHeader);
      if (!Number.isNaN(parsedDate)) {
        retryAfterMs = Math.max(0, parsedDate - Date.now());
      }
    }
  }

  let utilizationPercent: number | null = null;
  const appUsageRaw = headers.get("x-app-usage");
  if (appUsageRaw) {
    try {
      const parsed = JSON.parse(appUsageRaw) as {
        call_count?: number;
        total_cputime?: number;
        total_time?: number;
      };
      const peak = Math.max(
        parsed.call_count ?? 0,
        parsed.total_cputime ?? 0,
        parsed.total_time ?? 0,
      );
      utilizationPercent = Number.isFinite(peak) ? peak : null;
    } catch {
      // Ignore malformed usage header
    }
  }

  const businessUsageRaw = headers.get("x-business-use-case-usage");
  if (businessUsageRaw) {
    try {
      const parsed = JSON.parse(businessUsageRaw) as Record<
        string,
        Array<{ call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number }>
      >;
      for (const entries of Object.values(parsed)) {
        for (const entry of entries ?? []) {
          const peak = Math.max(
            entry.call_count ?? 0,
            entry.total_cputime ?? 0,
            entry.total_time ?? 0,
          );
          if (utilizationPercent === null || peak > utilizationPercent) {
            utilizationPercent = peak;
          }
          if (
            typeof entry.estimated_time_to_regain_access === "number" &&
            entry.estimated_time_to_regain_access > 0
          ) {
            retryAfterMs = Math.max(
              retryAfterMs ?? 0,
              entry.estimated_time_to_regain_access * 60_000,
            );
          }
        }
      }
    } catch {
      // Ignore malformed business usage header
    }
  }

  const throttled =
    status === 429 ||
    (retryAfterMs !== null && retryAfterMs > 0) ||
    (utilizationPercent !== null && utilizationPercent >= 85);

  return { throttled, retryAfterMs, utilizationPercent };
}

/**
 * Proactively exchanges a Meta long-lived token when within 14 days of expiry
 * (Meta tokens last 60 days; refreshing before expiry avoids silent disconnects).
 */
export async function ensureFreshMetaToken(
  connection: SocialConnectionRecord,
  options?: { forceRefresh?: boolean },
): Promise<string> {
  const accessToken = decryptSecret(connection.accessToken);
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : null;
  const fourteenDaysMs = 14 * 24 * 60 * 60_000;
  const isExpiringSoon = Boolean(expiresAt && expiresAt - Date.now() <= fourteenDaysMs);

  if (!options?.forceRefresh && !isExpiringSoon) {
    return accessToken;
  }

  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    return accessToken;
  }

  return withConnectionRefreshLock(`meta:${connection.id}`, async () => {
    const params = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: accessToken,
    });
    const res = await fetch(
      `https://graph.facebook.com/v21.0/oauth/access_token?${params.toString()}`,
    );
    const json = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: { message?: string };
    };

    if (res.ok && json.access_token) {
      const freshAccess = json.access_token.trim();
      const freshExpiresAt = json.expires_in
        ? new Date(Date.now() + json.expires_in * 1000)
        : new Date(Date.now() + 60 * 24 * 60 * 60_000);
      const cleanMeta = { ...(connection.metadata ?? {}) };
      delete cleanMeta.lastAuthError;
      const encryptedAccess = encryptSecret(freshAccess);

      connection.accessToken = encryptedAccess;
      connection.tokenExpiresAt = freshExpiresAt;
      connection.metadata = cleanMeta;

      await db
        .update(socialConnections)
        .set({
          accessToken: encryptedAccess,
          tokenExpiresAt: freshExpiresAt,
          metadata: cleanMeta,
          updatedAt: new Date(),
        })
        .where(eq(socialConnections.id, connection.id));
      return freshAccess;
    }

    // If token is still valid (not yet past expiresAt), continue using it instead of hard failing
    if (expiresAt && expiresAt > Date.now()) {
      return accessToken;
    }

    const msg =
      json.error?.message ||
      `Meta token refresh failed (${res.status}). Reconnect Instagram in Settings → Channels.`;
    await persistConnectionAuthError(connection, msg);
    throw new Error(msg);
  });
}

// ============================================================================
// 2. TikTok Publisher (Content Posting API v2 — Inbox Draft or Direct Post)
// ============================================================================

async function persistConnectionAuthError(
  connection: SocialConnectionRecord,
  errorMessage: string | null,
): Promise<void> {
  const nextMeta = { ...(connection.metadata ?? {}) };
  if (errorMessage) {
    nextMeta.lastAuthError = errorMessage;
  } else {
    delete nextMeta.lastAuthError;
  }
  connection.metadata = nextMeta;
  try {
    await db
      .update(socialConnections)
      .set({
        metadata: nextMeta,
        updatedAt: new Date(),
      })
      .where(eq(socialConnections.id, connection.id));
  } catch {
    // Don't mask the primary publish error if DB metadata write fails
  }
}

// Per-connection in-flight mutex prevents concurrent rotating refresh token races (e.g. TikTok)
const tokenRefreshLocks = new Map<string, Promise<string>>();

function withConnectionRefreshLock(
  connectionId: string,
  fn: () => Promise<string>,
): Promise<string> {
  const existing = tokenRefreshLocks.get(connectionId);
  if (existing) return existing;
  const run = fn().finally(() => {
    tokenRefreshLocks.delete(connectionId);
  });
  tokenRefreshLocks.set(connectionId, run);
  return run;
}

export async function ensureFreshTikTokToken(
  connection: SocialConnectionRecord,
  options?: { forceRefresh?: boolean },
): Promise<string> {
  const accessToken = decryptSecret(connection.accessToken);
  const refreshToken = decryptOptionalSecret(connection.refreshToken);
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : null;
  const now = Date.now();
  const isExpiredOrExpiring = Boolean(expiresAt && expiresAt - now <= 5 * 60_000);

  if (!options?.forceRefresh && !isExpiredOrExpiring) {
    return accessToken;
  }

  return withConnectionRefreshLock(`tiktok:${connection.id}`, async () => {
    // Re-read latest row from DB in case another concurrent call just rotated the token
    const latestRows = await db
      .select()
      .from(socialConnections)
      .where(eq(socialConnections.id, connection.id))
      .limit(1);
    const latest = latestRows[0] ?? connection;
    const latestAccess = decryptSecret(latest.accessToken);
    const latestRefresh = decryptOptionalSecret(latest.refreshToken) || refreshToken;
    const latestExp = latest.tokenExpiresAt ? new Date(latest.tokenExpiresAt).getTime() : null;
    if (!options?.forceRefresh && latestExp && latestExp - Date.now() > 5 * 60_000) {
      connection.accessToken = latest.accessToken;
      connection.refreshToken = latest.refreshToken;
      connection.tokenExpiresAt = latest.tokenExpiresAt;
      return latestAccess;
    }

    if (!latestRefresh) {
      if (isExpiredOrExpiring || options?.forceRefresh) {
        const msg =
          "TikTok access token expired and no refresh token is saved. Reconnect TikTok in Settings → Channels.";
        await persistConnectionAuthError(connection, msg);
        throw new Error(msg);
      }
      return latestAccess;
    }

    const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
    if (!clientKey || !clientSecret) {
      if (isExpiredOrExpiring || options?.forceRefresh) {
        const msg =
          "TikTok access token expired and TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET are not configured on the server to refresh it.";
        await persistConnectionAuthError(connection, msg);
        throw new Error(msg);
      }
      return latestAccess;
    }

    const body = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: latestRefresh,
    });

    const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (res.ok && json.access_token) {
      const freshAccess = json.access_token.trim();
      const freshRefresh = json.refresh_token?.trim() || latestRefresh;
      const freshExpiresAt = json.expires_in
        ? new Date(Date.now() + json.expires_in * 1000)
        : connection.tokenExpiresAt;
      const cleanMeta = { ...(connection.metadata ?? {}) };
      delete cleanMeta.lastAuthError;

      const encryptedAccess = encryptSecret(freshAccess);
      const encryptedRefresh = encryptOptionalSecret(freshRefresh);

      connection.accessToken = encryptedAccess;
      connection.refreshToken = encryptedRefresh;
      connection.tokenExpiresAt = freshExpiresAt;
      connection.metadata = cleanMeta;

      await db
        .update(socialConnections)
        .set({
          accessToken: encryptedAccess,
          refreshToken: encryptedRefresh,
          tokenExpiresAt: freshExpiresAt,
          metadata: cleanMeta,
          updatedAt: new Date(),
        })
        .where(eq(socialConnections.id, connection.id));
      return freshAccess;
    }

    const detail = json.error_description || json.error || `HTTP ${res.status}`;
    const msg = `TikTok token refresh failed (${detail}). Reconnect TikTok in Settings → Channels.`;
    await persistConnectionAuthError(connection, msg);
    throw new Error(msg);
  });
}

export interface TikTokCreatorInfo {
  creatorNickname?: string;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec?: number;
}

export async function queryTikTokCreatorInfo(accessToken: string): Promise<TikTokCreatorInfo> {
  const res = await fetch("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({}),
  });
  const json = (await res.json()) as {
    data?: {
      creator_nickname?: string;
      privacy_level_options?: string[];
      comment_disabled?: boolean;
      duet_disabled?: boolean;
      stitch_disabled?: boolean;
      max_video_post_duration_sec?: number;
    };
    error?: { code?: string; message?: string };
  };
  if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
    throw new Error(
      json.error?.message ||
        json.error?.code ||
        `TikTok creator_info/query failed (${res.status})`,
    );
  }
  return {
    creatorNickname: json.data?.creator_nickname,
    privacyLevelOptions: json.data?.privacy_level_options ?? ["SELF_ONLY"],
    commentDisabled: Boolean(json.data?.comment_disabled),
    duetDisabled: Boolean(json.data?.duet_disabled),
    stitchDisabled: Boolean(json.data?.stitch_disabled),
    maxVideoPostDurationSec: json.data?.max_video_post_duration_sec,
  };
}

export async function pollTikTokPublishStatus(
  publishId: string,
  accessToken: string,
  options?: { pollIntervalMs?: number; maxAttempts?: number },
): Promise<{ status: string; publicPostId?: string; failReason?: string }> {
  const pollIntervalMs = options?.pollIntervalMs ?? 2500;
  const maxAttempts = options?.maxAttempts ?? 12;

  let lastStatus = "PROCESSING_UPLOAD";
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (pollIntervalMs > 0 && attempt > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    const res = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({ publish_id: publishId }),
    });
    const json = (await res.json()) as {
      data?: {
        status?: string;
        fail_reason?: string;
        publicaly_available_post_id?: Array<string | number>;
      };
      error?: { code?: string; message?: string };
    };
    if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
      throw new Error(
        json.error?.message ||
          json.error?.code ||
          `TikTok status/fetch failed (${res.status})`,
      );
    }

    lastStatus = json.data?.status ?? "PROCESSING_UPLOAD";
    if (lastStatus === "PUBLISH_COMPLETE") {
      const publicId = json.data?.publicaly_available_post_id?.[0];
      return {
        status: lastStatus,
        publicPostId: publicId !== undefined ? String(publicId) : undefined,
      };
    }
    if (lastStatus === "FAILED") {
      return {
        status: lastStatus,
        failReason: json.data?.fail_reason || "TikTok rejected the uploaded video.",
      };
    }
  }

  return { status: lastStatus };
}

async function publishToTikTok(
  post: SocialPostRecord,
  connection: SocialConnectionRecord,
): Promise<PlatformDeliveryState> {
  if (!post.videoUrl) {
    throw new Error("Attach a video (.mp4) before publishing to TikTok.");
  }

  const accessToken = await ensureFreshTikTokToken(connection);
  const videoBytes = await loadVideoBuffer(post.videoUrl);
  const videoSize = videoBytes.byteLength;

  if (videoSize === 0) {
    throw new Error("Video file is empty (0 bytes).");
  }

  const mode = connection.metadata?.tiktokPostMode ?? "inbox";
  const { caption } = assemblePlatformPostCopy(post, "tiktok");

  // TikTok Direct Post API audit compliance: always call creator_info/query
  // before direct posting so privacy_level and interaction flags honor creator limits.
  let creatorInfo: TikTokCreatorInfo | null = null;
  if (mode === "direct") {
    creatorInfo = await queryTikTokCreatorInfo(accessToken);
  }

  const initEndpoint =
    mode === "direct"
      ? "https://open.tiktokapis.com/v2/post/publish/video/init/"
      : "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";

  // TikTok Content Posting API v2 caps single chunk_size at 64 MiB.
  // Use a single chunk for videos <= 60 MiB; otherwise 10 MiB chunks with remainder merged
  // into the final chunk (per TikTok's chunking rules: floor(video_size / chunk_size)).
  const TIKTOK_SINGLE_CHUNK_MAX = 60 * 1024 * 1024;
  const TIKTOK_MULTI_CHUNK_SIZE = 10 * 1024 * 1024;
  const chunkSize = videoSize <= TIKTOK_SINGLE_CHUNK_MAX ? videoSize : TIKTOK_MULTI_CHUNK_SIZE;
  const totalChunkCount =
    videoSize <= TIKTOK_SINGLE_CHUNK_MAX ? 1 : Math.max(1, Math.floor(videoSize / chunkSize));

  const desiredPrivacy = connection.metadata?.tiktokPrivacyLevel ?? "PUBLIC_TO_EVERYONE";
  const resolvedPrivacy =
    creatorInfo &&
    creatorInfo.privacyLevelOptions.length > 0 &&
    !creatorInfo.privacyLevelOptions.includes(desiredPrivacy)
      ? creatorInfo.privacyLevelOptions[0]!
      : desiredPrivacy;

  const initPayload =
    mode === "direct"
      ? {
          post_info: {
            title: caption,
            privacy_level: resolvedPrivacy,
            disable_duet: Boolean(
              connection.metadata?.tiktokDisableDuet || creatorInfo?.duetDisabled,
            ),
            disable_comment: Boolean(
              connection.metadata?.tiktokDisableComment || creatorInfo?.commentDisabled,
            ),
            disable_stitch: Boolean(
              connection.metadata?.tiktokDisableStitch || creatorInfo?.stitchDisabled,
            ),
          },
          source_info: {
            source: "FILE_UPLOAD",
            video_size: videoSize,
            chunk_size: chunkSize,
            total_chunk_count: totalChunkCount,
          },
        }
      : {
          source_info: {
            source: "FILE_UPLOAD",
            video_size: videoSize,
            chunk_size: chunkSize,
            total_chunk_count: totalChunkCount,
          },
        };

  const initRes = await fetch(initEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(initPayload),
  });

  const initJson = (await initRes.json()) as {
    data?: { publish_id?: string; upload_url?: string };
    error?: { code?: string; message?: string };
  };

  if (
    !initRes.ok ||
    (initJson.error?.code && initJson.error.code !== "ok") ||
    !initJson.data?.upload_url
  ) {
    throw new Error(
      initJson.error?.message ||
        initJson.error?.code ||
        `TikTok init failed (${initRes.status})`,
    );
  }

  const uploadUrl = initJson.data.upload_url;
  const publishId = initJson.data.publish_id ?? `tt-${Date.now()}`;

  for (let chunkIdx = 0; chunkIdx < totalChunkCount; chunkIdx++) {
    const start = chunkIdx * chunkSize;
    const endExclusive = chunkIdx === totalChunkCount - 1 ? videoSize : start + chunkSize;
    const slice = videoBytes.subarray(start, endExclusive);
    const uploadRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(slice.byteLength),
        "Content-Range": `bytes ${start}-${endExclusive - 1}/${videoSize}`,
      },
      body: Buffer.from(slice),
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text().catch(() => "");
      throw new Error(
        `TikTok binary upload failed (${uploadRes.status}${errText ? `: ${errText.slice(0, 180)}` : ""})`,
      );
    }
  }

  if (mode === "direct") {
    const poll = await pollTikTokPublishStatus(publishId, accessToken, {
      pollIntervalMs: process.env.VITEST ? 0 : 2500,
      maxAttempts: process.env.VITEST ? 3 : 12,
    });
    if (poll.status === "FAILED") {
      throw new Error(`TikTok direct publish failed: ${poll.failReason}`);
    }
    return {
      status: "published",
      externalPostId: poll.publicPostId ?? publishId,
      externalUrl: "https://www.tiktok.com/tiktokstudio/content",
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    status: "inbox_ready",
    externalPostId: publishId,
    externalUrl: "https://www.tiktok.com/tiktokstudio/content",
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 3. YouTube Shorts Publisher (YouTube Data API v3 Resumable Upload)
// ============================================================================

export async function ensureFreshYouTubeToken(
  connection: SocialConnectionRecord,
  options?: { forceRefresh?: boolean },
): Promise<string> {
  const accessToken = decryptSecret(connection.accessToken);
  const refreshToken = decryptOptionalSecret(connection.refreshToken);
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : null;
  const now = Date.now();
  const isExpiredOrExpiring = Boolean(expiresAt && expiresAt - now <= 5 * 60_000);

  // If the stored access token is still comfortably valid (> 5 min left) and not forced, reuse it
  if (!options?.forceRefresh && expiresAt && !isExpiredOrExpiring) {
    return accessToken;
  }

  return withConnectionRefreshLock(`youtube:${connection.id}`, async () => {
    const latestRows = await db
      .select()
      .from(socialConnections)
      .where(eq(socialConnections.id, connection.id))
      .limit(1);
    const latest = latestRows[0] ?? connection;
    const latestAccess = decryptSecret(latest.accessToken);
    const latestRefresh = decryptOptionalSecret(latest.refreshToken) || refreshToken;
    const latestExp = latest.tokenExpiresAt ? new Date(latest.tokenExpiresAt).getTime() : null;
    if (!options?.forceRefresh && latestExp && latestExp - Date.now() > 5 * 60_000) {
      connection.accessToken = latest.accessToken;
      connection.tokenExpiresAt = latest.tokenExpiresAt;
      return latestAccess;
    }

    if (!latestRefresh) {
      if (isExpiredOrExpiring || options?.forceRefresh) {
        const msg =
          "YouTube access token expired and no refresh token is saved. Reconnect YouTube Shorts in Settings → Channels.";
        await persistConnectionAuthError(connection, msg);
        throw new Error(msg);
      }
      return latestAccess;
    }

    const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || process.env.YOUTUBE_CLIENT_ID?.trim();
    const clientSecret =
      process.env.GOOGLE_CLIENT_SECRET?.trim() || process.env.YOUTUBE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      if (isExpiredOrExpiring || options?.forceRefresh) {
        const msg =
          "YouTube access token expired and GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured on the server to auto-refresh it.";
        await persistConnectionAuthError(connection, msg);
        throw new Error(msg);
      }
      return latestAccess;
    }

    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: latestRefresh,
      grant_type: "refresh_token",
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const json = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (res.ok && json.access_token) {
      const freshAccess = json.access_token.trim();
      const freshExpiresAt = json.expires_in
        ? new Date(Date.now() + json.expires_in * 1000)
        : connection.tokenExpiresAt;
      const cleanMeta = { ...(connection.metadata ?? {}) };
      delete cleanMeta.lastAuthError;

      const encryptedAccess = encryptSecret(freshAccess);
      connection.accessToken = encryptedAccess;
      connection.tokenExpiresAt = freshExpiresAt;
      connection.metadata = cleanMeta;

      await db
        .update(socialConnections)
        .set({
          accessToken: encryptedAccess,
          tokenExpiresAt: freshExpiresAt,
          metadata: cleanMeta,
          updatedAt: new Date(),
        })
        .where(eq(socialConnections.id, connection.id));
      return freshAccess;
    }

    const msg =
      json.error === "invalid_grant"
        ? "YouTube refresh token expired or was revoked (invalid_grant). Reconnect YouTube Shorts in Settings → Channels. Tip: publish your Google Cloud OAuth app to Production so refresh tokens don't expire after 7 days."
        : `YouTube token refresh failed (${res.status}): ${json.error_description || json.error || "Unknown OAuth error"}. Reconnect YouTube Shorts in Settings → Channels.`;
    await persistConnectionAuthError(connection, msg);
    throw new Error(msg);
  });
}

async function publishToYouTubeShorts(
  post: SocialPostRecord,
  connection: SocialConnectionRecord,
): Promise<PlatformDeliveryState> {
  if (!post.videoUrl) {
    throw new Error("Attach a video (.mp4) before publishing to YouTube Shorts.");
  }

  let accessToken = await ensureFreshYouTubeToken(connection);
  const videoBytes = await loadVideoBuffer(post.videoUrl);
  const videoSize = videoBytes.byteLength;

  const ytCopy = assemblePlatformPostCopy(post, "youtube_shorts");
  const titleWithShorts = ytCopy.title;
  const description = ytCopy.caption;
  const privacyStatus = connection.metadata?.youtubePrivacy ?? "public";

  const categoryId =
    connection.metadata?.youtubeCategoryId?.trim() ||
    (post.contentMode === "creator_brand" ? "22" : "10"); // 22 = People & Blogs, 10 = Music

  const metadataBody = {
    snippet: {
      title: titleWithShorts,
      description,
      categoryId,
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };

  const requestUploadInit = (token: string) =>
    fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(videoSize),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify(metadataBody),
      },
    );

  let initRes = await requestUploadInit(accessToken);

  // If Google rejected the cached access token with 401 (e.g. clock skew or mid-hour expiry),
  // force one token refresh and retry cleanly before failing.
  if (initRes.status === 401 && connection.refreshToken?.trim()) {
    accessToken = await ensureFreshYouTubeToken(connection, { forceRefresh: true });
    initRes = await requestUploadInit(accessToken);
  }

  if (!initRes.ok) {
    const errText = await initRes.text();
    if (initRes.status === 401) {
      const authMsg =
        "YouTube authentication expired (401). Reconnect YouTube Shorts in Settings → Channels.";
      await persistConnectionAuthError(connection, authMsg);
      throw new Error(authMsg);
    }
    throw new Error(`YouTube upload init failed (${initRes.status}): ${errText.slice(0, 220)}`);
  }

  const uploadLocation = initRes.headers.get("location");
  if (!uploadLocation) {
    throw new Error("YouTube API did not return a resumable upload Location header.");
  }

  const uploadRes = await fetch(uploadLocation, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(videoSize),
    },
    body: Buffer.from(videoBytes),
  });

  const uploadJson = (await uploadRes.json()) as {
    id?: string;
    error?: { message?: string };
  };

  if (!uploadRes.ok || !uploadJson.id) {
    throw new Error(
      uploadJson.error?.message || `YouTube video upload failed (${uploadRes.status})`,
    );
  }

  return {
    status: "published",
    externalPostId: uploadJson.id,
    externalUrl: `https://www.youtube.com/shorts/${uploadJson.id}`,
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 4. Unified Post Publisher & Account Verifier
// ============================================================================

export async function publishSocialPostToPlatforms(
  postId: string,
  userId: string,
  targetPlatforms?: Array<PublishablePlatform | "instagram_story">,
  options?: { isImmediatePublish?: boolean },
): Promise<{
  deliveries: PlatformDeliveries;
  allSucceeded: boolean;
  anySucceeded: boolean;
}> {
  await ensureSchemaInitialized();

  const [postRows, userConnections, profileRows] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.id, postId), eq(socialPosts.userId, userId)))
      .limit(1),
    db.select().from(socialConnections).where(eq(socialConnections.userId, userId)),
    db.select().from(artistProfiles).where(eq(artistProfiles.userId, userId)).limit(1),
  ]);

  const post = postRows[0];
  if (!post) {
    throw new Error("Post not found");
  }
  const profile = profileRows[0] ?? null;

  const trackRows = post.catalogItemId
    ? await db
        .select()
        .from(artistCatalogItems)
        .where(eq(artistCatalogItems.id, post.catalogItemId))
        .limit(1)
    : [];
  const linkedTrack = trackRows[0] ?? null;

  const shouldPostFirstComment = post.autoFirstComment !== false;
  const firstCommentMessage = shouldPostFirstComment
    ? buildAutoFirstCommentText({ post, track: linkedTrack, profile })
    : "";

  const platformsToRun: Array<PublishablePlatform | "instagram_story"> = Array.from(
    new Set(
      targetPlatforms && targetPlatforms.length > 0
        ? targetPlatforms
        : (post.platforms ?? []).filter(isDirectlyDeliverablePlatform),
    ),
  );

  if (platformsToRun.length === 0) {
    throw new Error("Select at least one platform (IG Reels, IG Story, TikTok, or YouTube Shorts).");
  }

  const deliveries: PlatformDeliveries = { ...(post.platformDeliveries ?? {}) };

  // Mark pending channels as "publishing" upfront to guard against concurrent double-publish
  let deliveryPersistChain: Promise<void> = Promise.resolve();
  const persistDeliveriesSnapshot = () => {
    const snapshot: PlatformDeliveries = { ...deliveries };
    deliveryPersistChain = deliveryPersistChain.then(async () => {
      await db
        .update(socialPosts)
        .set({ platformDeliveries: snapshot, updatedAt: new Date() })
        .where(eq(socialPosts.id, post.id));
    });
    return deliveryPersistChain;
  };

  const platformsToExecute: Array<PublishablePlatform | "instagram_story"> = [];
  for (const platform of platformsToRun) {
    const existingStatus = deliveries[platform]?.status;
    if (
      existingStatus === "published" ||
      existingStatus === "inbox_ready" ||
      existingStatus === "publishing"
    ) {
      continue;
    }
    deliveries[platform] = {
      status: "publishing",
      updatedAt: new Date().toISOString(),
    };
    platformsToExecute.push(platform);
  }
  if (platformsToExecute.length > 0) {
    await persistDeliveriesSnapshot();
  }

  // Publish all target channels in parallel, persisting each platform's receipt immediately
  // so a partial crash never loses an already-published channel receipt or causes double-posting.
  await Promise.all(
    platformsToExecute.map(async (platform) => {
      const connPlatform = platform === "instagram_story" ? "instagram_reels" : platform;
      const conn =
        (post.workspaceId
          ? userConnections.find(
              (c) => c.platform === connPlatform && c.workspaceId === post.workspaceId,
            )
          : undefined) ?? userConnections.find((c) => c.platform === connPlatform);
      if (!conn) {
        deliveries[platform] = {
          status: "failed",
          error: `No ${connPlatform.replace("_", " ")} account connected in Settings.`,
          updatedAt: new Date().toISOString(),
        };
        await persistDeliveriesSnapshot();
        return;
      }

      try {
        if (platform === "instagram_reels") {
          const res = await publishToInstagramReels(post, conn);
          if (shouldPostFirstComment && res.externalPostId && firstCommentMessage) {
            const commentRes = await postInstagramFirstComment({
              mediaId: res.externalPostId,
              text: firstCommentMessage,
              accessToken: decryptSecret(conn.accessToken),
            });
            res.firstCommentStatus = commentRes.ok ? "posted" : "failed";
            res.firstCommentId = commentRes.commentId;
            res.firstCommentError = commentRes.error;
          }
          deliveries[platform] = res;
        } else if (platform === "instagram_story") {
          if (post.videoUrl && !post.thumbnailUrl) {
            deliveries[platform] = await publishVideoToInstagramStory(post.videoUrl, conn);
          } else {
            const storyImage = post.thumbnailUrl || post.videoUrl || "";
            deliveries[platform] = await publishImageToInstagramStory(storyImage, conn);
          }
        } else if (platform === "tiktok") {
          deliveries[platform] = await publishToTikTok(post, conn);
        } else if (platform === "youtube_shorts") {
          const res = await publishToYouTubeShorts(post, conn);
          if (shouldPostFirstComment && res.externalPostId && firstCommentMessage) {
            const freshToken = await ensureFreshYouTubeToken(conn);
            const commentRes = await postYouTubeFirstComment({
              videoId: res.externalPostId,
              text: firstCommentMessage,
              accessToken: freshToken,
            });
            res.firstCommentStatus = commentRes.ok ? "posted" : "failed";
            res.firstCommentId = commentRes.commentId;
            res.firstCommentError = commentRes.error;
          }
          deliveries[platform] = res;
        }
      } catch (err) {
        deliveries[platform] = {
          status: "failed",
          error: err instanceof Error ? err.message : "Publishing failed",
          updatedAt: new Date().toISOString(),
        };
      } finally {
        await persistDeliveriesSnapshot();
      }
    }),
  );

  const states = platformsToRun.map((p) => deliveries[p]?.status);
  const allTargetPlatforms = (post.platforms ?? []).filter(isDirectlyDeliverablePlatform);
  const allPostPlatformsSucceeded =
    allTargetPlatforms.length > 0 &&
    allTargetPlatforms.every((p) => {
      const st = deliveries[p]?.status;
      return st === "published" || st === "inbox_ready";
    });
  const allSucceeded =
    states.length > 0 && states.every((s) => s === "published" || s === "inbox_ready");
  const anySucceeded = states.some((s) => s === "published" || s === "inbox_ready");

  const firstPublishedUrl =
    deliveries.youtube_shorts?.externalUrl ||
    deliveries.instagram_reels?.externalUrl ||
    deliveries.tiktok?.externalUrl ||
    post.publishedUrl ||
    null;

  const now = new Date();
  const hasFutureSlot =
    post.scheduledFor !== null &&
    post.scheduledFor !== undefined &&
    new Date(post.scheduledFor).getTime() > now.getTime();

  // When publishing immediately ("Publish Now") or finishing early before a future slot,
  // clear the future scheduledFor date so the post does NOT linger on a future calendar day
  // or block an upcoming cadence slot.
  const statusUpdates: Record<string, unknown> = {
    platformDeliveries: deliveries,
    updatedAt: now,
  };

  if (allPostPlatformsSucceeded) {
    statusUpdates.status = "posted";
    statusUpdates.reviewStatus = "published";
    statusUpdates.postedAt = now;
    statusUpdates.autoPublish = false;
    statusUpdates.publishedUrl = firstPublishedUrl;
    if (options?.isImmediatePublish || hasFutureSlot) {
      statusUpdates.scheduledFor = now;
    }
  } else if (options?.isImmediatePublish && anySucceeded) {
    // Partial immediate publish (e.g. IG live, TikTok/YT failed): take it off the future
    // scheduled slot and disable autoPublish so the user can retry only the failed channels.
    statusUpdates.autoPublish = false;
    statusUpdates.scheduledFor = now;
    statusUpdates.postedAt = post.postedAt ?? now;
    statusUpdates.publishedUrl = firstPublishedUrl;
  }

  await db
    .update(socialPosts)
    .set(statusUpdates)
    .where(eq(socialPosts.id, post.id));

  return { deliveries, allSucceeded, anySucceeded };
}

export type TokenHealthStatus = "healthy" | "expiring_soon" | "expired" | "no_expiry";

export function evaluateTokenHealth(conn: {
  tokenExpiresAt: Date | string | null;
  refreshToken?: string | null;
  metadata?: { lastAuthError?: string | null } | null;
}): {
  tokenHealth: TokenHealthStatus;
  daysUntilExpiry: number | null;
} {
  if (conn.metadata?.lastAuthError) {
    return { tokenHealth: "expired", daysUntilExpiry: 0 };
  }
  if (!conn.tokenExpiresAt) {
    return { tokenHealth: "no_expiry", daysUntilExpiry: null };
  }
  const expiresMs = new Date(conn.tokenExpiresAt).getTime();
  if (Number.isNaN(expiresMs)) {
    return { tokenHealth: "no_expiry", daysUntilExpiry: null };
  }
  const diffDays = Math.ceil((expiresMs - Date.now()) / 86_400_000);
  if (diffDays <= 0) {
    // If we have a refresh token (YouTube / TikTok), access token auto-refreshes transparently
    if (conn.refreshToken) {
      return { tokenHealth: "healthy", daysUntilExpiry: diffDays };
    }
    return { tokenHealth: "expired", daysUntilExpiry: diffDays };
  }
  if (diffDays <= 7 && !conn.refreshToken) {
    return { tokenHealth: "expiring_soon", daysUntilExpiry: diffDays };
  }
  return { tokenHealth: "healthy", daysUntilExpiry: diffDays };
}

export async function testSocialConnection(
  connection: SocialConnectionRecord,
): Promise<{ ok: boolean; accountLabel: string; message: string }> {
  try {
    if (connection.platform === "instagram_reels") {
      const accessToken = decryptSecret(connection.accessToken);
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(connection.externalAccountId)}?fields=id,username,name`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      const json = (await res.json()) as {
        username?: string;
        name?: string;
        error?: { message?: string };
      };
      if (!res.ok) {
        return {
          ok: false,
          accountLabel: connection.accountName,
          message: json.error?.message || `Graph API returned ${res.status}`,
        };
      }
      const handle = json.username ? `@${json.username}` : json.name || connection.accountName;
      return {
        ok: true,
        accountLabel: handle,
        message: `Connected to Instagram Business account ${handle}`,
      };
    }

    if (connection.platform === "tiktok") {
      // Only request fields covered by `user.info.basic` (`open_id`, `display_name`).
      // Requesting `username` requires the separate `user.info.profile` scope and causes
      // TikTok to reject the request with `scope_not_authorized`.
      let token = await ensureFreshTikTokToken(connection);
      let res = await fetch(
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (res.status === 401 && connection.refreshToken?.trim()) {
        token = await ensureFreshTikTokToken(connection, { forceRefresh: true });
        res = await fetch(
          "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
          {
            headers: { Authorization: `Bearer ${token}` },
          },
        );
      }
      const json = (await res.json()) as {
        data?: { user?: { display_name?: string } };
        error?: { code?: string; message?: string };
      };
      if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
        const msg = json.error?.message || `TikTok API returned ${res.status}`;
        if (res.status === 401 || json.error?.code === "access_token_invalid") {
          await persistConnectionAuthError(connection, msg);
        }
        return {
          ok: false,
          accountLabel: connection.accountName,
          message: msg,
        };
      }
      if (connection.metadata?.lastAuthError) {
        await persistConnectionAuthError(connection, null);
      }
      const name = json.data?.user?.display_name || connection.accountName;
      return {
        ok: true,
        accountLabel: name,
        message: `TikTok token valid for ${name}`,
      };
    }

    if (connection.platform === "youtube_shorts") {
      let token = await ensureFreshYouTubeToken(connection);
      let res = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (res.status === 401 && connection.refreshToken?.trim()) {
        token = await ensureFreshYouTubeToken(connection, { forceRefresh: true });
        res = await fetch(
          "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
          {
            headers: { Authorization: `Bearer ${token}` },
          },
        );
      }
      const json = (await res.json()) as {
        items?: Array<{ id?: string; snippet?: { title?: string } }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        const msg = json.error?.message || `YouTube API returned ${res.status}`;
        if (res.status === 401) {
          await persistConnectionAuthError(connection, msg);
        }
        return {
          ok: false,
          accountLabel: connection.accountName,
          message: msg,
        };
      }
      if (connection.metadata?.lastAuthError) {
        await persistConnectionAuthError(connection, null);
      }
      const title = json.items?.[0]?.snippet?.title || connection.accountName;
      return {
        ok: true,
        accountLabel: title,
        message: `Connected to YouTube channel "${title}"`,
      };
    }

    return { ok: false, accountLabel: connection.accountName, message: "Unknown platform" };
  } catch (err) {
    return {
      ok: false,
      accountLabel: connection.accountName,
      message: err instanceof Error ? err.message : "Network error testing connection",
    };
  }
}

// ============================================================================
// 5. Legacy Scheduler Entrypoint (Deprecated — Unified into jobs.server.ts)
// ============================================================================
// Kept only as a safe no-op export for backwards compatibility; all scheduled
// autopilot publishing flows strictly through `autopilot-scheduler.server.ts`
// + `jobs.server.ts` (enforcing `reviewStatus === "approved"` and job locking).

export async function runDueScheduledPosts(): Promise<number> {
  return 0;
}

export function ensureSocialSchedulerRunning(): void {
  // Unified into `ensureBackgroundWorkerRunning()` in `jobs.server.ts`
}
