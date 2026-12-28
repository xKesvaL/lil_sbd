import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type PlatformDeliveries,
  type PostMetricsSnapshotRecord,
  postMetricsSnapshots,
  type SocialConnectionRecord,
  type SocialPlatform,
  type SocialPostRecord,
  socialConnections,
  socialPosts,
} from "@lilsbd/db/schema";
import {
  assemblePlatformPostCopy,
  ensureFreshMetaToken,
  ensureFreshTikTokToken,
  ensureFreshYouTubeToken,
} from "./social-publisher.server";

export interface PlatformAnalyticsBreakdown {
  platform: SocialPlatform;
  postsTracked: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
}

export interface ContentModeComparison {
  mode: "music" | "creator_brand";
  postsTracked: number;
  totalViews: number;
  avgViewsPerPost: number;
  engagementRatePct: number;
}

export interface TopPerformingPost {
  postId: string;
  title: string;
  contentMode: "music" | "creator_brand";
  editPreset: string | null;
  hookText: string | null;
  totalViews: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  platforms: SocialPlatform[];
}

export interface WorkspaceAnalyticsSummary {
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalSaves: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  trackedPostsCount: number;
  publishedPostsCount: number;
  platformBreakdown: PlatformAnalyticsBreakdown[];
  modeComparison: ContentModeComparison[];
  topPosts: TopPerformingPost[];
  winningPreset: string | null;
  closedLoopPromptHint: string | null;
}

export async function recordPostMetricsSnapshot(input: {
  userId: string;
  workspaceId: string;
  postId: string;
  platform: SocialPlatform;
  views: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  watchTimeSec?: number | null;
  completionRatePct?: number | null;
}): Promise<PostMetricsSnapshotRecord> {
  await ensureSchemaInitialized();
  const [created] = await db
    .insert(postMetricsSnapshots)
    .values({
      id: randomUUID(),
      postId: input.postId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      platform: input.platform,
      views: Math.max(0, Math.round(input.views)),
      likes: Math.max(0, Math.round(input.likes ?? 0)),
      comments: Math.max(0, Math.round(input.comments ?? 0)),
      shares: Math.max(0, Math.round(input.shares ?? 0)),
      saves: Math.max(0, Math.round(input.saves ?? 0)),
      watchTimeSec: input.watchTimeSec ?? null,
      completionRatePct: input.completionRatePct ?? null,
    })
    .returning();
  return created!;
}

/**
 * Aggregates the latest metrics snapshot per (postId, platform) in a workspace,
 * computing platform breakdowns, Music vs Creator Brand Mode ROI, and closed-loop
 * AI Director optimization hints.
 */
export async function getWorkspaceAnalyticsSummary(
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAnalyticsSummary> {
  await ensureSchemaInitialized();
  const [posts, snapshots] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(postMetricsSnapshots)
      .where(
        and(
          eq(postMetricsSnapshots.userId, userId),
          eq(postMetricsSnapshots.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(postMetricsSnapshots.capturedAt))
      .limit(500),
  ]);

  const postById = new Map(posts.map((p) => [p.id, p]));
  const publishedPostsCount = posts.filter(
    (p) => p.status === "posted" || p.reviewStatus === "published",
  ).length;

  // Keep only the latest snapshot per (postId, platform)
  const latestByPair = new Map<string, PostMetricsSnapshotRecord>();
  for (const snap of snapshots) {
    const pairKey = `${snap.postId}:${snap.platform}`;
    if (!latestByPair.has(pairKey)) {
      latestByPair.set(pairKey, snap);
    }
  }
  const latestSnapshots = Array.from(latestByPair.values());

  let totalViews = 0;
  let totalLikes = 0;
  let totalComments = 0;
  let totalShares = 0;
  let totalSaves = 0;
  const completionSamples: number[] = [];

  const byPlatform = new Map<
    SocialPlatform,
    {
      posts: Set<string>;
      views: number;
      likes: number;
      comments: number;
      shares: number;
      saves: number;
      completions: number[];
    }
  >();

  const byPost = new Map<
    string,
    {
      views: number;
      engagements: number;
      completions: number[];
      platforms: Set<SocialPlatform>;
    }
  >();

  for (const snap of latestSnapshots) {
    totalViews += snap.views;
    totalLikes += snap.likes;
    totalComments += snap.comments;
    totalShares += snap.shares;
    totalSaves += snap.saves;
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      completionSamples.push(snap.completionRatePct);
    }

    const pEntry = byPlatform.get(snap.platform) ?? {
      posts: new Set<string>(),
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      completions: [],
    };
    pEntry.posts.add(snap.postId);
    pEntry.views += snap.views;
    pEntry.likes += snap.likes;
    pEntry.comments += snap.comments;
    pEntry.shares += snap.shares;
    pEntry.saves += snap.saves;
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      pEntry.completions.push(snap.completionRatePct);
    }
    byPlatform.set(snap.platform, pEntry);

    const postAgg = byPost.get(snap.postId) ?? {
      views: 0,
      engagements: 0,
      completions: [],
      platforms: new Set<SocialPlatform>(),
    };
    postAgg.views += snap.views;
    postAgg.engagements += snap.likes + snap.comments + snap.shares + snap.saves;
    postAgg.platforms.add(snap.platform);
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      postAgg.completions.push(snap.completionRatePct);
    }
    byPost.set(snap.postId, postAgg);
  }

  const totalEngagements = totalLikes + totalComments + totalShares + totalSaves;
  const engagementRatePct =
    totalViews > 0 ? Number(((totalEngagements / totalViews) * 100).toFixed(2)) : 0;
  const avgCompletionRatePct =
    completionSamples.length > 0
      ? Number(
          (
            completionSamples.reduce((acc, v) => acc + v, 0) / completionSamples.length
          ).toFixed(1),
        )
      : null;

  const platformBreakdown: PlatformAnalyticsBreakdown[] = Array.from(byPlatform.entries())
    .map(([platform, agg]) => {
      const eng = agg.likes + agg.comments + agg.shares + agg.saves;
      return {
        platform,
        postsTracked: agg.posts.size,
        views: agg.views,
        likes: agg.likes,
        comments: agg.comments,
        shares: agg.shares,
        saves: agg.saves,
        engagementRatePct: agg.views > 0 ? Number(((eng / agg.views) * 100).toFixed(2)) : 0,
        avgCompletionRatePct:
          agg.completions.length > 0
            ? Number(
                (agg.completions.reduce((a, b) => a + b, 0) / agg.completions.length).toFixed(1),
              )
            : null,
      };
    })
    .sort((a, b) => b.views - a.views);

  const modeStats: Record<
    "music" | "creator_brand",
    { count: number; views: number; engagements: number }
  > = {
    music: { count: 0, views: 0, engagements: 0 },
    creator_brand: { count: 0, views: 0, engagements: 0 },
  };
  const presetViews = new Map<string, { views: number; count: number }>();

  const topPosts: TopPerformingPost[] = [];
  for (const [postId, agg] of byPost.entries()) {
    const post = postById.get(postId);
    if (!post) continue;
    const mode = post.contentMode === "creator_brand" ? "creator_brand" : "music";
    modeStats[mode].count += 1;
    modeStats[mode].views += agg.views;
    modeStats[mode].engagements += agg.engagements;

    const preset = post.editRecipe?.preset ?? null;
    if (preset) {
      const existing = presetViews.get(preset) ?? { views: 0, count: 0 };
      existing.views += agg.views;
      existing.count += 1;
      presetViews.set(preset, existing);
    }

    topPosts.push({
      postId,
      title: post.title,
      contentMode: mode,
      editPreset: preset,
      hookText: post.editRecipe?.hookOverlayText ?? post.onScreenHookEn ?? null,
      totalViews: agg.views,
      engagementRatePct: agg.views > 0 ? Number(((agg.engagements / agg.views) * 100).toFixed(2)) : 0,
      avgCompletionRatePct:
        agg.completions.length > 0
          ? Number(
              (agg.completions.reduce((a, b) => a + b, 0) / agg.completions.length).toFixed(1),
            )
          : null,
      platforms: Array.from(agg.platforms),
    });
  }
  topPosts.sort((a, b) => b.totalViews - a.totalViews);

  const modeComparison: ContentModeComparison[] = (["music", "creator_brand"] as const).map(
    (mode) => ({
      mode,
      postsTracked: modeStats[mode].count,
      totalViews: modeStats[mode].views,
      avgViewsPerPost:
        modeStats[mode].count > 0 ? Math.round(modeStats[mode].views / modeStats[mode].count) : 0,
      engagementRatePct:
        modeStats[mode].views > 0
          ? Number(((modeStats[mode].engagements / modeStats[mode].views) * 100).toFixed(2))
          : 0,
    }),
  );

  let winningPreset: string | null = null;
  let bestAvgPresetViews = -1;
  for (const [preset, agg] of presetViews.entries()) {
    const avg = agg.views / Math.max(1, agg.count);
    if (avg > bestAvgPresetViews) {
      bestAvgPresetViews = avg;
      winningPreset = preset;
    }
  }

  const topHooks = topPosts
    .slice(0, 3)
    .map((p) => p.hookText || p.title)
    .filter(Boolean);
  const closedLoopPromptHint =
    topPosts.length > 0
      ? [
          `Historical performance insight for this workspace (${topPosts.length} tracked posts, avg ${engagementRatePct}% engagement):`,
          winningPreset ? `Best-performing edit intensity preset: "${winningPreset}".` : null,
          topHooks.length > 0
            ? `Top-performing hooks to draw stylistic inspiration from (do not copy verbatim): ${topHooks.map((h) => `"${h}"`).join("; ")}.`
            : null,
        ]
          .filter(Boolean)
          .join(" ")
      : null;

  return {
    totalViews,
    totalLikes,
    totalComments,
    totalShares,
    totalSaves,
    engagementRatePct,
    avgCompletionRatePct,
    trackedPostsCount: byPost.size,
    publishedPostsCount,
    platformBreakdown,
    modeComparison,
    topPosts: topPosts.slice(0, 8),
    winningPreset,
    closedLoopPromptHint,
  };
}

export interface SyncWorkspaceAnalyticsResult {
  syncedCount: number;
  checkedCount: number;
  errors: string[];
}

function pushUniqueError(errors: string[], message: string) {
  if (!errors.includes(message)) {
    errors.push(message);
  }
}

async function readApiErrorDetail(res: Response): Promise<{
  message: string;
  code?: number | string;
}> {
  try {
    const json = (await res.json()) as {
      error?: {
        message?: string;
        code?: number | string;
        status?: string;
      };
      message?: string;
    };
    const message =
      json.error?.message ||
      json.message ||
      `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
    return { message, code: json.error?.code };
  } catch {
    return { message: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}` };
  }
}

interface TikTokListedVideo {
  id: string;
  title?: string;
  video_description?: string;
  create_time?: number;
  share_url?: string;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
}

function tokenizeForMatch(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/#[a-z0-9_]+/gi, " ")
      .replace(/[^a-z0-9\s]+/gi, " ")
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3),
  );
}

function matchInboxPostToTikTokVideo(params: {
  post: SocialPostRecord;
  candidates: TikTokListedVideo[];
  unmatchedInboxCount: number;
}): TikTokListedVideo | null {
  const { post, candidates, unmatchedInboxCount } = params;
  if (candidates.length === 0) return null;

  const deliveryUpdatedMs = post.platformDeliveries?.tiktok?.updatedAt
    ? Date.parse(post.platformDeliveries.tiktok.updatedAt)
    : Number.NaN;
  const fallbackMs = post.postedAt
    ? new Date(post.postedAt).getTime()
    : new Date(post.updatedAt).getTime();
  const refMs = Number.isFinite(deliveryUpdatedMs) ? deliveryUpdatedMs : fallbackMs;

  const ONE_HOUR_MS = 60 * 60_000;
  const FOURTEEN_DAYS_MS = 14 * 86_400_000;
  const ONE_DAY_MS = 86_400_000;

  const withinWindow = candidates.filter((v) => {
    if (typeof v.create_time !== "number" || !Number.isFinite(v.create_time)) return true;
    const createdMs = v.create_time * 1000;
    return createdMs >= refMs - ONE_HOUR_MS && createdMs <= refMs + FOURTEEN_DAYS_MS;
  });

  if (withinWindow.length === 0) return null;

  const postCopy = assemblePlatformPostCopy(post, "tiktok");
  const postText = [post.title, postCopy.caption, post.captionEn ?? "", post.onScreenHookEn ?? ""]
    .join(" ")
    .trim();
  const postTokens = tokenizeForMatch(postText);
  const normalizedTitle = post.title.trim().toLowerCase();

  let best: { video: TikTokListedVideo; score: number } | null = null;
  for (const video of withinWindow) {
    const videoText = `${video.title ?? ""} ${video.video_description ?? ""}`.trim();
    const videoLower = videoText.toLowerCase();
    const videoTokens = tokenizeForMatch(videoText);

    let overlap = 0;
    for (const tok of postTokens) {
      if (videoTokens.has(tok)) overlap++;
    }
    const denom = Math.max(1, Math.min(postTokens.size, videoTokens.size));
    let score = postTokens.size > 0 && videoTokens.size > 0 ? overlap / denom : 0;

    if (normalizedTitle.length >= 4 && videoLower.includes(normalizedTitle)) {
      score = Math.max(score, 0.9);
    }

    if (score >= 0.45 || overlap >= 2) {
      if (!best || score > best.score) {
        best = { video, score };
      }
    }
  }

  if (best) return best.video;

  // Fallback: single unambiguous inbox post + single recent TikTok video within 24 hours
  if (unmatchedInboxCount === 1 && withinWindow.length === 1) {
    const single = withinWindow[0]!;
    if (typeof single.create_time !== "number") return single;
    const deltaMs = Math.abs(single.create_time * 1000 - refMs);
    if (deltaMs <= ONE_DAY_MS) {
      return single;
    }
  }

  return null;
}

/**
 * Fetches live view/like/comment/share/save counts from connected YouTube Data API v3,
 * Instagram Graph API (v22.0), and TikTok Display API (`video.list` scope — both Direct Post
 * and Inbox Draft auto-matching) for published posts in a workspace and writes fresh snapshots.
 */
export async function syncWorkspaceAnalyticsSnapshots(
  userId: string,
  workspaceId: string,
): Promise<SyncWorkspaceAnalyticsResult> {
  await ensureSchemaInitialized();
  const [posts, userConnections] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId)))
      .orderBy(desc(socialPosts.postedAt), desc(socialPosts.updatedAt)),
    db.select().from(socialConnections).where(eq(socialConnections.userId, userId)),
  ]);

  const connByPlatform = new Map<SocialPlatform, SocialConnectionRecord>();
  for (const conn of userConnections) {
    if (conn.workspaceId === workspaceId || !connByPlatform.has(conn.platform)) {
      connByPlatform.set(conn.platform, conn);
    }
  }

  const syncablePosts = posts
    .filter((post) => {
      const deliveries = post.platformDeliveries ?? {};
      return (
        (deliveries.youtube_shorts?.status === "published" &&
          Boolean(deliveries.youtube_shorts.externalPostId)) ||
        (deliveries.instagram_reels?.status === "published" &&
          Boolean(deliveries.instagram_reels.externalPostId)) ||
        (deliveries.tiktok?.status === "published" && Boolean(deliveries.tiktok.externalPostId)) ||
        deliveries.tiktok?.status === "inbox_ready"
      );
    })
    .slice(0, 50);

  // Track already-linked TikTok video IDs across workspace posts so inbox matching never double-links
  const claimedTikTokVideoIds = new Set<string>();
  for (const post of posts) {
    const tt = post.platformDeliveries?.tiktok;
    if (tt?.status === "published" && tt.externalPostId) {
      claimedTikTokVideoIds.add(tt.externalPostId);
    }
  }

  const ttConnGlobal = connByPlatform.get("tiktok");
  const ttDeclaredScopes = ttConnGlobal?.scopes
    ? ttConnGlobal.scopes
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const ttExplicitlyMissingVideoList = Boolean(
    ttDeclaredScopes && ttDeclaredScopes.length > 0 && !ttDeclaredScopes.includes("video.list"),
  );

  // Lazily fetch TikTok's recent video list at most once per sync for inbox_ready matching
  let cachedTikTokList: TikTokListedVideo[] | null = null;
  let tikTokListAttempted = false;
  const unmatchedInboxPostsCount = syncablePosts.filter(
    (p) => p.platformDeliveries?.tiktok?.status === "inbox_ready",
  ).length;

  let syncedCount = 0;
  let checkedCount = 0;
  const errors: string[] = [];

  for (const post of syncablePosts) {
    const deliveries = post.platformDeliveries ?? {};

    // YouTube Shorts stats (YouTube Data API v3 — requires youtube.readonly + fresh token)
    const ytDelivery = deliveries.youtube_shorts;
    const ytConn = connByPlatform.get("youtube_shorts");
    if (ytDelivery?.status === "published" && ytDelivery.externalPostId && ytConn) {
      checkedCount++;
      try {
        let token = await ensureFreshYouTubeToken(ytConn);
        const ytUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(ytDelivery.externalPostId)}`;
        let res = await fetch(ytUrl, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401 && ytConn.refreshToken?.trim()) {
          token = await ensureFreshYouTubeToken(ytConn, { forceRefresh: true });
          res = await fetch(ytUrl, {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
        if (res.ok) {
          const json = (await res.json()) as {
            items?: Array<{
              statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
            }>;
          };
          const stats = json.items?.[0]?.statistics;
          if (stats) {
            await recordPostMetricsSnapshot({
              userId,
              workspaceId,
              postId: post.id,
              platform: "youtube_shorts",
              views: Number(stats.viewCount ?? 0) || 0,
              likes: Number(stats.likeCount ?? 0) || 0,
              comments: Number(stats.commentCount ?? 0) || 0,
            });
            syncedCount++;
          } else {
            pushUniqueError(
              errors,
              `YouTube video "${post.title}" (${ytDelivery.externalPostId}) returned no statistics — it may have been removed or is not accessible by the connected channel.`,
            );
          }
        } else {
          const detail = await readApiErrorDetail(res);
          if (res.status === 401) {
            pushUniqueError(
              errors,
              `YouTube authentication expired (401). Reconnect YouTube Shorts in Settings → Channels.`,
            );
          } else if (res.status === 403) {
            pushUniqueError(
              errors,
              `YouTube API access denied (403): ${detail.message}. Reconnect YouTube Shorts in Settings → Channels and confirm youtube.readonly is granted.`,
            );
          } else {
            pushUniqueError(errors, `YouTube sync failed (${res.status}): ${detail.message}`);
          }
        }
      } catch (err) {
        pushUniqueError(
          errors,
          `YouTube sync failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Instagram Reels stats (Meta Graph API v22.0 — uses unified `views` metric + requires `instagram_manage_insights`)
    const igDelivery = deliveries.instagram_reels;
    const igConn = connByPlatform.get("instagram_reels");
    if (igDelivery?.status === "published" && igDelivery.externalPostId && igConn) {
      checkedCount++;
      try {
        const token = await ensureFreshMetaToken(igConn);
        const res = await fetch(
          `https://graph.facebook.com/v22.0/${encodeURIComponent(igDelivery.externalPostId)}/insights?metric=views,likes,comments,shares,saved`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (res.ok) {
          const json = (await res.json()) as {
            data?: Array<{ name?: string; values?: Array<{ value?: number }> }>;
          };
          const metricVal = (name: string) =>
            json.data?.find((d) => d.name === name)?.values?.[0]?.value ?? 0;
          await recordPostMetricsSnapshot({
            userId,
            workspaceId,
            postId: post.id,
            platform: "instagram_reels",
            views: metricVal("views") || metricVal("plays"),
            likes: metricVal("likes"),
            comments: metricVal("comments"),
            shares: metricVal("shares"),
            saves: metricVal("saved"),
          });
          syncedCount++;
        } else {
          const detail = await readApiErrorDetail(res);
          const lowerMsg = detail.message.toLowerCase();
          if (
            detail.code === 10 ||
            lowerMsg.includes("instagram_manage_insights") ||
            lowerMsg.includes("does not have permission") ||
            lowerMsg.includes("requires instagram_manage_insights")
          ) {
            pushUniqueError(
              errors,
              "Instagram insights permission missing (instagram_manage_insights). Enable it in your Meta App Dashboard and reconnect Instagram in Settings → Channels.",
            );
          } else if (detail.code === 190 || res.status === 401) {
            pushUniqueError(
              errors,
              "Instagram access token expired. Reconnect Instagram in Settings → Channels.",
            );
          } else {
            pushUniqueError(errors, `Instagram sync failed (${res.status}): ${detail.message}`);
          }
        }
      } catch (err) {
        pushUniqueError(
          errors,
          `Instagram sync failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // TikTok stats (Display API `video.list` scope — Direct Post via /v2/video/query/ & Inbox Draft auto-match via /v2/video/list/)
    const ttDelivery = deliveries.tiktok;
    const ttConn = ttConnGlobal;
    const isTikTokPublished =
      ttDelivery?.status === "published" && Boolean(ttDelivery.externalPostId);
    const isTikTokInbox = ttDelivery?.status === "inbox_ready";

    if ((isTikTokPublished || isTikTokInbox) && ttConn) {
      checkedCount++;
      if (ttExplicitlyMissingVideoList) {
        pushUniqueError(
          errors,
          "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
        );
        continue;
      }

      if (isTikTokPublished && ttDelivery?.externalPostId) {
        try {
          let token = await ensureFreshTikTokToken(ttConn);
          const ttUrl =
            "https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count";
          const body = JSON.stringify({
            filters: { video_ids: [ttDelivery.externalPostId] },
          });
          let res = await fetch(ttUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json; charset=UTF-8",
            },
            body,
          });
          if (res.status === 401 && ttConn.refreshToken?.trim()) {
            token = await ensureFreshTikTokToken(ttConn, { forceRefresh: true });
            res = await fetch(ttUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=UTF-8",
              },
              body,
            });
          }
          if (res.ok) {
            const json = (await res.json()) as {
              data?: {
                videos?: TikTokListedVideo[];
              };
              error?: { code?: string; message?: string };
            };
            const video = json.data?.videos?.[0];
            if (video) {
              await recordPostMetricsSnapshot({
                userId,
                workspaceId,
                postId: post.id,
                platform: "tiktok",
                views: Number(video.view_count ?? 0) || 0,
                likes: Number(video.like_count ?? 0) || 0,
                comments: Number(video.comment_count ?? 0) || 0,
                shares: Number(video.share_count ?? 0) || 0,
              });
              syncedCount++;
            } else if (json.error?.code && json.error.code !== "ok") {
              if (json.error.code === "scope_not_authorized") {
                pushUniqueError(
                  errors,
                  "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                );
              } else {
                pushUniqueError(
                  errors,
                  `TikTok sync failed: ${json.error.message || json.error.code}`,
                );
              }
            }
          } else {
            const detail = await readApiErrorDetail(res);
            if (
              detail.code === "scope_not_authorized" ||
              detail.message.toLowerCase().includes("scope_not_authorized")
            ) {
              pushUniqueError(
                errors,
                "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
              );
            } else {
              pushUniqueError(errors, `TikTok sync failed (${res.status}): ${detail.message}`);
            }
          }
        } catch (err) {
          pushUniqueError(
            errors,
            `TikTok sync failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else if (isTikTokInbox) {
        try {
          if (!tikTokListAttempted) {
            tikTokListAttempted = true;
            let token = await ensureFreshTikTokToken(ttConn);
            const listUrl =
              "https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url,view_count,like_count,comment_count,share_count";
            const listBody = JSON.stringify({ max_count: 20 });
            let res = await fetch(listUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=UTF-8",
              },
              body: listBody,
            });
            if (res.status === 401 && ttConn.refreshToken?.trim()) {
              token = await ensureFreshTikTokToken(ttConn, { forceRefresh: true });
              res = await fetch(listUrl, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${token}`,
                  "Content-Type": "application/json; charset=UTF-8",
                },
                body: listBody,
              });
            }
            if (res.ok) {
              const json = (await res.json()) as {
                data?: { videos?: TikTokListedVideo[] };
                error?: { code?: string; message?: string };
              };
              if (json.error?.code && json.error.code !== "ok") {
                if (json.error.code === "scope_not_authorized") {
                  pushUniqueError(
                    errors,
                    "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                  );
                } else {
                  pushUniqueError(
                    errors,
                    `TikTok video list failed: ${json.error.message || json.error.code}`,
                  );
                }
              } else {
                cachedTikTokList = (json.data?.videos ?? []).filter((v) => Boolean(v.id));
              }
            } else {
              const detail = await readApiErrorDetail(res);
              if (
                detail.code === "scope_not_authorized" ||
                detail.message.toLowerCase().includes("scope_not_authorized")
              ) {
                pushUniqueError(
                  errors,
                  "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                );
              } else {
                pushUniqueError(
                  errors,
                  `TikTok video list failed (${res.status}): ${detail.message}`,
                );
              }
            }
          }

          if (cachedTikTokList && cachedTikTokList.length > 0) {
            const unclaimed = cachedTikTokList.filter((v) => !claimedTikTokVideoIds.has(v.id));
            const matched = matchInboxPostToTikTokVideo({
              post,
              candidates: unclaimed,
              unmatchedInboxCount: unmatchedInboxPostsCount,
            });
            if (matched) {
              claimedTikTokVideoIds.add(matched.id);
              const nextDeliveries: PlatformDeliveries = {
                ...(post.platformDeliveries ?? {}),
                tiktok: {
                  ...(post.platformDeliveries?.tiktok ?? {}),
                  status: "published",
                  externalPostId: matched.id,
                  externalUrl:
                    matched.share_url ||
                    post.platformDeliveries?.tiktok?.externalUrl ||
                    "https://www.tiktok.com/tiktokstudio/content",
                  updatedAt: new Date().toISOString(),
                },
              };
              await db
                .update(socialPosts)
                .set({
                  platformDeliveries: nextDeliveries,
                  updatedAt: new Date(),
                })
                .where(eq(socialPosts.id, post.id));

              await recordPostMetricsSnapshot({
                userId,
                workspaceId,
                postId: post.id,
                platform: "tiktok",
                views: Number(matched.view_count ?? 0) || 0,
                likes: Number(matched.like_count ?? 0) || 0,
                comments: Number(matched.comment_count ?? 0) || 0,
                shares: Number(matched.share_count ?? 0) || 0,
              });
              syncedCount++;
            }
          }
        } catch (err) {
          pushUniqueError(
            errors,
            `TikTok sync failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  return { syncedCount, checkedCount, errors };
}
