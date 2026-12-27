// @vitest-environment node
import { describe, expect, it } from "vite-plus/test";
import { alignOnsetEnvelopes, syncClipPcmToMasterPcm } from "./audio-sync.server";
import {
  createAutoEditPostInputSchema,
  createContentPackInputSchema,
  MAX_SYNC_OFFSET_SEC,
  MIN_SYNC_OFFSET_SEC,
  previewSyncRawClipsInputSchema,
  rawClipInputSchema,
  rerenderPostInputSchema,
  setPostCoverFrameInputSchema,
  updateArtistProfileInputSchema,
  updateReviewPostInputSchema,
  updateTrackAudioMetadataInputSchema,
} from "./socials.schemas";

function buildClip(overrides: Record<string, unknown> = {}) {
  return {
    storageKey: "raw/clip-1.mp4",
    fileName: "clip-1.mp4",
    sizeBytes: 2_400_000,
    durationSec: 22.5,
    width: 1080,
    height: 1920,
    fps: 30,
    detectedOffsetSec: 14.2,
    syncConfidence: 0.92,
    ...overrides,
  };
}

describe("Studio Server-Function Zod Schema Contracts (socials.schemas.ts)", () => {
  it("accepts negative, zero, positive, null, and undefined detectedOffsetSec in createContentPackInputSchema (regression for rawClips[2].detectedOffsetSec < 0)", () => {
    const payload = {
      catalogItemId: "track-1",
      rawClips: [
        buildClip({ storageKey: "raw/a.mp4", fileName: "a.mp4", detectedOffsetSec: 38.4 }),
        buildClip({ storageKey: "raw/b.mp4", fileName: "b.mp4", detectedOffsetSec: 0 }),
        buildClip({ storageKey: "raw/c.mp4", fileName: "c.mp4", detectedOffsetSec: -2.45 }),
        buildClip({ storageKey: "raw/d.mp4", fileName: "d.mp4", detectedOffsetSec: null }),
        buildClip({ storageKey: "raw/e.mp4", fileName: "e.mp4", detectedOffsetSec: undefined }),
      ],
      packCount: "auto" as const,
      preset: "punchy" as const,
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"] as const,
      fullAutopilot: false,
    };

    const parsed = createContentPackInputSchema.parse(payload);
    expect(parsed.rawClips[2]?.detectedOffsetSec).toBe(-2.45);
    expect(parsed.rawClips[1]?.detectedOffsetSec).toBe(0);
    expect(parsed.rawClips[3]?.detectedOffsetSec).toBeNull();
    expect(parsed.rawClips[4]?.detectedOffsetSec).toBeUndefined();
  });

  it("rejects out-of-range, non-finite, and malformed clip payloads in createContentPackInputSchema", () => {
    // Non-finite values must fail
    expect(() =>
      rawClipInputSchema.parse(buildClip({ detectedOffsetSec: Number.NaN })),
    ).toThrow();
    expect(() =>
      rawClipInputSchema.parse(buildClip({ detectedOffsetSec: Number.POSITIVE_INFINITY })),
    ).toThrow();
    expect(() =>
      rawClipInputSchema.parse(buildClip({ detectedOffsetSec: MIN_SYNC_OFFSET_SEC - 1 })),
    ).toThrow();
    expect(() =>
      rawClipInputSchema.parse(buildClip({ detectedOffsetSec: MAX_SYNC_OFFSET_SEC + 1 })),
    ).toThrow();

    // Empty rawClips or > 6 rawClips must fail
    expect(() =>
      createContentPackInputSchema.parse({
        catalogItemId: "track-1",
        rawClips: [],
      }),
    ).toThrow();
    expect(() =>
      createContentPackInputSchema.parse({
        catalogItemId: "track-1",
        rawClips: Array.from({ length: 7 }, (_, i) =>
          buildClip({ storageKey: `raw/c-${i}.mp4`, fileName: `c-${i}.mp4` }),
        ),
      }),
    ).toThrow();

    // Invalid packCount must fail
    expect(() =>
      createContentPackInputSchema.parse({
        catalogItemId: "track-1",
        rawClips: [buildClip()],
        packCount: 1,
      }),
    ).toThrow();
    expect(() =>
      createContentPackInputSchema.parse({
        catalogItemId: "track-1",
        rawClips: [buildClip()],
        packCount: 9,
      }),
    ).toThrow();
  });

  it("allows negative offsets in createAutoEditPostInputSchema & rerenderPostInputSchema while enforcing overrideMasterStartSec >= 0", () => {
    const autoEdit = createAutoEditPostInputSchema.parse({
      catalogItemId: "track-1",
      rawClips: [
        buildClip({ storageKey: "raw/angle-1.mp4", detectedOffsetSec: -3.12 }),
        buildClip({ storageKey: "raw/angle-2.mp4", detectedOffsetSec: 0.4 }),
      ],
      overrideMasterStartSec: 0,
      overrideDurationSec: 16,
    });
    expect(autoEdit.rawClips?.[0]?.detectedOffsetSec).toBe(-3.12);

    // Master track start time cannot be negative
    expect(() =>
      createAutoEditPostInputSchema.parse({
        catalogItemId: "track-1",
        rawClips: [buildClip()],
        overrideMasterStartSec: -1,
      }),
    ).toThrow();

    // Re-render accepts negative overrideOffsetSec and negative per-angle overrideClipOffsets
    const rerender = rerenderPostInputSchema.parse({
      postId: "post-1",
      preset: "hard",
      colorGrade: "midnight_purple",
      overrideOffsetSec: -1.75,
      overrideClipOffsets: {
        "clip-a": -1.75,
        "clip-b": 0,
        "clip-c": 12.5,
      },
      overrideMasterStartSec: 4.5,
      overrideDurationSec: 18,
    });
    expect(rerender.overrideOffsetSec).toBe(-1.75);
    expect(rerender.overrideClipOffsets?.["clip-a"]).toBe(-1.75);

    // Master start on rerender still enforces >= 0
    expect(() =>
      rerenderPostInputSchema.parse({
        postId: "post-1",
        overrideMasterStartSec: -0.5,
      }),
    ).toThrow();
  });

  it("validates auxiliary media schemas (previewSyncRawClips, cover frame, track markers)", () => {
    expect(
      previewSyncRawClipsInputSchema.parse({
        catalogItemId: "track-1",
        clips: [{ storageKey: "raw/take-1.mp4", durationSec: 18.2 }],
      }).clips,
    ).toHaveLength(1);

    expect(() =>
      setPostCoverFrameInputSchema.parse({ postId: "post-1", offsetSec: -0.5 }),
    ).toThrow();
    expect(
      setPostCoverFrameInputSchema.parse({ postId: "post-1", offsetSec: 3.2 }).offsetSec,
    ).toBe(3.2);

    expect(
      updateTrackAudioMetadataInputSchema.parse({
        catalogItemId: "track-1",
        bpm: 200,
        addMarker: { kind: "drop", dropImpactSec: 42.5, label: "Drop 1" },
      }).bpm,
    ).toBe(200);

    const parsedProfile = updateArtistProfileInputSchema.parse({
      stageName: "LIL SBD",
      genre: "Uptempo Hardcore",
      tagline: "",
      primaryLanguage: "en",
      defaultBioLink: "https://lilsbd.com",
      weeklyPostTarget: 4,
      copyTemplates: {
        title: "{{artist}} - {{song}} ({{bpm}} BPM)",
        caption: "{{song}} out now — {{link}}",
        hashtags: "#{{genre_tag}} #{{artist_tag}}",
      },
    });
    expect(parsedProfile.copyTemplates?.title).toBe("{{artist}} - {{song}} ({{bpm}} BPM)");
  });

  it("Producer -> Validator contract: every alignOnsetEnvelopes / syncClipPcmToMasterPcm output (including negative pre-roll) passes pack & auto-edit schemas", () => {
    const frameRate = 50; // 20ms frames
    const masterLen = frameRate * 30; // 30s synthetic master envelope
    const masterOnset = new Float32Array(masterLen);
    const masterRms = new Float32Array(masterLen);

    // Deterministic non-periodic transient signature so FFT xcorr has a sharp unique peak
    let state = 1337;
    const rand = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0xffffffff;
    };
    for (let i = 0; i < masterLen; i++) {
      const hit = rand() > 0.86 ? 0.4 + rand() * 0.6 : rand() * 0.05;
      masterOnset[i] = hit;
      masterRms[i] = 0.2 + hit * 0.7;
    }

    // Scenario A: Positive offset (+8.0s into master)
    const posClipLen = frameRate * 10;
    const posClipOnset = masterOnset.slice(frameRate * 8, frameRate * 18);
    const posClipRms = masterRms.slice(frameRate * 8, frameRate * 18);
    const posSync = alignOnsetEnvelopes(masterOnset, posClipOnset, frameRate, masterRms, posClipRms);
    expect(Math.abs(posSync.offsetSec - 8.0)).toBeLessThan(0.1);

    // Scenario B: Zero offset (starts right at 0.0s)
    const zeroClipOnset = masterOnset.slice(0, posClipLen);
    const zeroClipRms = masterRms.slice(0, posClipLen);
    const zeroSync = alignOnsetEnvelopes(
      masterOnset,
      zeroClipOnset,
      frameRate,
      masterRms,
      zeroClipRms,
    );
    expect(Math.abs(zeroSync.offsetSec)).toBeLessThan(0.1);

    // Scenario C: Negative pre-roll offset (-2.5s before master starts!)
    const preRollFrames = Math.round(frameRate * 2.5);
    const overlapFrames = frameRate * 10;
    const negClipOnset = new Float32Array(preRollFrames + overlapFrames);
    const negClipRms = new Float32Array(preRollFrames + overlapFrames);
    for (let i = 0; i < overlapFrames; i++) {
      negClipOnset[preRollFrames + i] = masterOnset[i]!;
      negClipRms[preRollFrames + i] = masterRms[i]!;
    }
    const negSync = alignOnsetEnvelopes(masterOnset, negClipOnset, frameRate, masterRms, negClipRms);
    expect(negSync.offsetSec).toBeLessThan(-2.0);
    expect(Math.abs(negSync.offsetSec - -2.5)).toBeLessThan(0.15);

    // Scenario D: Silent clip fallback via syncClipPcmToMasterPcm
    const silentFallback = syncClipPcmToMasterPcm(new Float32Array(8000 * 10), new Float32Array(8000 * 6), {
      sampleRate: 8000,
    });

    const syncedClips = [posSync, zeroSync, negSync, silentFallback].map((s, idx) =>
      buildClip({
        storageKey: `raw/contract-${idx}.mp4`,
        fileName: `contract-${idx}.mp4`,
        detectedOffsetSec: s.offsetSec,
        syncConfidence: s.confidence,
      }),
    );

    // Every single producer output MUST pass both Content Pack and Auto-Edit validators
    const parsedPack = createContentPackInputSchema.parse({
      catalogItemId: "track-contract",
      rawClips: syncedClips,
      packCount: "auto",
      preset: "punchy",
      platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
    });
    expect(parsedPack.rawClips).toHaveLength(4);
    expect(parsedPack.rawClips[2]?.detectedOffsetSec).toBeLessThan(-2.0);

    const parsedAutoEdit = createAutoEditPostInputSchema.parse({
      catalogItemId: "track-contract",
      rawClips: syncedClips,
      preset: "punchy",
    });
    expect(parsedAutoEdit.rawClips).toHaveLength(4);
  });

  it("validates scheduledFor dates cleanly in updateReviewPostInputSchema", () => {
    expect(
      updateReviewPostInputSchema.parse({
        postId: "post-1",
        scheduledFor: "2027-02-15T18:00:00.000Z",
      }).scheduledFor,
    ).toBe("2027-02-15T18:00:00.000Z");

    expect(
      updateReviewPostInputSchema.parse({
        postId: "post-1",
        scheduledFor: null,
      }).scheduledFor,
    ).toBeNull();

    expect(() =>
      updateReviewPostInputSchema.parse({
        postId: "post-1",
        scheduledFor: "not-a-real-date",
      }),
    ).toThrow();
  });
});
