import { and, eq, lte, ne } from "drizzle-orm";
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

export function assemblePostCaption(post: {
  onScreenHookEn?: string | null;
  captionEn?: string | null;
  ctaEn?: string | null;
  hashtags?: string[] | null;
}): string {
  const hook = post.onScreenHookEn?.trim() || "";
  const body = post.captionEn?.trim() || "";
  const cta = post.ctaEn?.trim() || "";
  const tags = (post.hashtags ?? []).filter(Boolean).join(" ").trim();

  const sections: string[] = [];
  if (hook && !body.startsWith(hook)) {
    sections.push(hook);
  }
  if (body) {
    sections.push(body);
  }
  if (cta && !body.includes(cta)) {
    sections.push(cta);
  }
  if (tags) {
    sections.push(tags);
  }
  return sections.join("\n\n").trim();
}

/**
 * Resolves platform-native title & caption/description from `post.platformCopy`,
 * falling back cleanly to the shared caption when no per-platform override is set.
 */
export function assemblePlatformPostCopy(
  post: Pick<
    SocialPostRecord,
    "title" | "onScreenHookEn" | "captionEn" | "ctaEn" | "hashtags" | "platformCopy"
  >,
  platform: PublishablePlatform,
): { title: string; caption: string } {
  const sharedCaption = assemblePostCaption(post);
  const sharedTags = (post.hashtags ?? []).filter(Boolean).join(" ").trim();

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
    const description = yt?.description?.trim() || sharedCaption;
    return { title: titleWithShorts, caption: description };
  }

  if (platform === "instagram_reels") {
    const ig = post.platformCopy?.instagram_reels;
    const body = ig?.caption?.trim();
    const tags = ig?.hashtags?.length ? ig.hashtags.filter(Boolean).join(" ").trim() : sharedTags;
    if (body) {
      const full = tags && !body.includes(tags) ? `${body}\n\n${tags}` : body;
      return { title: post.title, caption: full.trim() };
    }
    return { title: post.title, caption: sharedCaption };
  }

  // TikTok
  const tt = post.platformCopy?.tiktok;
  const body = tt?.caption?.trim();
  const tags = tt?.hashtags?.length ? tt.hashtags.filter(Boolean).join(" ").trim() : sharedTags;
  if (body) {
    const full = tags && !body.includes(tags) ? `${body}\n\n${tags}` : body;
    return { title: post.title, caption: full.trim().slice(0, 2200) };
  }
  return { title: post.title, caption: sharedCaption.slice(0, 2200) };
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
  if (videoUrl.startsWith("http://") || videoUrl.startsWith("https://")) {
    return videoUrl;
  }
  const base = getPublicBaseUrl();
  return `${base}${videoUrl.startsWith("/") ? "" : "/"}${videoUrl}`;
}

async function loadVideoBuffer(videoUrl: string): Promise<Uint8Array> {
  const trimmed = videoUrl.trim();
  const base = getPublicBaseUrl();
  const mediaPrefix = `${base}/api/socials/media/`;
  if (trimmed.startsWith("/api/socials/media/")) {
    return readMediaBuffer(trimmed);
  }
  if (trimmed.startsWith(mediaPrefix)) {
    return readMediaBuffer(trimmed.slice(base.length));
  }
  const ownStorageKey = tryNormalizeStorageKey(trimmed);
  if (ownStorageKey) {
    return readMediaBuffer(ownStorageKey);
  }

  const resolvedUrl = resolvePublicVideoUrl(trimmed);
  const res = await fetch(resolvedUrl);
  if (!res.ok) {
    throw new Error(`Could not fetch video from URL (${res.status}): ${resolvedUrl}`);
  }
  const ab = await res.arrayBuffer();
  return new Uint8Array(ab);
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
  const accessToken = connection.accessToken.trim();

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
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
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
      `https://graph.facebook.com/v21.0/${encodeURIComponent(publishJson.id)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`,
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
  const accessToken = connection.accessToken.trim();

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
      `https://graph.facebook.com/v21.0/${encodeURIComponent(creationId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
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

async function ensureFreshTikTokToken(
  connection: SocialConnectionRecord,
  options?: { forceRefresh?: boolean },
): Promise<string> {
  const accessToken = connection.accessToken.trim();
  const refreshToken = connection.refreshToken?.trim() || null;
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : null;
  const now = Date.now();
  const isExpiredOrExpiring = Boolean(expiresAt && expiresAt - now <= 5 * 60_000);

  if (!options?.forceRefresh && !isExpiredOrExpiring) {
    return accessToken;
  }

  if (!refreshToken) {
    if (isExpiredOrExpiring || options?.forceRefresh) {
      const msg =
        "TikTok access token expired and no refresh token is saved. Reconnect TikTok in Settings → Channels.";
      await persistConnectionAuthError(connection, msg);
      throw new Error(msg);
    }
    return accessToken;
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
    return accessToken;
  }

  const body = new URLSearchParams({
    client_key: clientKey,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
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
    const freshRefresh = json.refresh_token?.trim() || refreshToken;
    const freshExpiresAt = json.expires_in
      ? new Date(Date.now() + json.expires_in * 1000)
      : connection.tokenExpiresAt;
    const cleanMeta = { ...(connection.metadata ?? {}) };
    delete cleanMeta.lastAuthError;

    connection.accessToken = freshAccess;
    connection.refreshToken = freshRefresh;
    connection.tokenExpiresAt = freshExpiresAt;
    connection.metadata = cleanMeta;

    await db
      .update(socialConnections)
      .set({
        accessToken: freshAccess,
        refreshToken: freshRefresh,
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

  const initPayload =
    mode === "direct"
      ? {
          post_info: {
            title: caption,
            privacy_level: connection.metadata?.tiktokPrivacyLevel ?? "PUBLIC_TO_EVERYONE",
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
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

  return {
    status: mode === "direct" ? "published" : "inbox_ready",
    externalPostId: publishId,
    externalUrl: "https://www.tiktok.com/tiktokstudio/content",
    updatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 3. YouTube Shorts Publisher (YouTube Data API v3 Resumable Upload)
// ============================================================================

async function ensureFreshYouTubeToken(
  connection: SocialConnectionRecord,
  options?: { forceRefresh?: boolean },
): Promise<string> {
  const accessToken = connection.accessToken.trim();
  const refreshToken = connection.refreshToken?.trim() || null;
  const expiresAt = connection.tokenExpiresAt ? new Date(connection.tokenExpiresAt).getTime() : null;
  const now = Date.now();
  const isExpiredOrExpiring = Boolean(expiresAt && expiresAt - now <= 5 * 60_000);

  // If the stored access token is still comfortably valid (> 5 min left) and not forced, reuse it
  if (!options?.forceRefresh && expiresAt && !isExpiredOrExpiring) {
    return accessToken;
  }

  if (!refreshToken) {
    if (isExpiredOrExpiring || options?.forceRefresh) {
      const msg =
        "YouTube access token expired and no refresh token is saved. Reconnect YouTube Shorts in Settings → Channels.";
      await persistConnectionAuthError(connection, msg);
      throw new Error(msg);
    }
    return accessToken;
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
    return accessToken;
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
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

    connection.accessToken = freshAccess;
    connection.tokenExpiresAt = freshExpiresAt;
    connection.metadata = cleanMeta;

    await db
      .update(socialConnections)
      .set({
        accessToken: freshAccess,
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

  const metadataBody = {
    snippet: {
      title: titleWithShorts,
      description,
      categoryId: "10", // Music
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

  // Publish all target channels in parallel (cuts multi-platform Publish Now latency 2-3x
  // and prevents slow Instagram container polling from blocking TikTok/YouTube uploads).
  // Already-delivered channels are safely skipped so retrying a partial publish never double-posts.
  await Promise.all(
    platformsToRun.map(async (platform) => {
      const existingStatus = deliveries[platform]?.status;
      if (existingStatus === "published" || existingStatus === "inbox_ready") {
        return;
      }

      const connPlatform = platform === "instagram_story" ? "instagram_reels" : platform;
      const conn = userConnections.find((c) => c.platform === connPlatform);
      if (!conn) {
        deliveries[platform] = {
          status: "failed",
          error: `No ${connPlatform.replace("_", " ")} account connected in Settings.`,
          updatedAt: new Date().toISOString(),
        };
        return;
      }

      try {
        if (platform === "instagram_reels") {
          const res = await publishToInstagramReels(post, conn);
          if (shouldPostFirstComment && res.externalPostId && firstCommentMessage) {
            const commentRes = await postInstagramFirstComment({
              mediaId: res.externalPostId,
              text: firstCommentMessage,
              accessToken: conn.accessToken.trim(),
            });
            res.firstCommentStatus = commentRes.ok ? "posted" : "failed";
            res.firstCommentId = commentRes.commentId;
            res.firstCommentError = commentRes.error;
          }
          deliveries[platform] = res;
        } else if (platform === "instagram_story") {
          const storyImage = post.thumbnailUrl || post.videoUrl || "";
          deliveries[platform] = await publishImageToInstagramStory(storyImage, conn);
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
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(connection.externalAccountId)}?fields=id,username,name&access_token=${encodeURIComponent(connection.accessToken)}`,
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
// 5. In-Process Background Scheduler (60s Tick on VPS/Node)
// ============================================================================

const globalForScheduler = globalThis as unknown as {
  __lilSbdSocialSchedulerStarted?: boolean;
  __lilSbdSocialSchedulerBusy?: boolean;
};

export async function runDueScheduledPosts(): Promise<number> {
  if (globalForScheduler.__lilSbdSocialSchedulerBusy) {
    return 0;
  }
  globalForScheduler.__lilSbdSocialSchedulerBusy = true;

  try {
    await ensureSchemaInitialized();
    const now = new Date();
    const duePosts = await db
      .select()
      .from(socialPosts)
      .where(
        and(
          eq(socialPosts.autoPublish, true),
          ne(socialPosts.status, "posted"),
          lte(socialPosts.scheduledFor, now),
        ),
      );

    let processedCount = 0;
    for (const post of duePosts) {
      if (!post.videoUrl) {
        continue;
      }
      const pendingPlatforms = (post.platforms ?? [])
        .filter(isPublishablePlatform)
        .filter((p) => {
          const st = post.platformDeliveries?.[p]?.status;
          return st !== "published" && st !== "inbox_ready" && st !== "failed";
        });

      if (pendingPlatforms.length === 0) {
        continue;
      }

      await publishSocialPostToPlatforms(post.id, post.userId, pendingPlatforms);
      processedCount++;
    }

    return processedCount;
  } catch (err) {
    console.error("[SocialScheduler] Error processing due posts:", err);
    return 0;
  } finally {
    globalForScheduler.__lilSbdSocialSchedulerBusy = false;
  }
}

export function ensureSocialSchedulerRunning(): void {
  if (globalForScheduler.__lilSbdSocialSchedulerStarted) {
    return;
  }
  if (process.env.VITEST) {
    return;
  }
  globalForScheduler.__lilSbdSocialSchedulerStarted = true;
  const timer = setInterval(() => {
    void runDueScheduledPosts();
  }, 60_000);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
}
