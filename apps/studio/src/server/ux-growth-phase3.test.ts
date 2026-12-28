import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { socialConnections, socialPosts, user } from "@lilsbd/db/schema";
import {
  applyWeeklyAiSyncImport,
  createGrowthExperiment,
  getWorkspaceAnalyticsSummary,
  recordPostMetricsSnapshot,
  resolveDirectorSlotAssignment,
  syncWorkspaceAnalyticsSnapshots,
} from "./analytics.server";
import {
  createNotification,
  listWorkspaceNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./notifications.server";
import {
  createWorkspaceEventStreamResponse,
  emitWorkspaceEvent,
  subscribeUserEvents,
} from "./realtime.server";
import {
  getOrCreateReferralCode,
  redeemReferralCode,
  REFERRAL_BONUS_RENDERS,
} from "./referrals.server";
import {
  createReviewLink,
  getPublicReviewByToken,
  revokeReviewLink,
  submitPublicReviewComment,
} from "./review-links.server";
import { encryptSecret } from "./security.server";
import { ensureWorkspaceContext } from "./workspaces.server";

describe("Phase 3 — Realtime SSE, Notifications, Approval Links, Analytics & PLG Referrals", () => {
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    await ensureSchemaInitialized();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("streams workspace-scoped SSE events and manages in-app notifications", async () => {
    const userId = `u-p3-sse-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Realtime Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    // 1. Pub/Sub workspace isolation
    const received: string[] = [];
    const unsub = subscribeUserEvents(userId, ctx.workspace.id, (evt) => {
      received.push(`${evt.type}:${String(evt.payload.tag ?? "")}`);
    });

    emitWorkspaceEvent({
      type: "job.progress",
      userId,
      workspaceId: ctx.workspace.id,
      payload: { tag: "ws-match", progress: 42 },
    });
    emitWorkspaceEvent({
      type: "job.progress",
      userId,
      workspaceId: "other-workspace-id",
      payload: { tag: "ws-other", progress: 99 },
    });
    unsub();
    expect(received).toEqual(["job.progress:ws-match"]);

    // 2. SSE Response framing
    const ac = new AbortController();
    const res = createWorkspaceEventStreamResponse({
      userId,
      workspaceId: ctx.workspace.id,
      signal: ac.signal,
      heartbeatIntervalMs: 0,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-studio-build-id")).toBeTruthy();
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    const text1 = new TextDecoder().decode(firstChunk.value);
    expect(text1).toContain("event: connected");
    expect(text1).toContain('"buildId"');

    // 3. Creating a notification pushes over SSE & persists unread state
    const notif = await createNotification({
      userId,
      workspaceId: ctx.workspace.id,
      category: "job_done",
      title: "Render complete",
      body: "Beat-synced cut ready",
      href: "/socials",
    });
    const secondChunk = await reader.read();
    const text2 = new TextDecoder().decode(secondChunk.value);
    expect(text2).toContain("event: notification.new");
    expect(text2).toContain("Render complete");
    ac.abort();

    const listed1 = await listWorkspaceNotifications(userId, ctx.workspace.id);
    expect(listed1.unreadCount).toBe(1);
    expect(listed1.items[0]?.id).toBe(notif.id);

    await markNotificationRead(userId, notif.id);
    const listed2 = await listWorkspaceNotifications(userId, ctx.workspace.id);
    expect(listed2.unreadCount).toBe(0);

    await createNotification({
      userId,
      workspaceId: ctx.workspace.id,
      category: "published",
      title: "Published to IG",
    });
    await markAllNotificationsRead(userId, ctx.workspace.id);
    const listed3 = await listWorkspaceNotifications(userId, ctx.workspace.id);
    expect(listed3.unreadCount).toBe(0);
  });

  it("creates shareable client approval links with signed video URLs, frame-accurate comments, approval workflow, and revocation", async () => {
    const userId = `u-p3-rev-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Label Manager",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    const postId = randomUUID();
    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId: ctx.workspace.id,
      title: "Main Drop Reel v2",
      captionEn: "Out Friday — pre-save now",
      reviewStatus: "needs_review",
      videoUrl: "/api/socials/media/socials/drop-v2.mp4",
      thumbnailUrl: "/api/socials/media/socials/drop-v2.jpg",
      platforms: ["instagram_reels", "tiktok"],
    });

    const link = await createReviewLink({
      userId,
      workspaceId: ctx.workspace.id,
      postId,
      label: "Label A&R Sign-off",
      allowApproval: true,
      expiresInDays: 7,
    });
    expect(link.token.length).toBeGreaterThan(12);

    const publicView = await getPublicReviewByToken(link.token);
    expect(publicView).not.toBeNull();
    expect(publicView?.post.title).toBe("Main Drop Reel v2");
    // Media URLs are automatically HMAC-signed for guest playback
    expect(publicView?.post.videoUrl).toContain("sig=");
    expect(publicView?.post.videoUrl).toContain("exp=");

    const commentRes = await submitPublicReviewComment({
      token: link.token,
      authorName: "Alex (A&R)",
      body: "Kick flash hits right on the drop — approved!",
      timestampSec: 7.4,
      decision: "approved",
    });
    expect(commentRes.reviewStatus).toBe("approved");
    expect(commentRes.comment.timestampSec).toBe(7.4);

    // Post reviewStatus updated in DB & owner notified
    const [updatedPost] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, postId))
      .limit(1);
    expect(updatedPost?.reviewStatus).toBe("approved");

    const notifs = await listWorkspaceNotifications(userId, ctx.workspace.id);
    expect(notifs.items.some((n) => n.category === "approval")).toBe(true);

    // Revoking immediately blocks access
    await revokeReviewLink(userId, link.id);
    expect(await getPublicReviewByToken(link.token)).toBeNull();
  });

  it("computes cross-platform analytics, Music vs Creator Brand ROI, closed-loop AI hints, and live channel sync", async () => {
    const userId = `u-p3-ana-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Analytics Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    const musicPostId = randomUUID();
    const brandPostId = randomUUID();
    await db.insert(socialPosts).values([
      {
        id: musicPostId,
        userId,
        workspaceId: ctx.workspace.id,
        title: "220 BPM Kick Switch",
        contentMode: "music",
        status: "posted",
        reviewStatus: "published",
        onScreenHookEn: "Wait for the 220 BPM switch",
        editRecipe: {
          mode: "single_take",
          preset: "hard",
          masterStartSec: 40,
          masterEndSec: 58,
          audioHeadroomDb: -1,
          burnHookOverlay: true,
          hookOverlayText: "Wait for the 220 BPM switch",
          segments: [],
          fxEvents: [],
        },
        platforms: ["instagram_reels", "youtube_shorts"],
        platformDeliveries: {
          youtube_shorts: {
            status: "published",
            externalPostId: "yt-vid-123",
            updatedAt: new Date().toISOString(),
          },
        },
      },
      {
        id: brandPostId,
        userId,
        workspaceId: ctx.workspace.id,
        title: "Tour Packing BTS Vlog",
        contentMode: "creator_brand",
        status: "posted",
        reviewStatus: "published",
        onScreenHookEn: "3 things I never tour without",
        platforms: ["tiktok"],
      },
    ]);

    await recordPostMetricsSnapshot({
      userId,
      workspaceId: ctx.workspace.id,
      postId: musicPostId,
      platform: "instagram_reels",
      views: 120_000,
      likes: 11_000,
      comments: 420,
      shares: 1_800,
      saves: 2_200,
      completionRatePct: 68.5,
    });
    await recordPostMetricsSnapshot({
      userId,
      workspaceId: ctx.workspace.id,
      postId: brandPostId,
      platform: "tiktok",
      views: 40_000,
      likes: 3_500,
      comments: 150,
      shares: 300,
      saves: 450,
      completionRatePct: 54.0,
    });

    const summary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    expect(summary.totalViews).toBe(160_000);
    expect(summary.trackedPostsCount).toBe(2);
    expect(summary.publishedPostsCount).toBe(2);
    // Sample-size gate: 2 tracked posts must NOT prematurely declare a winning preset
    expect(summary.winningPreset).toBeNull();
    expect(summary.directorState.status).toBe("gathering_baseline");
    expect(summary.directorState.sampleGate.isMet).toBe(false);
    expect(summary.directorState.leadingPresetCandidate?.preset).toBe("hard");
    expect(summary.closedLoopPromptHint).toContain("Gathering baseline");
    expect(summary.closedLoopPromptHint).toContain("Wait for the 220 BPM switch");

    const musicMode = summary.modeComparison.find((m) => m.mode === "music");
    const brandMode = summary.modeComparison.find((m) => m.mode === "creator_brand");
    expect(musicMode?.totalViews).toBe(120_000);
    expect(brandMode?.totalViews).toBe(40_000);

    // Live sync from connected YouTube Data API
    await db.insert(socialConnections).values({
      id: randomUUID(),
      userId,
      workspaceId: ctx.workspace.id,
      platform: "youtube_shorts",
      accountName: "@AnalyticsYT",
      externalAccountId: "yt-ch-1",
      accessToken: encryptSecret("yt-token-live"),
    });
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        items: [{ statistics: { viewCount: "55000", likeCount: "4200", commentCount: "180" } }],
      }),
    ) as typeof fetch;

    const synced = await syncWorkspaceAnalyticsSnapshots(userId, ctx.workspace.id);
    expect(synced.syncedCount).toBe(1);
    expect(synced.checkedCount).toBe(1);
    expect(synced.errors).toEqual([]);
    const updatedSummary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    expect(updatedSummary.totalViews).toBe(215_000);
  });

  it("refreshes expired YouTube tokens on 401, syncs IG Reels via v22.0 views metric, and reports missing IG insights permissions", async () => {
    const prevGoogleId = process.env.GOOGLE_CLIENT_ID;
    const prevGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";

    try {
      const userId = `u-p3-sync-fix-${randomUUID()}`;
      await db.insert(user).values({
        id: userId,
        name: "Sync Fix Artist",
        email: `${userId}@example.com`,
      });
      const ctx = await ensureWorkspaceContext(userId);

      // Insert 22 draft posts so we verify published posts are not cut off by a naive slice(0, 20)
      await db.insert(socialPosts).values(
        Array.from({ length: 22 }, (_, i) => ({
          id: randomUUID(),
          userId,
          workspaceId: ctx.workspace.id,
          title: `Draft Clip ${i + 1}`,
          status: "idea" as const,
          reviewStatus: "needs_review" as const,
          platforms: ["instagram_reels" as const],
        })),
      );

      const publishedPostId = randomUUID();
      await db.insert(socialPosts).values({
        id: publishedPostId,
        userId,
        workspaceId: ctx.workspace.id,
        title: "Published Multi-Channel Short",
        status: "posted",
        reviewStatus: "published",
        postedAt: new Date(),
        platforms: ["youtube_shorts", "instagram_reels", "tiktok"],
        platformDeliveries: {
          youtube_shorts: {
            status: "published",
            externalPostId: "yt-refresh-vid",
            updatedAt: new Date().toISOString(),
          },
          instagram_reels: {
            status: "published",
            externalPostId: "ig-reel-999",
            updatedAt: new Date().toISOString(),
          },
          tiktok: {
            status: "published",
            externalPostId: "tt-vid-777",
            updatedAt: new Date().toISOString(),
          },
        },
      });

      await db.insert(socialConnections).values([
        {
          id: randomUUID(),
          userId,
          workspaceId: ctx.workspace.id,
          platform: "youtube_shorts",
          accountName: "@RefreshYT",
          externalAccountId: "yt-ch-refresh",
          accessToken: encryptSecret("stale-yt-token"),
          refreshToken: encryptSecret("valid-yt-refresh-token"),
          tokenExpiresAt: new Date(Date.now() + 60 * 60_000), // Looks fresh, but YouTube returns 401
        },
        {
          id: randomUUID(),
          userId,
          workspaceId: ctx.workspace.id,
          platform: "instagram_reels",
          accountName: "@ig_artist",
          externalAccountId: "ig-acct-1",
          accessToken: encryptSecret("ig-token-live"),
        },
        {
          id: randomUUID(),
          userId,
          workspaceId: ctx.workspace.id,
          platform: "tiktok",
          accountName: "TikTok Artist",
          externalAccountId: "tt-open-1",
          accessToken: encryptSecret("tt-token-live"),
          scopes: "user.info.basic,video.upload,video.publish,video.list",
        },
      ]);

      const requestedUrls: string[] = [];
      let ytCalls = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requestedUrls.push(url);

        if (url.includes("oauth2.googleapis.com/token")) {
          return Response.json({ access_token: "fresh-yt-token", expires_in: 3600 });
        }
        if (url.includes("googleapis.com/youtube/v3/videos")) {
          ytCalls++;
          const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
          if (authHeader === "Bearer stale-yt-token") {
            return Response.json(
              { error: { code: 401, message: "Invalid Credentials" } },
              { status: 401 },
            );
          }
          expect(authHeader).toBe("Bearer fresh-yt-token");
          return Response.json({
            items: [{ statistics: { viewCount: "12000", likeCount: "900", commentCount: "40" } }],
          });
        }
        if (url.includes("graph.facebook.com/v22.0/ig-reel-999/insights")) {
          expect(url).toContain("metric=views,likes,comments,shares,saved");
          return Response.json({
            data: [
              { name: "views", values: [{ value: 18500 }] },
              { name: "likes", values: [{ value: 1400 }] },
              { name: "comments", values: [{ value: 55 }] },
              { name: "shares", values: [{ value: 210 }] },
              { name: "saved", values: [{ value: 320 }] },
            ],
          });
        }
        if (url.includes("open.tiktokapis.com/v2/video/query")) {
          return Response.json({
            data: {
              videos: [
                {
                  id: "tt-vid-777",
                  view_count: 9500,
                  like_count: 720,
                  comment_count: 25,
                  share_count: 80,
                },
              ],
            },
            error: { code: "ok" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const synced = await syncWorkspaceAnalyticsSnapshots(userId, ctx.workspace.id);
      expect(synced.syncedCount).toBe(3);
      expect(synced.checkedCount).toBe(3);
      expect(synced.errors).toEqual([]);
      expect(ytCalls).toBe(2);

      const summary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
      expect(summary.totalViews).toBe(12000 + 18500 + 9500);
      expect(summary.totalSaves).toBe(320);

      // Now simulate missing instagram_manage_insights permission from Meta Graph API
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("graph.facebook.com/v22.0/ig-reel-999/insights")) {
          return Response.json(
            {
              error: {
                code: 10,
                message: "(#10) Application does not have permission for this action",
              },
            },
            { status: 403 },
          );
        }
        if (url.includes("googleapis.com/youtube/v3/videos")) {
          return Response.json({
            items: [{ statistics: { viewCount: "12500", likeCount: "910", commentCount: "41" } }],
          });
        }
        return Response.json({ data: { videos: [] }, error: { code: "ok" } });
      }) as typeof fetch;

      const partial = await syncWorkspaceAnalyticsSnapshots(userId, ctx.workspace.id);
      expect(partial.syncedCount).toBe(1);
      expect(partial.errors).toHaveLength(1);
      expect(partial.errors[0]).toContain("instagram_manage_insights");
    } finally {
      if (prevGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevGoogleId;
      if (prevGoogleSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevGoogleSecret;
    }
  });

  it("auto-matches TikTok inbox_ready drafts via /v2/video/list/ and flags missing video.list scope", async () => {
    const userId = `u-p3-tt-inbox-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "TikTok Inbox Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    const inboxPostId = randomUUID();
    const pushedAt = new Date();
    await db.insert(socialPosts).values({
      id: inboxPostId,
      userId,
      workspaceId: ctx.workspace.id,
      title: "DON'T ZAAG Drop Test",
      captionEn: "Testing this 210 BPM zaag kick live",
      status: "posted",
      reviewStatus: "published",
      postedAt: pushedAt,
      platforms: ["tiktok"],
      platformDeliveries: {
        tiktok: {
          status: "inbox_ready",
          externalPostId: "v_inbox_publish_id_123",
          externalUrl: "https://www.tiktok.com/tiktokstudio/content",
          updatedAt: pushedAt.toISOString(),
        },
      },
    });

    const connId = randomUUID();
    await db.insert(socialConnections).values({
      id: connId,
      userId,
      workspaceId: ctx.workspace.id,
      platform: "tiktok",
      accountName: "Lil SBD",
      externalAccountId: "tt-open-inbox",
      accessToken: encryptSecret("tt-token-old-scopes"),
      scopes: "user.info.basic,video.upload,video.publish",
    });

    // 1. Without video.list scope, reports actionable scope error without calling TikTok API
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as typeof fetch;
    const missingScopeRes = await syncWorkspaceAnalyticsSnapshots(userId, ctx.workspace.id);
    expect(missingScopeRes.syncedCount).toBe(0);
    expect(missingScopeRes.errors[0]).toContain("video.list");
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. After reconnecting with video.list, matches inbox_ready post via /v2/video/list/
    await db
      .update(socialConnections)
      .set({ scopes: "user.info.basic,video.upload,video.publish,video.list" })
      .where(eq(socialConnections.id, connId));

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toContain("open.tiktokapis.com/v2/video/list/");
      return Response.json({
        data: {
          videos: [
            {
              id: "7456789012345678901",
              title: "DON'T ZAAG Drop Test",
              video_description: "DON'T ZAAG Drop Test #uptempo #hardcore",
              create_time: Math.floor((pushedAt.getTime() + 60_000) / 1000),
              share_url: "https://www.tiktok.com/@lilsbd/video/7456789012345678901",
              view_count: 14200,
              like_count: 1180,
              comment_count: 42,
              share_count: 95,
            },
          ],
        },
        error: { code: "ok" },
      });
    }) as typeof fetch;

    const synced = await syncWorkspaceAnalyticsSnapshots(userId, ctx.workspace.id);
    expect(synced.syncedCount).toBe(1);
    expect(synced.errors).toEqual([]);

    const [updatedPost] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, inboxPostId))
      .limit(1);
    expect(updatedPost?.platformDeliveries?.tiktok?.status).toBe("published");
    expect(updatedPost?.platformDeliveries?.tiktok?.externalPostId).toBe("7456789012345678901");
    expect(updatedPost?.platformDeliveries?.tiktok?.externalUrl).toBe(
      "https://www.tiktok.com/@lilsbd/video/7456789012345678901",
    );

    const summary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    expect(summary.totalViews).toBe(14200);
    expect(summary.totalLikes).toBe(1180);
    expect(summary.totalShares).toBe(95);
  });

  it("generates PLG referral codes, blocks self-redemption, and awards bonus render credits", async () => {
    const ownerId = `u-p3-ref-owner-${randomUUID()}`;
    const invitedId = `u-p3-ref-inv-${randomUUID()}`;
    await db.insert(user).values([
      { id: ownerId, name: "Inviter Artist", email: `${ownerId}@example.com` },
      { id: invitedId, name: "Invited Artist", email: `${invitedId}@example.com` },
    ]);
    const ownerCtx = await ensureWorkspaceContext(ownerId);
    const invitedCtx = await ensureWorkspaceContext(invitedId);

    const ref = await getOrCreateReferralCode({
      organizationId: ownerCtx.organization.id,
      ownerUserId: ownerId,
      slugHint: "lilsbd",
    });
    expect(ref.code).toMatch(/^LILSBD-[A-F0-9]{6}$/);

    // Self-redemption rejected
    const selfRes = await redeemReferralCode({
      code: ref.code,
      newUserOrganizationId: ownerCtx.organization.id,
    });
    expect(selfRes.ok).toBe(false);

    // Legitimate referral awards +REFERRAL_BONUS_RENDERS
    const okRes = await redeemReferralCode({
      code: ref.code,
      newUserOrganizationId: invitedCtx.organization.id,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.bonusCredits).toBe(REFERRAL_BONUS_RENDERS);

    const refAfter = await getOrCreateReferralCode({
      organizationId: ownerCtx.organization.id,
      ownerUserId: ownerId,
    });
    expect(refAfter.signupsCount).toBe(1);
    expect(refAfter.creditsAwarded).toBe(REFERRAL_BONUS_RENDERS);
  });

  it("enforces sample-size gate, modular building-block attribution, 80/20 Explore vs Exploit slots, safety guardrails, and Weekly AI Sync import", async () => {
    const userId = `u-p3-exp-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Experiment Director",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    // 1. Create 6 tracked Music posts: 3 strong "hard" posts + 3 tanking "subtle" posts
    const postIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = randomUUID();
      postIds.push(id);
      const isStrong = i < 3;
      await db.insert(socialPosts).values({
        id,
        userId,
        workspaceId: ctx.workspace.id,
        title: isStrong ? `Hard Zaag Drop #${i + 1}` : `Subtle Ambient Cut #${i + 1}`,
        contentMode: "music",
        status: "posted",
        reviewStatus: "published",
        postedAt: new Date(),
        onScreenHookEn: isStrong ? `Wait for the 210 BPM switch #${i + 1}` : "",
        captionEn: isStrong ? "Out everywhere — stream on Spotify" : "New snippet",
        platforms: ["instagram_reels"],
        editRecipe: {
          mode: "single_take",
          preset: isStrong ? "hard" : "subtle",
          masterStartSec: 30,
          masterEndSec: 46,
          audioHeadroomDb: -1.5,
          burnHookOverlay: isStrong,
          hookOverlayText: isStrong ? `Wait for the 210 BPM switch #${i + 1}` : undefined,
          segments: [],
          fxEvents: [],
        },
      });

      await recordPostMetricsSnapshot({
        userId,
        workspaceId: ctx.workspace.id,
        postId: id,
        platform: "instagram_reels",
        views: isStrong ? 20_000 : 1_200, // Rolling avg = 10,600; subtle avg = 1,200 (< 55% baseline -> auto-retired!)
        likes: isStrong ? 1_800 : 60,
        shares: isStrong ? 250 : 5,
        saves: isStrong ? 310 : 8,
        downstreamClicks: isStrong ? 90 : 2,
        completionRatePct: isStrong ? 66 : 32,
      });
    }

    const summary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    // Sample gate met (6 >= 5 posts and 63,600 >= 1,000 views) -> winningPreset declared!
    expect(summary.directorState.sampleGate.isMet).toBe(true);
    expect(summary.winningPreset).toBe("hard");
    expect(summary.totalDownstreamClicks).toBe(276);
    expect(summary.clickThroughRatePct).toBeGreaterThan(0);

    // Safety guardrail auto-retired the tanking "subtle" preset
    const subtleBlock = summary.buildingBlocks.presets.find((b) => b.value === "subtle");
    expect(subtleBlock?.guardrailStatus).toBe("retired");
    expect(summary.directorState.guardrailAlerts.some((a) => a.value === "subtle")).toBe(true);
    expect(
      summary.directorState.config.retiredVariants.some(
        (r) => r.variable === "pacing_preset" && r.value === "subtle",
      ),
    ).toBe(true);

    // Auto-suggested experiment detects 0% Creator Brand Mode
    expect(summary.directorState.autoSuggestedExperiment?.variable).toBe("content_mode");
    expect(summary.directorState.autoSuggestedExperiment?.challengerValue).toBe("creator_brand");

    // 2. Import a BYO-AI Weekly Sync reply -> persists digest, updates bias, queues experiments & logs ranked feature ideas
    const syncRes = await applyWeeklyAiSyncImport({
      userId,
      workspaceId: ctx.workspace.id,
      rawAiResponse: "Full weekly AI reply prose...",
      activateFirstExperiment: true,
      payload: {
        schemaVersion: 1,
        bottleneckDiagnosis: "Creator Brand Mode is at 0% and subtle edits tank retention.",
        sampleSizeWarning: null,
        keepFormulaSummary: "Keep hard pacing with curiosity hooks for 80% of slots.",
        directorBias: {
          preferredPreset: "hard",
          preferredContentMode: "music",
          preferredHookStyle: "curiosity",
          preferredCtaType: "stream_now",
          exploreRatioPct: 20,
          directorNotes: "Avoid subtle edits; test punchy challenger next.",
        },
        experiments: [
          {
            title: "Test punchy pacing on 20% Explore slots",
            hypothesis: "Punchy pacing may preserve completion while cutting visual fatigue.",
            variable: "pacing_preset",
            controlValue: "hard",
            challengerValue: "punchy",
            targetPlatform: null,
            targetSamplePosts: 5,
            targetMinViews: 5000,
          },
          {
            title: "Test Creator Brand Mode studio clips",
            hypothesis: "Talking-head studio tips raise saves and bio link clicks.",
            variable: "content_mode",
            controlValue: "music",
            challengerValue: "creator_brand",
            targetPlatform: "tiktok",
            targetSamplePosts: 5,
            targetMinViews: 2500,
          },
        ],
        featureIdeas: [
          {
            category: "editing",
            title: "Automated 2-second kinetic hook caption templates",
            rationale: "Videos with explicit curiosity hooks averaged 16x higher views.",
            impact: "high",
            effort: "low",
          },
          {
            category: "marketing_growth",
            title: "Per-video smart-link UTM attribution",
            rationale: "Connect downstream clicks directly to each hook & CTA.",
            impact: "high",
            effort: "medium",
          },
        ],
      },
    });
    expect(syncRes.experimentsQueued).toBe(2);
    expect(syncRes.ideasLogged).toBe(2);

    const afterSync = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    expect(afterSync.latestWeeklyDigest?.bottleneckDiagnosis).toContain("Creator Brand Mode");
    expect(afterSync.experiments.filter((e) => e.status === "active")).toHaveLength(1);
    expect(afterSync.experiments.filter((e) => e.status === "queued")).toHaveLength(1);
    expect(afterSync.featureIdeas).toHaveLength(2);
    expect(afterSync.featureIdeas[0]!.priorityScore).toBeGreaterThan(
      afterSync.featureIdeas[1]!.priorityScore,
    );

    // 3. Verify 80/20 Director slot assignment (at 6 existing posts -> slot 7 is Exploit; insert 3 more posts -> 9 posts -> slot 10 is Explore!)
    const slot7 = await resolveDirectorSlotAssignment(userId, ctx.workspace.id);
    expect(slot7.arm).toBe("exploit");
    expect(slot7.presetOverride).toBe("hard");

    for (let j = 0; j < 3; j++) {
      await db.insert(socialPosts).values({
        id: randomUUID(),
        userId,
        workspaceId: ctx.workspace.id,
        title: `Queued Slot ${j + 1}`,
        contentMode: "music",
        status: "ready",
        platforms: ["instagram_reels"],
      });
    }
    const slot10 = await resolveDirectorSlotAssignment(userId, ctx.workspace.id);
    expect(slot10.arm).toBe("explore");
    expect(slot10.presetOverride).toBe("punchy");
    expect(slot10.experimentId).toBeTruthy();

    // 4. Manual experiment creation queues when an active experiment is already running
    const queuedManual = await createGrowthExperiment({
      userId,
      workspaceId: ctx.workspace.id,
      title: "Test comment prompt CTA",
      hypothesis: "Question CTAs double comment rate.",
      variable: "cta_type",
      controlValue: "stream_now",
      challengerValue: "comment_prompt",
      activateImmediately: true,
    });
    expect(queuedManual.status).toBe("queued");
  });
});
