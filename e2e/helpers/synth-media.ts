import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    proc.on("error", rejectPromise);
    proc.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-400)}`));
      } else {
        resolvePromise();
      }
    });
  });
}

export interface SynthPackClipFixtures {
  dir: string;
  clipPaths: [string, string, string];
  directClipPath: string;
  cleanup: () => void;
}

/**
 * Synthesizes production-realistic vertical 60fps `.mov` clips backed by real audio from `induzaag.mp3`:
 *  - 60fps exceeds `RAW_PROFILE.maxFps (32)` so EVERY clip genuinely triggers `scheduleBackgroundNormalization`
 *    on the real server (just like real iPhone/Android videos on production!).
 *  1. `angle-1-60fps.mov`: 8s @ 60fps starting at track t = 1.0s (positive offset)
 *  2. `angle-2-60fps.mov`: 8s @ 60fps starting at track t = 1.5s (positive offset)
 *  3. `angle-3-60fps-preroll.mov`: 2.0s pre-roll + 8.0s @ 60fps of track from t = 0.0s
 *     -> real acoustic xcorr detects a NEGATIVE offset (~ -2.0s) AND triggers background normalization!
 *  4. `creator-bts-65fps.mov`: 4s @ 65fps (exceeds `direct.maxFps = 61`) for Direct Upload normalization E2E.
 */
export async function createSynthPackClipFixtures(): Promise<SynthPackClipFixtures> {
  const trackPath = resolve(process.cwd(), "apps", "web", "public", "songs", "induzaag.mp3");
  if (!existsSync(trackPath)) {
    throw new Error(`Expected master track fixture at ${trackPath}`);
  }

  const dir = join(
    tmpdir(),
    `lilsbd-e2e-clips-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  );
  mkdirSync(dir, { recursive: true });

  const clip1 = join(dir, "angle-1-60fps.mov");
  const clip2 = join(dir, "angle-2-60fps.mov");
  const clip3 = join(dir, "angle-3-60fps-preroll.mov");
  const directClip = join(dir, "creator-bts-65fps.mov");

  await Promise.all([
    // Clip 1: 60fps .mov starting at track 1.0s (overlaps with Clips 2 & 3 on track [1..8])
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x2e1065:s=180x320:r=60:d=8",
      "-ss",
      "1.0",
      "-t",
      "8.0",
      "-i",
      trackPath,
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
      clip1,
    ]),
    // Clip 2: 60fps .mov starting at track 1.5s
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x4c1d95:s=180x320:r=60:d=8",
      "-ss",
      "1.5",
      "-t",
      "8.0",
      "-i",
      trackPath,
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
      clip2,
    ]),
    // Clip 3: 60fps .mov with 2.0s silence/pre-roll + 8.0s of master track from 0.0s -> offsetSec ≈ -2.0s
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x6d28d9:s=180x320:r=60:d=10",
      "-t",
      "8.0",
      "-i",
      trackPath,
      "-filter_complex",
      "[1:a]adelay=2000|2000,apad=whole_dur=10[aout]",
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
      clip3,
    ]),
    // Direct Upload clip: 65fps .mov (exceeds direct profile 61fps so triggers background normalization)
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x581c87:s=180x320:r=65:d=4",
      "-ss",
      "10.0",
      "-t",
      "4.0",
      "-i",
      trackPath,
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
      directClip,
    ]),
  ]);

  return {
    dir,
    clipPaths: [clip1, clip2, clip3],
    directClipPath: directClip,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
