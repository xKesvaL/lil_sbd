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
  cleanup: () => void;
}

/**
 * Synthesizes 3 lightweight vertical MP4 clips backed by real audio from `induzaag.mp3`:
 *  1. `angle-1.mp4`: 6s starting at track t = 38.0s (positive offset)
 *  2. `angle-2.mp4`: 6s starting at track t = 39.0s (positive offset)
 *  3. `angle-3-preroll.mp4`: 2.0s quiet pre-roll + 8.0s of track starting at t = 0.0s
 *     -> real acoustic xcorr detects a NEGATIVE offset (~ -2.0s), exercising the exact
 *     production regression path for `rawClips[2].detectedOffsetSec < 0`.
 */
export async function createSynthPackClipFixtures(): Promise<SynthPackClipFixtures> {
  const trackPath = resolve(process.cwd(), "apps", "web", "public", "songs", "induzaag.mp3");
  if (!existsSync(trackPath)) {
    throw new Error(`Expected master track fixture at ${trackPath}`);
  }

  const dir = join(tmpdir(), `lilsbd-e2e-clips-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(dir, { recursive: true });

  const clip1 = join(dir, "angle-1.mp4");
  const clip2 = join(dir, "angle-2.mp4");
  const clip3 = join(dir, "angle-3-preroll.mp4");

  await Promise.all([
    // Clip 1: positive offset @ 38.0s
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x2e1065:s=180x320:r=24:d=6",
      "-ss",
      "38.0",
      "-t",
      "6.0",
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
    // Clip 2: positive offset @ 39.0s
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x4c1d95:s=180x320:r=24:d=6",
      "-ss",
      "39.0",
      "-t",
      "6.0",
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
    // Clip 3: 2.0s silence/pre-roll + 8.0s of master track from 0.0s -> offsetSec ≈ -2.0s
    runFfmpeg([
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x6d28d9:s=180x320:r=24:d=10",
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
  ]);

  return {
    dir,
    clipPaths: [clip1, clip2, clip3],
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
