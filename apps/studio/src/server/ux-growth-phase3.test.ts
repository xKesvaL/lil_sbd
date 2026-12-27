import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { socialConnections, socialPosts, user } from "@lilsbd/db/schema";
import {
  getWorkspaceAnalyticsSummary,
  recordPostMetricsSnapshot,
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
    expect(summary.winningPreset).toBe("hard");
    expect(summary.closedLoopPromptHint).toContain("hard");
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
    const updatedSummary = await getWorkspaceAnalyticsSummary(userId, ctx.workspace.id);
    expect(updatedSummary.totalViews).toBe(215_000);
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
});
