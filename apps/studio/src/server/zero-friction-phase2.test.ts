import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type {
  ArtistCatalogItemRecord,
  IdeaTemplateRecord,
  ReleaseCampaignRecord,
  SocialPostRecord,
  TrackAudioAnalysis,
} from "@lilsbd/db/schema";
import { resolveAllowedJobTypesForMode } from "./jobs.server";
import { getScratchDir, resolveLocalMediaPath } from "./media-storage.server";
import { buildDailyShootBriefs } from "./shoot-brief.server";
import {
  buildVisualizerFilterComplex,
  planVisualizerWindow,
  renderAudioVisualizerVideo,
} from "./visualizer-editor.server";

const MOCK_ANALYSIS: TrackAudioAnalysis = {
  version: 3,
  durationSec: 120,
  sampleRate: 22050,
  bpm: 174,
  beatConfidence: 0.92,
  firstBeatSec: 0,
  beatsSec: [0, 0.34, 0.69],
  barsSec: [0, 1.38, 2.76, 4.14, 38.6, 40.0, 56.0],
  drops: [
    {
      id: "drop-1",
      kind: "drop",
      label: "1st Drop",
      startSec: 38,
      endSec: 58,
      dropImpactSec: 42,
      peakEnergy: 0.98,
    },
  ],
  energyEnvelope: [0.2, 0.4, 0.95],
  envelopeStepSec: 0.5,
  analyzedAt: new Date("2026-12-01T00:00:00.000Z").toISOString(),
};

describe("Phase 2 — Zero-Footage Audio Visualizers, Daily Shoot Brief & Rollout Auto-Fill", () => {
  it("plans musical drop windows and builds valid FFmpeg filtergraphs for all 3 visualizer templates", () => {
    const win = planVisualizerWindow({ trackAnalysis: MOCK_ANALYSIS });
    expect(win.masterStartSec).toBeGreaterThanOrEqual(37);
    expect(win.masterStartSec).toBeLessThan(42);
    expect(win.durationSec).toBeGreaterThanOrEqual(8);
    expect(win.durationSec).toBeLessThanOrEqual(28);
    expect(win.dropRelTimesSec.length).toBeGreaterThanOrEqual(1);

    for (const template of ["pulse_cover", "vinyl_spin", "kinetic_drop_card"] as const) {
      const tempFiles: string[] = [];
      const built = buildVisualizerFilterComplex({
        template,
        hasArtworkInput: template !== "kinetic_drop_card",
        width: 1080,
        height: 1920,
        fps: 30,
        durationSec: 12,
        bpm: 174,
        dropRelTimesSec: [3.2],
        title: "NEURO PULSE",
        artistLine: "NOVA",
        metaLine: "174 BPM  •  DRUM & BASS",
        badgeText: "OUT NOW",
        hookText: "Wait for the switch",
        drawtextTempFiles: tempFiles,
      });

      expect(built.videoMapLabel).toBe("[outv]");
      expect(built.filterComplex).toContain("showwaves=");
      expect(built.filterComplex).toContain("format=yuv420p[outv]");
      if (template === "vinyl_spin") {
        expect(built.filterComplex).toContain("rotate=a=");
      }
      for (const f of tempFiles) {
        if (existsSync(f)) unlinkSync(f);
      }
    }

    expect(resolveAllowedJobTypesForMode("worker_media")).toContain("render_visualizer");
  });

  it("renders a real playable 9:16 Audio Visualizer MP4 and cover thumbnail via FFmpeg with zero video footage", async () => {
    const scratch = getScratchDir();
    const synthWav = join(scratch, `test-vis-audio-${Date.now()}.wav`);
    const gen = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=110:duration=4",
        "-ar",
        "44100",
        "-ac",
        "2",
        synthWav,
      ],
      { windowsHide: true },
    );
    expect(gen.status).toBe(0);

    try {
      const shortAnalysis: TrackAudioAnalysis = {
        ...MOCK_ANALYSIS,
        durationSec: 4,
        drops: [
          {
            id: "d1",
            kind: "drop",
            label: "Drop 1",
            startSec: 1,
            endSec: 3.8,
            dropImpactSec: 1.5,
            peakEnergy: 1,
          },
        ],
      };

      const rendered = await renderAudioVisualizerVideo({
        masterAudioLocalPath: synthWav,
        trackAnalysis: shortAnalysis,
        title: "NEURO PULSE",
        artistLine: "NOVA",
        genreLabel: "Drum & Bass",
        bpm: 174,
        badgeText: "OUT NOW",
        hookOverlayText: "Wait for the switch",
        artworkUrl: null,
        template: "kinetic_drop_card",
        overrideMasterStartSec: 0,
        overrideDurationSec: 4,
        outputSlug: "neuro-pulse-test",
        width: 360,
        height: 640,
        fps: 24,
      });

      expect(rendered.videoSizeBytes).toBeGreaterThan(5_000);
      expect(rendered.videoUrl.startsWith("/api/socials/media/rendered/")).toBe(true);
      expect(rendered.thumbnailUrl?.startsWith("/api/socials/media/thumbs/")).toBe(true);
      expect(rendered.recipe.visualizerTemplate).toBe("kinetic_drop_card");
      expect(rendered.recipe.vaultSource?.kind).toBe("visualizer");

      const mp4Key = rendered.videoUrl.replace("/api/socials/media/", "");
      expect(existsSync(resolveLocalMediaPath(mp4Key))).toBe(true);
    } finally {
      if (existsSync(synthWav)) unlinkSync(synthWav);
    }
  });

  it("prioritizes empty Release Rollout drafts in buildDailyShootBriefs and strips any legacy course templates", () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    const track: ArtistCatalogItemRecord = {
      id: "t-1",
      userId: "u-1",
      workspaceId: "ws-1",
      type: "track",
      slug: "neuro-pulse",
      title: "NEURO PULSE",
      albumOrChapter: "Single",
      releaseDate: new Date("2026-12-15T00:00:00.000Z"),
      artworkUrl: null,
      audioPreviewUrl: null,
      masterAudioPath: "masters/neuro-pulse.wav",
      audioAnalysis: MOCK_ANALYSIS,
      bpm: 174,
      keySignature: "F Minor",
      genreTag: "Drum & Bass",
      description: null,
      artists: ["NOVA"],
      collaboratorHandles: [],
      isFreeDownload: false,
      streamingLinks: {},
      hookTimestamps: [],
      createdAt: now,
      updatedAt: now,
    };

    const campaign: ReleaseCampaignRecord = {
      id: "camp-1",
      userId: "u-1",
      workspaceId: "ws-1",
      catalogItemId: "t-1",
      title: "NEURO PULSE Rollout",
      campaignType: "single_release",
      status: "active",
      startDate: now,
      releaseDate: new Date("2026-12-15T00:00:00.000Z"),
      endDate: new Date("2026-12-25T00:00:00.000Z"),
      notes: "",
      checklist: [],
      storyAssets: [],
      createdAt: now,
      updatedAt: now,
    };

    const emptyRolloutPost: SocialPostRecord = {
      id: "post-empty-1",
      userId: "u-1",
      workspaceId: "ws-1",
      contentMode: "music",
      campaignId: "camp-1",
      catalogItemId: "t-1",
      templateId: null,
      title: "NEURO PULSE — Countdown Push",
      status: "idea",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      pillar: "release_promo",
      scheduledFor: new Date("2026-12-12T18:00:00.000Z"),
      postedAt: null,
      sortOrder: 0,
      videoUrl: null,
      videoFileName: null,
      videoSizeBytes: null,
      thumbnailUrl: null,
      editMode: "manual",
      reviewStatus: "needs_review",
      editRecipe: null,
      rawCleanedAt: null,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: "Drops in 3 days",
      onScreenHookFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      shotList: [{ id: "s1", text: "Film studio reaction before drop", completed: false }],
      audioTimestamp: "0:39 - 0:55 (1st Drop)",
      captionEn: "",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      platformCopy: {},
      autoFirstComment: true,
      firstCommentText: "",
      preFlightChecklist: {
        highResExport: false,
        coverFrameSelected: false,
        audioSynced: false,
        linkInBioUpdated: false,
      },
      publishedUrl: null,
      views: 0,
      likes: 0,
      saves: 0,
      shares: 0,
      comments: 0,
      performanceRating: null,
      retrospectiveNotes: null,
      createdAt: now,
      updatedAt: now,
    };

    const courseTemplate: IdeaTemplateRecord = {
      id: "tpl-course",
      userId: null,
      isSystem: true,
      category: "course_teaser",
      pillar: "course_funnel",
      title: "Promote free production course",
      description: "Legacy course template",
      difficulty: "quick_5min",
      recommendedPlatforms: ["instagram_reels"],
      hookFormulaEn: "Check out my free course",
      hookFormulaFr: "",
      hookVariantsEn: {},
      hookVariantsFr: {},
      captionTemplateEn: "Link to free course",
      captionTemplateFr: "",
      defaultCtaEn: "Join the course",
      defaultCtaFr: "",
      defaultShotList: ["Talk about the course"],
      suggestedHashtags: [],
      whyItWorks: "",
      createdAt: now,
    };

    const briefs = buildDailyShootBriefs({
      profile: { stageName: "NOVA", genre: "Drum & Bass" },
      catalog: [track],
      campaigns: [campaign],
      posts: [emptyRolloutPost],
      templates: [courseTemplate],
      now,
    });

    expect(briefs.length).toBeGreaterThanOrEqual(2);
    // First brief is the empty rollout draft with parsed startSec = 39
    expect(briefs[0]?.targetPostId).toBe("post-empty-1");
    expect(briefs[0]?.startSec).toBe(39);
    expect(briefs[0]?.hookText).toBe("Drops in 3 days");
    // Always includes a Creator Brand fallback brief
    expect(briefs.some((b) => b.contentMode === "creator_brand")).toBe(true);
    // Never leaks legacy course templates
    const allText = briefs.map((b) => `${b.title} ${b.hookText} ${b.teleprompterScript}`).join(" ");
    expect(allText.toLowerCase()).not.toContain("course");
  });
});
