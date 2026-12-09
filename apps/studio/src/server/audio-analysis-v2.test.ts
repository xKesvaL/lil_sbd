import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import type { TrackAudioAnalysis } from "@lilsbd/db/schema";
import { analyzeAudioFile, analyzePcmSamples } from "./audio-analysis.server";
import {
  buildMultiTakeEditRecipe,
  buildSingleTakeEditRecipe,
  planContentPackWindows,
} from "./video-editor.server";

const songPath = (name: string) => resolve(process.cwd(), "..", "web", "public", "songs", name);

describe("Audio Brain v3 — LUFS Drop vs. Pre-drop/Verse Separation, High-Precision BPM & Auto-Edit Safety", () => {
  it("detects exact BPM without 200 BPM bias on real Lil SBD catalog tracks", async () => {
    const kinoPath = songPath("kino.mp3");
    const damnedPath = songPath("we-are-damned.mp3");
    const hardcorePath = songPath("hardcore-power.mp3");
    if (!existsSync(kinoPath) || !existsSync(damnedPath) || !existsSync(hardcorePath)) {
      return;
    }

    const [kino, damned, hardcore] = await Promise.all([
      analyzeAudioFile(kinoPath),
      analyzeAudioFile(damnedPath),
      analyzeAudioFile(hardcorePath),
    ]);

    expect(kino.version).toBe(3);
    expect(kino.bpm).toBe(175);
    expect(kino.drops.length).toBeGreaterThan(4);
    expect(kino.drops.some((d) => d.kind === "highlight")).toBe(true);

    expect(damned.bpm).toBe(220);
    expect(damned.drops.filter((d) => (d.kind ?? "drop") === "drop").length).toBeGreaterThanOrEqual(
      3,
    );
    expect((damned.preDrops ?? []).length).toBeGreaterThanOrEqual(2);

    expect(hardcore.bpm).toBe(200);
    const hardcoreDrops = hardcore.drops.filter((d) => (d.kind ?? "drop") === "drop");
    expect(hardcoreDrops.length).toBe(2);
    expect(hardcoreDrops[0]!.dropImpactSec).toBeGreaterThan(34);
    expect((hardcore.preDrops ?? []).length).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it("separates gabber-kick verses/pre-drops from real drops (including continuous transitions) on real catalog tracks", async () => {
    const pokerPath = songPath("poker-face.mp3");
    const induzaagPath = songPath("induzaag.mp3");
    const bouncyPath = songPath("fuck-bouncy.mp3");
    if (!existsSync(pokerPath) || !existsSync(induzaagPath) || !existsSync(bouncyPath)) {
      return;
    }

    const [poker, induzaag, bouncy] = await Promise.all([
      analyzeAudioFile(pokerPath),
      analyzeAudioFile(induzaagPath),
      analyzeAudioFile(bouncyPath),
    ]);

    // poker-face: gabber verses at ~12s & ~71s go to preDrops; real drops at ~30s, ~84s, ~108s
    const pokerDrops = poker.drops.filter((d) => (d.kind ?? "drop") === "drop");
    const pokerPre = poker.preDrops ?? [];
    expect(poker.bpm).toBe(160);
    expect(pokerDrops.length).toBe(3);
    expect(pokerDrops[0]!.dropImpactSec).toBeGreaterThanOrEqual(27);
    expect(pokerPre.some((p) => p.dropImpactSec >= 8 && p.dropImpactSec <= 18)).toBe(true);
    expect(pokerPre.some((p) => p.dropImpactSec >= 65 && p.dropImpactSec <= 76)).toBe(true);

    // induzaag: intro (~6s) and mid pre-drop (~78s) go to preDrops; real drops stay in drops
    const induDrops = induzaag.drops.filter((d) => (d.kind ?? "drop") === "drop");
    const induPre = induzaag.preDrops ?? [];
    expect(induDrops.length).toBe(3);
    expect(induDrops[0]!.dropImpactSec).toBeGreaterThanOrEqual(33);
    expect(induPre.some((p) => p.dropImpactSec < 12)).toBe(true);
    expect(induPre.some((p) => p.dropImpactSec >= 74 && p.dropImpactSec <= 84)).toBe(true);

    // fuck-bouncy: continuous verse -> drop transitions split cleanly onto real drop hits
    const bouncyDrops = bouncy.drops.filter((d) => (d.kind ?? "drop") === "drop");
    const bouncyPre = bouncy.preDrops ?? [];
    expect(bouncyDrops.length).toBe(2);
    expect(bouncyDrops[0]!.dropImpactSec).toBeGreaterThanOrEqual(27);
    expect(bouncyDrops[1]!.dropImpactSec).toBeGreaterThanOrEqual(82);
    expect(bouncyPre.length).toBe(2);

    // No highlight marker should sit isolated inside a pre-drop (outside real drop lead-in)
    for (const analysis of [poker, induzaag, bouncy]) {
      const structuralDrops = analysis.drops.filter((d) => (d.kind ?? "drop") === "drop");
      const highlights = analysis.drops.filter((d) => (d.kind ?? "drop") !== "drop");
      for (const hl of highlights) {
        const tiedToDrop = structuralDrops.some(
          (d) =>
            (hl.dropImpactSec >= d.dropImpactSec - 0.5 && hl.dropImpactSec <= d.endSec + 0.5) ||
            (d.dropImpactSec >= hl.dropImpactSec - 0.5 && d.dropImpactSec <= hl.dropImpactSec + 4.0),
        );
        expect(tiedToDrop).toBe(true);
      }
    }
  }, 30_000);

  it("demotes a 0 dBFS mono gabber-kick verse into preDrops while keeping the high-LUFS stereo zaag drop", () => {
    const sampleRate = 22050;
    const durationSec = 42;
    const len = sampleRate * durationSec;
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    const mono = new Float32Array(len);
    const beatPeriod = 60 / 200; // 200 BPM

    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const phase = (t % beatPeriod) / beatPeriod;
      if (t >= 4 && t < 16) {
        // Real-world gabber-kick verse: brickwalled 909 sub/punch kick hitting ~0 dBFS peak & high RMS (~0.85),
        // mostly <350Hz and mono — the exact case raw RMS falsely flags as a full Drop!
        const kick = Math.tanh(
          3.4 *
            Math.exp(-phase * 0.9) *
            Math.sin(2 * Math.PI * (65 + 110 * Math.exp(-phase * 18)) * t),
        );
        const s = Math.max(-0.98, Math.min(0.98, kick * 0.94));
        left[i] = s;
        right[i] = s;
      } else if (t >= 20 && t < 38) {
        // Real zaag drop: high K-weighted LUFS, rich >2kHz distortion harmonics, wide stereo
        const base = Math.tanh(
          4.0 * Math.sin(2 * Math.PI * (60 + 80 * Math.exp(-phase * 14)) * t) +
            1.6 * Math.sin(2 * Math.PI * 2400 * t) +
            1.1 * Math.sin(2 * Math.PI * 4200 * t),
        );
        const wideL = 0.3 * Math.sin(2 * Math.PI * 2900 * t + 0.4);
        const wideR = -0.3 * Math.sin(2 * Math.PI * 2900 * t + 1.9);
        left[i] = Math.max(-0.98, Math.min(0.98, base * 0.85 + wideL));
        right[i] = Math.max(-0.98, Math.min(0.98, base * 0.85 + wideR));
      } else {
        // Quiet breakdown / buildup pad (~0.18 RMS)
        const pad = 0.18 * Math.sin(2 * Math.PI * 220 * t);
        left[i] = pad;
        right[i] = pad;
      }
      mono[i] = 0.5 * (left[i]! + right[i]!);
    }

    const res = analyzePcmSamples(mono, {
      sampleRate,
      leftSamples: left,
      rightSamples: right,
    });

    const drops = res.drops.filter((d) => (d.kind ?? "drop") === "drop");
    const preDrops = res.preDrops ?? [];
    expect(res.version).toBe(3);
    expect(drops.length).toBe(1);
    expect(drops[0]!.dropImpactSec).toBeGreaterThanOrEqual(18.5);
    expect(drops[0]!.dropImpactSec).toBeLessThanOrEqual(21.5);
    expect(preDrops.length).toBe(1);
    expect(preDrops[0]!.dropImpactSec).toBeGreaterThanOrEqual(3);
    expect(preDrops[0]!.dropImpactSec).toBeLessThanOrEqual(6);
  });

  it("never pads Content Pack auto-edit windows into verses/pre-drops when only 1 drop is covered", () => {
    const analysis: TrackAudioAnalysis = {
      version: 3,
      durationSec: 120,
      sampleRate: 22050,
      bpm: 200,
      beatConfidence: 0.96,
      firstBeatSec: 0,
      beatsSec: [],
      barsSec: [],
      drops: [
        {
          id: "drop-1",
          kind: "drop",
          label: "Drop 1",
          startSec: 46,
          endSec: 60,
          dropImpactSec: 50,
          peakEnergy: 1,
          lufs: -1.0,
          bpm: 200,
        },
      ],
      preDrops: [
        {
          id: "predrop-1",
          kind: "pre_drop",
          label: "Pre-drop 1",
          startSec: 12,
          endSec: 36,
          dropImpactSec: 12,
          peakEnergy: 0.88,
          lufs: -3.6,
          bpm: 200,
        },
      ],
      energyEnvelope: Array(120).fill(0.5),
      envelopeStepSec: 1,
      analyzedAt: new Date().toISOString(),
    };

    // Full-song recording covering the verse (12-36s) AND the 1 real drop (50-60s)
    const windows = planContentPackWindows({
      takes: [{ detectedOffsetSec: 0, durationSec: 90 }],
      trackAnalysis: analysis,
      requestedCount: 6,
    });

    // Must ONLY target windows around the real Drop (~46-60s), never spill into the 12-36s verse!
    expect(windows.length).toBeGreaterThanOrEqual(1);
    expect(windows.length).toBeLessThanOrEqual(3);
    expect(windows.every((w) => w.masterStartSec >= 44)).toBe(true);

    // If a take literally spans ONLY the verse (0-35s, zero drops), fall back to 1 peak window
    const verseOnlyTake = planContentPackWindows({
      takes: [{ detectedOffsetSec: 0, durationSec: 35 }],
      trackAnalysis: analysis,
      requestedCount: "auto",
    });
    expect(verseOnlyTake.length).toBe(1);
  });

  it("detects multi-BPM non-multiple tempo switches natively on CAFFEINE (140 -> 220 -> 260 BPM)", async () => {
    const caffeinePath = songPath("caffeine.mp3");
    if (!existsSync(caffeinePath)) return;

    const res = await analyzeAudioFile(caffeinePath);
    expect(res.bpmRange).toEqual([140, 260]);
    const sectionBpms = new Set(res.drops.map((d) => d.bpm));
    expect(sectionBpms.has(140)).toBe(true);
    expect(sectionBpms.has(220)).toBe(true);
    expect(sectionBpms.has(260)).toBe(true);
  }, 20_000);

  it("respects lockedBpm override when user locks BPM manually", async () => {
    const kinoPath = songPath("kino.mp3");
    if (!existsSync(kinoPath)) return;

    const locked = await analyzeAudioFile(kinoPath, 175, { lockedBpm: 180 });
    expect(locked.bpm).toBe(180);
    expect(locked.bpmLocked).toBe(true);
    expect(locked.bpmRange).toBeUndefined();
  }, 15_000);

  it("triggers dedicated FX and forces hard angle cuts on Drops and Highlights", () => {
    const analysis: TrackAudioAnalysis = {
      version: 2,
      durationSec: 60,
      sampleRate: 11025,
      bpm: 200,
      beatConfidence: 0.95,
      firstBeatSec: 0,
      beatsSec: Array.from({ length: 200 }, (_, i) => Number((i * 0.3).toFixed(3))),
      barsSec: Array.from({ length: 50 }, (_, i) => Number((i * 1.2).toFixed(3))),
      drops: [
        {
          id: "d1",
          kind: "drop",
          label: "Drop 1",
          startSec: 10,
          endSec: 32,
          dropImpactSec: 14,
          peakEnergy: 0.98,
          bpm: 200,
        },
        {
          id: "hl1",
          kind: "highlight",
          label: "Highlight",
          startSec: 20,
          endSec: 32,
          dropImpactSec: 22.4,
          peakEnergy: 0.94,
          bpm: 200,
        },
      ],
      energyEnvelope: Array(80).fill(0.8),
      envelopeStepSec: 0.75,
      analyzedAt: new Date().toISOString(),
    };

    const single = buildSingleTakeEditRecipe({
      clipId: "clip-1",
      clipDurationSec: 25,
      detectedOffsetSec: 8,
      trackAnalysis: analysis,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: 10,
      overrideDurationSec: 18,
    });

    // Drop at rel 4.0s gets full flash (1.0), Highlight at rel 12.4s gets crisp flash (0.78)
    const flashes = single.fxEvents.filter((e) => e.type === "drop_flash");
    expect(flashes.some((f) => Math.abs(f.timeSec - 4.0) < 0.05 && f.intensity === 1.0)).toBe(true);
    expect(flashes.some((f) => Math.abs(f.timeSec - 12.4) < 0.05 && f.intensity < 1.0)).toBe(true);

    const multi = buildMultiTakeEditRecipe({
      takes: [
        { clipId: "take-a", durationSec: 25, detectedOffsetSec: 8, syncConfidence: 0.9 },
        { clipId: "take-b", durationSec: 25, detectedOffsetSec: 8, syncConfidence: 0.9 },
      ],
      trackAnalysis: analysis,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: 10,
      overrideDurationSec: 18,
    });

    // Hard angle cuts must align directly onto both Drop (14s) and Highlight (22.4s)
    expect(multi.segments.some((s) => Math.abs(s.masterStartSec - 14.0) < 0.05)).toBe(true);
    expect(multi.segments.some((s) => Math.abs(s.masterStartSec - 22.4) < 0.05)).toBe(true);
  });
});
