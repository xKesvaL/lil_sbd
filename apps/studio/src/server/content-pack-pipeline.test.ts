// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { auth } from "@lilsbd/auth";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  socialPosts,
  socialRawClips,
  type TrackAudioAnalysis,
  user,
} from "@lilsbd/db/schema";
import { decodeAudioToMonoPcm, probeMediaFile } from "./audio-analysis.server";
import { syncClipPcmToMasterPcm } from "./audio-sync.server";
import { processNextJob } from "./jobs.server";
import {
  buildStorageKey,
  deleteMediaObject,
  ensureLocalMediaFile,
  getScratchDir,
  putMediaObject,
} from "./media-storage.server";
import { createContentPackInputSchema } from "./socials.schemas";
import {
  buildMultiTakeEditRecipe,
  buildSingleTakeEditRecipe,
  planContentPackWindows,
} from "./video-editor.server";

vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => new Headers(),
  setResponseHeader: () => {},
}));

import { createContentPackImpl } from "./socials.server";

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    proc.on("error", rejectPromise);
    proc.on("close", (code) => {
      if (code !== 0) rejectPromise(new Error(`ffmpeg failed (${code}): ${stderr.slice(-400)}`));
      else resolvePromise();
    });
  });
}

function makeMockTrackAnalysis(): TrackAudioAnalysis {
  return {
    version: 3,
    durationSec: 120,
    sampleRate: 11025,
    bpm: 200,
    beatConfidence: 0.95,
    firstBeatSec: 0,
    beatsSec: Array.from({ length: 160 }, (_, i) => Number((i * 0.3).toFixed(3))),
    barsSec: Array.from({ length: 40 }, (_, i) => Number((i * 1.2).toFixed(3))),
    drops: [
      {
        id: "drop-1",
        kind: "drop",
        label: "1st Drop",
        startSec: 2,
        endSec: 22,
        dropImpactSec: 4.8,
        peakEnergy: 1.0,
      },
      {
        id: "drop-2",
        kind: "drop",
        label: "2nd Drop",
        startSec: 48,
        endSec: 70,
        dropImpactSec: 52.0,
        peakEnergy: 0.96,
      },
    ],
    energyEnvelope: Array.from({ length: 120 }, (_, i) =>
      i >= 4 && i <= 22 ? 0.95 : i >= 50 && i <= 70 ? 0.92 : 0.35,
    ),
    envelopeStepSec: 1,
    analyzedAt: new Date().toISOString(),
  };
}

describe("Content Pack Pipeline — Negative Pre-Roll Offsets & Multi-Video Integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recovers accurate negative offsetSec when clip starts recording before master t=0", async () => {
    const trackPath = resolve(process.cwd(), "..", "web", "public", "songs", "induzaag.mp3");
    if (!existsSync(trackPath)) return;

    const sampleRate = 8000;
    const masterPcm = await decodeAudioToMonoPcm(trackPath, sampleRate);

    // Simulate artist hitting Record 2.4s before pressing Play on the track (pre-roll room noise + track 0:00..0:12)
    const preRollSec = 2.4;
    const trackSliceSec = 12.0;
    const preRollSamples = Math.round(preRollSec * sampleRate);
    const trackSliceSamples = Math.round(trackSliceSec * sampleRate);
    const clipPcm = new Float32Array(preRollSamples + trackSliceSamples);

    for (let i = 0; i < preRollSamples; i++) {
      // Quiet room floor noise during pre-roll
      clipPcm[i] = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.004;
    }
    for (let i = 0; i < trackSliceSamples; i++) {
      clipPcm[preRollSamples + i] = (masterPcm[i] ?? 0) * 0.55;
    }

    const sync = syncClipPcmToMasterPcm(masterPcm, clipPcm, { sampleRate });
    expect(sync.method).toBe("acoustic_xcorr");
    expect(sync.confidence).toBeGreaterThanOrEqual(0.4);
    expect(sync.offsetSec).toBeLessThan(0);
    expect(Math.abs(sync.offsetSec - -preRollSec)).toBeLessThanOrEqual(0.15);
  });

  it("plans single-take, multi-take, and content-pack recipes cleanly with negative offsets and trims pre-roll accurately", () => {
    const analysis = makeMockTrackAnalysis();
    const negOffset = -2.5;
    const clipDur = 30;

    // 1. Single-take recipe trims pre-roll via sourceStartSec = masterStartSec - detectedOffsetSec
    const single = buildSingleTakeEditRecipe({
      clipId: "clip-neg",
      clipDurationSec: clipDur,
      detectedOffsetSec: negOffset,
      trackAnalysis: analysis,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: 1.0,
      overrideDurationSec: 12,
    });
    expect(single.masterStartSec).toBeGreaterThanOrEqual(0);
    expect(single.segments[0]?.sourceStartSec).toBeCloseTo(1.0 - negOffset, 1);
    expect(single.segments[0]?.sourceEndSec).toBeLessThanOrEqual(clipDur);

    // 2. Content Pack planner with 3 takes where angle 3 has negative offset
    const packWindows = planContentPackWindows({
      takes: [
        { detectedOffsetSec: 0.5, durationSec: 26 },
        { detectedOffsetSec: 1.0, durationSec: 25 },
        { detectedOffsetSec: -2.5, durationSec: 30 },
      ],
      trackAnalysis: analysis,
      requestedCount: 2,
    });
    expect(packWindows.length).toBeGreaterThanOrEqual(1);
    for (const w of packWindows) {
      expect(w.masterStartSec).toBeGreaterThanOrEqual(0);
      expect(w.durationSec).toBeGreaterThanOrEqual(4);
    }

    // 3. Multi-take mashup recipe with angle 3 having negative offset
    const multi = buildMultiTakeEditRecipe({
      takes: [
        { clipId: "a1", durationSec: 26, detectedOffsetSec: 0.5, syncConfidence: 0.9 },
        { clipId: "a2", durationSec: 25, detectedOffsetSec: 1.0, syncConfidence: 0.9 },
        { clipId: "a3", durationSec: 30, detectedOffsetSec: -2.5, syncConfidence: 0.95 },
      ],
      trackAnalysis: analysis,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: 2.0,
      overrideDurationSec: 14,
    });
    expect(multi.mode).toBe("multi_take");
    expect(multi.masterStartSec).toBeGreaterThanOrEqual(0);
    const a3Segs = multi.segments.filter((s) => s.clipId === "a3");
    expect(a3Segs.length).toBeGreaterThan(0);
    for (const seg of a3Segs) {
      // Every angle-3 segment must map cleanly into [2.5, 30] (after the 2.5s pre-roll)
      expect(seg.sourceStartSec).toBeGreaterThanOrEqual(2.5);
      expect(seg.sourceEndSec).toBeLessThanOrEqual(30);
      expect(seg.sourceEndSec).toBeGreaterThan(seg.sourceStartSec);
    }
  });

  it(
    "validates through createContentPackInputSchema, creates pack posts via createContentPackImpl with negative rawClips[2].detectedOffsetSec, and renders via FFmpeg",
    async () => {
      const trackPath = resolve(process.cwd(), "..", "web", "public", "songs", "induzaag.mp3");
      if (!existsSync(trackPath)) return;

      await ensureSchemaInitialized();

      const testUserId = `u-pack-neg-${Date.now()}`;
      const trackId = `trk-pack-neg-${Date.now()}`;
      const testEmail = `${testUserId}@lilsbd.com`;

      await db.insert(user).values({
        id: testUserId,
        name: "LIL SBD Pack Test",
        email: testEmail,
        emailVerified: true,
      });

      const analysis = makeMockTrackAnalysis();
      await db.insert(artistCatalogItems).values({
        id: trackId,
        userId: testUserId,
        type: "track",
        slug: "induzaag",
        title: "INDUZAAG",
        releaseDate: new Date("2026-09-17"),
        audioPreviewUrl: "/songs/induzaag.mp3",
        masterAudioPath: trackPath,
        audioAnalysis: analysis,
        bpm: 200,
      });

      vi.spyOn(auth.api, "getSession").mockResolvedValue({
        user: {
          id: testUserId,
          name: "LIL SBD Pack Test",
          email: testEmail,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          image: null,
        },
        session: {
          id: `sess-${testUserId}`,
          userId: testUserId,
          token: "tok-test",
          expiresAt: new Date(Date.now() + 3600_000),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      } as never);

      // Synthesize 3 tiny raw clips (clip #3 has 2.0s pre-roll so detectedOffsetSec = -2.0)
      const scratchFiles: string[] = [];
      const uploadedKeys: string[] = [];
      const renderedKeysToClean: string[] = [];

      try {
        const clipSpecs = [
          { name: "angle-1.mp4", duration: 14, offset: 0.2, color: "0x2b1055" },
          { name: "angle-2.mp4", duration: 14, offset: 0.5, color: "0x4c1d95" },
          { name: "angle-3-preroll.mp4", duration: 16, offset: -2.0, color: "0x7c3aed" },
        ];

        const rawClipsInput = [];
        for (const spec of clipSpecs) {
          const tmpPath = join(getScratchDir(), `pack-${Date.now()}-${spec.name}`);
          scratchFiles.push(tmpPath);
          await runFfmpeg([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            `color=c=${spec.color}:s=180x320:r=24:d=${spec.duration}`,
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            tmpPath,
          ]);
          const key = buildStorageKey("raw", spec.name);
          const stored = await putMediaObject(key, tmpPath, "video/mp4");
          uploadedKeys.push(stored.key);
          rawClipsInput.push({
            storageKey: stored.key,
            fileName: spec.name,
            sizeBytes: stored.sizeBytes,
            durationSec: spec.duration,
            width: 180,
            height: 320,
            fps: 24,
            detectedOffsetSec: spec.offset,
            syncConfidence: 0.95,
          });
        }

        // 1. Must pass real production Zod validator!
        const validated = createContentPackInputSchema.parse({
          catalogItemId: trackId,
          rawClips: rawClipsInput,
          packCount: 2,
          preset: "punchy",
          platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
          fullAutopilot: false,
        });
        expect(validated.rawClips[2]?.detectedOffsetSec).toBe(-2.0);

        // 2. Create Content Pack in DB + enqueue render jobs
        const packRes = await createContentPackImpl(validated);
        expect(packRes.count).toBeGreaterThanOrEqual(1);
        expect(packRes.postIds.length).toBe(packRes.count);

        // Verify negative offset was persisted faithfully on clip #3
        const firstPostId = packRes.postIds[0]!;
        const savedClips = await db
          .select()
          .from(socialRawClips)
          .where(eq(socialRawClips.postId, firstPostId));
        expect(savedClips).toHaveLength(3);
        const angle3 = savedClips.find((c) => c.fileName === "angle-3-preroll.mp4");
        expect(angle3?.detectedOffsetSec).toBe(-2.0);

        // 3. Process the queued render_video job through FFmpeg and confirm valid output
        const finished = await processNextJob();
        expect(finished?.status).toBe("succeeded");

        const [renderedPost] = await db
          .select()
          .from(socialPosts)
          .where(eq(socialPosts.id, firstPostId))
          .limit(1);
        expect(renderedPost?.reviewStatus).toBe("needs_review");
        expect(renderedPost?.videoUrl).toContain("/api/socials/media/rendered/");
        expect(renderedPost?.editRecipe?.mode).toBe("multi_take");

        if (renderedPost?.videoUrl) renderedKeysToClean.push(renderedPost.videoUrl);
        if (renderedPost?.thumbnailUrl) renderedKeysToClean.push(renderedPost.thumbnailUrl);

        const localOut = await ensureLocalMediaFile(renderedPost!.videoUrl!);
        const probe = await probeMediaFile(localOut.localPath);
        expect(probe.hasVideo).toBe(true);
        expect(probe.hasAudio).toBe(true);
        expect(probe.durationSec).toBeGreaterThan(3.5);
      } finally {
        for (const f of scratchFiles) {
          if (existsSync(f)) unlinkSync(f);
        }
        for (const k of [...uploadedKeys, ...renderedKeysToClean]) {
          await deleteMediaObject(k).catch(() => {});
        }
      }
    },
    35_000,
  );
});
