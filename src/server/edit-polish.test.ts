// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { TrackAudioAnalysis } from "#/db/schema";
import { decodeAudioToMonoPcm, analyzeAudioFile } from "./audio-analysis.server";
import { syncClipPcmToMasterPcm } from "./audio-sync.server";
import { clampDirectionToActiveDancingWindow } from "./gemini-director.server";
import { deleteMediaObject, getScratchDir } from "./media-storage.server";
import {
  buildMultiTakeEditRecipe,
  buildSingleTakeEditRecipe,
  buildSingleTakeFiltergraph,
  renderMultiTakeVideo,
  renderSingleTakeVideo,
} from "./video-editor.server";

function runFfmpegHelper(args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", rejectPromise);
    proc.on("close", (code) => {
      if (code !== 0) rejectPromise(new Error(`ffmpeg failed (${code}): ${stderr.slice(-300)}`));
      else resolvePromise();
    });
  });
}

const SAMPLE_ANALYSIS: TrackAudioAnalysis = {
  version: 2,
  durationSec: 120,
  sampleRate: 8000,
  bpm: 200,
  beatConfidence: 0.92,
  firstBeatSec: 0,
  beatsSec: Array.from({ length: 120 }, (_, i) => Number((30 + i * 0.3).toFixed(3))),
  barsSec: Array.from({ length: 30 }, (_, i) => Number((30 + i * 1.2).toFixed(3))),
  drops: [
    {
      id: "drop-1",
      kind: "drop",
      label: "Drop 1",
      startSec: 38,
      dropImpactSec: 42,
      endSec: 60,
      peakEnergy: 1,
    },
  ],
  energyEnvelope: [],
  envelopeStepSec: 1,
  analyzedAt: new Date().toISOString(),
};

describe("Milestone 4 — Gemini Dead-Air Trim, Timed Hook Text & Multi-Take Cut Polish", () => {
  it("clamps Gemini trim window strictly inside activeDancingStartSec..activeDancingEndSec", () => {
    // Raw clip is 22s long starting at master 36.0s (covers master 36..58s)
    // Artist walks back from phone for first 3.2s and walks to stop recording at 18.5s
    // -> active dancing in master time is [39.2, 54.5]
    const clamped = clampDirectionToActiveDancingWindow({
      recommendedMasterStartSec: 36.5, // accidentally included walk-up!
      recommendedDurationSec: 20, // accidentally extended past walk-away!
      activeDancingStartSec: 3.2,
      activeDancingEndSec: 18.5,
      clipDurationSec: 22,
      detectedOffsetSec: 36,
      trackDurationSec: 120,
    });

    expect(clamped.recommendedMasterStartSec).toBeGreaterThanOrEqual(39.2);
    expect(clamped.recommendedMasterStartSec + clamped.recommendedDurationSec).toBeLessThanOrEqual(
      54.51,
    );
    expect(clamped.recommendedDurationSec).toBeCloseTo(15.3, 1);

    // If active window is unrealistically tiny (< 4s), fall back gracefully to full valid overlap
    const fallback = clampDirectionToActiveDancingWindow({
      recommendedMasterStartSec: 38,
      recommendedDurationSec: 14,
      activeDancingStartSec: 1,
      activeDancingEndSec: 2.5,
      clipDurationSec: 22,
      detectedOffsetSec: 36,
      trackDurationSec: 120,
    });
    expect(fallback.recommendedMasterStartSec).toBe(38);
    expect(fallback.recommendedDurationSec).toBe(14);
  });

  it("adds timed multi-line hook overlay & multi-take drop-cut micro-flashes and renders cleanly via FFmpeg", async () => {
    const multiRecipe = buildMultiTakeEditRecipe({
      takes: [
        { clipId: "take-1", durationSec: 22, detectedOffsetSec: 36, syncConfidence: 0.85 },
        { clipId: "take-2", durationSec: 22, detectedOffsetSec: 36, syncConfidence: 0.81 },
      ],
      trackAnalysis: SAMPLE_ANALYSIS,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      burnHookOverlay: true,
      hookOverlayText: "INDUZAAG 200 BPM — Zaag kicks with a melodic backbone",
    });

    const cutMicroFlashes = multiRecipe.fxEvents.filter(
      (e) => e.type === "drop_flash" && e.intensity === 0.48,
    );
    expect(cutMicroFlashes.length).toBeGreaterThanOrEqual(1);

    const graph = buildSingleTakeFiltergraph(multiRecipe, { width: 360, height: 640, fps: 24 });
    // Two wrapped drawtext layers with timed fade-in/out alpha expression
    const drawtextMatches = graph.videoFilter.match(/drawtext=/g) ?? [];
    expect(drawtextMatches.length).toBe(2);
    expect(graph.videoFilter).toContain("alpha='if(lt(t,");
    expect(graph.videoFilter).toContain("boxcolor=0x151124@0.72");

    // End-to-end FFmpeg verification that our timed drawtext filter renders cleanly with exit code 0
    const trackPath = resolve(process.cwd(), "public", "songs", "induzaag.mp3");
    if (!existsSync(trackPath)) return;

    const synthClip = join(getScratchDir(), `m4-hook-test-${Date.now()}.mp4`);
    let videoKey: string | null = null;
    let thumbKey: string | null = null;

    try {
      await runFfmpegHelper([
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=360x640:rate=24:duration=5",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        synthClip,
      ]);

      const singleRecipe = buildSingleTakeEditRecipe({
        clipId: "clip-hook",
        clipDurationSec: 5,
        detectedOffsetSec: 40,
        trackAnalysis: SAMPLE_ANALYSIS,
        preset: "punchy",
        audioHeadroomDb: -1.5,
        burnHookOverlay: true,
        hookOverlayText: "INDUZAAG 200 BPM — Testing the main drop",
        overrideMasterStartSec: 40,
        overrideDurationSec: 4.5,
      });

      const rendered = await renderSingleTakeVideo({
        rawClipStorageKeyOrPath: synthClip,
        masterAudioLocalPath: trackPath,
        recipe: singleRecipe,
        outputTitleSlug: "induzaag-hook-check",
        width: 360,
        height: 640,
        fps: 24,
      });

      videoKey = rendered.videoStorageKey;
      thumbKey = rendered.thumbnailStorageKey;
      expect(rendered.videoSizeBytes).toBeGreaterThan(10_000);
    } finally {
      if (existsSync(synthClip)) unlinkSync(synthClip);
      if (videoKey) await deleteMediaObject(videoKey).catch(() => {});
      if (thumbKey) await deleteMediaObject(thumbKey).catch(() => {});
    }
  }, 25_000);

  it("scales Beat FX cleanly across subtle/punchy/hard and renders the kinetic Hard filtergraph via FFmpeg", async () => {
    const baseInput = {
      clipId: "clip-fx",
      clipDurationSec: 18,
      detectedOffsetSec: 38,
      trackAnalysis: SAMPLE_ANALYSIS,
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: 38,
      overrideDurationSec: 14,
    };

    const subtle = buildSingleTakeFiltergraph(
      buildSingleTakeEditRecipe({ ...baseInput, preset: "subtle" }),
      { width: 360, height: 640, fps: 24 },
    );
    const punchy = buildSingleTakeFiltergraph(
      buildSingleTakeEditRecipe({ ...baseInput, preset: "punchy" }),
      { width: 360, height: 640, fps: 24 },
    );
    const hardRecipe = buildSingleTakeEditRecipe({ ...baseInput, preset: "hard" });
    const hard = buildSingleTakeFiltergraph(hardRecipe, { width: 360, height: 640, fps: 24 });

    // Subtle: clean handheld drift + vignette, no Dutch-tilt rotate
    expect(subtle.videoFilter).toContain("sin(1.45*t)");
    expect(subtle.videoFilter).toContain("vignette=a=");
    expect(subtle.videoFilter).not.toContain("rotate=a=");

    // Punchy: adds damped Dutch-tilt camera roll + buildup zoom
    expect(punchy.videoFilter).toContain("rotate=a=");
    expect(punchy.videoFilter).toContain("vignette=a=");

    // Hard: adds stronger rotate, virtual 2-lens punch-ins, contrast pump & detail sharpen
    expect(hard.videoFilter).toContain("rotate=a=");
    expect(hard.videoFilter).toContain("unsharp=3:3:0.28");
    expect(hardRecipe.fxEvents.length).toBeGreaterThan(
      buildSingleTakeEditRecipe({ ...baseInput, preset: "subtle" }).fxEvents.length,
    );

    // End-to-end FFmpeg render of Hard preset to prove rotate + crop + eq + vignette + unsharp compile cleanly
    const trackPath = resolve(process.cwd(), "public", "songs", "induzaag.mp3");
    if (!existsSync(trackPath)) return;

    const synthClip = join(getScratchDir(), `m4-hard-fx-test-${Date.now()}.mp4`);
    let videoKey: string | null = null;
    let thumbKey: string | null = null;
    try {
      await runFfmpegHelper([
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=360x640:rate=24:duration=8",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        synthClip,
      ]);

      const shortHard = buildSingleTakeEditRecipe({
        clipId: "clip-hard",
        clipDurationSec: 8,
        detectedOffsetSec: 39,
        trackAnalysis: SAMPLE_ANALYSIS,
        preset: "hard",
        audioHeadroomDb: -1.5,
        overrideMasterStartSec: 39,
        overrideDurationSec: 7,
      });

      const rendered = await renderSingleTakeVideo({
        rawClipStorageKeyOrPath: synthClip,
        masterAudioLocalPath: trackPath,
        recipe: shortHard,
        outputTitleSlug: "induzaag-hard-fx-check",
        width: 360,
        height: 640,
        fps: 24,
      });
      videoKey = rendered.videoStorageKey;
      thumbKey = rendered.thumbnailStorageKey;
      expect(rendered.videoSizeBytes).toBeGreaterThan(10_000);

      // Also verify multi-take filter_complex concat + rotate + dynamic scale renders cleanly with Hard preset
      const multiHard = buildMultiTakeEditRecipe({
        takes: [
          { clipId: "angle-1", durationSec: 8, detectedOffsetSec: 39 },
          { clipId: "angle-2", durationSec: 8, detectedOffsetSec: 39 },
        ],
        trackAnalysis: SAMPLE_ANALYSIS,
        preset: "hard",
        audioHeadroomDb: -1.5,
        overrideMasterStartSec: 39,
        overrideDurationSec: 7,
      });
      expect(multiHard.segments.length).toBeGreaterThanOrEqual(2);
      const renderedMulti = await renderMultiTakeVideo({
        clipsById: new Map([
          ["angle-1", synthClip],
          ["angle-2", synthClip],
        ]),
        masterAudioLocalPath: trackPath,
        recipe: multiHard,
        outputTitleSlug: "induzaag-multi-hard-fx-check",
        width: 360,
        height: 640,
        fps: 24,
      });
      expect(renderedMulti.videoSizeBytes).toBeGreaterThan(10_000);
      await deleteMediaObject(renderedMulti.videoStorageKey).catch(() => {});
      await deleteMediaObject(renderedMulti.thumbnailStorageKey).catch(() => {});
    } finally {
      if (existsSync(synthClip)) unlinkSync(synthClip);
      if (videoKey) await deleteMediaObject(videoKey).catch(() => {});
      if (thumbKey) await deleteMediaObject(thumbKey).catch(() => {});
    }
  }, 25_000);

  it("rescues very low-volume phone audio with room rumble during acoustic auto-sync and flags silent clips for manual sync", async () => {
    const trackPath = resolve(process.cwd(), "public", "songs", "induzaag.mp3");
    if (!existsSync(trackPath)) return;

    const sampleRate = 8000;
    const masterPcm = await decodeAudioToMonoPcm(trackPath, sampleRate);
    const trueOffsetSec = 42.5;
    const sliceLen = sampleRate * 12;
    const startIdx = Math.floor(trueOffsetSec * sampleRate);
    const quietPhone = new Float32Array(sliceLen);

    // Simulate distant second phone angle: -34 dB music volume (0.02x) + sub-sonic DC/handling drift
    for (let i = 0; i < sliceLen; i++) {
      const music = (masterPcm[startIdx + i] ?? 0) * 0.02;
      const handlingDrift = 0.01 * Math.sin((2 * Math.PI * 8 * i) / sampleRate);
      quietPhone[i] = music + handlingDrift;
    }

    const rescued = syncClipPcmToMasterPcm(masterPcm, quietPhone, {
      sampleRate,
      trackAnalysis: SAMPLE_ANALYSIS,
    });
    expect(rescued.method).toBe("acoustic_xcorr");
    expect(Math.abs(rescued.offsetSec - trueOffsetSec)).toBeLessThan(0.15);
    expect(rescued.audioRmsDb).toBeLessThan(-25);

    // Truly silent clip returns drop_snap_fallback with very low dB so Pre-Edit Sync Studio triggers
    const silent = syncClipPcmToMasterPcm(masterPcm, new Float32Array(sampleRate * 8), {
      sampleRate,
      trackAnalysis: SAMPLE_ANALYSIS,
    });
    expect(silent.method).toBe("drop_snap_fallback");
    expect(silent.audioRmsDb).toBeLessThanOrEqual(-80);
  }, 15_000);

  it("frames full multi-part drop arcs (including Part 2 & bar-snapped endings) instead of cutting short at 16s", async () => {
    const hardcorePath = resolve(process.cwd(), "public", "songs", "hardcore-power.mp3");
    const induzaagPath = resolve(process.cwd(), "public", "songs", "induzaag.mp3");
    if (!existsSync(hardcorePath) || !existsSync(induzaagPath)) return;

    const [hardcore, induzaag] = await Promise.all([
      analyzeAudioFile(hardcorePath),
      analyzeAudioFile(induzaagPath),
    ]);

    // Long 2-part drop (hardcore-power Drop 1: ~38.4–74.9s, 2nd half at ~57.7s):
    // Full-drop edit should span the buildup, Part 1, AND Part 2 (>30s), with FX & cuts continuing into Part 2!
    const hcDrop1 = hardcore.drops.find((d) => (d.kind ?? "drop") === "drop")!;
    const hcSingle = buildSingleTakeEditRecipe({
      clipId: "hc-1",
      clipDurationSec: hardcore.durationSec,
      detectedOffsetSec: 0,
      trackAnalysis: hardcore,
      preset: "hard",
      audioHeadroomDb: -1.5,
    });
    const hcDur = hcSingle.masterEndSec - hcSingle.masterStartSec;
    expect(hcDur).toBeGreaterThanOrEqual(32);
    expect(hcDur).toBeLessThanOrEqual(42);
    expect(hcSingle.masterEndSec).toBeGreaterThanOrEqual(hcDrop1.endSec - 1.5);
    // FX must stay active well into Part 2 (> 28s relative time)
    expect(hcSingle.fxEvents.some((e) => e.timeSec >= 28)).toBe(true);

    // Multi-take cuts must also continue through Part 2 (> 20 segments on a 38s drop)
    const hcMulti = buildMultiTakeEditRecipe({
      takes: [
        { clipId: "a1", durationSec: hardcore.durationSec, detectedOffsetSec: 0 },
        { clipId: "a2", durationSec: hardcore.durationSec, detectedOffsetSec: 0 },
      ],
      trackAnalysis: hardcore,
      preset: "punchy",
      audioHeadroomDb: -1.5,
    });
    expect(hcMulti.segments.length).toBeGreaterThanOrEqual(20);

    // Shorter drop (induzaag Drop 1: ~36.0–53.8s): stays tight (~19–22s) ending cleanly at Drop 1's finish
    const inDrop1 = induzaag.drops.find((d) => (d.kind ?? "drop") === "drop")!;
    const inSingle = buildSingleTakeEditRecipe({
      clipId: "in-1",
      clipDurationSec: induzaag.durationSec,
      detectedOffsetSec: 0,
      trackAnalysis: induzaag,
      preset: "punchy",
      audioHeadroomDb: -1.5,
    });
    const inDur = inSingle.masterEndSec - inSingle.masterStartSec;
    expect(inDur).toBeGreaterThanOrEqual(18);
    expect(inDur).toBeLessThanOrEqual(24);
    expect(inSingle.masterEndSec).toBeLessThanOrEqual(inDrop1.endSec + 1.0);
  }, 20_000);
});
