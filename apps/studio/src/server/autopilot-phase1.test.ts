import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  backgroundJobs,
  organizations,
  socialBrollClips,
  socialConnections,
  socialPosts,
  user,
  workspaces,
} from "@lilsbd/db/schema";
import {
  BEST_TIME_MIN_SAMPLE_POSTS,
  computeOptimalPostingWindows,
  scanAndSyncDueWorkspaceAnalytics,
} from "./analytics.server";
import {
  resetAutoReplenishDedupeForTests,
  scanAndAutoReplenishWorkspaces,
} from "./auto-replenish.server";
import {
  computeWorkspaceRunwayDays,
  findNextAvailableSlot,
  getZonedDateParts,
} from "./autopilot-scheduler.server";
import { resolveAllowedJobTypesForMode } from "./jobs.server";
import { resolveLocalMediaPath } from "./media-storage.server";
import { renderPromoStoryCard } from "./promo-story.server";
import { buildReleaseRolloutPlan, computeReleasePhase } from "./release-campaigns.server";
import { encryptSecret } from "./security.server";
import { buildAutoFirstCommentText } from "./social-publisher.server";

describe("Phase 1 — Hands-Off Autopilot, Best Posting Times, Auto-Replenish & Multi-Tenant Hardening", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAutoReplenishDedupeForTests();
  });

  it("removes hardcoded single-tenant brand/genre strings for non-Lil-SBD workspaces", async () => {
    const plan = buildReleaseRolloutPlan({
      track: {
        title: "MIDNIGHT ECHO",
        slug: "midnight-echo",
        bpm: 126,
        genreTag: "Melodic Techno",
        artists: ["NOVA"],
        collaboratorHandles: [],
        isFreeDownload: false,
        streamingLinks: { spotify: "https://open.spotify.com/track/example" },
      },
      title: "MIDNIGHT ECHO Rollout",
      campaignType: "single_release",
      releaseDate: new Date("2027-08-20T00:00:00.000Z"),
      stageName: "NOVA",
      genre: "Melodic Techno",
      defaultBioLink: "https://novamusic.io",
    });

    const allRolloutText = [
      ...plan.steps.map((s) => `${s.titleSuffix} ${s.onScreenHook} ${s.caption}`),
      ...plan.checklist.map((c) => c.label),
    ]
      .join(" ")
      .toLowerCase();

    expect(allRolloutText).toContain("melodic techno");
    expect(allRolloutText).toContain("https://novamusic.io/listen/midnight-echo");
    expect(allRolloutText).not.toContain("zaag");
    expect(allRolloutText).not.toContain("uptempo");
    expect(allRolloutText).not.toContain("lilsbd.com");

    const phase = computeReleasePhase(
      new Date("2026-01-01T00:00:00.000Z"),
      new Date("2026-06-01T00:00:00.000Z"),
      true,
    );
    expect(phase.aiCopyDirective.toLowerCase()).not.toContain("lilsbd.com");

    // Auto first comment does not leak lilsbd.com when defaultBioLink is blank
    const noLinkComment = buildAutoFirstCommentText({
      post: { firstCommentText: "", scheduledFor: null },
      track: null,
      profile: { defaultBioLink: "" },
    });
    expect(noLinkComment).toBe("");

    const trackNoBioComment = buildAutoFirstCommentText({
      post: { firstCommentText: "", scheduledFor: null },
      track: {
        title: "MIDNIGHT ECHO",
        slug: "midnight-echo",
        bpm: 126,
        releaseDate: new Date("2026-01-01T00:00:00.000Z"),
        isFreeDownload: false,
        streamingLinks: {},
        audioAnalysis: null,
      },
      profile: { defaultBioLink: "" },
    });
    expect(trackNoBioComment).toContain("MIDNIGHT ECHO");
    expect(trackNoBioComment).toContain("126 BPM");
    expect(trackNoBioComment.toLowerCase()).not.toContain("lilsbd.com");

    // Promo Story Card renders cleanly with custom artist genre and zero artwork fallback to DEAD-OPS
    const rendered = await renderPromoStoryCard({
      title: "MIDNIGHT ECHO",
      artists: ["NOVA"],
      bpm: 126,
      genreLabel: "Melodic Techno",
      brandWordmark: "NOVA",
      badgeText: "OUT NOW",
      footerText: "novamusic.io",
      artworkUrl: null,
      themeVariant: "minimal_dark",
      outputSlug: "nova-midnight-echo",
    });
    expect(rendered.width).toBe(1080);
    expect(rendered.height).toBe(1920);
    expect(existsSync(resolveLocalMediaPath(rendered.storageKey))).toBe(true);
  });

  it("sample-gates Best Posting Times and prioritizes peak windows in findNextAvailableSlot when Smart Slots is enabled", () => {
    // Below baseline (3 < 8): baseline is not met and no recommended slots are emitted
    const small = computeOptimalPostingWindows({
      posts: [
        {
          id: "p1",
          postedAt: new Date("2026-11-02T18:15:00.000Z"),
          scheduledFor: null,
          createdAt: new Date("2026-11-02T18:00:00.000Z"),
        },
        {
          id: "p2",
          postedAt: new Date("2026-11-04T18:15:00.000Z"),
          scheduledFor: null,
          createdAt: new Date("2026-11-04T18:00:00.000Z"),
        },
      ],
      latestSnapshots: [
        {
          postId: "p1",
          platform: "instagram_reels",
          views: 5000,
          likes: 300,
          comments: 10,
          shares: 20,
          saves: 40,
        },
        {
          postId: "p2",
          platform: "tiktok",
          views: 4200,
          likes: 210,
          comments: 8,
          shares: 14,
          saves: 12,
        },
      ],
      timezone: "UTC",
    });
    expect(small.isBaselineMet).toBe(false);
    expect(small.currentSamplePosts).toBe(2);
    expect(small.minSamplePosts).toBe(BEST_TIME_MIN_SAMPLE_POSTS);
    expect(small.recommendedSlots).toEqual([]);

    // 8+ posts: Friday 20:00 UTC clearly outperforms Monday 10:00 UTC
    const posts: Array<{ id: string; postedAt: Date; scheduledFor: null; createdAt: Date }> = [];
    const snapshots: Array<{
      postId: string;
      platform: "instagram_reels" | "tiktok";
      views: number;
      likes: number;
      comments: number;
      shares: number;
      saves: number;
    }> = [];

    // 4 posts on Fridays at 20:15 UTC (high views)
    const fridayDates = [
      "2026-10-02T20:15:00.000Z",
      "2026-10-09T20:30:00.000Z",
      "2026-10-16T20:05:00.000Z",
      "2026-10-23T20:45:00.000Z",
    ];
    fridayDates.forEach((iso, idx) => {
      const id = `fri-${idx}`;
      posts.push({ id, postedAt: new Date(iso), scheduledFor: null, createdAt: new Date(iso) });
      snapshots.push({
        postId: id,
        platform: "instagram_reels",
        views: 14_000,
        likes: 900,
        comments: 45,
        shares: 80,
        saves: 120,
      });
    });

    // 4 posts on Mondays at 10:15 UTC (low views)
    const mondayDates = [
      "2026-10-05T10:15:00.000Z",
      "2026-10-12T10:20:00.000Z",
      "2026-10-19T10:05:00.000Z",
      "2026-10-26T10:40:00.000Z",
    ];
    mondayDates.forEach((iso, idx) => {
      const id = `mon-${idx}`;
      posts.push({ id, postedAt: new Date(iso), scheduledFor: null, createdAt: new Date(iso) });
      snapshots.push({
        postId: id,
        platform: "tiktok",
        views: 1200,
        likes: 40,
        comments: 2,
        shares: 4,
        saves: 5,
      });
    });

    const intel = computeOptimalPostingWindows({
      posts,
      latestSnapshots: snapshots,
      timezone: "UTC",
    });
    expect(intel.isBaselineMet).toBe(true);
    expect(intel.recommendedSlots[0]?.weekday).toBe(5); // Friday
    expect(intel.recommendedSlots[0]?.hourBlock).toBe(20);
    expect(intel.recommendedCadenceTime).toBe("20:00");

    // Smart Slots picks the next Friday 20:00 UTC over default Mon/Wed 18:00 cadence
    const thursdayMorning = new Date("2026-11-05T09:00:00.000Z"); // Thursday
    const smartSlot = findNextAvailableSlot({
      profile: {
        timezone: "UTC",
        cadenceDays: [1, 3, 5],
        cadenceTime: "18:00",
        smartSlotsEnabled: true,
        avoidConsecutiveTrack: true,
      },
      existingPosts: [],
      preferredWindows: [{ weekday: 5, hour: 20, minute: 0, score: 100 }],
      now: thursdayMorning,
    });
    const parts = getZonedDateParts(smartSlot, "UTC");
    expect(parts.weekday).toBe(5);
    expect(parts.hour).toBe(20);
    expect(parts.minute).toBe(0);
  });

  it("auto-syncs due workspace analytics in the background and throttles subsequent ticks", async () => {
    await ensureSchemaInitialized();
    const uid = `u-sync-${randomUUID()}`;
    const orgId = `org-sync-${randomUUID()}`;
    const wsId = `ws-sync-${randomUUID()}`;
    const postId = `post-sync-${randomUUID()}`;

    await db.insert(user).values({
      id: uid,
      name: "Auto Sync Artist",
      email: `${uid}@example.com`,
      emailVerified: true,
    });
    await db.insert(organizations).values({
      id: orgId,
      name: "Auto Sync Org",
      slug: orgId,
      ownerUserId: uid,
      planTier: "creator_pro",
    });
    await db.insert(workspaces).values({
      id: wsId,
      organizationId: orgId,
      ownerUserId: uid,
      name: "Auto Sync Artist",
      slug: wsId,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${wsId}`,
      userId: uid,
      workspaceId: wsId,
      stageName: "Auto Sync Artist",
      genre: "House",
      lastAnalyticsSyncAt: null,
    });
    await db.insert(socialConnections).values({
      id: `conn-${wsId}`,
      userId: uid,
      workspaceId: wsId,
      platform: "youtube_shorts",
      accountName: "Auto Sync YT",
      externalAccountId: "UC123456",
      accessToken: encryptSecret("yt-access-token"),
      refreshToken: null,
      tokenExpiresAt: new Date(Date.now() + 3600_000),
    });
    await db.insert(socialPosts).values({
      id: postId,
      userId: uid,
      workspaceId: wsId,
      title: "House Drop Test",
      status: "posted",
      reviewStatus: "published",
      platforms: ["youtube_shorts"],
      postedAt: new Date(Date.now() - 3600_000),
      platformDeliveries: {
        youtube_shorts: {
          status: "published",
          externalPostId: "yt-vid-999",
          updatedAt: new Date().toISOString(),
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [{ statistics: { viewCount: "3450", likeCount: "210", commentCount: "14" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const firstPass = await scanAndSyncDueWorkspaceAnalytics(new Date(), { intervalHours: 6 });
    expect(firstPass.workspacesSynced).toBeGreaterThanOrEqual(1);
    expect(firstPass.snapshotsCreated).toBeGreaterThanOrEqual(1);

    const [updatedProfile] = await db
      .select({ lastAnalyticsSyncAt: artistProfiles.lastAnalyticsSyncAt })
      .from(artistProfiles)
      .where(eq(artistProfiles.workspaceId, wsId))
      .limit(1);
    expect(updatedProfile?.lastAnalyticsSyncAt).not.toBeNull();

    // Immediately running again respects the 6h cooldown and skips this workspace
    const secondPass = await scanAndSyncDueWorkspaceAnalytics(new Date(), { intervalHours: 6 });
    expect(secondPass.workspacesSynced).toBe(0);
  });

  it("auto-replenishes low queue runway into Review Inbox by default and deduplicates within cooldown", async () => {
    await ensureSchemaInitialized();
    const uid = `u-rep-${randomUUID()}`;
    const orgId = `org-rep-${randomUUID()}`;
    const wsId = `ws-rep-${randomUUID()}`;
    const trackId = `track-rep-${randomUUID()}`;
    const brollId = `broll-rep-${randomUUID()}`;

    await db.insert(user).values({
      id: uid,
      name: "Replenish Artist",
      email: `${uid}@example.com`,
      emailVerified: true,
    });
    await db.insert(organizations).values({
      id: orgId,
      name: "Replenish Org",
      slug: orgId,
      ownerUserId: uid,
      planTier: "creator_pro",
    });
    await db.insert(workspaces).values({
      id: wsId,
      organizationId: orgId,
      ownerUserId: uid,
      name: "Replenish Artist",
      slug: wsId,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${wsId}`,
      userId: uid,
      workspaceId: wsId,
      stageName: "Replenish Artist",
      genre: "Drum & Bass",
      timezone: "UTC",
      cadenceDays: [1, 3, 5, 0],
      cadenceTime: "18:00",
      autoReplenishEnabled: true,
      autoReplenishMinRunwayDays: 7,
      autoReplenishMode: "review_inbox",
    });
    await db.insert(artistCatalogItems).values({
      id: trackId,
      userId: uid,
      workspaceId: wsId,
      type: "track",
      slug: "neuro-pulse",
      title: "NEURO PULSE",
      releaseDate: new Date("2026-09-01T00:00:00.000Z"),
      masterAudioPath: "masters/neuro-pulse.wav",
      bpm: 174,
      genreTag: "Drum & Bass",
    });
    await db.insert(socialBrollClips).values({
      id: brollId,
      userId: uid,
      workspaceId: wsId,
      storageKey: "vault/studio-clip.mp4",
      fileName: "studio-clip.mp4",
      label: "Studio Session",
      sizeBytes: 1_500_000,
      durationSec: 22,
      tags: ["studio"],
      energyLevel: "high",
    });

    const summary = await scanAndAutoReplenishWorkspaces(new Date("2026-12-01T10:00:00.000Z"), {
      workspaceId: wsId,
      maxSlotsPerWorkspace: 2,
    });
    expect(summary.workspacesReplenished).toBe(1);
    expect(summary.postsCreated).toBe(2);

    const createdJobs = await db
      .select()
      .from(backgroundJobs)
      .where(eq(backgroundJobs.workspaceId, wsId));
    expect(createdJobs).toHaveLength(2);
    expect(createdJobs[0]?.jobType).toBe("render_video");
    // Default mode stages in Review Inbox -> fullAutopilot is false!
    expect(createdJobs[0]?.payload?.fullAutopilot).toBe(false);
    expect((createdJobs[0]?.payload?.vaultSource as { kind?: string } | undefined)?.kind).toBe(
      "auto_replenish",
    );

    const createdPosts = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.workspaceId, wsId));
    const runway = computeWorkspaceRunwayDays(createdPosts, new Date("2026-12-01T10:00:00.000Z"), {
      includeReviewInbox: true,
    });
    expect(runway.upcomingCount).toBe(2);

    // Second immediate scan skips due to 48h dedupe cooldown
    const second = await scanAndAutoReplenishWorkspaces(new Date("2026-12-01T11:00:00.000Z"), {
      workspaceId: wsId,
      maxSlotsPerWorkspace: 2,
    });
    expect(second.postsCreated).toBe(0);

    // Worker IO role includes both new Phase 1 job types
    const ioTypes = resolveAllowedJobTypesForMode("worker_io");
    expect(ioTypes).toContain("sync_analytics");
    expect(ioTypes).toContain("auto_replenish");
  });
});
