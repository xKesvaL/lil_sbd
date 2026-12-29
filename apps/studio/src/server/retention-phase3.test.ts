import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type { TrackAudioAnalysis } from "@lilsbd/db/schema";
import {
  buildCreatorRetentionFilterComplex,
  buildKineticAssSubtitles,
  buildMusicHookAssSubtitles,
  parseSilencedetectStderr,
  remapTranscriptToSegments,
  renderCreatorRetentionVideo,
} from "./caption-pipeline.server";
import { buildDeterministicHookAbVariants } from "./hook-ab-pack.server";
import { resolveAllowedJobTypesForMode } from "./jobs.server";
import { getScratchDir, resolveLocalMediaPath } from "./media-storage.server";
import { buildSingleTakeEditRecipe, buildSingleTakeFiltergraph } from "./video-editor.server";

describe("Phase 3 — Creator Retention Pipeline, Kinetic ASS Hooks & 3-Hook A/B Pack", () => {
  it("parses FFmpeg silencedetect logs into padded speech segments and remaps word timestamps", () => {
    const stderr = [
      "[silencedetect @ 0x1] silence_start: 0.000",
      "[silencedetect @ 0x1] silence_end: 1.200 | silence_duration: 1.200",
      "[silencedetect @ 0x1] silence_start: 3.400",
      "[silencedetect @ 0x1] silence_end: 4.800 | silence_duration: 1.400",
    ].join("\n");

    const tight = parseSilencedetectStderr(stderr, 7.0, "tight");
    expect(tight.length).toBe(2);
    expect(tight[0]!.startSec).toBeCloseTo(1.14, 2);
    expect(tight[0]!.endSec).toBeCloseTo(3.46, 2);
    expect(tight[1]!.startSec).toBeCloseTo(4.74, 2);
    expect(tight[1]!.endSec).toBeCloseTo(7.0, 2);

    const off = parseSilencedetectStderr(stderr, 7.0, "off");
    expect(off).toEqual([{ startSec: 0, endSec: 7 }]);

    const remapped = remapTranscriptToSegments(
      [
        { word: "First", startSec: 1.4, endSec: 1.8 },
        { word: "Second", startSec: 5.0, endSec: 5.5 },
      ],
      tight,
    );
    expect(remapped).toHaveLength(2);
    expect(remapped[0]!.startSec).toBeLessThan(0.5);
    // Second segment starts right after first segment duration (~2.32s)
    expect(remapped[1]!.startSec).toBeGreaterThan(2.3);
    expect(remapped[1]!.startSec).toBeLessThan(3.0);
  });

  it("compiles safe-zone ASS kinetic subtitles and upgrades Music Mode kinetic ASS hook overlays", () => {
    const ass = buildKineticAssSubtitles(
      [
        { word: "Wait", startSec: 0.1, endSec: 0.35 },
        { word: "for", startSec: 0.35, endSec: 0.55 },
        { word: "the", startSec: 0.55, endSec: 0.7 },
        { word: "drop", startSec: 0.7, endSec: 1.1 },
      ],
      { style: "kinetic_pop" },
    );

    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toContain("PlayResY: 1920");
    expect(ass).toContain("WAIT");
    expect(ass).toContain("\\fscx110\\fscy110");

    const musicAss = buildMusicHookAssSubtitles({
      hookText: "Wait for the second drop",
      style: "kinetic_pop",
      durationSec: 16,
      dropImpactRelSec: 3.2,
    });
    expect(musicAss).toContain("Wait for the second drop");
    expect(musicAss).toContain("0:00:03.65");

    const analysis: TrackAudioAnalysis = {
      version: 3,
      durationSec: 60,
      sampleRate: 22050,
      bpm: 180,
      beatConfidence: 0.9,
      firstBeatSec: 0,
      beatsSec: [],
      barsSec: [],
      drops: [
        {
          id: "d1",
          kind: "drop",
          label: "Drop 1",
          startSec: 10,
          endSec: 30,
          dropImpactSec: 13.2,
          peakEnergy: 1,
        },
      ],
      energyEnvelope: [0.2, 0.9],
      envelopeStepSec: 1,
      analyzedAt: new Date().toISOString(),
    };

    const kineticRecipe = buildSingleTakeEditRecipe({
      clipId: "c1",
      clipDurationSec: 25,
      detectedOffsetSec: 8,
      trackAnalysis: analysis,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      burnHookOverlay: true,
      hookOverlayText: "Wait for the switch",
      hookOverlayStyle: "kinetic_pop",
    });
    const built = buildSingleTakeFiltergraph(kineticRecipe);
    expect(built.videoFilter).toContain("ass='");
    expect(built.tempFiles.length).toBe(1);
    for (const f of built.tempFiles) {
      if (existsSync(f)) unlinkSync(f);
    }

    const filterSpec = buildCreatorRetentionFilterComplex({
      segments: [
        { startSec: 0.2, endSec: 1.5 },
        { startSec: 2.2, endSec: 3.8 },
      ],
      width: 1080,
      height: 1920,
      fps: 30,
      assFilePath: "/tmp/captions.ass",
      hasBackgroundTrack: true,
      musicVolumeDb: -18,
    });
    expect(filterSpec.filterComplex).toContain("concat=n=2:v=1:a=1");
    expect(filterSpec.filterComplex).toContain("sidechaincompress=");
    expect(filterSpec.filterComplex).toContain("ass='/tmp/captions.ass'");
  });

  it("renders a real Creator Brand retention MP4 with burned ASS captions and sidechain-ducked background track", async () => {
    const scratch = getScratchDir();
    const srcMp4 = join(scratch, `test-creator-src-${Date.now()}.mp4`);
    const bgWav = join(scratch, `test-creator-bg-${Date.now()}.wav`);

    const makeSrc = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x1c1430:s=360x640:r=24:d=3",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=3",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        srcMp4,
      ],
      { windowsHide: true },
    );
    expect(makeSrc.status).toBe(0);

    const makeBg = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=110:duration=5",
        "-ar",
        "44100",
        "-ac",
        "2",
        bgWav,
      ],
      { windowsHide: true },
    );
    expect(makeBg.status).toBe(0);

    try {
      const rendered = await renderCreatorRetentionVideo({
        sourceVideoLocalPath: srcMp4,
        sourceDurationSec: 3,
        config: {
          silenceCutMode: "off",
          captionsEnabled: true,
          captionStyle: "studio_clean",
          transcript: [
            { word: "Quick", startSec: 0.2, endSec: 0.7 },
            { word: "studio", startSec: 0.7, endSec: 1.4 },
            { word: "breakdown", startSec: 1.4, endSec: 2.4 },
          ],
          backgroundTrackId: "track-bg",
          backgroundTrackStartSec: 0,
          musicVolumeDb: -18,
        },
        backgroundTrackLocalPath: bgWav,
        outputSlug: "creator-retention-test",
        width: 360,
        height: 640,
        fps: 24,
      });

      expect(rendered.videoSizeBytes).toBeGreaterThan(5_000);
      expect(rendered.videoUrl.startsWith("/api/socials/media/rendered/")).toBe(true);
      expect(rendered.thumbnailUrl?.startsWith("/api/socials/media/thumbs/")).toBe(true);
      expect(rendered.transcript).toHaveLength(3);
      expect(rendered.recipe.creatorEdit?.captionsEnabled).toBe(true);

      const mp4Key = rendered.videoUrl.replace("/api/socials/media/", "");
      expect(existsSync(resolveLocalMediaPath(mp4Key))).toBe(true);
    } finally {
      if (existsSync(srcMp4)) unlinkSync(srcMp4);
      if (existsSync(bgWav)) unlinkSync(bgWav);
    }
  });

  it("generates 3 distinct non-corny Hook A/B variants with zero course mentions and routes render_creator_video to worker_media", () => {
    const variants = buildDeterministicHookAbVariants({
      trackTitle: "MIDNIGHT ECHO",
      bpm: 128,
      genre: "Melodic Techno",
      baseHook: null,
    });
    expect(variants).toHaveLength(3);
    expect(variants.map((v) => v.hookStyle)).toEqual([
      "direct_drop",
      "curiosity",
      "contrarian",
    ]);
    expect(variants[0]?.arm).toBe("exploit");
    expect(variants[1]?.arm).toBe("explore");
    expect(variants[2]?.arm).toBe("explore");

    const joined = variants.map((v) => v.hookText).join(" ").toLowerCase();
    expect(joined).not.toContain("course");
    expect(resolveAllowedJobTypesForMode("worker_media")).toContain("render_creator_video");
  });
});
