import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { db, ensureSchemaInitialized } from "#/db";
import { artistCatalogItems, user } from "#/db/schema";
import { buildDeterministicDirectionFallback } from "./gemini-director.server";
import { resolveLocalMediaPath } from "./media-storage.server";
import { renderPromoStoryCard } from "./promo-story.server";
import {
  buildReleaseRolloutPlan,
  buildTrackDownloadLink,
  buildTrackSmartLink,
  computeReleasePhase,
  extractCollaborators,
  isFreeDownloadBootleg,
} from "./release-campaigns.server";
import { resolveSmartLinkTrackBySlug } from "./smart-link.server";
import { buildInstagramStoryCreateParams } from "./social-publisher.server";

describe("Phase 3 — Smart Links, Release Rollouts, Collab/Bootleg AI & 9:16 IG Stories", () => {
  it("computes phase-aware copy guardrails so pre-release copy never says 'Out now'", () => {
    const releaseDate = new Date("2027-06-15T00:00:00.000Z");

    const teaser = computeReleasePhase(releaseDate, new Date("2027-06-05T18:00:00.000Z"), false);
    expect(teaser.phase).toBe("teaser");
    expect(teaser.canSayOutNow).toBe(false);
    expect(teaser.daysUntilRelease).toBe(10);

    const countdown = computeReleasePhase(releaseDate, new Date("2027-06-14T18:00:00.000Z"), false);
    expect(countdown.phase).toBe("countdown");
    expect(countdown.canSayOutNow).toBe(false);
    expect(countdown.badgeSuggestion).toBe("TOMORROW");

    const launchDay = computeReleasePhase(releaseDate, new Date("2027-06-15T18:00:00.000Z"), false);
    expect(launchDay.phase).toBe("release_day");
    expect(launchDay.canSayOutNow).toBe(true);
    expect(launchDay.badgeSuggestion).toBe("OUT NOW");

    // Deterministic AI fallback respects countdown + collaborator handles + /listen smart link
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

    const preReleaseCopy = buildDeterministicDirectionFallback({
      clipDurationSec: 20,
      detectedOffsetSec: 38,
      trackAnalysis: mockAnalysis,
      trackContext: {
        title: "FUCK BOUNCY",
        slug: "fuck-bouncy",
        bpm: 200,
        releaseDate,
        scheduledFor: new Date("2027-06-14T18:00:00.000Z"),
        stageName: "LIL SBD",
        defaultBioLink: "https://lilsbd.com",
        artists: ["LIL SBD", "Nitram"],
        collaboratorHandles: ["@nitramkrach"],
        isFreeDownload: false,
      },
      variationIndex: 0,
    });

    expect(preReleaseCopy.caption.toLowerCase()).not.toContain("out now");
    expect(preReleaseCopy.caption.toLowerCase()).toContain("tomorrow");
    expect(preReleaseCopy.caption).toContain("@nitramkrach");
    expect(preReleaseCopy.caption).toContain("https://lilsbd.com/listen/fuck-bouncy");

    // Free bootleg uses /download?track=<slug> instead of Spotify
    const bootlegCopy = buildDeterministicDirectionFallback({
      clipDurationSec: 20,
      detectedOffsetSec: 38,
      trackAnalysis: mockAnalysis,
      trackContext: {
        title: "PARTY STARTED",
        slug: "party-started",
        bpm: 200,
        releaseDate: new Date("2026-09-04T00:00:00.000Z"),
        scheduledFor: new Date("2026-09-10T18:00:00.000Z"),
        stageName: "LIL SBD",
        defaultBioLink: "https://lilsbd.com",
        artists: ["Infliction", "Chapter V", "LIL SBD"],
        isFreeDownload: true,
      },
      variationIndex: 0,
    });

    expect(bootlegCopy.caption).toContain("https://lilsbd.com/download?track=party-started");
    expect(bootlegCopy.caption).toContain("Infliction & Chapter V");
    expect(bootlegCopy.caption.toLowerCase()).not.toContain("course");
  });

  it("builds pure-music release rollout plans with zero course mentions", () => {
    const plan = buildReleaseRolloutPlan({
      track: {
        title: "PHONKYZAAG",
        slug: "phonkyzaag",
        bpm: 200,
        artists: ["LIL SBD"],
        collaboratorHandles: [],
        isFreeDownload: false,
        streamingLinks: { spotify: "https://open.spotify.com/track/46TYLhbHCAiWFEO9yv6ijK" },
      },
      title: "PHONKYZAAG Rollout",
      campaignType: "single_release",
      releaseDate: new Date("2027-03-10T00:00:00.000Z"),
      defaultBioLink: "https://lilsbd.com",
    });

    expect(plan.steps.length).toBeGreaterThanOrEqual(6);
    expect(plan.checklist.length).toBeGreaterThanOrEqual(4);
    expect(plan.steps.some((s) => s.phase === "teaser")).toBe(true);
    expect(plan.steps.some((s) => s.phase === "countdown")).toBe(true);
    expect(plan.steps.some((s) => s.phase === "release_day")).toBe(true);
    expect(plan.steps.some((s) => s.phase === "post_release")).toBe(true);

    const allText = [
      ...plan.steps.map((s) => `${s.titleSuffix} ${s.onScreenHook} ${s.caption}`),
      ...plan.checklist.map((c) => c.label),
    ]
      .join(" ")
      .toLowerCase();
    expect(allText).not.toContain("course");
    expect(extractCollaborators(["LIL SBD", "Nitram"])).toEqual(["Nitram"]);
    expect(buildTrackSmartLink("phonkyzaag")).toBe("https://lilsbd.com/listen/phonkyzaag");
    expect(buildTrackDownloadLink("party-started")).toBe(
      "https://lilsbd.com/download?track=party-started",
    );
    expect(
      isFreeDownloadBootleg({
        isFreeDownload: false,
        streamingLinks: { soundcloud: "https://soundcloud.com/lil_sbd/test" },
      }),
    ).toBe(true);
  });

  it("resolves /listen/$slug from both static songs.ts and DB-only upcoming tracks", async () => {
    await ensureSchemaInitialized();

    const staticTrack = await resolveSmartLinkTrackBySlug("phonkyzaag");
    expect(staticTrack).not.toBeNull();
    expect(staticTrack?.title).toBe("PHONKYZAAG");
    expect(staticTrack?.links.spotify).toContain("spotify.com");

    const bootlegTrack = await resolveSmartLinkTrackBySlug("party-started");
    expect(bootlegTrack).not.toBeNull();
    expect(bootlegTrack?.isFreeDownload).toBe(true);
    expect(bootlegTrack?.artists).toContain("Infliction");

    // Insert a brand-new unreleased DB-only catalog track
    const userId = `u-p3-${Date.now()}`;
    await db.insert(user).values({
      id: userId,
      name: "LIL SBD",
      email: `${userId}@example.com`,
      emailVerified: true,
    });
    await db.insert(artistCatalogItems).values({
      id: `cat-p3-${Date.now()}`,
      userId,
      type: "track",
      slug: "upcoming-zaag-id",
      title: "UPCOMING ZAAG ID",
      releaseDate: new Date("2028-01-15T00:00:00.000Z"),
      bpm: 205,
      artists: ["LIL SBD", "Nitram"],
      collaboratorHandles: ["@nitramkrach"],
      isFreeDownload: false,
      streamingLinks: { preSaveUrl: "https://presave.example.com/upcoming-zaag-id" },
    });

    const dbOnlyTrack = await resolveSmartLinkTrackBySlug("upcoming-zaag-id");
    expect(dbOnlyTrack).not.toBeNull();
    expect(dbOnlyTrack?.title).toBe("UPCOMING ZAAG ID");
    expect(dbOnlyTrack?.artists).toEqual(["LIL SBD", "Nitram"]);
    expect(dbOnlyTrack?.links.preSaveUrl).toBe("https://presave.example.com/upcoming-zaag-id");
  });

  it("renders a real 1080x1920 9:16 Promo Story Card PNG via FFmpeg and builds IG Stories API params", async () => {
    const rendered = await renderPromoStoryCard({
      title: "PHONKYZAAG",
      artists: ["LIL SBD"],
      bpm: 200,
      badgeText: "OUT NOW",
      footerText: "lilsbd.com/listen/phonkyzaag",
      artworkUrl: "/covers/PHONKYZAAG.png",
      themeVariant: "dark_purple",
      outputSlug: "phonkyzaag-test",
    });

    expect(rendered.width).toBe(1080);
    expect(rendered.height).toBe(1920);
    expect(rendered.sizeBytes).toBeGreaterThan(10_000);
    expect(rendered.storageKey.startsWith("stories/")).toBe(true);
    expect(existsSync(resolveLocalMediaPath(rendered.storageKey))).toBe(true);

    const igStoryParams = buildInstagramStoryCreateParams({
      publicImageUrl: `https://lilsbd.com${rendered.publicUrl}`,
      accessToken: "meta-test-token",
    });
    expect(igStoryParams.get("media_type")).toBe("STORIES");
    expect(igStoryParams.get("image_url")).toBe(`https://lilsbd.com${rendered.publicUrl}`);
    expect(igStoryParams.get("access_token")).toBe("meta-test-token");
  });
});
