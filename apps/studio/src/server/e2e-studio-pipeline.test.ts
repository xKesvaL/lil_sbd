import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  socialConnections,
  socialPosts,
  user,
} from "@lilsbd/db/schema";
import { enqueueDueAutopilotPosts } from "./autopilot-scheduler.server";
import { buildStorageKey, deleteMediaObject, putMediaObject } from "./media-storage.server";
import { renderPromoStoryCard } from "./promo-story.server";
import {
  evaluateTokenHealth,
  publishSocialPostToPlatforms,
  testSocialConnection,
} from "./social-publisher.server";

describe("End-to-End Studio Publishing, Auto First Comment & Scheduled IG Story Pipeline", () => {
  const originalPublicUrl = process.env.PUBLIC_APP_URL;
  const createdMediaKeys: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalPublicUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = originalPublicUrl;

    while (createdMediaKeys.length > 0) {
      const key = createdMediaKeys.pop()!;
      await deleteMediaObject(key).catch(() => {});
    }
  });

  it("enqueues due posts without duplicates, dispatches platformCopy, posts Auto First Comments on YT & IG, and publishes scheduled IG Stories", async () => {
    await ensureSchemaInitialized();
    process.env.PUBLIC_APP_URL = "https://lilsbd.com";

    const userId = `u-e2e-${Date.now()}`;
    const trackId = `cat-e2e-${Date.now()}`;
    const reelPostId = `post-e2e-reel-${Date.now()}`;
    const storyPostId = `post-e2e-story-${Date.now()}`;

    await db.insert(user).values({
      id: userId,
      name: "LIL SBD",
      email: `${userId}@example.com`,
      emailVerified: true,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${userId}`,
      userId,
      stageName: "LIL SBD",
      defaultBioLink: "https://lilsbd.com",
      autoFirstComment: true,
    });
    await db.insert(artistCatalogItems).values({
      id: trackId,
      userId,
      type: "track",
      slug: "fuck-bouncy",
      title: "FUCK BOUNCY",
      releaseDate: new Date("2026-10-22T00:00:00.000Z"),
      bpm: 200,
      artists: ["LIL SBD", "Nitram"],
      collaboratorHandles: ["@nitramkrach"],
      isFreeDownload: false,
      streamingLinks: { spotify: "https://open.spotify.com/track/28NrNCnxibccTRMUmotlFf" },
    });
    await db.insert(socialConnections).values([
      {
        id: `conn-${userId}-yt`,
        userId,
        platform: "youtube_shorts",
        accountName: "LIL SBD",
        externalAccountId: "UC123",
        accessToken: "yt-access-token",
        metadata: { youtubePrivacy: "public" },
      },
      {
        id: `conn-${userId}-ig`,
        userId,
        platform: "instagram_reels",
        accountName: "@lilsbd",
        externalAccountId: "ig-biz-456",
        accessToken: "ig-access-token",
        metadata: {},
      },
    ]);

    // Store a tiny valid binary video & cover in local MediaStorage
    const storedVideo = await putMediaObject(
      buildStorageKey("rendered", "e2e-clip.mp4"),
      new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]),
      "video/mp4",
    );
    createdMediaKeys.push(storedVideo.key);

    const storedStory = await renderPromoStoryCard({
      title: "FUCK BOUNCY",
      artists: ["LIL SBD", "Nitram"],
      bpm: 200,
      badgeText: "OUT NOW",
      footerText: "lilsbd.com/listen/fuck-bouncy",
      artworkUrl: "/covers/FUCK-BOUNCY.png",
      outputSlug: "e2e-story",
    });
    createdMediaKeys.push(storedStory.storageKey);

    const pastDue = new Date(Date.now() - 60_000);
    await db.insert(socialPosts).values([
      {
        id: reelPostId,
        userId,
        catalogItemId: trackId,
        title: "Shared Fallback Title",
        status: "ready",
        reviewStatus: "approved",
        autoPublish: true,
        scheduledFor: pastDue,
        platforms: ["youtube_shorts", "instagram_reels"],
        videoUrl: storedVideo.publicUrl,
        thumbnailUrl: storedStory.publicUrl,
        captionEn: "Shared caption",
        hashtags: ["#uptempohardcore", "#lilsbd"],
        platformCopy: {
          youtube_shorts: {
            title: "LIL SBD & Nitram - FUCK BOUNCY (200 BPM Zaag Drop)",
            description: "Stream FUCK BOUNCY: https://lilsbd.com/listen/fuck-bouncy",
          },
          instagram_reels: {
            caption: "IG tailored caption for FUCK BOUNCY w/ @nitramkrach",
            hashtags: ["#zaagkick", "#uptempo"],
          },
        },
        autoFirstComment: true,
        firstCommentText: "",
      },
      {
        id: storyPostId,
        userId,
        catalogItemId: trackId,
        title: "FUCK BOUNCY — OUT NOW IG Story",
        status: "ready",
        reviewStatus: "approved",
        autoPublish: true,
        scheduledFor: pastDue,
        platforms: ["instagram_story"],
        videoUrl: null,
        thumbnailUrl: storedStory.publicUrl,
      },
    ]);

    // 1. Scheduler enqueues BOTH the Reel/Short AND the image-only IG Story, deduplicating on re-run
    const firstEnqueue = await enqueueDueAutopilotPosts(new Date());
    expect(firstEnqueue).toBeGreaterThanOrEqual(2);
    const secondEnqueue = await enqueueDueAutopilotPosts(new Date());
    expect(secondEnqueue).toBe(0);

    // 2. Mock YouTube + Instagram Graph API calls (fast status poll without sleeping 3s)
    const apiLog: Array<{ url: string; method?: string; body?: string }> = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((cb: () => void) => {
      cb();
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const bodyStr = typeof init?.body === "string" ? init.body : undefined;
        apiLog.push({ url, method: init?.method, body: bodyStr });

        if (url.includes("upload/youtube/v3/videos")) {
          return new Response("", {
            status: 200,
            headers: { location: "https://youtube.upload.mock/session-1" },
          });
        }
        if (url === "https://youtube.upload.mock/session-1") {
          return new Response(JSON.stringify({ id: "yt-short-888" }), { status: 200 });
        }
        if (url.includes("youtube/v3/commentThreads")) {
          return new Response(JSON.stringify({ id: "yt-comment-1" }), { status: 200 });
        }
        if (url.includes("graph.facebook.com/v21.0/ig-biz-456/media_publish")) {
          return new Response(JSON.stringify({ id: "ig-published-999" }), { status: 200 });
        }
        if (url.includes("graph.facebook.com/v21.0/ig-biz-456/media")) {
          return new Response(JSON.stringify({ id: "ig-container-777" }), { status: 200 });
        }
        if (url.includes("fields=status_code")) {
          return new Response(JSON.stringify({ status_code: "FINISHED" }), { status: 200 });
        }
        if (url.includes("fields=permalink")) {
          return new Response(
            JSON.stringify({ permalink: "https://www.instagram.com/reel/abc/" }),
            { status: 200 },
          );
        }
        if (url.includes("/ig-published-999/comments")) {
          return new Response(JSON.stringify({ id: "ig-comment-1" }), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    // Publish Reel + YT Short
    const reelResult = await publishSocialPostToPlatforms(reelPostId, userId);
    expect(reelResult.allSucceeded).toBe(true);
    expect(reelResult.deliveries.youtube_shorts?.status).toBe("published");
    expect(reelResult.deliveries.youtube_shorts?.firstCommentStatus).toBe("posted");
    expect(reelResult.deliveries.instagram_reels?.status).toBe("published");
    expect(reelResult.deliveries.instagram_reels?.firstCommentStatus).toBe("posted");

    // Verify YouTube received tailored title & auto first comment with /listen/fuck-bouncy
    const ytInitCall = apiLog.find((c) => c.url.includes("upload/youtube/v3/videos"));
    expect(ytInitCall?.body).toContain("LIL SBD & Nitram - FUCK BOUNCY (200 BPM Zaag Drop) #Shorts");
    const ytCommentCall = apiLog.find((c) => c.url.includes("youtube/v3/commentThreads"));
    expect(ytCommentCall?.body).toContain("https://lilsbd.com/listen/fuck-bouncy");

    // Verify Instagram Reel received tailored IG caption + cover_url + first comment
    const igCreateCall = apiLog.find(
      (c) => c.url.includes("/ig-biz-456/media") && !c.url.includes("media_publish"),
    );
    expect(igCreateCall?.body).toContain("IG+tailored+caption");
    expect(igCreateCall?.body).toContain("cover_url=");
    const igCommentCall = apiLog.find((c) => c.url.includes("/ig-published-999/comments"));
    expect(igCommentCall?.body).toContain("fuck-bouncy");

    // Verify DB row transitioned to posted
    const [updatedReel] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, reelPostId))
      .limit(1);
    expect(updatedReel?.status).toBe("posted");
    expect(updatedReel?.reviewStatus).toBe("published");
    expect(updatedReel?.autoPublish).toBe(false);

    // Publish scheduled 9:16 IG Story Card
    const storyResult = await publishSocialPostToPlatforms(storyPostId, userId);
    expect(storyResult.allSucceeded).toBe(true);
    expect(storyResult.deliveries.instagram_story?.status).toBe("published");
    expect(apiLog.some((c) => c.body?.includes("media_type=STORIES"))).toBe(true);
  });

  it("Publish Now dispatches IG + TikTok + YT Shorts in parallel, clears future scheduledFor off the calendar, and skips already-live channels on partial retry", async () => {
    await ensureSchemaInitialized();
    process.env.PUBLIC_APP_URL = "https://lilsbd.com";

    const userId = `u-now-${Date.now()}`;
    const postId = `post-now-${Date.now()}`;
    const futureSlot = new Date(Date.now() + 4 * 86_400_000);

    await db.insert(user).values({
      id: userId,
      name: "LIL SBD",
      email: `${userId}@example.com`,
      emailVerified: true,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${userId}`,
      userId,
      stageName: "LIL SBD",
      defaultBioLink: "https://lilsbd.com",
      autoFirstComment: false,
    });
    await db.insert(socialConnections).values([
      {
        id: `conn-${userId}-ig`,
        userId,
        platform: "instagram_reels",
        accountName: "@lilsbd",
        externalAccountId: "ig-biz-777",
        accessToken: "ig-token",
        metadata: {},
      },
      {
        id: `conn-${userId}-tt`,
        userId,
        platform: "tiktok",
        accountName: "@lilsbd",
        externalAccountId: "tt-open-777",
        accessToken: "tt-token",
        metadata: { tiktokPostMode: "inbox" },
      },
      {
        id: `conn-${userId}-yt`,
        userId,
        platform: "youtube_shorts",
        accountName: "LIL SBD",
        externalAccountId: "UC777",
        accessToken: "yt-token",
        metadata: { youtubePrivacy: "public" },
      },
    ]);

    const storedVideo = await putMediaObject(
      buildStorageKey("rendered", "publish-now-clip.mp4"),
      new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]),
      "video/mp4",
    );
    createdMediaKeys.push(storedVideo.key);

    await db.insert(socialPosts).values({
      id: postId,
      userId,
      title: "Immediate Multi-Channel Drop",
      status: "ready",
      reviewStatus: "needs_review",
      autoPublish: true,
      scheduledFor: futureSlot,
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      videoUrl: storedVideo.publicUrl,
      captionEn: "Full send",
      hashtags: ["#uptempohardcore"],
      autoFirstComment: false,
      platformDeliveries: {},
    });

    let igPublishCalls = 0;
    let failTikTokOnce = true;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/ig-biz-777/media") && !url.includes("media_publish")) {
          igPublishCalls++;
          return new Response(JSON.stringify({ id: "ig-c-1" }), { status: 200 });
        }
        if (url.includes("fields=status_code")) {
          return new Response(JSON.stringify({ status_code: "FINISHED" }), { status: 200 });
        }
        if (url.includes("/ig-biz-777/media_publish")) {
          return new Response(JSON.stringify({ id: "ig-p-1" }), { status: 200 });
        }
        if (url.includes("fields=permalink")) {
          return new Response(JSON.stringify({ permalink: "https://www.instagram.com/reel/p1/" }), {
            status: 200,
          });
        }
        if (url.includes("open.tiktokapis.com/v2/post/publish/inbox/video/init")) {
          if (failTikTokOnce) {
            failTikTokOnce = false;
            return new Response(
              JSON.stringify({ error: { code: "rate_limit", message: "Temporary TikTok error" } }),
              { status: 429 },
            );
          }
          return new Response(
            JSON.stringify({
              data: {
                publish_id: "tt-pub-1",
                upload_url: "https://upload.tiktokapis.com/video/1",
              },
            }),
            { status: 200 },
          );
        }
        if (url === "https://upload.tiktokapis.com/video/1") {
          return new Response("", { status: 201 });
        }
        if (url.includes("upload/youtube/v3/videos?uploadType=resumable")) {
          return new Response("", {
            status: 200,
            headers: { location: "https://upload.googleapis.com/yt/1" },
          });
        }
        if (url === "https://upload.googleapis.com/yt/1") {
          return new Response(JSON.stringify({ id: "yt-vid-1" }), { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    // Attempt 1: Publish Now -> IG & YouTube succeed, TikTok temporarily fails
    const firstTry = await publishSocialPostToPlatforms(
      postId,
      userId,
      ["instagram_reels", "tiktok", "youtube_shorts"],
      { isImmediatePublish: true },
    );
    expect(firstTry.anySucceeded).toBe(true);
    expect(firstTry.allSucceeded).toBe(false);
    expect(firstTry.deliveries.instagram_reels?.status).toBe("published");
    expect(firstTry.deliveries.youtube_shorts?.status).toBe("published");
    expect(firstTry.deliveries.tiktok?.status).toBe("failed");
    expect(igPublishCalls).toBe(1);

    // Even on partial Publish Now, the future calendar slot MUST be cleared & autoPublish turned off
    const [afterPartial] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, postId))
      .limit(1);
    expect(afterPartial?.autoPublish).toBe(false);
    expect(afterPartial?.scheduledFor?.getTime()).toBeLessThan(Date.now() + 10_000);

    // Attempt 2: Retrying Publish Now MUST skip already-live IG & YT (no double-post!) and finish TikTok
    const secondTry = await publishSocialPostToPlatforms(
      postId,
      userId,
      ["instagram_reels", "tiktok", "youtube_shorts"],
      { isImmediatePublish: true },
    );
    expect(secondTry.allSucceeded).toBe(true);
    expect(secondTry.deliveries.tiktok?.status).toBe("inbox_ready");
    expect(igPublishCalls).toBe(1); // Instagram was NOT double-posted!

    const [afterComplete] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, postId))
      .limit(1);
    expect(afterComplete?.status).toBe("posted");
    expect(afterComplete?.reviewStatus).toBe("published");
    expect(afterComplete?.scheduledFor?.getTime()).toBeLessThan(Date.now() + 10_000);
  });

  it("retries YouTube 401 via forced OAuth refresh and surfaces invalid_grant + expired badge when refresh token is revoked", async () => {
    await ensureSchemaInitialized();
    const prevGoogleId = process.env.GOOGLE_CLIENT_ID;
    const prevGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = "google-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "google-client-secret";

    try {
      const userId = `u-ytauth-${Date.now()}`;
      const postId = `post-ytauth-${Date.now()}`;
      const connId = `conn-${userId}-yt`;

      await db.insert(user).values({
        id: userId,
        name: "LIL SBD",
        email: `${userId}@example.com`,
        emailVerified: true,
      });
      await db.insert(artistProfiles).values({
        id: `prof-${userId}`,
        userId,
        stageName: "LIL SBD",
        autoFirstComment: false,
      });
      await db.insert(socialConnections).values({
        id: connId,
        userId,
        platform: "youtube_shorts",
        accountName: "LIL SBD",
        externalAccountId: "UC999",
        accessToken: "stale-access-token",
        refreshToken: "valid-refresh-token",
        // Looks unexpired locally, simulating clock skew / mid-hour revocation
        tokenExpiresAt: new Date(Date.now() + 30 * 60_000),
        metadata: { youtubePrivacy: "public" },
      });

      const storedVideo = await putMediaObject(
        buildStorageKey("rendered", "yt-auth-test.mp4"),
        new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]),
        "video/mp4",
      );
      createdMediaKeys.push(storedVideo.key);

      await db.insert(socialPosts).values({
        id: postId,
        userId,
        title: "YT Auth Retry Drop",
        status: "ready",
        reviewStatus: "needs_review",
        autoPublish: false,
        scheduledFor: new Date(),
        platforms: ["youtube_shorts"],
        videoUrl: storedVideo.publicUrl,
        captionEn: "Test",
        hashtags: [],
        autoFirstComment: false,
        platformDeliveries: {},
      });

      // Scenario A: stale token gets 401 -> forced refresh succeeds -> retry uploads cleanly
      let refreshCount = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "https://oauth2.googleapis.com/token") {
            refreshCount++;
            return new Response(
              JSON.stringify({ access_token: "fresh-access-token", expires_in: 3600 }),
              { status: 200 },
            );
          }
          if (url.includes("upload/youtube/v3/videos?uploadType=resumable")) {
            const authHeader = (init?.headers as Record<string, string>)?.Authorization || "";
            if (authHeader === "Bearer stale-access-token") {
              return new Response(JSON.stringify({ error: { code: 401, message: "Invalid credentials" } }), {
                status: 401,
              });
            }
            return new Response("", {
              status: 200,
              headers: { location: "https://upload.googleapis.com/yt/retry-ok" },
            });
          }
          if (url === "https://upload.googleapis.com/yt/retry-ok") {
            return new Response(JSON.stringify({ id: "yt-ok-1" }), { status: 200 });
          }
          return new Response("Not Found", { status: 404 });
        }),
      );

      const retryRes = await publishSocialPostToPlatforms(postId, userId, ["youtube_shorts"], {
        isImmediatePublish: true,
      });
      expect(retryRes.allSucceeded).toBe(true);
      expect(refreshCount).toBe(1);

      // Scenario B: refresh token revoked (Google Testing 7-day expiry -> invalid_grant)
      const postId2 = `post-ytauth2-${Date.now()}`;
      await db
        .update(socialConnections)
        .set({
          accessToken: "dead-access-token",
          tokenExpiresAt: new Date(Date.now() - 3600_000),
          metadata: { youtubePrivacy: "public" },
        })
        .where(eq(socialConnections.id, connId));

      await db.insert(socialPosts).values({
        id: postId2,
        userId,
        title: "YT Revoked Refresh Drop",
        status: "ready",
        reviewStatus: "needs_review",
        autoPublish: false,
        scheduledFor: new Date(),
        platforms: ["youtube_shorts"],
        videoUrl: storedVideo.publicUrl,
        captionEn: "Test",
        hashtags: [],
        autoFirstComment: false,
        platformDeliveries: {},
      });

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === "https://oauth2.googleapis.com/token") {
            return new Response(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Token has been expired or revoked.",
              }),
              { status: 400 },
            );
          }
          return new Response("Unexpected call", { status: 500 });
        }),
      );

      const failRes = await publishSocialPostToPlatforms(postId2, userId, ["youtube_shorts"], {
        isImmediatePublish: true,
      });
      expect(failRes.allSucceeded).toBe(false);
      expect(failRes.deliveries.youtube_shorts?.error).toContain("invalid_grant");
      expect(failRes.deliveries.youtube_shorts?.error).toContain("Production");

      const [updatedConn] = await db
        .select()
        .from(socialConnections)
        .where(eq(socialConnections.id, connId))
        .limit(1);
      expect(updatedConn?.metadata?.lastAuthError).toContain("invalid_grant");
      expect(evaluateTokenHealth(updatedConn!).tokenHealth).toBe("expired");
    } finally {
      if (prevGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevGoogleId;
      if (prevGoogleSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevGoogleSecret;
    }
  });

  it("tests TikTok connection using only user.info.basic fields (open_id, display_name) without requiring user.info.profile", async () => {
    let requestedUrl = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        requestedUrl = String(input);
        if (requestedUrl.includes("username")) {
          return new Response(
            JSON.stringify({
              error: {
                code: "scope_not_authorized",
                message: "The user did not authorize the scope required for completing this request.",
              },
            }),
            { status: 401 },
          );
        }
        return new Response(
          JSON.stringify({
            data: { user: { open_id: "tt-123", display_name: "LIL SBD" } },
            error: { code: "ok" },
          }),
          { status: 200 },
        );
      }),
    );

    const res = await testSocialConnection({
      id: "conn-tt-scope-test",
      userId: "u-test",
      workspaceId: "ws-u-test",
      platform: "tiktok",
      accountName: "TikTok Creator",
      externalAccountId: "tt-123",
      accessToken: "valid-tt-token",
      refreshToken: "valid-tt-refresh",
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      scopes: "user.info.basic,video.upload,video.publish",
      metadata: { tiktokPostMode: "inbox" },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect(res.ok).toBe(true);
    expect(res.accountLabel).toBe("LIL SBD");
    expect(requestedUrl).toBe("https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name");
  });
});
