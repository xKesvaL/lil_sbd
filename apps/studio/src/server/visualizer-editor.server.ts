import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  EditPreset,
  PostEditRecipe,
  TrackAudioAnalysis,
  VisualizerTemplate,
} from "@lilsbd/db/schema";
import {
  buildDrawtextFontArg,
  buildMasterAudioFilter,
  extractAndUploadThumbnail,
  resolveArtworkLocalPath,
  runFfmpeg,
  sanitizeMediaSlug,
  wrapBalancedTwoLines,
} from "./ffmpeg-utils.server";
import { buildStorageKey, getScratchDir, putMediaObject } from "./media-storage.server";
import { cleanupTempFiles, createSafeDrawtextFileArg } from "./security.server";
import { planMusicalDropWindow } from "./video-editor.server";

export const VISUALIZER_TEMPLATES: Array<{
  id: VisualizerTemplate;
  label: string;
  description: string;
}> = [
  {
    id: "pulse_cover",
    label: "Pulse Cover",
    description: "Blurred cover backdrop, centered artwork, beat-flash & live violet spectrum",
  },
  {
    id: "vinyl_spin",
    label: "Vinyl Spin",
    description: "Rotating circular cover disc synced to tempo with clean waveform & progress bar",
  },
  {
    id: "kinetic_drop_card",
    label: "Pressing Sheet Card",
    description: "Editorial darkroom typography, hairline dividers, and centered audio waveform",
  },
];

export interface VisualizerRenderInput {
  masterAudioLocalPath: string;
  trackAnalysis: TrackAudioAnalysis;
  title: string;
  artistLine: string;
  genreLabel?: string | null;
  bpm?: number | null;
  badgeText?: string | null;
  hookOverlayText?: string | null;
  artworkUrl?: string | null;
  template: VisualizerTemplate;
  preset?: EditPreset;
  audioHeadroomDb?: number;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
  outputSlug: string;
  width?: number;
  height?: number;
  fps?: number;
}

export interface RenderedVisualizerResult {
  videoUrl: string;
  videoFileName: string;
  videoSizeBytes: number;
  thumbnailUrl: string | null;
  durationSec: number;
  recipe: PostEditRecipe;
}

/**
 * Picks the optimal musical drop window (default 14–22s) for a zero-footage audio visualizer.
 */
export function planVisualizerWindow(params: {
  trackAnalysis: TrackAudioAnalysis;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
}): {
  masterStartSec: number;
  masterEndSec: number;
  durationSec: number;
  dropRelTimesSec: number[];
} {
  const trackDur = Math.max(4, params.trackAnalysis.durationSec || 120);
  const structuralDrops = (params.trackAnalysis.drops ?? []).filter(
    (d) => (d.kind ?? "drop") === "drop",
  );
  const primaryDrop = structuralDrops[0] ?? params.trackAnalysis.drops?.[0] ?? null;

  let masterStartSec: number;
  let durationSec: number;

  if (
    typeof params.overrideMasterStartSec === "number" &&
    Number.isFinite(params.overrideMasterStartSec)
  ) {
    masterStartSec = Math.max(0, Math.min(Math.max(0, trackDur - 4), params.overrideMasterStartSec));
    const maxDur = Math.max(4, trackDur - masterStartSec);
    durationSec = Math.min(
      maxDur,
      Math.max(4, Math.min(35, params.overrideDurationSec ?? 18)),
    );
  } else if (primaryDrop) {
    const planned = planMusicalDropWindow({
      drop: primaryDrop,
      trackAnalysis: params.trackAnalysis,
      windowMin: 0,
      windowMax: trackDur,
      maxDurationSec: Math.max(8, Math.min(28, params.overrideDurationSec ?? 20)),
      minDurationSec: 8,
    });
    masterStartSec = planned.masterStartSec;
    durationSec = Math.min(
      Math.max(4, trackDur - masterStartSec),
      Math.max(4, Math.min(35, params.overrideDurationSec ?? planned.durationSec)),
    );
  } else {
    durationSec = Math.min(trackDur, Math.max(4, Math.min(35, params.overrideDurationSec ?? 16)));
    masterStartSec = Math.max(0, Math.min(trackDur - durationSec, trackDur * 0.25));
  }

  const masterEndSec = Number(Math.min(trackDur, masterStartSec + durationSec).toFixed(3));
  const finalDur = Number(Math.max(0.5, masterEndSec - masterStartSec).toFixed(3));

  const dropRelTimesSec = (params.trackAnalysis.drops ?? [])
    .filter((d) => d.dropImpactSec >= masterStartSec + 0.2 && d.dropImpactSec <= masterEndSec - 0.3)
    .map((d) => Number((d.dropImpactSec - masterStartSec).toFixed(3)))
    .slice(0, 6);

  return {
    masterStartSec: Number(masterStartSec.toFixed(3)),
    masterEndSec,
    durationSec: finalDur,
    dropRelTimesSec,
  };
}

/**
 * Creates a single pre-masked circular vinyl disc PNG (fast 1-frame FFmpeg pass)
 * so the main render can rotate it at 30fps without per-frame `geq` overhead.
 */
async function createCircularDiscPng(
  sourceArtworkPath: string,
  sizePx: number,
  outputPath: string,
): Promise<void> {
  const half = Math.floor(sizePx / 2);
  const outerR2 = Math.pow(half - 4, 2);
  const innerR2 = Math.pow(Math.round(sizePx * 0.085), 2);
  await runFfmpeg(
    [
      "-y",
      "-v",
      "error",
      "-i",
      sourceArtworkPath,
      "-vf",
      `scale=${sizePx}:${sizePx}:force_original_aspect_ratio=increase,crop=${sizePx}:${sizePx},format=rgba,` +
        `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(pow(X-${half},2)+pow(Y-${half},2),${outerR2})*gte(pow(X-${half},2)+pow(Y-${half},2),${innerR2}),255,0)'`,
      "-frames:v",
      "1",
      outputPath,
    ],
    { timeoutMs: 30_000, label: "FFmpeg visualizer disc", maxStderrBytes: 20_000 },
  );
}

/**
 * Builds the pure FFmpeg filter_complex string for any of the 3 zero-footage visualizer templates.
 * Exported for deterministic unit testing.
 */
export function buildVisualizerFilterComplex(params: {
  template: VisualizerTemplate;
  hasArtworkInput: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  bpm: number;
  dropRelTimesSec: number[];
  title: string;
  artistLine: string;
  metaLine: string;
  badgeText: string;
  hookText: string;
  drawtextTempFiles: string[];
}): { filterComplex: string; videoMapLabel: string } {
  const {
    template,
    hasArtworkInput,
    width,
    height,
    fps,
    durationSec,
    bpm,
    dropRelTimesSec,
    title,
    artistLine,
    metaLine,
    badgeText,
    hookText,
    drawtextTempFiles,
  } = params;

  const scaleFactor = width / 1080;
  const px = (n: number) => Math.max(2, Math.round(n * scaleFactor));
  const boldFontArg = buildDrawtextFontArg(true);
  const regFontArg = buildDrawtextFontArg(false);

  const flashTerms = dropRelTimesSec.map((t0) => {
    const t1 = (t0 + 0.25).toFixed(3);
    return `between(t,${t0.toFixed(3)},${t1})*0.16*exp(-12*(t-${t0.toFixed(3)}))`;
  });
  const flashFilter =
    flashTerms.length > 0 ? `eq=brightness='${flashTerms.join("+")}':eval=frame,` : "";

  const titleLines = wrapBalancedTwoLines(title.toUpperCase(), 20);
  const hookLines = hookText ? wrapBalancedTwoLines(hookText, 28) : [];

  const textFilters: string[] = [];

  // Optional top badge pill or hook text inside Reels/TikTok/Shorts safe zone
  if (hookLines.length > 0) {
    const hookFontSize = px(hookLines.length > 1 ? 38 : 44);
    const hookStep = Math.round(hookFontSize * 1.38);
    hookLines.forEach((line, idx) => {
      textFilters.push(
        `drawtext=${boldFontArg}${createSafeDrawtextFileArg(line, drawtextTempFiles).arg}:fontcolor=white:fontsize=${hookFontSize}:` +
          `box=1:boxcolor=0x160f2b@0.86:boxborderw=${px(16)}:x=(w-text_w)/2:y=${px(265) + idx * hookStep}`,
      );
    });
  } else if (badgeText) {
    textFilters.push(
      `drawtext=${boldFontArg}${createSafeDrawtextFileArg(badgeText.toUpperCase(), drawtextTempFiles).arg}:fontcolor=white:fontsize=${px(30)}:` +
        `box=1:boxcolor=0x6d28d9@0.92:boxborderw=${px(16)}:x=(w-text_w)/2:y=${px(280)}`,
    );
  }

  const titleBaseY = template === "kinetic_drop_card" ? px(560) : px(1200);
  const titleFontSize = px(titleLines.length > 1 ? 52 : 60);
  const titleStep = Math.round(titleFontSize * 1.26);
  titleLines.forEach((line, idx) => {
    textFilters.push(
      `drawtext=${boldFontArg}${createSafeDrawtextFileArg(line, drawtextTempFiles).arg}:fontcolor=white:fontsize=${titleFontSize}:` +
        `shadowcolor=black@0.7:shadowx=0:shadowy=${px(3)}:x=(w-text_w)/2:y=${titleBaseY + idx * titleStep}`,
    );
  });

  const artistY = titleBaseY + Math.max(1, titleLines.length) * titleStep + px(16);
  if (artistLine) {
    textFilters.push(
      `drawtext=${regFontArg}${createSafeDrawtextFileArg(artistLine.toUpperCase(), drawtextTempFiles).arg}:fontcolor=0xc4b5fd:fontsize=${px(30)}:x=(w-text_w)/2:y=${artistY}`,
    );
  }
  if (metaLine) {
    textFilters.push(
      `drawtext=${regFontArg}${createSafeDrawtextFileArg(metaLine, drawtextTempFiles).arg}:fontcolor=white@0.72:fontsize=${px(24)}:x=(w-text_w)/2:y=${artistY + px(48)}`,
    );
  }

  // Animated progress bar along lower safe zone (y = 1620)
  const barW = px(760);
  const barH = px(6);
  const barX = Math.round((width - barW) / 2);
  const barY = px(1620);
  const safeDur = Math.max(0.5, durationSec).toFixed(3);
  textFilters.push(
    `drawbox=x=${barX}:y=${barY}:w=${barW}:h=${barH}:color=0xffffff@0.18:t=fill`,
    `drawbox=x=${barX}:y=${barY}:w='max(4,trunc(${barW}*min(1,t/${safeDur})))':h=${barH}:color=0x8b5cf6@0.95:t=fill`,
  );

  const stages: string[] = [];

  if (template === "kinetic_drop_card") {
    const waveW = px(900);
    const waveH = px(250);
    const waveX = Math.round((width - waveW) / 2);
    const waveY = px(880);
    const ruleX = px(90);
    const ruleW = width - ruleX * 2;

    stages.push(
      `color=c=0x140e24:s=${width}x${height}:r=${fps}:d=${safeDur},` +
        `drawbox=x=${ruleX}:y=${px(460)}:w=${ruleW}:h=2:color=0xa78bfa@0.28:t=fill,` +
        `drawbox=x=${ruleX}:y=${px(1200)}:w=${ruleW}:h=2:color=0xa78bfa@0.28:t=fill,` +
        `drawbox=x=${ruleX}:y=${px(850)}:w=${ruleW}:h=${px(310)}:color=0x0b0714@0.85:t=fill[bg]`,
      `[0:a]showwaves=s=${waveW}x${waveH}:mode=cline:colors=0x8b5cf6|0xe9d5ff:rate=${fps}:scale=sqrt,format=rgba[wave]`,
      `[bg][wave]overlay=x=${waveX}:y=${waveY}:shortest=1,` +
        `${flashFilter}` +
        `${textFilters.join(",")},format=yuv420p[outv]`,
    );
    return { filterComplex: stages.join(";"), videoMapLabel: "[outv]" };
  }

  if (template === "vinyl_spin") {
    const discSize = px(680);
    const discX = Math.round((width - discSize) / 2);
    const discY = px(440);
    const waveW = px(760);
    const waveH = px(130);
    const waveX = Math.round((width - waveW) / 2);
    const waveY = px(1435);
    const angularSpeed = Number(Math.max(0.6, Math.min(2.4, bpm / 110)).toFixed(3));

    stages.push(
      `color=c=0x110b1f:s=${width}x${height}:r=${fps}:d=${safeDur},vignette=a=0.65[bg]`,
    );
    if (hasArtworkInput) {
      stages.push(
        `[1:v]fps=${fps},format=rgba,rotate=a='t*${angularSpeed}':ow=${discSize}:oh=${discSize}:c=0x00000000:bilinear=1[disc]`,
        `[bg][disc]overlay=x=${discX}:y=${discY}:shortest=1[stage1]`,
      );
    } else {
      stages.push(
        `[bg]drawbox=x=${discX}:y=${discY}:w=${discSize}:h=${discSize}:color=0x1e1438@0.95:t=fill,` +
          `drawbox=x=${discX}:y=${discY}:w=${discSize}:h=${discSize}:color=0x8b5cf6@0.6:t=4[stage1]`,
      );
    }
    stages.push(
      `[0:a]showwaves=s=${waveW}x${waveH}:mode=cline:colors=0xa78bfa|0xffffff:rate=${fps}:scale=sqrt,format=rgba[wave]`,
      `[stage1][wave]overlay=x=${waveX}:y=${waveY}:shortest=1,` +
        `${flashFilter}` +
        `${textFilters.join(",")},format=yuv420p[outv]`,
    );
    return { filterComplex: stages.join(";"), videoMapLabel: "[outv]" };
  }

  // Default: pulse_cover
  const artSize = px(680);
  const artX = Math.round((width - artSize) / 2);
  const artY = px(445);
  const borderPad = px(6);
  const waveW = px(780);
  const waveH = px(140);
  const waveX = Math.round((width - waveW) / 2);
  const waveY = px(1430);

  if (hasArtworkInput) {
    // Compute the expensive boxblur + artwork composite ONCE on a single still frame,
    // then loop the composited frame at target fps (~5-10x faster than per-frame boxblur).
    stages.push(
      `[1:v]split=2[art_bg_in][art_fg_in]`,
      `[art_bg_in]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},` +
        `boxblur=36:5,eq=brightness=-0.16:saturation=0.88,` +
        `drawbox=x=0:y=0:w=${width}:h=${height}:color=0x120a24@0.64:t=fill,` +
        `drawbox=x=${artX - borderPad}:y=${artY - borderPad}:w=${artSize + borderPad * 2}:h=${artSize + borderPad * 2}:color=0x8b5cf6@0.75:t=fill[bg]`,
      `[art_fg_in]scale=${artSize}:${artSize}:force_original_aspect_ratio=increase,crop=${artSize}:${artSize}[art]`,
      `[bg][art]overlay=x=${artX}:y=${artY},loop=loop=-1:size=1:start=0,fps=${fps},trim=duration=${safeDur},setpts=PTS-STARTPTS[stage1]`,
    );
  } else {
    stages.push(
      `color=c=0x140d26:s=${width}x${height}:r=${fps}:d=${safeDur},vignette=a=0.55,` +
        `drawbox=x=${artX}:y=${artY}:w=${artSize}:h=${artSize}:color=0x1f143b@0.9:t=fill,` +
        `drawbox=x=${artX}:y=${artY}:w=${artSize}:h=${artSize}:color=0x8b5cf6@0.65:t=4[stage1]`,
    );
  }

  stages.push(
    `[0:a]showwaves=s=${waveW}x${waveH}:mode=cline:colors=0xa78bfa|0xf5f3ff:rate=${fps}:scale=sqrt,format=rgba[wave]`,
    `[stage1][wave]overlay=x=${waveX}:y=${waveY}:shortest=1,` +
      `${flashFilter}` +
      `${textFilters.join(",")},format=yuv420p[outv]`,
  );

  return { filterComplex: stages.join(";"), videoMapLabel: "[outv]" };
}

/**
 * Renders a complete 1080x1920 9:16 audio-reactive vertical video directly from a track's
 * master audio + cover artwork (zero raw video footage required) and uploads both the
 * rendered MP4 and JPEG cover thumbnail to managed media storage.
 */
export async function renderAudioVisualizerVideo(
  input: VisualizerRenderInput,
): Promise<RenderedVisualizerResult> {
  const width = input.width ?? 1080;
  const height = input.height ?? 1920;
  const fps = input.fps ?? 30;
  const preset: EditPreset = input.preset ?? "punchy";
  const headroomDb = Math.max(-6, Math.min(0, input.audioHeadroomDb ?? -1.5));

  const planned = planVisualizerWindow({
    trackAnalysis: input.trackAnalysis,
    overrideMasterStartSec: input.overrideMasterStartSec,
    overrideDurationSec: input.overrideDurationSec,
  });

  const scratch = getScratchDir();
  const outMp4Path = join(scratch, `visualizer-${randomUUID()}.mp4`);
  const discPngPath = join(scratch, `visualizer-disc-${randomUUID()}.png`);
  const drawtextTempFiles: string[] = [];

  const artwork = await resolveArtworkLocalPath(input.artworkUrl, "vis-art");
  let imageInputPath: string | null = null;

  try {
    if (artwork && input.template !== "kinetic_drop_card") {
      if (input.template === "vinyl_spin") {
        const discSize = Math.max(120, Math.round((680 * width) / 1080));
        await createCircularDiscPng(artwork.localPath, discSize, discPngPath);
        imageInputPath = discPngPath;
      } else {
        imageInputPath = artwork.localPath;
      }
    }

    const bpm = Math.round(input.bpm || input.trackAnalysis.bpm || 128);
    const genreUpper = (input.genreLabel ?? "").trim().toUpperCase().slice(0, 28);
    const metaLine = [bpm ? `${bpm} BPM` : "", genreUpper].filter(Boolean).join("  •  ");

    const { filterComplex, videoMapLabel } = buildVisualizerFilterComplex({
      template: input.template,
      hasArtworkInput: Boolean(imageInputPath),
      width,
      height,
      fps,
      durationSec: planned.durationSec,
      bpm,
      dropRelTimesSec: planned.dropRelTimesSec,
      title: input.title,
      artistLine: input.artistLine,
      metaLine,
      badgeText: input.badgeText?.trim() || "OUT NOW",
      hookText: input.hookOverlayText?.trim() || "",
      drawtextTempFiles,
    });

    const audioFilter = buildMasterAudioFilter(headroomDb, planned.durationSec, 0.08, 0.15);

    const ffmpegArgs: string[] = [
      "-y",
      "-v",
      "error",
      "-ss",
      planned.masterStartSec.toFixed(3),
      "-t",
      planned.durationSec.toFixed(3),
      "-i",
      input.masterAudioLocalPath,
    ];

    if (imageInputPath) {
      if (input.template === "vinyl_spin") {
        ffmpegArgs.push("-loop", "1", "-t", planned.durationSec.toFixed(3), "-i", imageInputPath);
      } else {
        // pulse_cover composites & blurs once on a single still frame before looping inside filter_complex
        ffmpegArgs.push("-i", imageInputPath);
      }
    }

    ffmpegArgs.push(
      "-filter_complex",
      filterComplex,
      "-map",
      videoMapLabel,
      "-map",
      "0:a",
      "-af",
      audioFilter,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(fps),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-shortest",
      "-movflags",
      "+faststart",
      outMp4Path,
    );

    await runFfmpeg(ffmpegArgs, {
      timeoutMs: 180_000,
      label: "FFmpeg visualizer",
      maxStderrBytes: 20_000,
    });

    const cleanSlug = sanitizeMediaSlug(input.outputSlug, "visualizer", 40);
    const videoFileName = `${cleanSlug}-${input.template}.mp4`;
    const videoKey = buildStorageKey("rendered", videoFileName);
    const thumbSeek = planned.dropRelTimesSec[0]
      ? Math.max(0.2, Math.min(planned.durationSec - 0.3, planned.dropRelTimesSec[0] + 0.15))
      : Math.max(0.2, planned.durationSec * 0.3);

    const [storedVideo, storedThumb] = await Promise.all([
      putMediaObject(videoKey, outMp4Path, "video/mp4"),
      extractAndUploadThumbnail({
        localMp4Path: outMp4Path,
        seekSec: thumbSeek,
        storageFileName: `${cleanSlug}-${input.template}.jpg`,
        scaleFilter: "scale=540:-2:flags=lanczos",
        quality: 3,
      }),
    ]);
    const thumbnailUrl = storedThumb?.publicUrl ?? null;

    const recipe: PostEditRecipe = {
      mode: "single_take",
      preset,
      visualizerTemplate: input.template,
      masterStartSec: planned.masterStartSec,
      masterEndSec: planned.masterEndSec,
      audioHeadroomDb: headroomDb,
      burnHookOverlay: Boolean(input.hookOverlayText?.trim()),
      hookOverlayText: input.hookOverlayText?.trim() || undefined,
      segments: [],
      fxEvents: planned.dropRelTimesSec.map((t) => ({
        timeSec: t,
        type: "drop_flash",
        intensity: 1,
      })),
      vaultSource: {
        kind: "visualizer",
        brollClipIds: [],
      },
    };

    return {
      videoUrl: storedVideo.publicUrl,
      videoFileName,
      videoSizeBytes: storedVideo.sizeBytes,
      thumbnailUrl,
      durationSec: planned.durationSec,
      recipe,
    };
  } finally {
    cleanupTempFiles([
      ...drawtextTempFiles,
      outMp4Path,
      discPngPath,
      ...(artwork?.isTemporary ? [artwork.localPath] : []),
    ]);
  }
}
