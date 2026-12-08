import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, ensureSchemaInitialized } from "#/db";
import { artistProfiles, socialPosts, user } from "#/db/schema";
import {
  resetTokenAlertDedupeForTests,
  scanAndNotifyLowRunway,
  scanAndSendWeeklyDigest,
} from "./discord-alerts.server";
import { buildDeterministicDirectionFallback } from "./gemini-director.server";
import {
  assemblePlatformPostCopy,
  buildAutoFirstCommentText,
  postInstagramFirstComment,
  postYouTubeFirstComment,
} from "./social-publisher.server";

describe("Phase 4 — Per-Platform Copy, Auto First Comment, Runway/Digest Alerts & Studio PWA", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetTokenAlertDedupeForTests();
  });

  it("generates tailored YT Shorts, IG Reels, and TikTok platformCopy variants and dispatches them properly", () => {
    const mockAnalysis = {
      version: 2,
      durationSec: 120,
      sampleRate: 22050,
      bpm: 200,
      beatConfidence: 0.9,
      firstBeatSec: 0,
      beatsSec: [],
      barsSec: [],
      drops: [{ label: "1st Drop", startSec: 36, endSec: 58, dropImpactSec: 42, peakEnergy: 1 }],
      energyEnvelope: [],
      envelopeStepSec: 0.1,
      analyzedAt: new Date().toISOString(),
    };

    const dir = buildDeterministicDirectionFallback({
      clipDurationSec: 20,
      detectedOffsetSec: 38,
      trackAnalysis: mockAnalysis,
      trackContext: {
        title: "PHONKYZAAG",
        slug: "phonkyzaag",
        bpm: 200,
        releaseDate: new Date("2026-10-09T00:00:00.000Z"),
        scheduledFor: new Date("2026-10-12T18:00:00.000Z"),
        stageName: "LIL SBD",
        defaultBioLink: "https://lilsbd.com",
      },
    });

    expect(dir.platformCopy?.youtube_shorts?.title).toContain("PHONKYZAAG");
    expect((dir.platformCopy?.youtube_shorts?.title ?? "").length).toBeLessThanOrEqual(100);
    expect(dir.platformCopy?.youtube_shorts?.description).toContain(
      "https://lilsbd.com/listen/phonkyzaag",
    );
    expect(dir.platformCopy?.instagram_reels?.caption).toBeTruthy();
    expect(dir.platformCopy?.tiktok?.caption).toContain("PHONKYZAAG");

    const ytResolved = assemblePlatformPostCopy(
      {
        title: dir.title,
        onScreenHookEn: dir.hookOverlayText,
        captionEn: dir.caption,
        ctaEn: "",
        hashtags: dir.hashtags,
        platformCopy: dir.platformCopy ?? {},
      },
      "youtube_shorts",
    );
    expect(ytResolved.title).toContain("#Shorts");
    expect(ytResolved.title.length).toBeLessThanOrEqual(100);
    expect(ytResolved.caption).toContain("https://lilsbd.com/listen/phonkyzaag");

    const igResolved = assemblePlatformPostCopy(
      {
        title: dir.title,
        onScreenHookEn: dir.hookOverlayText,
        captionEn: dir.caption,
        ctaEn: "",
        hashtags: dir.hashtags,
        platformCopy: {
          instagram_reels: {
            caption: "Custom IG caption for PHONKYZAAG.",
            hashtags: ["#zaagkick", "#lilsbd"],
          },
        },
      },
      "instagram_reels",
    );
    expect(igResolved.caption).toContain("Custom IG caption for PHONKYZAAG.");
    expect(igResolved.caption).toContain("#zaagkick #lilsbd");
  });

  it("builds auto first comment text and posts to YouTube commentThreads & Instagram comments APIs", async () => {
    const commentText = buildAutoFirstCommentText({
      post: { firstCommentText: "", scheduledFor: null },
      track: {
        title: "PARTY STARTED",
        slug: "party-started",
        bpm: 200,
        releaseDate: new Date("2026-09-04T00:00:00.000Z"),
        isFreeDownload: true,
        streamingLinks: { soundcloud: "https://soundcloud.com/lil_sbd/party-started" },
        audioAnalysis: null,
      },
      profile: { defaultBioLink: "https://lilsbd.com" },
    });

    expect(commentText).toContain("PARTY STARTED");
    expect(commentText).toContain("200 BPM");
    expect(commentText).toContain("https://lilsbd.com/download?track=party-started");

    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method,
          body: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(JSON.stringify({ id: "comment-123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const ytRes = await postYouTubeFirstComment({
      videoId: "yt-vid-99",
      text: commentText,
      accessToken: "yt-token",
    });
    expect(ytRes).toEqual({ ok: true, commentId: "comment-123" });
    expect(calls[0]?.url).toContain("youtube/v3/commentThreads");
    expect(calls[0]?.body).toContain("yt-vid-99");

    const igRes = await postInstagramFirstComment({
      mediaId: "ig-media-77",
      text: commentText,
      accessToken: "ig-token",
    });
    expect(igRes).toEqual({ ok: true, commentId: "comment-123" });
    expect(calls[1]?.url).toContain("graph.facebook.com/v21.0/ig-media-77/comments");
    expect(calls[1]?.body).toContain("message=");
  });

  it("sends deduplicated Low Runway alerts and Sunday Weekly Digest embeds via Discord webhook", async () => {
    await ensureSchemaInitialized();
    const userId = `u-p4-${Date.now()}`;
    const webhookUrl = "https://discord.com/api/webhooks/1234567890/test-token-phase4";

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
      discordWebhookUrl: webhookUrl,
    });

    // Seed 1 published post this week and 1 upcoming approved post in 1 day (< 2 posts -> low runway!)
    const sundayEvening = new Date("2026-12-13T19:00:00.000Z"); // Sunday 19:00 UTC
    await db.insert(socialPosts).values([
      {
        id: `post-pub-${userId}`,
        userId,
        title: "PHONKYZAAG — Live Drop",
        status: "posted",
        reviewStatus: "published",
        postedAt: new Date("2026-12-10T18:00:00.000Z"),
        autoPublish: false,
      },
      {
        id: `post-up-${userId}`,
        userId,
        title: "INDUZAAG — Kick Switch",
        status: "ready",
        reviewStatus: "approved",
        autoPublish: true,
        scheduledFor: new Date("2026-12-14T18:00:00.000Z"),
      },
    ]);

    const sentPayloads: Array<{ embeds?: Array<{ title?: string }> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string | URL, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          sentPayloads.push(JSON.parse(init.body) as { embeds?: Array<{ title?: string }> });
        }
        return new Response(null, { status: 204 });
      }),
    );

    const runwayFirst = await scanAndNotifyLowRunway(sundayEvening);
    expect(runwayFirst).toBeGreaterThanOrEqual(1);
    expect(sentPayloads.some((p) => p.embeds?.[0]?.title?.includes("Low Queue Runway"))).toBe(true);

    // Second call within 48h is deduplicated
    const runwaySecond = await scanAndNotifyLowRunway(sundayEvening);
    expect(runwaySecond).toBe(0);

    // Weekly digest fires on Sunday evening UTC and deduplicates within the same ISO week
    const digestFirst = await scanAndSendWeeklyDigest(sundayEvening);
    expect(digestFirst).toBeGreaterThanOrEqual(1);
    expect(sentPayloads.some((p) => p.embeds?.[0]?.title?.includes("Weekly Autopilot Digest"))).toBe(
      true,
    );

    const digestSecond = await scanAndSendWeeklyDigest(sundayEvening);
    expect(digestSecond).toBe(0);
  });

  it("includes a valid standalone Studio PWA manifest with Quick-Drop shortcuts", () => {
    const manifestPath = resolve(process.cwd(), "public", "studio-manifest.json");
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      start_url: string;
      scope: string;
      display: string;
      shortcuts: Array<{ name: string; url: string }>;
    };

    expect(parsed.start_url).toBe("/admin/socials");
    expect(parsed.scope).toBe("/admin/socials");
    expect(parsed.display).toBe("standalone");
    expect(parsed.shortcuts.some((s) => s.url === "/admin/socials?quick=record")).toBe(true);
    expect(parsed.shortcuts.some((s) => s.url === "/admin/socials?quick=upload")).toBe(true);
  });
});
