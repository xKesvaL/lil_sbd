import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type PostMetricsSnapshotRecord,
  postMetricsSnapshots,
  type SocialPlatform,
  socialConnections,
  socialPosts,
} from "@lilsbd/db/schema";
import { decryptSecret } from "./security.server";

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

/**
 * Fetches live view/like/comment counts from connected YouTube Data API v3 & Instagram Graph API
 * for published posts in a workspace and writes fresh metrics snapshots.
 */
export async function syncWorkspaceAnalyticsSnapshots(
  userId: string,
  workspaceId: string,
): Promise<{ syncedCount: number; errors: string[] }> {
  await ensureSchemaInitialized();
  const [posts, connections] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(socialConnections)
      .where(and(eq(socialConnections.userId, userId), eq(socialConnections.workspaceId, workspaceId))),
  ]);

  const connByPlatform = new Map(connections.map((c) => [c.platform, c]));
  let syncedCount = 0;
  const errors: string[] = [];

  for (const post of posts.slice(0, 20)) {
    const deliveries = post.platformDeliveries ?? {};

    // YouTube Shorts stats
    const ytDelivery = deliveries.youtube_shorts;
    const ytConn = connByPlatform.get("youtube_shorts");
    if (ytDelivery?.status === "published" && ytDelivery.externalPostId && ytConn) {
      try {
        const token = decryptSecret(ytConn.accessToken);
        const res = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(ytDelivery.externalPostId)}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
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
          }
        }
      } catch (err) {
        errors.push(`YouTube sync failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Instagram Reels stats
    const igDelivery = deliveries.instagram_reels;
    const igConn = connByPlatform.get("instagram_reels");
    if (igDelivery?.status === "published" && igDelivery.externalPostId && igConn) {
      try {
        const token = decryptSecret(igConn.accessToken);
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(igDelivery.externalPostId)}/insights?metric=plays,likes,comments,shares,saved`,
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
            views: metricVal("plays"),
            likes: metricVal("likes"),
            comments: metricVal("comments"),
            shares: metricVal("shares"),
            saves: metricVal("saved"),
          });
          syncedCount++;
        }
      } catch (err) {
        errors.push(`Instagram sync failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return { syncedCount, errors };
}
