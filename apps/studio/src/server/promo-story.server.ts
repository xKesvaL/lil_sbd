import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  buildDrawtextFontArg,
  resolveArtworkLocalPath,
  runFfmpeg,
  sanitizeMediaSlug,
  wrapBalancedTwoLines,
} from "./ffmpeg-utils.server";
import { buildStorageKey, getScratchDir, putMediaObject } from "./media-storage.server";
import { cleanupTempFiles, createSafeDrawtextFileArg } from "./security.server";

export type PromoStoryTheme = "dark_purple" | "minimal_dark" | "raw_violet";

export interface RenderPromoStoryInput {
  title: string;
  artists?: string[];
  bpm?: number | null;
  genreLabel?: string | null;
  brandWordmark?: string | null;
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
  const titleLines = wrapBalancedTwoLines(input.title.toUpperCase(), 20);
  const artistLine = (
    input.artists && input.artists.length > 0
      ? input.artists
      : [input.brandWordmark?.trim() || "NEW RELEASE"]
  )
    .join(" & ")
    .toUpperCase()
    .slice(0, 44);
  const bpmMeta = input.bpm ? `${Math.round(input.bpm)} BPM` : "";
  const genreMeta = (input.genreLabel ?? "").trim().toUpperCase().slice(0, 32);
  const footerLine = (input.footerText ?? "").trim().slice(0, 46);

  const artwork = await resolveArtworkLocalPath(input.artworkUrl, "story-art");
  const scratch = getScratchDir();
  const outPngPath = join(scratch, `promo-story-${randomUUID()}.png`);
  const drawtextTempFiles: string[] = [];

  const boldFontArg = buildDrawtextFontArg(true);
  const regFontArg = buildDrawtextFontArg(false);

  const artSize = theme.artSize;
  const artX = Math.round((1080 - artSize) / 2);
  const artY = 430;
  const borderPad = 6;

  // Build text & chrome draw commands (all kept inside IG Story safe zone: y=260..1680)
  const brandWordmark = (
    input.brandWordmark?.trim() ||
    input.artists?.[0]?.trim() ||
    ""
  )
    .toUpperCase()
    .slice(0, 28);
  const drawFilters: string[] = [
    ...(brandWordmark
      ? [
          `drawtext=${boldFontArg}${createSafeDrawtextFileArg(brandWordmark, drawtextTempFiles).arg}:fontcolor=${theme.accentHex}@0.88:fontsize=30:x=(w-text_w)/2:y=250`,
        ]
      : []),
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

  const metaLine = [bpmMeta, genreMeta].filter(Boolean).join("  •  ");
  if (metaLine) {
    postArtDrawFilters.push(
      `drawtext=${regFontArg}${createSafeDrawtextFileArg(metaLine, drawtextTempFiles).arg}:fontcolor=white@0.68:fontsize=26:x=(w-text_w)/2:y=${artistY + 58}`,
    );
  }

  // Clean bottom link pill above IG Story reply bar safe zone
  if (footerLine) {
    postArtDrawFilters.push(
      `drawtext=${boldFontArg}${createSafeDrawtextFileArg(footerLine, drawtextTempFiles).arg}:fontcolor=white:fontsize=30:box=1:boxcolor=0x160f2b@0.88:boxborderw=20:x=(w-text_w)/2:y=1615`,
    );
  }

  try {
    if (artwork) {
      // Composite blurred darkened artwork backdrop + centered crisp cover art + typography
      const filterComplex = [
        `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=42:6,eq=brightness=-0.16:saturation=0.85,drawbox=x=0:y=0:w=1080:h=1920:color=${theme.tintHex}@${theme.tintAlpha}:t=fill,${drawFilters.join(",")}[bg]`,
        `[0:v]scale=${artSize}:${artSize}:force_original_aspect_ratio=increase,crop=${artSize}:${artSize}[art]`,
        `[bg][art]overlay=x=${artX}:y=${artY},${postArtDrawFilters.join(",")}[out]`,
      ].join(";");

      await runFfmpeg(
        [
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
        ],
        { timeoutMs: 60_000, label: "FFmpeg story", maxStderrBytes: 16_000 },
      );
    } else {
      // Solid dark-purple fallback canvas if no artwork file is present
      const vf = [...drawFilters, ...postArtDrawFilters].join(",");
      await runFfmpeg(
        [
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
        ],
        { timeoutMs: 60_000, label: "FFmpeg story", maxStderrBytes: 16_000 },
      );
    }

    const cleanSlug = sanitizeMediaSlug(input.outputSlug, "promo-story", 40);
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
    cleanupTempFiles([
      ...drawtextTempFiles,
      outPngPath,
      ...(artwork?.isTemporary ? [artwork.localPath] : []),
    ]);
  }
}
