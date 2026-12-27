// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { PostEditRecipe } from "@lilsbd/db/schema";
import {
  deleteMediaObject,
  getScratchDir,
  mediaObjectExists,
} from "./media-storage.server";
import { buildInstagramReelCreateParams } from "./social-publisher.server";
import {
  buildColorGradeFilters,
  buildSingleTakeFiltergraph,
  extractCoverCandidatesFromLocalMp4,
  renderCustomCoverFrame,
} from "./video-editor.server";

function runFfmpeg(args: string[]): Promise<void> {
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

describe("Phase 2 — Signature Color Looks, Cover Frame Picker & IG Reel Cover Upload", () => {
  const originalPublicUrl = process.env.PUBLIC_APP_URL;
  const tempFiles: string[] = [];
  const tempMediaKeys: string[] = [];

  afterEach(async () => {
    if (originalPublicUrl === undefined) {
      delete process.env.PUBLIC_APP_URL;
    } else {
      process.env.PUBLIC_APP_URL = originalPublicUrl;
    }
    while (tempFiles.length > 0) {
      const f = tempFiles.pop()!;
      if (existsSync(f)) {
        try {
          unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
    while (tempMediaKeys.length > 0) {
      const k = tempMediaKeys.pop()!;
      await deleteMediaObject(k).catch(() => {});
    }
  });

  it("generates distinct, visibly different FFmpeg filter chains for each signature brand color look", async () => {
    const natural = buildColorGradeFilters("clean_natural", 1.08, 1.09, "0");
    expect(natural).toHaveLength(1);
    expect(natural[0]).toContain("eq=contrast=1.08:saturation=1.09");

    const midnight = buildColorGradeFilters("midnight_purple", 1.08, 1.09, "0");
    expect(midnight).toHaveLength(2);
    expect(midnight[1]).toContain("colorbalance=");
    expect(midnight[1]).toContain("bs=0.155");

    const club = buildColorGradeFilters("club_tungsten", 1.08, 1.09, "0");
    expect(club).toHaveLength(2);
    expect(club[0]).toContain("gamma=0.93");
    expect(club[1]).toContain("colorbalance=");

    const raw = buildColorGradeFilters("raw_hard", 1.08, 1.09, "0");
    expect(raw).toHaveLength(3);
    expect(raw[1]).toContain("colorbalance=");
    expect(raw[2]).toContain("unsharp=3:3:0.55");

    const recipe: PostEditRecipe = {
      mode: "single_take",
      preset: "punchy",
      colorGrade: "midnight_purple",
      masterStartSec: 10,
      masterEndSec: 22,
      audioHeadroomDb: -1.5,
      burnHookOverlay: false,
      segments: [{ clipId: "c1", sourceStartSec: 0, sourceEndSec: 12, masterStartSec: 10 }],
      fxEvents: [{ timeSec: 3.5, type: "drop_flash", intensity: 1 }],
    };
    const graph = buildSingleTakeFiltergraph(recipe, { width: 540, height: 960, fps: 30 });
    expect(graph.videoFilter).toContain("colorbalance=");

    // Render a real tonal test card through FFmpeg for every look and verify visible RGB deltas
    const renderRgb = (filters: string[]) =>
      new Promise<Buffer>((resolvePromise, rejectPromise) => {
        const proc = spawn(
          "ffmpeg",
          [
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=120x120:duration=0.1:rate=10",
            "-frames:v",
            "1",
            "-vf",
            [...filters, "format=rgb24"].join(","),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
          ],
          { windowsHide: true },
        );
        const chunks: Buffer[] = [];
        let stderr = "";
        proc.stdout.on("data", (c: Buffer) => chunks.push(c));
        proc.stderr.on("data", (c: Buffer) => {
          stderr += c.toString("utf8");
        });
        proc.on("error", rejectPromise);
        proc.on("close", (code) => {
          if (code !== 0) rejectPromise(new Error(`ffmpeg rgb failed (${code}): ${stderr}`));
          else resolvePromise(Buffer.concat(chunks));
        });
      });

    const [baseBuf, midnightBuf, clubBuf, rawBuf] = await Promise.all([
      renderRgb(natural),
      renderRgb(midnight),
      renderRgb(club),
      renderRgb(raw),
    ]);

    const meanAbsDelta = (a: Buffer, b: Buffer) => {
      let sum = 0;
      for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
      return sum / Math.max(1, a.length);
    };

    const meanChannelShift = (target: Buffer, base: Buffer) => {
      let dr = 0;
      let dg = 0;
      let db = 0;
      const pixels = base.length / 3;
      for (let i = 0; i < base.length; i += 3) {
        dr += target[i]! - base[i]!;
        dg += target[i + 1]! - base[i + 1]!;
        db += target[i + 2]! - base[i + 2]!;
      }
      return { r: dr / pixels, g: dg / pixels, b: db / pixels };
    };

    // Every non-default look must sit in the tasteful, visible sweet spot (neither invisible nor over-cooked)
    expect(meanAbsDelta(midnightBuf, baseBuf)).toBeGreaterThanOrEqual(3.5);
    expect(meanAbsDelta(midnightBuf, baseBuf)).toBeLessThanOrEqual(12);
    expect(meanAbsDelta(clubBuf, baseBuf)).toBeGreaterThanOrEqual(4.5);
    expect(meanAbsDelta(clubBuf, baseBuf)).toBeLessThanOrEqual(12);
    expect(meanAbsDelta(rawBuf, baseBuf)).toBeGreaterThanOrEqual(10);
    // And each look must be visibly distinct from the other looks too
    expect(meanAbsDelta(midnightBuf, clubBuf)).toBeGreaterThanOrEqual(7);

    // Midnight Purple must lean cool studio indigo-violet (blue strongly dominant over red & green, not magenta)
    const midnightShift = meanChannelShift(midnightBuf, baseBuf);
    expect(midnightShift.b).toBeGreaterThan(midnightShift.r + 6);
    expect(midnightShift.r).toBeGreaterThan(midnightShift.g);

    const clubShift = meanChannelShift(clubBuf, baseBuf);
    expect(clubShift.r).toBeGreaterThan(clubShift.b + 7);
  });

  it("extracts 5 cover candidates and renders a custom 1080x1920 cover with optional title via FFmpeg", async () => {
    const sampleMp4 = join(getScratchDir(), `phase2-test-${Date.now()}.mp4`);
    tempFiles.push(sampleMp4);

    // Generate a 4-second synthetic 9:16 vertical test video
    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=4:size=360x640:rate=24",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      sampleMp4,
    ]);

    const candidates = await extractCoverCandidatesFromLocalMp4({
      localMp4Path: sampleMp4,
      durationSec: 4,
      dropImpactRelSec: 1.5,
      cleanSlug: "phase2-cov",
    });

    for (const c of candidates) {
      tempMediaKeys.push(c.url);
    }

    expect(candidates).toHaveLength(5);
    // One candidate should snap near dropImpactRelSec + 0.2 = 1.7s
    expect(candidates.some((c) => Math.abs(c.offsetSec - 1.7) < 0.05)).toBe(true);
    expect(await mediaObjectExists(candidates[0]!.url)).toBe(true);

    const customCover = await renderCustomCoverFrame({
      videoStorageKeyOrPath: sampleMp4,
      offsetSec: 1.7,
      titleText: "PHONKYZAAG · 200 BPM",
      outputSlug: "phase2-custom",
    });
    tempMediaKeys.push(customCover.storageKey);

    expect(customCover.offsetSec).toBe(1.7);
    expect(await mediaObjectExists(customCover.storageKey)).toBe(true);
  }, 20_000);

  it("includes cover_url for Instagram Reels on public HTTPS and falls back to thumb_offset otherwise", () => {
    process.env.PUBLIC_APP_URL = "https://lilsbd.com";
    const withPublicCover = buildInstagramReelCreateParams({
      post: {
        title: "PHONKYZAAG",
        onScreenHookEn: "",
        captionEn: "Out now",
        ctaEn: "",
        hashtags: ["#lilsbd"],
        platformCopy: {},
        thumbnailUrl: "/api/socials/media/thumbs/phonkyzaag-cover.jpg",
        editRecipe: {
          mode: "single_take",
          preset: "punchy",
          masterStartSec: 0,
          masterEndSec: 15,
          audioHeadroomDb: -1.5,
          burnHookOverlay: false,
          coverOffsetSec: 3.4,
          segments: [],
          fxEvents: [],
        },
      },
      publicVideoUrl: "https://lilsbd.com/api/socials/media/rendered/test.mp4",
      accessToken: "tok",
    });

    const coverUrl = withPublicCover.get("cover_url");
    expect(coverUrl).toBeTruthy();
    const parsedCover = new URL(coverUrl!);
    expect(`${parsedCover.origin}${parsedCover.pathname}`).toBe(
      "https://lilsbd.com/api/socials/media/thumbs/phonkyzaag-cover.jpg",
    );
    expect(parsedCover.searchParams.get("exp")).toBeTruthy();
    expect(parsedCover.searchParams.get("sig")).toBeTruthy();
    expect(withPublicCover.get("thumb_offset")).toBeNull();

    // Without a public cover URL, should fall back cleanly to thumb_offset in ms
    process.env.PUBLIC_APP_URL = "http://localhost:3000";
    const withOffsetFallback = buildInstagramReelCreateParams({
      post: {
        title: "PHONKYZAAG",
        onScreenHookEn: "",
        captionEn: "Out now",
        ctaEn: "",
        hashtags: [],
        platformCopy: {},
        thumbnailUrl: "/api/socials/media/thumbs/local.jpg",
        editRecipe: {
          mode: "single_take",
          preset: "punchy",
          masterStartSec: 0,
          masterEndSec: 15,
          audioHeadroomDb: -1.5,
          burnHookOverlay: false,
          coverOffsetSec: 4.25,
          segments: [],
          fxEvents: [],
        },
      },
      publicVideoUrl: "https://cdn.example.com/test.mp4",
      accessToken: "tok",
    });

    expect(withOffsetFallback.get("cover_url")).toBeNull();
    expect(withOffsetFallback.get("thumb_offset")).toBe("4250");
  });
});
