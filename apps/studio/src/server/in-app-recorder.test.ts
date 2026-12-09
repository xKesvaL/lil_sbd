// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { artistCatalogItems, artistProfiles, socialPosts, socialRawClips, user } from "@lilsbd/db/schema";
import { probeMediaFile } from "./audio-analysis.server";
import { enqueueJob, processNextJob } from "./jobs.server";
import { runMediaLifecycleCleanup } from "./media-cleanup.server";
import {
  buildStorageKey,
  deleteMediaObject,
  ensureLocalMediaFile,
  getScratchDir,
  putMediaObject,
  resolveLocalMediaPath,
} from "./media-storage.server";
import { planContentPackWindows } from "./video-editor.server";

function runFfmpegTestHelper(args: string[]): Promise<void> {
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

describe("In-App Camera Recorder — Clock-Locked Pre-Synced Video-Only Pipeline", () => {
  it(
    "renders a video-only (silent) pre-synced clip straight through render_video without acoustic sync and preserves exact window",
    async () => {
      const trackPath = resolve(process.cwd(), "..", "web", "public", "songs", "induzaag.mp3");
      if (!existsSync(trackPath)) return;

      await ensureSchemaInitialized();

      const testUserId = `u-rec-${Date.now()}`;
      const testTrackId = `trk-rec-${Date.now()}`;
      const testPostId = `post-rec-${Date.now()}`;
      const testClipId = `raw-rec-${Date.now()}`;

      const tmpVideoPath = join(getScratchDir(), `in-app-silent-${Date.now()}.mp4`);
      let uploadedKey = "";
      let renderedStorageKey = "";

      try {
        // Generate a 5-second video-only MP4 (no audio stream, mimicking in-app audio:false capture)
        await runFfmpegTestHelper([
          "-y",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc=duration=5:size=180x320:rate=24",
          "-an",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          tmpVideoPath,
        ]);

        const videoBytes = readFileSync(tmpVideoPath);
        uploadedKey = buildStorageKey("raw", "in-app-take1.mp4");
        await putMediaObject(uploadedKey, new Uint8Array(videoBytes));

        const exactOffsetSec = 38.25;
        const analysis = {
          version: 2,
          durationSec: 150,
          sampleRate: 11025,
          bpm: 200,
          beatConfidence: 0.95,
          firstBeatSec: 0,
          beatsSec: [38.4, 38.7, 39.0, 39.3, 39.6, 39.9, 40.2, 40.5, 40.8, 41.1, 41.4, 41.7, 42.0],
          barsSec: [38.4, 39.6, 40.8, 42.0],
          drops: [
            {
              id: "drop-1",
              kind: "drop" as const,
              label: "1st Drop",
              startSec: 38,
              endSec: 58,
              dropImpactSec: 41.5,
              peakEnergy: 1,
            },
          ],
          energyEnvelope: [0.3, 0.5, 0.9, 1.0],
          envelopeStepSec: 1,
          analyzedAt: new Date().toISOString(),
        };

        await db.insert(user).values({
          id: testUserId,
          name: "LIL SBD Recorder Test",
          email: `${testUserId}@example.com`,
        });

        await db.insert(artistCatalogItems).values({
          id: testTrackId,
          userId: testUserId,
          type: "track",
          slug: "induzaag",
          title: "INDUZAAG",
          releaseDate: new Date(),
          audioPreviewUrl: "/songs/induzaag.mp3",
          masterAudioPath: trackPath,
          audioAnalysis: analysis,
          bpm: Math.round(analysis.bpm),
        });

        await db.insert(socialPosts).values({
          id: testPostId,
          userId: testUserId,
          catalogItemId: testTrackId,
          title: "INDUZAAG — In-App Take",
          status: "editing",
          reviewStatus: "processing",
          editMode: "single_take",
          platforms: ["youtube_shorts"],
          pillar: "drop_showcase",
          onScreenHookEn: "",
          onScreenHookFr: "",
          captionEn: "Test",
          captionFr: "Test",
          ctaEn: "",
          ctaFr: "",
          hashtags: ["#uptempohardcore"],
          shotList: [],
        });

        // Pre-populate clock-locked offset & syncConfidence=1 (as sent by InAppCameraStudio)
        await db.insert(socialRawClips).values({
          id: testClipId,
          userId: testUserId,
          postId: testPostId,
          storageKey: uploadedKey,
          fileName: "in-app-take1.mp4",
          sizeBytes: videoBytes.byteLength,
          durationSec: 5,
          width: 180,
          height: 320,
          fps: 24,
          detectedOffsetSec: exactOffsetSec,
          syncConfidence: 1,
          orderIndex: 0,
        });

        await enqueueJob({
          userId: testUserId,
          postId: testPostId,
          catalogItemId: testTrackId,
          jobType: "render_video",
          stageLabel: "Queued clock-synced in-app render",
          payload: {
            postId: testPostId,
            preset: "punchy",
            skipAiDirector: true,
            overrideMasterStartSec: exactOffsetSec,
            overrideDurationSec: 4.5,
            renderWidth: 180,
            renderHeight: 320,
            renderFps: 24,
          },
        });

        const processed = await processNextJob();
        expect(processed?.status).toBe("succeeded");

        const [updatedClip] = await db
          .select()
          .from(socialRawClips)
          .where(eq(socialRawClips.id, testClipId));
        // Must preserve exact clock-locked offset (no acoustic fallback overwriting it)
        expect(updatedClip?.detectedOffsetSec).toBe(exactOffsetSec);
        expect(updatedClip?.syncConfidence).toBe(1);

        const [updatedPost] = await db
          .select()
          .from(socialPosts)
          .where(eq(socialPosts.id, testPostId));
        expect(updatedPost?.reviewStatus).toBe("needs_review");
        expect(updatedPost?.videoUrl).toBeTruthy();
        expect(updatedPost?.editRecipe?.masterStartSec).toBeCloseTo(exactOffsetSec, 2);

        if (updatedPost?.videoUrl?.startsWith("/api/socials/media/")) {
          renderedStorageKey = updatedPost.videoUrl.replace("/api/socials/media/", "");
          const local = await ensureLocalMediaFile(renderedStorageKey);
          const probe = await probeMediaFile(local.localPath);
          expect(probe.hasVideo).toBe(true);
          expect(probe.hasAudio).toBe(true); // Clean master audio swapped onto silent camera capture!
          expect(probe.durationSec).toBeGreaterThanOrEqual(4.0);
          if (local.isTemporary && existsSync(local.localPath)) {
            unlinkSync(local.localPath);
          }
        }
      } finally {
        if (existsSync(tmpVideoPath)) unlinkSync(tmpVideoPath);
        if (uploadedKey) await deleteMediaObject(uploadedKey).catch(() => {});
        if (renderedStorageKey) await deleteMediaObject(renderedStorageKey).catch(() => {});
        await db.delete(user).where(eq(user.id, testUserId)).catch(() => {});
      }
    },
    30_000,
  );

  it("plans ~6 distinct rotated multi-angle Content Pack windows across a 3-minute 2-drop uptempo track (and works for 1 full-song clip too)", () => {
    const analysis = {
      version: 2,
      durationSec: 180,
      sampleRate: 11025,
      bpm: 200,
      beatConfidence: 0.96,
      firstBeatSec: 0,
      beatsSec: [],
      barsSec: [],
      drops: [
        {
          id: "d1",
          kind: "drop" as const,
          label: "1st Drop",
          startSec: 36,
          endSec: 72,
          dropImpactSec: 40,
          peakEnergy: 1.0,
        },
        {
          id: "h1",
          kind: "highlight" as const,
          label: "Kick Switch",
          startSec: 52,
          endSec: 60,
          dropImpactSec: 54,
          peakEnergy: 0.92,
        },
        {
          id: "d2",
          kind: "drop" as const,
          label: "2nd Drop",
          startSec: 116,
          endSec: 156,
          dropImpactSec: 120,
          peakEnergy: 0.98,
        },
      ],
      energyEnvelope: [],
      envelopeStepSec: 1,
      analyzedAt: new Date().toISOString(),
    };

    // 5 full-song angles -> Auto mode should plan ~6 distinct windows (3 per drop!) with rotated camera orders
    const multiAuto = planContentPackWindows({
      takes: Array.from({ length: 5 }, () => ({ detectedOffsetSec: 0, durationSec: 178 })),
      trackAnalysis: analysis,
      requestedCount: "auto",
    });

    expect(multiAuto.length).toBe(6);
    // Distinct start timestamps
    const uniqueStarts = new Set(multiAuto.map((w) => w.masterStartSec));
    expect(uniqueStarts.size).toBe(6);
    // Rotated starting camera angles across the 5 takes
    expect(multiAuto[0]?.preferredTakeOrder[0]).toBe(0);
    expect(multiAuto[1]?.preferredTakeOrder[0]).toBe(1);
    expect(multiAuto[2]?.preferredTakeOrder[0]).toBe(2);
    expect(multiAuto[3]?.preferredTakeOrder[0]).toBe(3);
    expect(multiAuto[4]?.preferredTakeOrder[0]).toBe(4);
    expect(multiAuto[5]?.preferredTakeOrder[0]).toBe(0);

    // Works for a single full-song clip with explicit override count (4 videos)
    const singleFour = planContentPackWindows({
      takes: [{ detectedOffsetSec: 0, durationSec: 178 }],
      trackAnalysis: analysis,
      requestedCount: 4,
    });
    expect(singleFour.length).toBe(4);
    expect(singleFour.every((w) => w.preferredTakeOrder.length === 1)).toBe(true);
  });

  it("reference-counts shared Content Pack raw files during media cleanup so sibling scheduled posts stay intact", async () => {
    await ensureSchemaInitialized();

    const testUserId = `u-pack-clean-${Date.now()}`;
    const postOldId = `post-old-${Date.now()}`;
    const postQueuedId = `post-queued-${Date.now()}`;
    const sharedKey = buildStorageKey("raw", "shared-pack-take.mp4");

    try {
      await putMediaObject(sharedKey, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
      const localPath = resolveLocalMediaPath(sharedKey);
      expect(existsSync(localPath)).toBe(true);

      await db.insert(user).values({
        id: testUserId,
        name: "Cleanup RefCount Test",
        email: `${testUserId}@example.com`,
      });
      await db.insert(artistProfiles).values({
        id: `prof-${testUserId}`,
        userId: testUserId,
        rawRetentionDays: 7,
        renderedRetentionDays: 90,
      });

      const oldPostedAt = new Date(Date.now() - 14 * 86_400_000);
      await db.insert(socialPosts).values([
        {
          id: postOldId,
          userId: testUserId,
          title: "Pack Video 1 (Published 14d ago)",
          status: "posted",
          reviewStatus: "published",
          postedAt: oldPostedAt,
          platforms: ["youtube_shorts"],
          pillar: "drop_showcase",
          onScreenHookEn: "",
          onScreenHookFr: "",
          captionEn: "",
          captionFr: "",
          ctaEn: "",
          ctaFr: "",
          hashtags: [],
          shotList: [],
        },
        {
          id: postQueuedId,
          userId: testUserId,
          title: "Pack Video 2 (Still Scheduled)",
          status: "ready",
          reviewStatus: "approved",
          scheduledFor: new Date(Date.now() + 7 * 86_400_000),
          platforms: ["youtube_shorts"],
          pillar: "drop_showcase",
          onScreenHookEn: "",
          onScreenHookFr: "",
          captionEn: "",
          captionFr: "",
          ctaEn: "",
          ctaFr: "",
          hashtags: [],
          shotList: [],
        },
      ]);

      await db.insert(socialRawClips).values([
        {
          id: `rc-1-${Date.now()}`,
          userId: testUserId,
          postId: postOldId,
          storageKey: sharedKey,
          fileName: "shared-pack-take.mp4",
          sizeBytes: 8,
          orderIndex: 0,
        },
        {
          id: `rc-2-${Date.now()}`,
          userId: testUserId,
          postId: postQueuedId,
          storageKey: sharedKey,
          fileName: "shared-pack-take.mp4",
          sizeBytes: 8,
          orderIndex: 0,
        },
      ]);

      // Cleanup pass 1: postOld is past 7d retention, but postQueued STILL references sharedKey!
      await runMediaLifecycleCleanup({ userId: testUserId });
      expect(existsSync(localPath)).toBe(true);

      // Once postQueued is also published & past retention, cleanup removes the shared file cleanly
      await db
        .update(socialPosts)
        .set({ status: "posted", reviewStatus: "published", postedAt: oldPostedAt })
        .where(eq(socialPosts.id, postQueuedId));

      await runMediaLifecycleCleanup({ userId: testUserId });
      expect(existsSync(localPath)).toBe(false);
    } finally {
      await deleteMediaObject(sharedKey).catch(() => {});
      await db.delete(user).where(eq(user.id, testUserId)).catch(() => {});
    }
  });
});
