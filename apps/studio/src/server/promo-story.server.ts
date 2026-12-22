import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildStorageKey,
  ensureLocalMediaFile,
  getScratchDir,
  putMediaObject,
} from "./media-storage.server";
import {
  cleanupTempFiles,
  createSafeDrawtextFileArg,
  escapeFfmpegFilterPath,
  isWithinManagedMediaDirs,
  safeExternalFetchBuffer,
} from "./security.server";
import { resolvePublicWebAsset } from "./web-assets.server";

export type PromoStoryTheme = "dark_purple" | "minimal_dark" | "raw_violet";

export interface RenderPromoStoryInput {
  title: string;
  artists?: string[];
  bpm?: number | null;
  badgeText: string;
  footerText?: string;
  artworkUrl?: string | null;
  themeVariant?: PromoStoryTheme;
  outputSlug: string;
}

export interface RenderedPromoStory {
  storageKey: string;
  publicUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  badgeText: string;
  themeVariant: PromoStoryTheme;
}

function wrapLines(rawText: string, maxCharsPerLine: number): string[] {
  const clean = rawText.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 72);
  if (!clean) return [];
  if (clean.length <= maxCharsPerLine) return [clean];

  const words = clean.split(" ");
  if (words.length <= 1) return [clean];

  const targetMid = Math.ceil(clean.length / 2);
  let bestSplit = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const leftLen = words.slice(0, i).join(" ").length;
    const diff = Math.abs(leftLen - targetMid);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i;
    }
  }

  return [words.slice(0, bestSplit).join(" "), words.slice(bestSplit).join(" ")].filter(Boolean);
}

function findStoryFont(bold = true): string | null {
  const candidates = bold
    ? [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/segoeuib.ttf",
      ]
    : [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
      ];

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function runFfmpegStory(args: string[], timeoutMs = 60_000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", ["-protocol_whitelist", "file,pipe", ...args], {
      windowsHide: true,
    });
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, timeoutMs);

    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 16_000) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`FFmpeg story error: ${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error(`FFmpeg story timed out after ${Math.round(timeoutMs / 1000)}s`));
        return;
      }
      if (code !== 0) {
        rejectPromise(new Error(`FFmpeg story exited (${code}): ${stderr.slice(-500).trim()}`));
        return;
      }
      resolvePromise();
    });
  });
}

async function resolveArtworkLocalPath(
  artworkUrl?: string | null,
): Promise<{ localPath: string; isTemporary: boolean } | null> {
  const raw = artworkUrl?.trim();

  if (raw) {
    if (raw.startsWith("/api/socials/media/")) {
      try {
        return await ensureLocalMediaFile(raw);
      } catch {
        // fall through
      }
    } else if (raw.startsWith("http://") || raw.startsWith("https://")) {
      try {
        const { buffer } = await safeExternalFetchBuffer(raw, {
          timeoutMs: 12_000,
          maxBytes: 15 * 1024 * 1024,
        });
        const scratchPath = join(getScratchDir(), `story-art-${randomUUID()}.png`);
        writeFileSync(scratchPath, buffer);
        return { localPath: scratchPath, isTemporary: true };
      } catch {
        // fall through
      }
    } else if (isWithinManagedMediaDirs(raw) && existsSync(raw)) {
      return { localPath: raw, isTemporary: false };
    } else {
      const resolved = await resolvePublicWebAsset(raw);
      if (resolved) return resolved;
    }
  }

  // Fallback to default project artwork if available
  const fallback = await resolvePublicWebAsset("/covers/DEAD-OPS.png");
  if (fallback) return fallback;
  return null;
}

const STORY_THEMES: Record<
  PromoStoryTheme,
  {
    bgHex: string;
    tintHex: string;
    tintAlpha: number;
    frameHex: string;
    badgeBgHex: string;
    badgeTextHex: string;
    accentHex: string;
    artSize: number;
  }
> = {
  dark_purple: {
    bgHex: "0x0f091d",
    tintHex: "0x120a24",
    tintAlpha: 0.72,
    frameHex: "0x8b5cf6",
    badgeBgHex: "0x6d28d9",
    badgeTextHex: "0xffffff",
    accentHex: "0xc4b5fd",
    artSize: 780,
  },
  minimal_dark: {
    bgHex: "0x09080f",
    tintHex: "0x09080f",
    tintAlpha: 0.84,
    frameHex: "0x4c1d95",
    badgeBgHex: "0x1f1733",
    badgeTextHex: "0xe9d5ff",
    accentHex: "0xa78bfa",
    artSize: 800,
  },
  raw_violet: {
    bgHex: "0x160a2e",
    tintHex: "0x1c0b3a",
    tintAlpha: 0.64,
    frameHex: "0xa78bfa",
    badgeBgHex: "0x7c3aed",
    badgeTextHex: "0xffffff",
    accentHex: "0xddd6fe",
    artSize: 760,
  },
};

/**
 * Generates a crisp 1080×1920 9:16 Promo Story Card PNG using native FFmpeg
 * (dark-purple Lil SBD aesthetic, Instagram Story safe-zone compliant).
 */
export async function renderPromoStoryCard(
  input: RenderPromoStoryInput,
): Promise<RenderedPromoStory> {
  const themeVariant: PromoStoryTheme = input.themeVariant ?? "dark_purple";
  const theme = STORY_THEMES[themeVariant] ?? STORY_THEMES.dark_purple;
  const badgeText = (input.badgeText || "OUT NOW").trim().toUpperCase().slice(0, 28);
  const titleLines = wrapLines(input.title.toUpperCase(), 20);
  const artistLine = (input.artists && input.artists.length > 0 ? input.artists : ["LIL SBD"])
    .join(" & ")
    .toUpperCase()
    .slice(0, 44);
  const bpmMeta = input.bpm ? `${Math.round(input.bpm)} BPM` : "";
  const footerLine = (input.footerText || "lilsbd.com").trim().slice(0, 46);

  const artwork = await resolveArtworkLocalPath(input.artworkUrl);
  const scratch = getScratchDir();
  const outPngPath = join(scratch, `promo-story-${randomUUID()}.png`);
  const drawtextTempFiles: string[] = [];

  const boldFont = findStoryFont(true);
  const regFont = findStoryFont(false) ?? boldFont;
  const boldFontArg = boldFont ? `fontfile='${escapeFfmpegFilterPath(boldFont)}':` : "";
  const regFontArg = regFont ? `fontfile='${escapeFfmpegFilterPath(regFont)}':` : "";

  const artSize = theme.artSize;
  const artX = Math.round((1080 - artSize) / 2);
  const artY = 430;
  const borderPad = 6;

  // Build text & chrome draw commands (all kept inside IG Story safe zone: y=260..1680)
  const brandWordmark = (input.artists?.[0] || "LIL SBD").trim().toUpperCase().slice(0, 28);
  const drawFilters: string[] = [
    // Subtle top brand wordmark inside safe zone
    `drawtext=${boldFontArg}${createSafeDrawtextFileArg(brandWordmark, drawtextTempFiles).arg}:fontcolor=${theme.accentHex}@0.88:fontsize=30:x=(w-text_w)/2:y=250`,
    // Release badge pill
    `drawtext=${boldFontArg}${createSafeDrawtextFileArg(badgeText, drawtextTempFiles).arg}:fontcolor=${theme.badgeTextHex}:fontsize=36:box=1:boxcolor=${theme.badgeBgHex}@0.95:boxborderw=22:x=(w-text_w)/2:y=325`,
    // Subtle violet border behind cover artwork
    `drawbox=x=${artX - borderPad}:y=${artY - borderPad}:w=${artSize + borderPad * 2}:h=${artSize + borderPad * 2}:color=${theme.frameHex}@0.65:t=fill`,
  ];

  const titleStartY = artY + artSize + 68;
  const titleFontSize = titleLines.length > 1 ? 54 : 62;
  const titleStep = Math.round(titleFontSize * 1.28);

  const postArtDrawFilters: string[] = [];
  titleLines.forEach((line, idx) => {
    postArtDrawFilters.push(
      `drawtext=${boldFontArg}${createSafeDrawtextFileArg(line, drawtextTempFiles).arg}:fontcolor=white:fontsize=${titleFontSize}:shadowcolor=black@0.65:shadowx=0:shadowy=4:x=(w-text_w)/2:y=${titleStartY + idx * titleStep}`,
    );
  });

  const artistY = titleStartY + Math.max(1, titleLines.length) * titleStep + 18;
  postArtDrawFilters.push(
    `drawtext=${regFontArg}${createSafeDrawtextFileArg(artistLine, drawtextTempFiles).arg}:fontcolor=${theme.accentHex}:fontsize=34:x=(w-text_w)/2:y=${artistY}`,
  );

  const metaLine = bpmMeta ? `${bpmMeta}  •  UPTEMPO HARDCORE` : "UPTEMPO HARDCORE";
  postArtDrawFilters.push(
    `drawtext=${regFontArg}${createSafeDrawtextFileArg(metaLine, drawtextTempFiles).arg}:fontcolor=white@0.68:fontsize=26:x=(w-text_w)/2:y=${artistY + 58}`,
  );

  // Clean bottom link pill above IG Story reply bar safe zone
  postArtDrawFilters.push(
    `drawtext=${boldFontArg}${createSafeDrawtextFileArg(footerLine, drawtextTempFiles).arg}:fontcolor=white:fontsize=30:box=1:boxcolor=0x160f2b@0.88:boxborderw=20:x=(w-text_w)/2:y=1615`,
  );

  try {
    if (artwork) {
      // Composite blurred darkened artwork backdrop + centered crisp cover art + typography
      const filterComplex = [
        `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=42:6,eq=brightness=-0.16:saturation=0.85,drawbox=x=0:y=0:w=1080:h=1920:color=${theme.tintHex}@${theme.tintAlpha}:t=fill,${drawFilters.join(",")}[bg]`,
        `[0:v]scale=${artSize}:${artSize}:force_original_aspect_ratio=increase,crop=${artSize}:${artSize}[art]`,
        `[bg][art]overlay=x=${artX}:y=${artY},${postArtDrawFilters.join(",")}[out]`,
      ].join(";");

      await runFfmpegStory([
        "-y",
        "-v",
        "error",
        "-i",
        artwork.localPath,
        "-filter_complex",
        filterComplex,
        "-map",
        "[out]",
        "-frames:v",
        "1",
        outPngPath,
      ]);
    } else {
      // Solid dark-purple fallback canvas if no artwork file is present
      const vf = [...drawFilters, ...postArtDrawFilters].join(",");
      await runFfmpegStory([
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=${theme.bgHex}:s=1080x1920:d=1`,
        "-vf",
        vf,
        "-frames:v",
        "1",
        outPngPath,
      ]);
    }

    const cleanSlug =
      input.outputSlug
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .slice(0, 40) || "promo-story";

    const key = buildStorageKey("stories", `${cleanSlug}-story.png`);
    const stored = await putMediaObject(key, outPngPath, "image/png");

    return {
      storageKey: stored.key,
      publicUrl: stored.publicUrl,
      width: 1080,
      height: 1920,
      sizeBytes: stored.sizeBytes,
      badgeText,
      themeVariant,
    };
  } finally {
    cleanupTempFiles(drawtextTempFiles);
    if (existsSync(outPngPath)) {
      try {
        unlinkSync(outPngPath);
      } catch {
        // ignore
      }
    }
    if (artwork?.isTemporary && existsSync(artwork.localPath)) {
      try {
        unlinkSync(artwork.localPath);
      } catch {
        // ignore
      }
    }
  }
}
