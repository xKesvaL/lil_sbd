import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildStorageKey,
  ensureLocalMediaFile,
  getScratchDir,
  putMediaObject,
} from "./media-storage.server";
import {
  cleanupTempFiles,
  escapeFfmpegFilterPath,
  isWithinManagedMediaDirs,
  safeExternalFetchBuffer,
} from "./security.server";
import { resolvePublicWebAsset } from "./web-assets.server";

export interface RunFfmpegOptions {
  timeoutMs?: number;
  label?: string;
  maxStderrBytes?: number;
  maxStdoutBytes?: number;
}

/**
 * Shared FFmpeg process runner enforcing `-protocol_whitelist file,pipe`,
 * bounded stdout/stderr capture, and deterministic SIGKILL timeouts.
 */
export function runFfmpeg(
  args: string[],
  options: RunFfmpegOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const label = options.label ?? "FFmpeg";
  const maxStderrBytes = options.maxStderrBytes ?? 32_000;
  const maxStdoutBytes = options.maxStdoutBytes ?? 32_000;

  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", ["-protocol_whitelist", "file,pipe", ...args], {
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < maxStdoutBytes) {
        stdout += chunk.toString("utf8");
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < maxStderrBytes) {
        stderr += chunk.toString("utf8");
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`${label} error: ${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
        return;
      }
      if (code !== 0) {
        rejectPromise(new Error(`${label} exited (${code}): ${stderr.slice(-500).trim()}`));
        return;
      }
      resolvePromise({ stdout, stderr });
    });
  });
}

let cachedBoldFont: string | null | undefined;
let cachedRegularFont: string | null | undefined;

const BOLD_FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "C:/Windows/Fonts/arialbd.ttf",
  "C:/Windows/Fonts/segoeuib.ttf",
];

const REGULAR_FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  "C:/Windows/Fonts/arial.ttf",
  "C:/Windows/Fonts/segoeui.ttf",
];

/**
 * Resolves a system TTF font once per process (avoids repeated `existsSync` syscalls per render).
 */
export function resolveDrawtextFont(bold = true): string | null {
  if (bold) {
    if (cachedBoldFont !== undefined) return cachedBoldFont;
    cachedBoldFont = BOLD_FONT_CANDIDATES.find((p) => existsSync(p)) ?? null;
    return cachedBoldFont;
  }
  if (cachedRegularFont !== undefined) return cachedRegularFont;
  cachedRegularFont =
    REGULAR_FONT_CANDIDATES.find((p) => existsSync(p)) ?? resolveDrawtextFont(true);
  return cachedRegularFont;
}

export function buildDrawtextFontArg(bold = true): string {
  const font = resolveDrawtextFont(bold);
  return font ? `fontfile='${escapeFfmpegFilterPath(font)}':` : "";
}

/**
 * Splits a headline/hook string into at most 2 balanced lines for crisp 9:16 readability.
 */
export function wrapBalancedTwoLines(
  rawText: string,
  maxCharsPerLine: number,
  maxTotalChars = 72,
): string[] {
  const clean = rawText
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxTotalChars);
  if (!clean) return [];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(" ");
  if (words.length <= 1) return [clean];

  const targetMid = Math.ceil(clean.length / 2);
  let bestSplit = 1;
  let bestDiff = Infinity;
  let runningLen = 0;
  for (let i = 1; i < words.length; i++) {
    runningLen += (i === 1 ? 0 : 1) + words[i - 1]!.length;
    const diff = Math.abs(runningLen - targetMid);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i;
    }
  }
  return [words.slice(0, bestSplit).join(" "), words.slice(bestSplit).join(" ")].filter(Boolean);
}

export function sanitizeMediaSlug(raw: string, fallback: string, maxLen = 40): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/(^-|-$)/g, "")
      .slice(0, maxLen) || fallback
  );
}

/**
 * Master audio filter preserving full club/master loudness with light headroom trim and clean fades.
 */
export function buildMasterAudioFilter(
  headroomDb: number,
  durationSec: number,
  fadeInRatio = 0.1,
  fadeOutRatio = 0.18,
): string {
  const fadeInSec = Math.min(0.12, durationSec * fadeInRatio);
  const fadeOutSec = Math.min(0.35, durationSec * fadeOutRatio);
  const fadeOutStart = Math.max(0, Number((durationSec - fadeOutSec).toFixed(3)));
  return `volume=${headroomDb.toFixed(2)}dB,afade=t=in:st=0:d=${fadeInSec.toFixed(3)},afade=t=out:st=${fadeOutStart}:d=${fadeOutSec.toFixed(3)}`;
}

/**
 * Resolves track artwork (managed media API URL, external HTTPS URL, local managed path, or public asset)
 * to a local readable file path.
 */
export async function resolveArtworkLocalPath(
  artworkUrl?: string | null,
  scratchPrefix = "art",
): Promise<{ localPath: string; isTemporary: boolean } | null> {
  const raw = artworkUrl?.trim();
  if (!raw) return null;

  if (raw.startsWith("/api/socials/media/")) {
    try {
      return await ensureLocalMediaFile(raw);
    } catch {
      return null;
    }
  }
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    try {
      const { buffer } = await safeExternalFetchBuffer(raw, {
        timeoutMs: 12_000,
        maxBytes: 15 * 1024 * 1024,
      });
      const scratchPath = join(getScratchDir(), `${scratchPrefix}-${randomUUID()}.png`);
      writeFileSync(scratchPath, buffer);
      return { localPath: scratchPath, isTemporary: true };
    } catch {
      return null;
    }
  }
  if (isWithinManagedMediaDirs(raw) && existsSync(raw)) {
    return { localPath: raw, isTemporary: false };
  }
  return resolvePublicWebAsset(raw);
}

/**
 * Extracts a single JPEG thumbnail from a local MP4 and uploads it to managed storage.
 */
export async function extractAndUploadThumbnail(params: {
  localMp4Path: string;
  seekSec: number;
  storageFileName: string;
  scaleFilter?: string;
  quality?: number;
  timeoutMs?: number;
}): Promise<{ storageKey: string; publicUrl: string } | null> {
  const outThumbPath = join(getScratchDir(), `thumb-${randomUUID()}.jpg`);
  try {
    const args = [
      "-y",
      "-v",
      "error",
      "-ss",
      Math.max(0, params.seekSec).toFixed(3),
      "-i",
      params.localMp4Path,
      "-frames:v",
      "1",
    ];
    if (params.scaleFilter) {
      args.push("-vf", params.scaleFilter);
    }
    args.push("-q:v", String(params.quality ?? 3), outThumbPath);

    await runFfmpeg(args, {
      timeoutMs: params.timeoutMs ?? 30_000,
      label: "FFmpeg thumbnail",
      maxStderrBytes: 16_000,
    });
    if (!existsSync(outThumbPath)) return null;
    const thumbKey = buildStorageKey("thumbs", params.storageFileName);
    const stored = await putMediaObject(thumbKey, outThumbPath, "image/jpeg");
    return { storageKey: stored.key, publicUrl: stored.publicUrl };
  } catch {
    return null;
  } finally {
    cleanupTempFiles([outThumbPath]);
  }
}
