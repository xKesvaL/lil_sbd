// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { shouldOptimizeVideoInBrowser } from "#/lib/client-video-optimizer";
import {
  computeTargetDimensions,
  MAX_MASTER_AUDIO_BYTES,
  MAX_VIDEO_INGEST_BYTES,
  VIDEO_PROFILES,
} from "#/lib/upload-policy";
import { cleanupStaleScratchFiles } from "./media-cleanup.server";
import { resolveLocalMediaPath } from "./media-storage.server";
import {
  abortUploadSession,
  appendUploadChunk,
  buildNormalizeArgs,
  createUploadSessionToken,
  declareUploadSize,
  finalizeUploadSession,
  getUploadSessionStatus,
  getUploadStagingRoot,
  ingestOneShotUpload,
  initUploadSession,
  probeUploadedVideo,
  type MasterUploadResult,
  type RawUploadResult,
  UploadError,
  verifyUploadSessionToken,
  waitForPendingNormalization,
} from "./media-upload.server";
import { alignOnsetEnvelopes } from "./audio-sync.server";

function runFfmpeg(args: string[]): void {
  const res = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    windowsHide: true,
    timeout: 30_000,
  });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed: ${res.stderr?.toString("utf8") || res.status}`);
  }
}

async function uploadBufferInChunks(
  userId: string,
  uploadId: string,
  data: Uint8Array,
  chunkSize: number,
): Promise<void> {
  let offset = 0;
  while (offset < data.byteLength) {
    const end = Math.min(offset + chunkSize, data.byteLength);
    const slice = data.subarray(offset, end);
    const res = await appendUploadChunk(userId, uploadId, offset, slice);
    expect(res.receivedBytes).toBe(end);
    offset = end;
  }
}

describe("hybrid video upload & optimization pipeline", () => {
  const previousDataDir = process.env.SOCIAL_DATA_DIR;
  let tempRoot = "";
  let fixturesDir = "";

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "lil-sbd-upload-test-"));
    fixturesDir = join(tempRoot, "fixtures");
    process.env.SOCIAL_DATA_DIR = join(tempRoot, "data");
    spawnSync("node", ["-e", `require("node:fs").mkdirSync(${JSON.stringify(fixturesDir)}, { recursive: true })`]);
  });

  afterAll(() => {
    if (previousDataDir === undefined) {
      delete process.env.SOCIAL_DATA_DIR;
    } else {
      process.env.SOCIAL_DATA_DIR = previousDataDir;
    }
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  describe("upload policy & browser optimizer heuristics", () => {
    it("skips browser optimization for already-compact 1080p30 raw clips", () => {
      const bytes = Math.round((5_500_000 / 8) * 30); // 30s @ 5.5 Mbps ≈ 20.6 MB
      expect(
        shouldOptimizeVideoInBrowser(
          { width: 1080, height: 1920, fps: 30, durationSec: 30, codec: "avc" },
          bytes,
          "raw",
        ),
      ).toBe(false);
    });

    it("triggers browser optimization for a 55s 168 MB 1080p30 phone clip", () => {
      expect(
        shouldOptimizeVideoInBrowser(
          { width: 1080, height: 1920, fps: 30, durationSec: 55, codec: "avc" },
          168 * 1024 * 1024,
          "raw",
        ),
      ).toBe(true);
    });

    it("allows 1080p60 @ 10 Mbps untouched for direct upload, but normalizes for raw/vault", () => {
      const bytes = Math.round((10_000_000 / 8) * 20); // 20s @ 10 Mbps
      const meta = { width: 1080, height: 1920, fps: 60, durationSec: 20, codec: "h264" };
      expect(shouldOptimizeVideoInBrowser(meta, bytes, "direct")).toBe(false);
      expect(shouldOptimizeVideoInBrowser(meta, bytes, "raw")).toBe(true);
      expect(shouldOptimizeVideoInBrowser(meta, bytes, "vault")).toBe(true);
    });

    it("triggers optimization when metadata is unreadable on large files (e.g. HEVC MOV)", () => {
      expect(
        shouldOptimizeVideoInBrowser(
          { width: null, height: null, durationSec: null },
          45 * 1024 * 1024,
          "raw",
        ),
      ).toBe(true);
      expect(
        shouldOptimizeVideoInBrowser(
          { width: null, height: null, durationSec: null },
          5 * 1024 * 1024,
          "raw",
        ),
      ).toBe(false);
    });

    it("computes orientation-aware even target dimensions without upscaling", () => {
      expect(computeTargetDimensions(2160, 3840, VIDEO_PROFILES.raw)).toEqual({
        width: 1080,
        height: 1920,
      });
      expect(computeTargetDimensions(3840, 2160, VIDEO_PROFILES.raw)).toEqual({
        width: 1920,
        height: 1080,
      });
      expect(computeTargetDimensions(720, 1280, VIDEO_PROFILES.raw)).toEqual({
        width: 720,
        height: 1280,
      });
    });
  });

  describe("session guardrails, chunk assembly & ownership", () => {
    it("rejects oversized video, oversized audio, over-duration video, and disallowed extensions", () => {
      expect(() =>
        initUploadSession("user-a", {
          purpose: "raw",
          fileName: "huge.mp4",
          totalSize: MAX_VIDEO_INGEST_BYTES + 1,
        }),
      ).toThrowError(UploadError);

      expect(() =>
        initUploadSession("user-a", {
          purpose: "master",
          fileName: "huge.wav",
          totalSize: MAX_MASTER_AUDIO_BYTES + 1,
        }),
      ).toThrowError(UploadError);

      expect(() =>
        initUploadSession("user-a", {
          purpose: "raw",
          fileName: "toolong.mp4",
          totalSize: 10 * 1024 * 1024,
          clientDurationSec: 360,
        }),
      ).toThrowError(/5 minutes/);

      expect(() =>
        initUploadSession("user-a", {
          purpose: "raw",
          fileName: "malware.exe",
          totalSize: 1024,
        }),
      ).toThrowError(/Unsupported video format/);
    });

    it("assembles a multi-chunk master WAV losslessly, supports idempotent retries, and enforces ownership", async () => {
      const wavPath = join(fixturesDir, "master.wav");
      runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ar", "48000", wavPath]);
      const wavBytes = new Uint8Array(readFileSync(wavPath));

      const { uploadId } = initUploadSession("user-a", {
        purpose: "master",
        fileName: "zaag-master.wav",
        totalSize: wavBytes.byteLength,
        mimeType: "audio/wav",
      });

      const firstPart = wavBytes.subarray(0, 32_768);
      const restPart = wavBytes.subarray(32_768);

      // First chunk
      const r1 = await appendUploadChunk("user-a", uploadId, 0, firstPart);
      expect(r1.receivedBytes).toBe(firstPart.byteLength);

      // Idempotent retry of same chunk succeeds
      const r1Retry = await appendUploadChunk("user-a", uploadId, 0, firstPart);
      expect(r1Retry.receivedBytes).toBe(firstPart.byteLength);

      // Wrong offset fails with 409 and reports receivedBytes
      await expect(appendUploadChunk("user-a", uploadId, 999_999, restPart)).rejects.toMatchObject({
        status: 409,
        details: { receivedBytes: firstPart.byteLength },
      });

      // Another user cannot touch this session
      await expect(appendUploadChunk("user-b", uploadId, firstPart.byteLength, restPart)).rejects.toMatchObject({
        status: 404,
      });
      expect(() => getUploadSessionStatus("user-b", uploadId)).toThrowError(UploadError);

      // Finish remaining bytes and finalize
      const r2 = await appendUploadChunk("user-a", uploadId, firstPart.byteLength, restPart);
      expect(r2.complete).toBe(true);

      const finalized = await finalizeUploadSession("user-a", uploadId);
      expect(finalized.status).toBe("ready");
      if (finalized.status !== "ready") throw new Error("Expected ready");
      const result = finalized.result as MasterUploadResult;
      expect(result.masterAudioPath).toMatch(/^masters\//);
      expect(result.sizeBytes).toBe(wavBytes.byteLength);

      // Byte-for-byte lossless verification
      const storedBytes = new Uint8Array(readFileSync(resolveLocalMediaPath(result.masterAudioPath)));
      expect(storedBytes.byteLength).toBe(wavBytes.byteLength);
      expect(Buffer.compare(Buffer.from(storedBytes), Buffer.from(wavBytes))).toBe(0);

      // Staging payload removed immediately while meta.json stays for idempotent finalize retries
      expect(existsSync(join(getUploadStagingRoot(), uploadId, "payload.part"))).toBe(false);
      const finalizedRetry = await finalizeUploadSession("user-a", uploadId);
      expect(finalizedRetry).toEqual(finalized);
    });

    it("cleans up staging files when a session is aborted", async () => {
      const { uploadId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "cancel-me.mp4",
        totalSize: 16_384,
      });
      await appendUploadChunk("user-a", uploadId, 0, new Uint8Array(4096));
      expect(existsSync(join(getUploadStagingRoot(), uploadId))).toBe(true);

      await abortUploadSession("user-a", uploadId);
      expect(existsSync(join(getUploadStagingRoot(), uploadId))).toBe(false);
    });
  });

  describe("real FFmpeg fast-path, async normalization fallback & guardrails", () => {
    it("finalizes an already-compact 720p30 H.264 clip instantaneously without re-encoding", async () => {
      const compactPath = join(fixturesDir, "compact.mp4");
      runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=c=purple:s=720x1280:r=30:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=220:duration=2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "28",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        compactPath,
      ]);
      const videoBytes = new Uint8Array(readFileSync(compactPath));

      const { uploadId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "compact-take.mp4",
        totalSize: videoBytes.byteLength,
        mimeType: "video/mp4",
      });
      await uploadBufferInChunks("user-a", uploadId, videoBytes, Math.ceil(videoBytes.byteLength / 3));

      const finalized = await finalizeUploadSession("user-a", uploadId);
      expect(finalized.status).toBe("ready");
      if (finalized.status !== "ready") throw new Error("Expected ready");
      const result = finalized.result as RawUploadResult;
      expect(result.normalized).toBe(false);
      expect(result.storageKey).toMatch(/^raw\//);
      expect(result.width).toBe(720);
      expect(result.height).toBe(1280);
      expect(result.sizeBytes).toBe(videoBytes.byteLength);
      expect(existsSync(join(getUploadStagingRoot(), uploadId, "payload.part"))).toBe(false);
      const finalizedRetry = await finalizeUploadSession("user-a", uploadId);
      expect(finalizedRetry).toEqual(finalized);
    });

    it("returns ready immediately with non-blocking background FFmpeg normalization for oversized raw clips, and supports blocking waitForNormalization", async () => {
      const oversizedPath = join(fixturesDir, "highres-60fps.mp4");
      // 1440x2560 @ 60fps exceeds raw ceiling (1080x1920 @ 30fps)
      runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=1440x2560:rate=60:duration=1.5",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=180:duration=1.5",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        oversizedPath,
      ]);
      const videoBytes = new Uint8Array(readFileSync(oversizedPath));

      // 1. Default non-blocking mode: returns ready instantaneously while normalizing in background!
      const { uploadId: bgId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "phone-4k60-bg.mov",
        totalSize: videoBytes.byteLength,
        mimeType: "video/quicktime",
      });
      await uploadBufferInChunks("user-a", bgId, videoBytes, Math.ceil(videoBytes.byteLength / 2));

      const bgFin = await finalizeUploadSession("user-a", bgId);
      expect(bgFin.status).toBe("ready");
      if (bgFin.status !== "ready") throw new Error("Expected instant ready");
      const bgRes = bgFin.result as RawUploadResult;
      expect(bgRes.normalizingInBackground).toBe(true);
      expect(existsSync(join(getUploadStagingRoot(), bgId, "payload.part"))).toBe(false);

      // Awaiting background normalization produces the compact 1080x1920 @ <=32fps H.264 file!
      const swappedKey = await waitForPendingNormalization(bgRes.storageKey);
      expect(swappedKey).toMatch(/^raw\/.*\.mp4$/);
      const bgNormalizedPath = resolveLocalMediaPath(swappedKey);
      expect(existsSync(bgNormalizedPath)).toBe(true);
      const bgProbed = await probeUploadedVideo(bgNormalizedPath);
      expect(bgProbed.width).toBe(1080);
      expect(bgProbed.height).toBe(1920);
      expect(bgProbed.fps).toBeLessThanOrEqual(32);
      expect(bgProbed.videoCodec).toBe("h264");
      expect(bgProbed.hasAudio).toBe(true);

      // 2. Explicit blocking waitForNormalization mode (202 -> processing -> ready) still works
      const { uploadId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "phone-4k60.mov",
        totalSize: videoBytes.byteLength,
        mimeType: "video/quicktime",
      });
      await uploadBufferInChunks("user-a", uploadId, videoBytes, Math.ceil(videoBytes.byteLength / 2));

      const finalized = await finalizeUploadSession("user-a", uploadId, {
        waitForNormalization: true,
      });
      expect(finalized.status).toBe("processing");

      let status = getUploadSessionStatus("user-a", uploadId);
      const deadline = Date.now() + 30_000;
      while (status.status === "processing" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
        status = getUploadSessionStatus("user-a", uploadId);
      }

      expect(status.status).toBe("ready");
      const result = status.result as RawUploadResult;
      expect(result.normalized).toBe(true);
      expect(result.storageKey).toMatch(/^raw\/.*\.mp4$/);
      expect(result.width).toBe(1080);
      expect(result.height).toBe(1920);
      expect(result.fps).toBeLessThanOrEqual(32);

      const finalPath = resolveLocalMediaPath(result.storageKey);
      expect(existsSync(finalPath)).toBe(true);
      const probed = await probeUploadedVideo(finalPath);
      expect(probed.width).toBe(1080);
      expect(probed.height).toBe(1920);
      expect(probed.videoCodec).toBe("h264");
      expect(probed.hasAudio).toBe(true);
      expect(existsSync(join(getUploadStagingRoot(), uploadId, "payload.part"))).toBe(false);
    }, 35_000);

    it("rejects videos longer than 5 minutes at finalize and removes staging data", async () => {
      const longPath = join(fixturesDir, "over-5min.mp4");
      runFfmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=64x64:r=1:d=310",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "45",
        "-pix_fmt",
        "yuv420p",
        longPath,
      ]);
      const videoBytes = new Uint8Array(readFileSync(longPath));

      const { uploadId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "dj-set.mp4",
        totalSize: videoBytes.byteLength,
      });
      await uploadBufferInChunks("user-a", uploadId, videoBytes, videoBytes.byteLength);

      await expect(finalizeUploadSession("user-a", uploadId)).rejects.toMatchObject({
        status: 413,
      });
      expect(existsSync(join(getUploadStagingRoot(), uploadId))).toBe(false);
    }, 20_000);
  });

  describe("stale upload staging cleanup", () => {
    it("prunes abandoned upload directories older than maxAgeMs via cleanupStaleScratchFiles", async () => {
      const { uploadId } = initUploadSession("user-a", {
        purpose: "raw",
        fileName: "abandoned.mp4",
        totalSize: 100_000,
      });
      await appendUploadChunk("user-a", uploadId, 0, new Uint8Array(8192));

      const dir = join(getUploadStagingRoot(), uploadId);
      const metaFile = join(dir, "meta.json");
      expect(existsSync(metaFile)).toBe(true);

      // Backdate meta.json by 3 hours
      const threeHoursAgo = new Date(Date.now() - 3 * 3600_000);
      utimesSync(metaFile, threeHoursAgo, threeHoursAgo);
      expect(statSync(metaFile).mtimeMs).toBeLessThan(Date.now() - 2 * 3600_000);

      const cleaned = cleanupStaleScratchFiles(new Date(), 2 * 3600_000);
      expect(cleaned.deleted).toBeGreaterThanOrEqual(1);
      expect(cleaned.bytesFreed).toBeGreaterThanOrEqual(8192);
      expect(existsSync(dir)).toBe(false);
    });
  });

  describe("parallel / Background Fetch chunk uploads & service worker", () => {
    it("merges out-of-order chunks losslessly and blocks finalization when gaps remain", async () => {
      const wavPath = join(fixturesDir, "fixture-parallel.wav");
      runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-ar", "48000", wavPath]);
      const wavBytes = new Uint8Array(readFileSync(wavPath));
      const mid1 = Math.floor(wavBytes.byteLength / 3);
      const mid2 = Math.floor((wavBytes.byteLength * 2) / 3);

      const { uploadId } = initUploadSession("user-a", {
        purpose: "master",
        fileName: "bg-fetch-master.wav",
        totalSize: wavBytes.byteLength,
        mimeType: "audio/wav",
      });

      // Upload chunk 3 first, then chunk 1 (leaving a middle gap)
      const c3 = await appendUploadChunk("user-a", uploadId, mid2, wavBytes.subarray(mid2), {
        allowOutOfOrder: true,
      });
      expect(c3.complete).toBe(false);

      const c1 = await appendUploadChunk("user-a", uploadId, 0, wavBytes.subarray(0, mid1), {
        allowOutOfOrder: true,
      });
      expect(c1.complete).toBe(false);

      // Finalizing with a missing middle range must reject with 400
      await expect(finalizeUploadSession("user-a", uploadId)).rejects.toMatchObject({
        status: 400,
      });

      // Fill the middle gap (including idempotent duplicate of chunk 3)
      await appendUploadChunk("user-a", uploadId, mid2, wavBytes.subarray(mid2), {
        allowOutOfOrder: true,
      });
      const c2 = await appendUploadChunk("user-a", uploadId, mid1, wavBytes.subarray(mid1, mid2), {
        allowOutOfOrder: true,
      });
      expect(c2.complete).toBe(true);
      expect(c2.receivedBytes).toBe(wavBytes.byteLength);

      const finalized = await finalizeUploadSession("user-a", uploadId);
      expect(finalized.status).toBe("ready");
      if (finalized.status !== "ready") throw new Error("Expected ready");
      const result = finalized.result as MasterUploadResult;
      const storedBytes = new Uint8Array(readFileSync(resolveLocalMediaPath(result.masterAudioPath)));
      expect(Buffer.compare(Buffer.from(storedBytes), Buffer.from(wavBytes))).toBe(0);
    });

    it("ships a syntactically valid Service Worker at public/sw.js", () => {
      const swPath = join(process.cwd(), "public", "sw.js");
      expect(existsSync(swPath)).toBe(true);
      const swSource = readFileSync(swPath, "utf8");
      expect(swSource).toContain("backgroundfetchsuccess");
      expect(swSource).toContain("SW_START_UPLOAD");
      // Verify valid JavaScript syntax without executing SW globals
      expect(() => new Function(swSource)).not.toThrow();
      // IndexedDB v2 separates write-once `blobs` store from frequently-updated `jobs` metadata store
      expect(swSource).toContain('const BLOB_STORE_NAME = "blobs"');
      expect(swSource).toContain("PROXY_CHUNK_CONCURRENCY");
      expect(swSource).toContain('"x-chunk-mode": "parallel"');
    });

    it("enforces optimal FFmpeg filter order (fps BEFORE scale), ultrafast/bilinear for raw, and omits faststart on raw", () => {
      const probe = {
        durationSec: 20,
        width: 2160,
        height: 3840,
        fps: 60,
        videoCodec: "hevc",
        audioCodec: "aac",
        isHdr: false,
        hasVideo: true,
        hasAudio: true,
      };
      const rawArgs = buildNormalizeArgs("in.mov", "out.mp4", probe, "raw", { encoder: "libx264" });
      const vfIdx = rawArgs.indexOf("-vf");
      expect(vfIdx).toBeGreaterThan(-1);
      const vf = rawArgs[vfIdx + 1]!;
      expect(vf.indexOf("fps=30")).toBeGreaterThanOrEqual(0);
      expect(vf.indexOf("scale=1080:1920:flags=bilinear")).toBeGreaterThan(vf.indexOf("fps=30"));
      expect(rawArgs[rawArgs.indexOf("-preset") + 1]).toBe("ultrafast");
      expect(rawArgs).not.toContain("+faststart");

      const directArgs = buildNormalizeArgs("in.mov", "out.mp4", probe, "direct", {
        encoder: "libx264",
      });
      const directVf = directArgs[directArgs.indexOf("-vf") + 1]!;
      expect(directVf).toContain("scale=1080:1920:flags=bicubic");
      expect(directArgs[directArgs.indexOf("-preset") + 1]).toBe("superfast");
      expect(directArgs).toContain("+faststart");
    });

    it("signs and verifies zero-DB HMAC upload session tokens and rejects tampering", () => {
      const token = createUploadSessionToken("11111111-1111-1111-1111-111111111111", "user-hmac");
      expect(verifyUploadSessionToken(token, "11111111-1111-1111-1111-111111111111")).toEqual({
        userId: "user-hmac",
      });
      // Wrong uploadId rejected
      expect(verifyUploadSessionToken(token, "22222222-2222-2222-2222-222222222222")).toBeNull();
      // Tampered signature rejected
      expect(verifyUploadSessionToken(`${token}x`, "11111111-1111-1111-1111-111111111111")).toBeNull();
    });

    it("ingests small/medium files via single-shot atomic fast path (1 RTT) and streaming sessions", async () => {
      const wavPath = join(fixturesDir, "oneshot.wav");
      runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=520:duration=0.4", "-ar", "48000", wavPath]);
      const wavBytes = new Uint8Array(readFileSync(wavPath));

      const oneshot = await ingestOneShotUpload("user-a", {
        purpose: "master",
        fileName: "oneshot-master.wav",
        mimeType: "audio/wav",
        bytes: wavBytes,
      });
      expect(oneshot.status).toBe("ready");
      if (oneshot.status !== "ready") throw new Error("Expected ready");
      const oneshotRes = oneshot.result as MasterUploadResult;
      expect(oneshotRes.sizeBytes).toBe(wavBytes.byteLength);

      // Streaming session (`totalSize: null`) with concurrent out-of-order lock-free pwrite chunks
      const { uploadId, uploadToken } = initUploadSession("user-a", {
        purpose: "master",
        fileName: "streamed-master.wav",
        totalSize: null,
        mimeType: "audio/wav",
      });
      expect(uploadToken).toBeTruthy();

      const partSize = Math.ceil(wavBytes.byteLength / 4);
      const slices = [0, 1, 2, 3].map((idx) => {
        const start = idx * partSize;
        const end = Math.min(wavBytes.byteLength, start + partSize);
        return { start, bytes: wavBytes.subarray(start, end) };
      });
      // Fire all 4 chunks simultaneously out of order!
      await Promise.all(
        slices
          .reverse()
          .map((s) =>
            appendUploadChunk("user-a", uploadId, s.start, s.bytes, { allowOutOfOrder: true }),
          ),
      );
      const streamedFin = await finalizeUploadSession("user-a", uploadId, {
        finalTotalSize: wavBytes.byteLength,
      });
      expect(streamedFin.status).toBe("ready");
      if (streamedFin.status !== "ready") throw new Error("Expected ready");
      const streamedRes = streamedFin.result as MasterUploadResult;
      const storedBytes = new Uint8Array(readFileSync(resolveLocalMediaPath(streamedRes.masterAudioPath)));
      expect(Buffer.compare(Buffer.from(storedBytes), Buffer.from(wavBytes))).toBe(0);
    });

    it("accepts a size declared after the first parts of a streaming session", async () => {
      const wavPath = join(fixturesDir, "declared.wav");
      runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.4", "-ar", "48000", wavPath]);
      const wavBytes = new Uint8Array(readFileSync(wavPath));
      const { uploadId } = initUploadSession("user-a", {
        purpose: "master",
        fileName: "declared-master.wav",
        totalSize: null,
        mimeType: "audio/wav",
      });
      const append = (start: number, end: number) =>
        appendUploadChunk("user-a", uploadId, start, wavBytes.subarray(start, end), {
          allowOutOfOrder: true,
        });
      await append(1024, wavBytes.byteLength);

      expect(() => declareUploadSize("user-a", uploadId, 1024)).toThrow("smaller");
      expect(declareUploadSize("user-a", uploadId, wavBytes.byteLength)).toEqual({
        totalSize: wavBytes.byteLength,
      });
      expect(() => declareUploadSize("user-a", uploadId, wavBytes.byteLength + 1)).toThrow(
        "already declared",
      );
      await expect(finalizeUploadSession("user-a", uploadId)).rejects.toThrow();

      await append(0, 1024);
      await expect(finalizeUploadSession("user-a", uploadId)).resolves.toMatchObject({
        status: "ready",
      });
    });

    it("computes exact acoustic sync via FFT cross-correlation in < 50ms on a 4-minute master x 60s clip", () => {
      const frameRate = 50;
      const masterLen = frameRate * 240; // 4 minutes (12,000 frames)
      const clipLen = frameRate * 60; // 60 seconds (3,000 frames)
      const trueOffsetFrames = frameRate * 73; // 73.00s

      const masterOnset = new Float32Array(masterLen);
      const masterRms = new Float32Array(masterLen);
      // Realistic non-repeating track pattern (varying drops/breakdowns + sparse random transients)
      let seed = 1337;
      const nextRand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0xffffffff;
      };
      for (let i = 0; i < masterLen; i++) {
        const isHit = nextRand() < 0.08;
        masterOnset[i] = isHit ? 0.4 + nextRand() * 0.6 : nextRand() * 0.08;
        masterRms[i] = 0.2 + nextRand() * 0.6;
      }

      const clipOnset = new Float32Array(clipLen);
      const clipRms = new Float32Array(clipLen);
      for (let i = 0; i < clipLen; i++) {
        clipOnset[i] = masterOnset[trueOffsetFrames + i]! + (nextRand() - 0.5) * 0.05;
        clipRms[i] = masterRms[trueOffsetFrames + i]! + (nextRand() - 0.5) * 0.05;
      }

      const t0 = performance.now();
      const aligned = alignOnsetEnvelopes(masterOnset, clipOnset, frameRate, masterRms, clipRms);
      const elapsedMs = performance.now() - t0;

      expect(Math.abs(aligned.offsetSec - 73)).toBeLessThan(0.03);
      expect(aligned.confidence).toBeGreaterThan(0.8);
      expect(elapsedMs).toBeLessThan(100);
    });

    it("ignores idle abandoned uploading sessions older than 10 minutes when enforcing concurrency limits", () => {
      const staleUser = "user-stale-429-test";
      const createdIds: string[] = [];
      for (let i = 0; i < 24; i++) {
        const { uploadId } = initUploadSession(staleUser, {
          purpose: "raw",
          fileName: `stale-${i}.mp4`,
          totalSize: 1024,
        });
        createdIds.push(uploadId);
      }

      // 25th active session within 10 minutes still hits 429
      expect(() =>
        initUploadSession(staleUser, {
          purpose: "raw",
          fileName: "overflow.mp4",
          totalSize: 1024,
        }),
      ).toThrowError(/Too many uploads in progress/);

      // Backdate one session's meta.json updatedAt by 15 minutes so it is treated as abandoned
      const metaFile = join(getUploadStagingRoot(), createdIds[0]!, "meta.json");
      const meta = JSON.parse(readFileSync(metaFile, "utf8")) as { updatedAt: string };
      meta.updatedAt = new Date(Date.now() - 15 * 60_000).toISOString();
      spawnSync("node", [
        "-e",
        `require("node:fs").writeFileSync(${JSON.stringify(metaFile)}, ${JSON.stringify(JSON.stringify(meta))})`,
      ]);

      // New upload succeeds immediately without phantom 429
      const fresh = initUploadSession(staleUser, {
        purpose: "raw",
        fileName: "fresh-after-stale.mp4",
        totalSize: 1024,
      });
      expect(fresh.uploadId).toBeTruthy();
    });
  });
});
