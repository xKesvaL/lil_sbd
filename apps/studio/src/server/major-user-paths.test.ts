// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { auth } from "@lilsbd/auth";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  backgroundJobs,
  socialBrollClips,
  socialPosts,
  socialRawClips,
  type TrackAudioAnalysis,
  user,
} from "@lilsbd/db/schema";
import { handleSocialMediaGet } from "#/routes/api/socials/media.$";
import { probeMediaFile } from "./audio-analysis.server";
import { processNextJob } from "./jobs.server";
import { listUserStoredMedia } from "./media-browser.server";
import {
  deleteMediaObject,
  ensureLocalMediaFile,
  getScratchDir,
  tryNormalizeStorageKey,
} from "./media-storage.server";
import {
  __resetCompletedNormalizationsForTest,
  type DirectUploadResult,
  ingestOneShotUpload,
  type RawUploadResult,
  type VaultUploadResult,
  waitForPendingNormalization,
} from "./media-upload.server";
import { signMediaUrl } from "./security.server";
import {
  approveReviewPostInputSchema,
  createAutoEditPostInputSchema,
  createAutopilotDraftInputSchema,
  createContentPackInputSchema,
  previewSyncRawClipsInputSchema,
  rerenderPostInputSchema,
} from "./socials.schemas";

vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: () => new Headers(),
  setResponseHeader: () => {},
}));

import {
  approveReviewPostImpl,
  createAutoEditPostImpl,
  createAutopilotDraftImpl,
  createContentPackImpl,
  previewSyncRawClipsImpl,
  rerenderPostImpl,
} from "./socials.server";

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

function makeTrackAnalysis(): TrackAudioAnalysis {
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
        endSec: 18,
        dropImpactSec: 4.5,
        peakEnergy: 1.0,
      },
      {
        id: "drop-2",
        kind: "drop",
        label: "2nd Drop",
        startSec: 36,
        endSec: 54,
        dropImpactSec: 39.6,
        peakEnergy: 0.98,
      },
    ],
    energyEnvelope: Array.from({ length: 120 }, (_, i) =>
      i >= 4 && i <= 18 ? 0.95 : i >= 38 && i <= 54 ? 0.96 : 0.35,
    ),
    envelopeStepSec: 1,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Generates a realistic 60fps vertical `.mov` clip (which exceeds `RAW_PROFILE.maxFps = 32`
 * and triggers `scheduleBackgroundNormalization`, mirroring real iPhone/Android footage!).
 */
async function synthesize60fpsPhoneClip(params: {
  outPath: string;
  trackPath: string;
  color: string;
  durationSec: number;
  trackStartSec: number;
  preRollSec?: number;
  fps?: number;
}): Promise<Uint8Array> {
  const fps = params.fps ?? 60;
  if (params.preRollSec && params.preRollSec > 0) {
    const delayMs = Math.round(params.preRollSec * 1000);
    const audioLen = Math.max(1, params.durationSec - params.preRollSec);
    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${params.color}:s=180x320:r=${fps}:d=${params.durationSec}`,
      "-ss",
      String(params.trackStartSec),
      "-t",
      String(audioLen),
      "-i",
      params.trackPath,
      "-filter_complex",
      `[1:a]adelay=${delayMs}|${delayMs},apad=whole_dur=${params.durationSec}[aout]`,
      "-map",
      "0:v:0",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-shortest",
      params.outPath,
    ]);
  } else {
    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${params.color}:s=180x320:r=${fps}:d=${params.durationSec}`,
      "-ss",
      String(params.trackStartSec),
      "-t",
      String(params.durationSec),
      "-i",
      params.trackPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-shortest",
      params.outPath,
    ]);
  }
  return new Uint8Array(readFileSync(params.outPath));
}

async function setupUserAndTrack(prefix: string, trackPath: string) {
  await ensureSchemaInitialized();
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const userId = `u-${prefix}-${stamp}`;
  const email = `${userId}@lilsbd.com`;
  const trackId = `trk-${prefix}-${stamp}`;

  await db.insert(user).values({
    id: userId,
    name: "LIL SBD E2E",
    email,
    emailVerified: true,
  });

  await db.insert(artistCatalogItems).values({
    id: trackId,
    userId,
    type: "track",
    slug: "induzaag",
    title: "INDUZAAG",
    releaseDate: new Date("2026-09-17"),
    audioPreviewUrl: "/songs/induzaag.mp3",
    masterAudioPath: trackPath,
    audioAnalysis: makeTrackAnalysis(),
    bpm: 200,
  });

  vi.spyOn(auth.api, "getSession").mockResolvedValue({
    user: {
      id: userId,
      name: "LIL SBD E2E",
      email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      image: null,
    },
    session: {
      id: `sess-${userId}`,
      userId,
      token: `tok-${userId}`,
      expiresAt: new Date(Date.now() + 3600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  } as never);

  return { userId, trackId };
}

async function drainAllQueuedJobs(maxJobs = 12) {
  const results = [];
  for (let i = 0; i < maxJobs; i++) {
    const job = await processNextJob();
    if (!job) break;
    results.push(job);
  }
  return results;
}

describe("Major User Action Paths — Real Uploads, Background Normalization, Renders & Storage Integrity", () => {
  const trackPath = resolve(process.cwd(), "..", "web", "media", "songs", "induzaag.mp3");
  const scratchToClean: string[] = [];
  const mediaKeysToClean: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (scratchToClean.length > 0) {
      const f = scratchToClean.pop()!;
      if (existsSync(f)) unlinkSync(f);
    }
    while (mediaKeysToClean.length > 0) {
      const k = mediaKeysToClean.pop()!;
      await deleteMediaObject(k).catch(() => {});
    }
  });

  it(
    "Path 1 (Prod Regression): 3-video Content Pack where Clips 1 & 2 finish background normalization BEFORE submit -> all renders succeed & Settings->Storage marks all 3 clips Used with 0 orphans",
    async () => {
      if (!existsSync(trackPath)) return;
      const { userId, trackId } = await setupUserAndTrack("pack-bg-race", trackPath);

      const p1 = join(getScratchDir(), `major-p1-${Date.now()}.mov`);
      const p2 = join(getScratchDir(), `major-p2-${Date.now()}.mov`);
      const p3 = join(getScratchDir(), `major-p3-${Date.now()}.mov`);
      scratchToClean.push(p1, p2, p3);

      // All 3 clips are 60fps .mov -> trigger real background normalization!
      // Clip 3 also has 2.0s pre-roll -> produces negative offsetSec!
      const [b1, b2, b3] = await Promise.all([
        synthesize60fpsPhoneClip({
          outPath: p1,
          trackPath,
          color: "0x2e1065",
          durationSec: 12,
          trackStartSec: 1,
        }),
        synthesize60fpsPhoneClip({
          outPath: p2,
          trackPath,
          color: "0x4c1d95",
          durationSec: 12,
          trackStartSec: 1,
        }),
        synthesize60fpsPhoneClip({
          outPath: p3,
          trackPath,
          color: "0x7c3aed",
          durationSec: 14,
          trackStartSec: 0,
          preRollSec: 2.0,
        }),
      ]);

      // 1. Upload Clips 1 & 2 first via real one-shot upload with inline sync
      const up1 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "angle-1-60fps.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b1,
      });
      const up2 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "angle-2-60fps.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b2,
      });
      expect(up1.status).toBe("ready");
      expect(up2.status).toBe("ready");
      const r1 = (up1 as { status: "ready"; result: RawUploadResult }).result;
      const r2 = (up2 as { status: "ready"; result: RawUploadResult }).result;
      expect(r1.normalizingInBackground).toBe(true);
      expect(r2.normalizingInBackground).toBe(true);

      // REPRODUCE EXACT PROD RACE: Clips 1 & 2 finish background normalization BEFORE Clip 3 finishes / before pack submit!
      const normKey1 = await waitForPendingNormalization(r1.storageKey);
      const normKey2 = await waitForPendingNormalization(r2.storageKey);
      expect(normKey1).not.toBe(r1.storageKey);
      expect(normKey2).not.toBe(r2.storageKey);
      mediaKeysToClean.push(r1.storageKey, normKey1, r2.storageKey, normKey2);

      // Upload Clip 3 now (still normalizing when createContentPackImpl runs!)
      const up3 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "angle-3-60fps-preroll.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b3,
      });
      expect(up3.status).toBe("ready");
      const r3 = (up3 as { status: "ready"; result: RawUploadResult }).result;
      expect(r3.normalizingInBackground).toBe(true);
      expect(r3.sync?.offsetSec).toBeLessThan(0);
      mediaKeysToClean.push(r3.storageKey);

      // 2. Client submits the ORIGINAL upload-returned storageKeys (r1, r2, r3) into Content Pack!
      const validated = createContentPackInputSchema.parse({
        catalogItemId: trackId,
        rawClips: [r1, r2, r3].map((r) => ({
          storageKey: r.storageKey,
          fileName: r.fileName,
          sizeBytes: r.sizeBytes,
          durationSec: r.durationSec,
          width: r.width,
          height: r.height,
          fps: r.fps,
          detectedOffsetSec: r.sync?.offsetSec ?? 0,
          syncConfidence: r.sync?.confidence ?? 0.9,
        })),
        packCount: 2,
        preset: "punchy",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        fullAutopilot: false,
      });

      const pack = await createContentPackImpl(validated);
      expect(pack.count).toBeGreaterThanOrEqual(1);

      // Wait for Clip 3's background normalization to complete too
      const normKey3 = await waitForPendingNormalization(r3.storageKey);
      mediaKeysToClean.push(normKey3);

      // 3. Process EVERY queued render_video job in the pack — NONE may fail!
      const jobs = await drainAllQueuedJobs(10);
      expect(jobs.length).toBeGreaterThanOrEqual(pack.count);
      for (const j of jobs) {
        expect(j.status, `Render job failed: ${j.error ?? "unknown"}`).toBe("succeeded");
      }

      // 4. Verify every rendered post has a valid playable MP4 & thumbnail
      for (const postId of pack.postIds) {
        const [post] = await db
          .select()
          .from(socialPosts)
          .where(eq(socialPosts.id, postId))
          .limit(1);
        expect(post?.reviewStatus).toBe("needs_review");
        expect(post?.videoUrl).toContain("/api/socials/media/rendered/");
        if (post?.videoUrl) {
          mediaKeysToClean.push(post.videoUrl);
          const local = await ensureLocalMediaFile(post.videoUrl);
          const probe = await probeMediaFile(local.localPath);
          expect(probe.hasVideo).toBe(true);
          expect(probe.hasAudio).toBe(true);
          expect(probe.durationSec).toBeGreaterThan(3.5);
        }
        if (post?.thumbnailUrl) mediaKeysToClean.push(post.thumbnailUrl);
      }

      // 5. Verify Settings -> Storage (`listUserStoredMedia`) marks ALL 3 raw clips as USED (not orphaned) and leaves 0 orphaned originals!
      const storage = await listUserStoredMedia(userId);
      const allKeys = new Set(storage.items.map((f) => f.key));
      for (const expectedUsedKey of [normKey1, normKey2, normKey3]) {
        const item = storage.items.find((f) => f.key === expectedUsedKey);
        expect(item, `Expected ${expectedUsedKey} to exist in Settings->Storage`).toBeTruthy();
        expect(
          item?.isOrphaned,
          `Expected ${expectedUsedKey} to be marked USED (not orphaned) in Settings->Storage`,
        ).toBe(false);
        expect(item?.references.length).toBeGreaterThan(0);
      }
      // Superseded original keys must have been reclaimed cleanly (no orphan duplicates)
      expect(allKeys.has(r1.storageKey)).toBe(false);
      expect(allKeys.has(r2.storageKey)).toBe(false);
    },
    60_000,
  );

  it(
    "Path 2 (Multi-Angle Mashup + Simulated Server Restart): uncommitted original keys survive restart and render cleanly",
    async () => {
      if (!existsSync(trackPath)) return;
      const { userId, trackId } = await setupUserAndTrack("mashup-restart", trackPath);

      const p1 = join(getScratchDir(), `major-m1-${Date.now()}.mov`);
      const p2 = join(getScratchDir(), `major-m2-${Date.now()}.mov`);
      scratchToClean.push(p1, p2);

      const [b1, b2] = await Promise.all([
        synthesize60fpsPhoneClip({
          outPath: p1,
          trackPath,
          color: "0x1e1b4b",
          durationSec: 10,
          trackStartSec: 2,
        }),
        synthesize60fpsPhoneClip({
          outPath: p2,
          trackPath,
          color: "0x581c87",
          durationSec: 10,
          trackStartSec: 2,
        }),
      ]);

      const up1 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "mashup-a.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b1,
      });
      const up2 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "mashup-b.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b2,
      });
      const r1 = (up1 as { status: "ready"; result: RawUploadResult }).result;
      const r2 = (up2 as { status: "ready"; result: RawUploadResult }).result;
      const n1 = await waitForPendingNormalization(r1.storageKey);
      const n2 = await waitForPendingNormalization(r2.storageKey);
      mediaKeysToClean.push(r1.storageKey, n1, r2.storageKey, n2);

      // Simulate server restart / separate worker process wiping in-memory normalization cache!
      __resetCompletedNormalizationsForTest();

      const validated = createAutoEditPostInputSchema.parse({
        catalogItemId: trackId,
        rawClips: [r1, r2].map((r) => ({
          storageKey: r.storageKey,
          fileName: r.fileName,
          sizeBytes: r.sizeBytes,
          durationSec: r.durationSec,
          width: r.width,
          height: r.height,
          fps: r.fps,
          detectedOffsetSec: r.sync?.offsetSec ?? 2,
          syncConfidence: r.sync?.confidence ?? 0.9,
        })),
        preset: "punchy",
        platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
      });

      const created = await createAutoEditPostImpl(validated);
      const jobs = await drainAllQueuedJobs(4);
      expect(jobs.length).toBeGreaterThanOrEqual(1);
      expect(jobs[0]?.status, jobs[0]?.error ?? undefined).toBe("succeeded");

      const [post] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, created.postId))
        .limit(1);
      expect(post?.videoUrl).toContain("/api/socials/media/rendered/");
      if (post?.videoUrl) mediaKeysToClean.push(post.videoUrl);
      if (post?.thumbnailUrl) mediaKeysToClean.push(post.thumbnailUrl);
    },
    45_000,
  );

  it(
    "Path 3 (Single-Take -> Quick Tweak Re-Render w/ Negative Offset -> Approve & Schedule): full review lifecycle succeeds",
    async () => {
      if (!existsSync(trackPath)) return;
      const { userId, trackId } = await setupUserAndTrack("single-tweak-approve", trackPath);

      const p1 = join(getScratchDir(), `major-s1-${Date.now()}.mov`);
      scratchToClean.push(p1);
      const b1 = await synthesize60fpsPhoneClip({
        outPath: p1,
        trackPath,
        color: "0x3b0764",
        durationSec: 12,
        trackStartSec: 0,
        preRollSec: 1.5,
      });

      const up1 = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "single-preroll.mov",
        mimeType: "video/quicktime",
        syncTrackId: trackId,
        bytes: b1,
      });
      const r1 = (up1 as { status: "ready"; result: RawUploadResult }).result;
      const n1 = await waitForPendingNormalization(r1.storageKey);
      mediaKeysToClean.push(r1.storageKey, n1);

      const created = await createAutoEditPostImpl(
        createAutoEditPostInputSchema.parse({
          catalogItemId: trackId,
          rawClips: [
            {
              storageKey: r1.storageKey,
              fileName: r1.fileName,
              sizeBytes: r1.sizeBytes,
              durationSec: r1.durationSec,
              width: r1.width,
              height: r1.height,
              fps: r1.fps,
              detectedOffsetSec: r1.sync?.offsetSec ?? -1.5,
              syncConfidence: r1.sync?.confidence ?? 0.9,
            },
          ],
          preset: "punchy",
          platforms: ["instagram_reels", "youtube_shorts"],
        }),
      );

      const firstJobs = await drainAllQueuedJobs(4);
      expect(firstJobs[0]?.status, firstJobs[0]?.error ?? undefined).toBe("succeeded");

      const [firstRender] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, created.postId))
        .limit(1);
      expect(firstRender?.reviewStatus).toBe("needs_review");
      if (firstRender?.videoUrl) mediaKeysToClean.push(firstRender.videoUrl);
      if (firstRender?.thumbnailUrl) mediaKeysToClean.push(firstRender.thumbnailUrl);

      // Quick Tweak Re-Render with negative offset, color grade, and custom trim
      const clips = await db
        .select()
        .from(socialRawClips)
        .where(eq(socialRawClips.postId, created.postId));
      expect(clips).toHaveLength(1);

      const rerenderRes = await rerenderPostImpl(
        rerenderPostInputSchema.parse({
          postId: created.postId,
          preset: "hard",
          colorGrade: "midnight_purple",
          overrideOffsetSec: -1.6,
          overrideClipOffsets: { [clips[0]!.id]: -1.6 },
          overrideMasterStartSec: 1.5,
          overrideDurationSec: 7,
        }),
      );

      // Re-render job must be scoped to the post's workspace so dashboard progress & SSE track it
      const [enqueuedRerenderJob] = await db
        .select()
        .from(backgroundJobs)
        .where(eq(backgroundJobs.id, rerenderRes.jobId))
        .limit(1);
      expect(enqueuedRerenderJob?.workspaceId).toBe(firstRender?.workspaceId);

      const rerenderJobs = await drainAllQueuedJobs(4);
      expect(rerenderJobs[0]?.status, rerenderJobs[0]?.error ?? undefined).toBe("succeeded");

      const [tweaked] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, created.postId))
        .limit(1);
      expect(tweaked?.editRecipe?.preset).toBe("hard");
      expect(tweaked?.editRecipe?.colorGrade).toBe("midnight_purple");
      if (tweaked?.videoUrl) mediaKeysToClean.push(tweaked.videoUrl);
      if (tweaked?.thumbnailUrl) mediaKeysToClean.push(tweaked.thumbnailUrl);

      // Approve into Autopilot Queue
      const approved = await approveReviewPostImpl(
        approveReviewPostInputSchema.parse({
          postId: created.postId,
          scheduledFor: null,
        }),
      );
      expect(approved.ok).toBe(true);

      const [finalPost] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, created.postId))
        .limit(1);
      expect(finalPost?.reviewStatus).toBe("approved");
      expect(finalPost?.status).toBe("ready");
      expect(finalPost?.autoPublish).toBe(true);
    },
    50_000,
  );

  it(
    "Path 4 (Direct Upload w/ Background Normalization) & Path 6 (Preview Sync + HTTP Media Fallback): both resolve swapped keys without 404 or missing-file errors",
    async () => {
      if (!existsSync(trackPath)) return;
      const { userId, trackId } = await setupUserAndTrack("direct-and-preview", trackPath);

      // 4A. Direct upload with >61fps triggers background normalization (direct maxFps = 61)
      const pDirect = join(getScratchDir(), `major-direct-${Date.now()}.mov`);
      const pRaw = join(getScratchDir(), `major-raw-preview-${Date.now()}.mov`);
      scratchToClean.push(pDirect, pRaw);

      const [bDirect, bRaw] = await Promise.all([
        synthesize60fpsPhoneClip({
          outPath: pDirect,
          trackPath,
          color: "0x4a044e",
          durationSec: 6,
          trackStartSec: 4,
          fps: 65,
        }),
        synthesize60fpsPhoneClip({
          outPath: pRaw,
          trackPath,
          color: "0x312e81",
          durationSec: 8,
          trackStartSec: 4,
          fps: 60,
        }),
      ]);

      const upDirect = await ingestOneShotUpload(userId, {
        purpose: "direct",
        fileName: "creator-bts-65fps.mov",
        mimeType: "video/quicktime",
        bytes: bDirect,
      });
      const directRes = (upDirect as { status: "ready"; result: DirectUploadResult }).result;
      expect(directRes.normalizingInBackground).toBe(true);

      const normDirectUrl = await waitForPendingNormalization(directRes.videoUrl);
      const normDirectKey = tryNormalizeStorageKey(normDirectUrl)!;
      expect(normDirectUrl).not.toBe(directRes.videoUrl);
      mediaKeysToClean.push(directRes.storageKey, normDirectKey);

      // Submit Direct Draft using the ORIGINAL upload-returned videoUrl!
      const draft = await createAutopilotDraftImpl(
        createAutopilotDraftInputSchema.parse({
          catalogItemId: null,
          contentMode: "creator_brand",
          useAiCopy: false,
          title: "Studio BTS Direct",
          videoUrl: directRes.videoUrl,
          videoFileName: directRes.videoFileName,
          videoSizeBytes: directRes.videoSizeBytes,
          platforms: ["instagram_reels", "tiktok"],
          editMode: "manual",
        }),
      );

      const [savedDraft] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, draft.id))
        .limit(1);
      expect(savedDraft?.videoUrl).toBe(normDirectUrl);

      // HTTP /api/socials/media/$ must serve 200 OK for BOTH the normalized key AND the old original key!
      const normMediaRes = await handleSocialMediaGet(
        new Request(signMediaUrl(`http://localhost:3001/api/socials/media/${normDirectKey}`)),
        normDirectKey,
      );
      expect(normMediaRes.status).toBe(200);

      const origMediaRes = await handleSocialMediaGet(
        new Request(
          signMediaUrl(`http://localhost:3001/api/socials/media/${directRes.storageKey}`),
        ),
        directRes.storageKey,
      );
      expect(origMediaRes.status).toBe(200);

      // 4B. Preview Sync called with original storageKey AFTER background normalization finished
      const upRaw = await ingestOneShotUpload(userId, {
        purpose: "raw",
        fileName: "preview-sync-60fps.mov",
        mimeType: "video/quicktime",
        bytes: bRaw,
      });
      const rawRes = (upRaw as { status: "ready"; result: RawUploadResult }).result;
      const normRawKey = await waitForPendingNormalization(rawRes.storageKey);
      mediaKeysToClean.push(rawRes.storageKey, normRawKey);

      const syncPreview = await previewSyncRawClipsImpl(
        previewSyncRawClipsInputSchema.parse({
          catalogItemId: trackId,
          clips: [{ storageKey: rawRes.storageKey, durationSec: rawRes.durationSec }],
        }),
      );
      expect(syncPreview.results).toHaveLength(1);
      expect(syncPreview.results[0]?.method).toBe("acoustic_xcorr");
    },
    45_000,
  );

  it(
    "Path 5 (B-Roll Vault Upload w/ Background Normalization -> Immediate Attach to Post -> Render): vault & post clips migrate cleanly and render succeeds",
    async () => {
      if (!existsSync(trackPath)) return;
      const { userId, trackId } = await setupUserAndTrack("vault-bg-attach", trackPath);

      const pVault = join(getScratchDir(), `major-vault-${Date.now()}.mov`);
      scratchToClean.push(pVault);
      const bVault = await synthesize60fpsPhoneClip({
        outPath: pVault,
        trackPath,
        color: "0x1d4ed8",
        durationSec: 10,
        trackStartSec: 2,
      });

      const upVault = await ingestOneShotUpload(userId, {
        purpose: "vault",
        fileName: "rave-crowd-60fps.mov",
        mimeType: "video/quicktime",
        vault: { tags: ["rave"], energyLevel: "high", label: "Rave Crowd 60fps" },
        bytes: bVault,
      });
      const vaultRes = (upVault as { status: "ready"; result: VaultUploadResult }).result;
      expect(vaultRes.normalizingInBackground).toBe(true);
      mediaKeysToClean.push(vaultRes.clip.storageKey);
      if (vaultRes.clip.thumbnailUrl) mediaKeysToClean.push(vaultRes.clip.thumbnailUrl);

      // Attach vault clip IMMEDIATELY while background normalization is still running!
      const attached = await createAutoEditPostImpl(
        createAutoEditPostInputSchema.parse({
          catalogItemId: trackId,
          rawClips: [
            {
              storageKey: vaultRes.clip.storageKey,
              fileName: vaultRes.clip.fileName,
              sizeBytes: vaultRes.clip.sizeBytes,
              durationSec: vaultRes.clip.durationSec,
              width: vaultRes.clip.width,
              height: vaultRes.clip.height,
              fps: vaultRes.clip.fps,
            },
          ],
          preset: "punchy",
          platforms: ["instagram_reels"],
        }),
      );

      // Wait for vault background normalization to finish, then run the render job!
      const normVaultKey = await waitForPendingNormalization(vaultRes.clip.storageKey);
      mediaKeysToClean.push(normVaultKey);

      const jobs = await drainAllQueuedJobs(4);
      expect(jobs[0]?.status, jobs[0]?.error ?? undefined).toBe("succeeded");

      const [updatedVault] = await db
        .select()
        .from(socialBrollClips)
        .where(eq(socialBrollClips.id, vaultRes.clip.id))
        .limit(1);
      const [attachedRaw] = await db
        .select()
        .from(socialRawClips)
        .where(eq(socialRawClips.postId, attached.postId))
        .limit(1);
      expect(updatedVault?.storageKey).toBe(normVaultKey);
      expect(attachedRaw?.storageKey).toBe(normVaultKey);

      const [renderedPost] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, attached.postId))
        .limit(1);
      expect(renderedPost?.videoUrl).toContain("/api/socials/media/rendered/");
      if (renderedPost?.videoUrl) mediaKeysToClean.push(renderedPost.videoUrl);
      if (renderedPost?.thumbnailUrl) mediaKeysToClean.push(renderedPost.thumbnailUrl);
    },
    45_000,
  );
});
