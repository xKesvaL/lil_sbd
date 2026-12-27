import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type {
  ColorGradePreset,
  CoverFrameCandidate,
  EditPreset,
  EditRecipeFxEvent,
  EditRecipeSegment,
  PostEditRecipe,
  TrackAudioAnalysis,
  TrackDropSection,
} from "@lilsbd/db/schema";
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
} from "./security.server";

export interface SingleTakePlanInput {
  clipId: string;
  clipDurationSec: number;
  detectedOffsetSec: number;
  trackAnalysis: TrackAudioAnalysis;
  preset: EditPreset;
  colorGrade?: ColorGradePreset;
  audioHeadroomDb: number;
  burnHookOverlay?: boolean;
  hookOverlayText?: string;
  /** Optional user override from Quick Tweak */
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
}

const PRESET_FX_CONFIG: Record<
  EditPreset,
  {
    zoomAmp: number;
    dropZoomBoost: number;
    shakePx: number;
    flashBrightness: number;
    contrast: number;
    saturation: number;
    beatStrideInDrop: number; // trigger punch-zoom every N beats during drop
    maxBeatFx: number;
    baseOverscan: number;
    driftPx: number;
    buildupZoom: number;
    rollRad: number; // damped Dutch-tilt camera roll on impacts (radians)
    virtualPunchIn: number; // alternating wide/tight virtual lens reframing on single-take drops
    contrastPulse: number; // beat-synced lighting/contrast pump amplitude
    vignetteAngle: number; // subtle dark-edge club framing to de-emphasize static walls
  }
> = {
  subtle: {
    zoomAmp: 0.09,
    dropZoomBoost: 0.045,
    shakePx: 11,
    flashBrightness: 0.09,
    contrast: 1.06,
    saturation: 1.07,
    beatStrideInDrop: 4, // every bar
    maxBeatFx: 20,
    baseOverscan: 0.04,
    driftPx: 5,
    buildupZoom: 0.035,
    rollRad: 0,
    virtualPunchIn: 0,
    contrastPulse: 0.03,
    vignetteAngle: 0.45,
  },
  punchy: {
    // Matches & refines the kinetic intensity previously in "Hard"
    zoomAmp: 0.14,
    dropZoomBoost: 0.065,
    shakePx: 22,
    flashBrightness: 0.15,
    contrast: 1.1,
    saturation: 1.11,
    beatStrideInDrop: 2, // every half-bar on drops
    maxBeatFx: 24,
    baseOverscan: 0.08,
    driftPx: 10,
    buildupZoom: 0.06,
    rollRad: 0.024, // ~1.4 deg damped tilt kick on drops & highlights
    virtualPunchIn: 0.06,
    contrastPulse: 0.065,
    vignetteAngle: 0.6,
  },
  hard: {
    // High-energy kinetic camera motion designed to bring fixed-POV apartment footage to life
    zoomAmp: 0.19,
    dropZoomBoost: 0.09,
    shakePx: 34,
    flashBrightness: 0.21,
    contrast: 1.13,
    saturation: 1.14,
    beatStrideInDrop: 2, // every half-bar in drops + bar-synced light pump & lens cuts
    maxBeatFx: 30,
    baseOverscan: 0.125,
    driftPx: 15,
    buildupZoom: 0.09,
    rollRad: 0.046, // ~2.6 deg alternating damped Dutch-tilt kick
    virtualPunchIn: 0.12, // crisp virtual 2-lens wide/tight framing toggle on single-take drops
    contrastPulse: 0.12,
    vignetteAngle: 0.74,
  },
};

export interface MusicalDropWindow {
  masterStartSec: number;
  masterEndSec: number;
  durationSec: number;
  buildupSec: number;
  includesSecondHalf: boolean;
}

/**
 * Snaps a candidate clip end timestamp cleanly onto a musical phrase/bar boundary
 * (+0.15s tail so the final kick/crash doesn't clip abruptly), staying strictly inside [minEnd, maxEnd].
 */
function snapEndToMusicalPhrase(params: {
  rawEndSec: number;
  anchorSec: number;
  barSec: number;
  barsSec: number[];
  minEndSec: number;
  maxEndSec: number;
  preferFourBarPhrase?: boolean;
}): number {
  const { rawEndSec, anchorSec, barSec, barsSec, minEndSec, maxEndSec, preferFourBarPhrase } =
    params;
  const clampedRaw = Math.max(minEndSec, Math.min(maxEndSec, rawEndSec));
  if (barsSec.length === 0) return Number(clampedRaw.toFixed(2));

  const tailSec = 0.15;
  const searchLo = Math.max(minEndSec, clampedRaw - (preferFourBarPhrase ? barSec * 4.2 : 1.4));
  const searchHi = Math.min(maxEndSec - tailSec, clampedRaw + 0.9);

  const candidates = barsSec.filter((b) => b >= searchLo && b <= searchHi);
  if (candidates.length === 0) {
    return Number(clampedRaw.toFixed(2));
  }

  if (preferFourBarPhrase && barSec > 0.3) {
    // Prefer a clean 4-bar phrase boundary relative to the drop impact
    const phraseBars = candidates.filter((b) => {
      const barCount = Math.round((b - anchorSec) / barSec);
      return barCount >= 4 && barCount % 4 === 0;
    });
    if (phraseBars.length > 0) {
      const bestPhrase = phraseBars.reduce((best, b) =>
        Math.abs(b - clampedRaw) < Math.abs(best - clampedRaw) ? b : best,
      );
      return Number(Math.min(maxEndSec, bestPhrase + tailSec).toFixed(2));
    }
  }

  const nearestBar = candidates.reduce((best, b) =>
    Math.abs(b - clampedRaw) < Math.abs(best - clampedRaw) ? b : best,
  );
  return Number(Math.min(maxEndSec, nearestBar + tailSec).toFixed(2));
}

/**
 * Plans a musically complete, bar-aligned edit window for a Drop inside [windowMin, windowMax]:
 * - Starts ~2 bars before dropImpactSec (clamped to [2.0s, 4.0s] and snapped to a bar downbeat).
 * - Covers the FULL structural drop (including Part 2 / kick switches & post-fakeout slams) up to
 *   `maxDurationSec` (default 42s) instead of arbitrarily chopping drops short at 16–18s.
 * - Snaps the ending cleanly onto the drop's natural finish or a 4-bar phrase boundary.
 */
export function planMusicalDropWindow(params: {
  drop: TrackDropSection;
  trackAnalysis: TrackAudioAnalysis;
  windowMin: number;
  windowMax: number;
  maxDurationSec?: number;
  minDurationSec?: number;
}): MusicalDropWindow {
  const {
    drop,
    trackAnalysis,
    windowMin,
    windowMax,
    maxDurationSec = 42,
    minDurationSec = 8,
  } = params;

  const availableSpan = Math.max(0.5, windowMax - windowMin);
  const bpm = drop.bpm || trackAnalysis.bpm || 180;
  const barSec = (60 / Math.max(60, bpm)) * 4;
  const barsSec = trackAnalysis.barsSec ?? [];

  // 1. Bar-aligned buildup lead-in: target 2 bars before dropImpactSec, clamped to [2.0s, 4.0s]
  const idealBuildup = Math.max(2.0, Math.min(4.0, barSec * 2));
  let startSec = Math.max(windowMin, drop.dropImpactSec - idealBuildup);
  if (barsSec.length > 0) {
    const startBarCandidates = barsSec.filter(
      (b) => b >= windowMin && b <= drop.dropImpactSec - 1.2 && Math.abs(b - startSec) <= 0.6,
    );
    if (startBarCandidates.length > 0) {
      startSec = startBarCandidates.reduce((best, b) =>
        Math.abs(b - startSec) < Math.abs(best - startSec) ? b : best,
      );
    }
  }

  const maxAllowedEnd = Math.min(windowMax, startSec + Math.min(availableSpan, maxDurationSec));
  const minAllowedEnd = Math.min(maxAllowedEnd, startSec + Math.min(availableSpan, minDurationSec));

  // 2. Natural drop finish (covers Part 1 + any Part 2 / kick switch inside the structural drop)
  const dropNaturalEnd = Math.max(drop.dropImpactSec + 8, drop.endSec);
  const innerHighlights = trackAnalysis.drops.filter(
    (h) =>
      (h.kind ?? "drop") !== "drop" &&
      h.dropImpactSec >= drop.dropImpactSec + 3.0 &&
      h.dropImpactSec <= dropNaturalEnd - 1.5,
  );

  let endSec: number;
  if (dropNaturalEnd <= maxAllowedEnd + 0.8) {
    // Full drop fits cleanly inside our duration & footage bounds -> include ALL of it!
    endSec = snapEndToMusicalPhrase({
      rawEndSec: Math.min(maxAllowedEnd, dropNaturalEnd),
      anchorSec: drop.dropImpactSec,
      barSec,
      barsSec,
      minEndSec: minAllowedEnd,
      maxEndSec: maxAllowedEnd,
      preferFourBarPhrase: false,
    });
  } else {
    // Extra-long drop (> 42s or longer than clip): snap cleanly to a 4-bar phrase boundary,
    // avoiding cutting off right after a late kick switch just started.
    let targetEnd = maxAllowedEnd;
    const lateSwitch = innerHighlights.find(
      (h) => h.dropImpactSec >= targetEnd - 3.2 && h.dropImpactSec < targetEnd,
    );
    if (lateSwitch && lateSwitch.dropImpactSec - startSec >= 16) {
      targetEnd = lateSwitch.dropImpactSec - 0.1;
    }
    endSec = snapEndToMusicalPhrase({
      rawEndSec: targetEnd,
      anchorSec: drop.dropImpactSec,
      barSec,
      barsSec,
      minEndSec: minAllowedEnd,
      maxEndSec: maxAllowedEnd,
      preferFourBarPhrase: true,
    });
  }

  // If footage ended early so startSec..endSec got tight, shift startSec earlier inside [windowMin, ...] if possible
  const finalDur = Math.max(0.5, endSec - startSec);
  if (finalDur < minDurationSec && availableSpan >= minDurationSec) {
    startSec = Math.max(windowMin, endSec - minDurationSec);
  }

  const lastInnerHighlight = innerHighlights[innerHighlights.length - 1];
  const includesSecondHalf =
    endSec >= dropNaturalEnd - 1.5 ||
    (lastInnerHighlight ? endSec >= lastInnerHighlight.dropImpactSec + 5 : false);

  return {
    masterStartSec: Number(startSec.toFixed(2)),
    masterEndSec: Number(endSec.toFixed(2)),
    durationSec: Number(Math.max(0.5, endSec - startSec).toFixed(2)),
    buildupSec: Number(Math.max(0, drop.dropImpactSec - startSec).toFixed(2)),
    includesSecondHalf,
  };
}

/**
 * Deterministically plans the optimal buildup -> full drop trim window and beat-synced
 * FX event timeline for a single-take vertical video.
 */
export function buildSingleTakeEditRecipe(input: SingleTakePlanInput): PostEditRecipe {
  const {
    clipId,
    clipDurationSec,
    detectedOffsetSec,
    trackAnalysis,
    preset,
    audioHeadroomDb,
    burnHookOverlay = false,
    hookOverlayText,
  } = input;

  // Overlap window in master track coordinates where BOTH raw clip and master track exist
  const validMasterMin = Math.max(0, detectedOffsetSec);
  const validMasterMax = Math.min(
    trackAnalysis.durationSec,
    detectedOffsetSec + Math.max(0.5, clipDurationSec),
  );
  const availableOverlap = Math.max(0.5, validMasterMax - validMasterMin);

  const structuralDrops = trackAnalysis.drops.filter(
    (d) => (d.kind ?? "drop") === "drop",
  );
  const highlights = trackAnalysis.drops.filter((d) => (d.kind ?? "drop") !== "drop");

  // Prefer a true Drop, then any Highlight inside the available overlap window
  const overlappingDrop =
    structuralDrops.find(
      (d) =>
        d.dropImpactSec >= validMasterMin + 1.0 &&
        d.dropImpactSec <= validMasterMax - 3.0,
    ) ??
    highlights.find(
      (d) =>
        d.dropImpactSec >= validMasterMin + 1.0 &&
        d.dropImpactSec <= validMasterMax - 3.0,
    );

  let masterStartSec: number;
  let desiredDuration: number;

  if (
    input.overrideMasterStartSec !== undefined &&
    Number.isFinite(input.overrideMasterStartSec)
  ) {
    const matchedDrop =
      structuralDrops.find(
        (d) =>
          d.dropImpactSec >= input.overrideMasterStartSec! - 1 &&
          d.dropImpactSec <= input.overrideMasterStartSec! + 6,
      ) ?? overlappingDrop;
    const autoDur =
      matchedDrop && input.overrideDurationSec === undefined
        ? planMusicalDropWindow({
            drop: matchedDrop,
            trackAnalysis,
            windowMin: Math.max(validMasterMin, input.overrideMasterStartSec),
            windowMax: validMasterMax,
            maxDurationSec: 42,
          }).durationSec
        : availableOverlap > 28
          ? 24
          : availableOverlap;
    desiredDuration = Math.min(
      availableOverlap,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? autoDur)),
    );
    masterStartSec = Math.max(
      validMasterMin,
      Math.min(validMasterMax - desiredDuration, input.overrideMasterStartSec),
    );
  } else if (overlappingDrop) {
    const planned = planMusicalDropWindow({
      drop: overlappingDrop,
      trackAnalysis,
      windowMin: validMasterMin,
      windowMax: validMasterMax,
      maxDurationSec: 42,
    });
    desiredDuration = Math.min(
      availableOverlap,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? planned.durationSec)),
    );
    masterStartSec = Math.max(
      validMasterMin + Math.min(0.4, Math.max(0, availableOverlap - desiredDuration)),
      Math.min(validMasterMax - desiredDuration, planned.masterStartSec),
    );
  } else {
    desiredDuration = Math.min(
      availableOverlap,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? (availableOverlap > 26 ? 20 : availableOverlap))),
    );
    if (availableOverlap > desiredDuration + 1.5) {
      const leadTrim = Math.min(1.5, (availableOverlap - desiredDuration) * 0.4);
      masterStartSec = validMasterMin + leadTrim;
    } else {
      masterStartSec = validMasterMin;
    }
  }

  const masterEndSec = Number(Math.min(validMasterMax, masterStartSec + desiredDuration).toFixed(3));
  const finalDuration = Math.max(0.5, masterEndSec - masterStartSec);
  const sourceStartSec = Number(Math.max(0, masterStartSec - detectedOffsetSec).toFixed(3));
  const sourceEndSec = Number(Math.min(clipDurationSec, sourceStartSec + finalDuration).toFixed(3));

  // Build beat-synced FX events in rendered output time (0 .. finalDuration)
  const fxCfg = PRESET_FX_CONFIG[preset] ?? PRESET_FX_CONFIG.punchy;
  const fxEvents: EditRecipeFxEvent[] = [];

  // 1a. Full Drop impacts: maximum flash + punch-zoom + shake
  for (const d of structuralDrops) {
    if (d.dropImpactSec < masterStartSec + 0.3 || d.dropImpactSec > masterEndSec - 0.5) continue;
    const rel = Number((d.dropImpactSec - masterStartSec).toFixed(3));
    fxEvents.push(
      { timeSec: rel, type: "drop_flash", intensity: 1.0 },
      { timeSec: rel, type: "punch_zoom", intensity: 1.0 },
      { timeSec: rel, type: "micro_shake", intensity: 1.0 },
    );
  }

  // 1b. Highlight moments (kick switches / kickrolls): crisp flash + strong punch-zoom + shake
  for (const hl of highlights) {
    if (hl.dropImpactSec < masterStartSec + 0.3 || hl.dropImpactSec > masterEndSec - 0.5) continue;
    const rel = Number((hl.dropImpactSec - masterStartSec).toFixed(3));
    const nearExisting = fxEvents.some((e) => Math.abs(e.timeSec - rel) < 0.25);
    if (nearExisting) continue;
    fxEvents.push(
      { timeSec: rel, type: "drop_flash", intensity: 0.78 },
      { timeSec: rel, type: "punch_zoom", intensity: 0.92 },
      { timeSec: rel, type: "micro_shake", intensity: 0.88 },
    );
  }

  // 2. Beat / bar-synced punch zooms & micro-shakes (capped at <= 26 events so FFmpeg expr stays compact & fast)
  const barsInWindow = trackAnalysis.barsSec.filter(
    (b) => b >= masterStartSec + 0.25 && b <= masterEndSec - 0.35,
  );
  const beatsInWindow = trackAnalysis.beatsSec.filter(
    (b) => b >= masterStartSec + 0.25 && b <= masterEndSec - 0.35,
  );

  const inDrop = (masterT: number) =>
    trackAnalysis.drops.some((d) => masterT >= d.dropImpactSec - 0.15 && masterT <= d.endSec + 0.2);

  const chosenTriggers: number[] = [];
  if (fxCfg.beatStrideInDrop <= 2 && beatsInWindow.length > 0) {
    for (let i = 0; i < beatsInWindow.length; i += 2) {
      const bt = beatsInWindow[i]!;
      if (inDrop(bt) || i % 4 === 0) {
        chosenTriggers.push(bt);
      }
    }
  } else {
    chosenTriggers.push(...barsInWindow);
  }

  // Scale beat-FX cap with clip length so Part 2 of a 30–42s full drop stays just as kinetic as Part 1
  const durScale = Math.max(1, finalDuration / 18);
  const maxBeatFx = Math.min(60, Math.round(fxCfg.maxBeatFx * durScale));
  let added = 0;
  let dropBarCounter = 0;
  for (const masterT of chosenTriggers) {
    if (added >= maxBeatFx) break;
    const rel = Number((masterT - masterStartSec).toFixed(3));
    const nearExisting = fxEvents.some((e) => Math.abs(e.timeSec - rel) < 0.18);
    if (nearExisting) continue;

    const strong = inDrop(masterT);
    fxEvents.push({
      timeSec: rel,
      type: "punch_zoom",
      intensity: strong ? (preset === "hard" ? 0.92 : 0.85) : 0.48,
    });
    if (strong) {
      fxEvents.push({
        timeSec: rel,
        type: "micro_shake",
        intensity: preset === "hard" ? 0.84 : 0.72,
      });
      // On Hard preset, add a crisp rhythmic bar-1 light pulse every 2nd drop bar (never a strobe)
      if (preset === "hard") {
        dropBarCounter++;
        const isBarDownbeat = barsInWindow.some((b) => Math.abs(b - masterT) < 0.08);
        if (isBarDownbeat && dropBarCounter % 2 === 1) {
          const nearFlash = fxEvents.some(
            (e) => e.type === "drop_flash" && Math.abs(e.timeSec - rel) < 0.85,
          );
          if (!nearFlash) {
            fxEvents.push({
              timeSec: rel,
              type: "drop_flash",
              intensity: 0.42,
            });
          }
        }
      }
    }
    added++;
  }

  fxEvents.sort((a, b) => a.timeSec - b.timeSec);

  return {
    mode: "single_take",
    preset,
    colorGrade: input.colorGrade ?? "clean_natural",
    masterStartSec: Number(masterStartSec.toFixed(3)),
    masterEndSec,
    audioHeadroomDb: Number(Math.max(-6, Math.min(0, audioHeadroomDb)).toFixed(2)),
    burnHookOverlay,
    hookOverlayText: hookOverlayText?.trim() || undefined,
    segments: [
      {
        clipId,
        sourceStartSec,
        sourceEndSec,
        masterStartSec: Number(masterStartSec.toFixed(3)),
      },
    ],
    fxEvents,
  };
}

/**
 * Splits a hook text line into at most 2 balanced lines for crisp 9:16 readability
 * so longer hooks never clip near the left/right edges of Reels/TikTok/Shorts.
 */
function wrapHookOverlayLines(rawText: string, maxCharsPerLine = 26): string[] {
  const clean = rawText.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 68);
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

function findDrawtextFontFile(): string | null {
  const candidates = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeui.ttf",
  ];
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  return null;
}

/**
 * Builds distinct, production-ready signature color-grade FFmpeg filters.
 * Each look creates an unmistakable, cohesive mood (visible after H.264 4:2:0 encoding)
 * while preserving natural skin readability.
 */
export function buildColorGradeFilters(
  colorGrade: ColorGradePreset | undefined,
  baseContrast: number,
  baseSaturation: number,
  brightnessExpr: string,
  contrastBoostExpr?: string,
): string[] {
  const grade: ColorGradePreset = colorGrade ?? "clean_natural";
  const formatContrast = (c: number) =>
    contrastBoostExpr ? `'${c}+${contrastBoostExpr}'` : String(c);

  switch (grade) {
    case "midnight_purple": {
      const c = Number((baseContrast * 1.06).toFixed(3));
      const s = Number((baseSaturation * 1.03).toFixed(3));
      return [
        `eq=contrast=${formatContrast(c)}:saturation=${s}:gamma=0.95:brightness='${brightnessExpr}':eval=frame`,
        `colorbalance=rs=0.022:gs=-0.032:bs=0.155:rm=0.008:gm=-0.026:bm=0.115:rh=-0.004:gh=-0.008:bh=0.048`,
      ];
    }
    case "club_tungsten": {
      const c = Number((baseContrast * 1.07).toFixed(3));
      const s = Number((baseSaturation * 1.02).toFixed(3));
      return [
        `eq=contrast=${formatContrast(c)}:saturation=${s}:gamma=0.93:brightness='${brightnessExpr}':eval=frame`,
        `colorbalance=rs=-0.018:gs=-0.010:bs=0.020:rm=0.044:gm=0.008:bm=-0.056:rh=0.068:gh=0.022:bh=-0.072`,
      ];
    }
    case "raw_hard": {
      const c = Number((baseContrast * 1.11).toFixed(3));
      const s = Number((baseSaturation * 0.78).toFixed(3));
      return [
        `eq=contrast=${formatContrast(c)}:saturation=${s}:gamma=0.94:brightness='${brightnessExpr}':eval=frame`,
        `colorbalance=rs=-0.022:gs=-0.004:bs=0.026:rm=-0.012:gm=0.000:bm=0.016:rh=0.006:gh=0.006:bh=0.010`,
        `unsharp=3:3:0.55:3:3:0.0`,
      ];
    }
    case "clean_natural":
    default:
      return [
        `eq=contrast=${formatContrast(baseContrast)}:saturation=${baseSaturation}:brightness='${brightnessExpr}':eval=frame`,
      ];
  }
}

/**
 * Builds the FFmpeg filtergraph expression for kinetic apartment-friendly camera motion:
 * - Subtle handheld breathing drift + pre-drop tension push-in
 * - Virtual 2-lens wide/tight framing cuts on single-take drops (Punchy / Hard)
 * - Beat-synced punch-zooms, damped kick shakes, and alternating Dutch-tilt camera roll kicks
 * - Drop flash, bass-reactive contrast pump, signature brand color grade, and club edge vignette
 */
export function buildSingleTakeFiltergraph(
  recipe: PostEditRecipe,
  options?: { width?: number; height?: number; fps?: number },
): {
  videoFilter: string;
  audioFilter: string;
  durationSec: number;
  tempFiles: string[];
} {
  const width = options?.width ?? 1080;
  const height = options?.height ?? 1920;
  const fps = options?.fps ?? 30;
  const cfg = PRESET_FX_CONFIG[recipe.preset] ?? PRESET_FX_CONFIG.punchy;
  const durationSec = Math.max(0.5, Number((recipe.masterEndSec - recipe.masterStartSec).toFixed(3)));

  // Scale pixel offsets proportionally to render resolution (so 360p previews match 1080p!)
  const resScale = width / 1080;

  // Build summed damped exponential expressions for zoom, shake, roll, and flash
  // Scale caps with clip length so full 30–42s two-part drops keep full FX energy through Part 2
  const fxDurScale = Math.max(1, durationSec / 18);
  const zoomEvents = recipe.fxEvents
    .filter((e) => e.type === "punch_zoom")
    .slice(0, Math.min(58, Math.round(30 * fxDurScale)));
  const shakeEvents = recipe.fxEvents
    .filter((e) => e.type === "micro_shake")
    .slice(0, Math.min(42, Math.round(22 * fxDurScale)));
  const flashEvents = recipe.fxEvents
    .filter((e) => e.type === "drop_flash")
    .slice(0, Math.min(20, Math.round(12 * fxDurScale)));

  // 1. Pre-drop buildup slow push-in leading right up to the primary drop impact
  const primaryDropFlash = flashEvents.find((e) => e.intensity >= 0.95 && e.timeSec >= 1.2);
  const buildupZoomTerms: string[] = [];
  if (primaryDropFlash && cfg.buildupZoom > 0) {
    const b1 = primaryDropFlash.timeSec;
    const b0 = Math.max(0, Number((b1 - 3.6).toFixed(3)));
    const bDur = Math.max(0.4, Number((b1 - b0).toFixed(3)));
    buildupZoomTerms.push(
      `between(t,${b0.toFixed(3)},${b1.toFixed(3)})*${cfg.buildupZoom.toFixed(4)}*((t-${b0.toFixed(3)})/${bDur.toFixed(3)})`,
    );
  }

  // 2. Virtual 2-lens wide/tight framing toggle on single-take drops (breaks static tripod look cleanly!)
  const virtualCutZoomTerms: string[] = [];
  const virtualCutYTerms: string[] = [];
  if (recipe.mode === "single_take" && cfg.virtualPunchIn > 0 && durationSec >= 6) {
    const cutAnchor = primaryDropFlash ? primaryDropFlash.timeSec : Math.min(3.0, durationSec * 0.25);
    const phraseLen = recipe.preset === "hard" ? 2.4 : 3.2;
    let cursor = cutAnchor;
    let tight = true;
    let count = 0;
    const maxVirtualCuts = Math.min(12, Math.max(6, Math.round(6 * fxDurScale)));
    while (cursor < durationSec - 0.8 && count < maxVirtualCuts) {
      const segEnd = Math.min(durationSec, cursor + phraseLen);
      if (tight && segEnd - cursor >= 0.8) {
        virtualCutZoomTerms.push(
          `between(t,${cursor.toFixed(3)},${segEnd.toFixed(3)})*${cfg.virtualPunchIn.toFixed(4)}`,
        );
        // Slightly favor upper-body/face framing during tight punch-in
        const yShiftPx = Math.round(height * 0.022);
        virtualCutYTerms.push(
          `between(t,${cursor.toFixed(3)},${segEnd.toFixed(3)})*(-${yShiftPx})`,
        );
        count++;
      }
      tight = !tight;
      cursor = segEnd;
    }
  }

  // 3. Beat-synced punch-zoom spikes
  const zoomTerms = zoomEvents.map((e) => {
    const t0 = e.timeSec.toFixed(3);
    const t1 = (e.timeSec + 0.34).toFixed(3);
    const amp = (
      (cfg.zoomAmp + (e.intensity >= 0.99 ? cfg.dropZoomBoost : 0)) *
      e.intensity
    ).toFixed(4);
    return `between(t,${t0},${t1})*${amp}*exp(-10.5*(t-${t0}))`;
  });

  const allZoomTerms = [...buildupZoomTerms, ...virtualCutZoomTerms, ...zoomTerms];
  const baseOverscan = cfg.baseOverscan;
  const zoomExpr =
    allZoomTerms.length > 0
      ? `min(0.36,${baseOverscan.toFixed(3)}+${allZoomTerms.join("+")})`
      : baseOverscan.toFixed(3);

  // 4. Organic handheld breathing drift + damped multi-axis kick shakes
  const driftPx = Number((cfg.driftPx * resScale).toFixed(2));
  const shakePx = cfg.shakePx * resScale;
  const driftXExpr =
    driftPx > 0.1
      ? `(${driftPx}*sin(1.45*t)+${(driftPx * 0.45).toFixed(2)}*cos(2.7*t))`
      : "0";
  const driftYExpr =
    driftPx > 0.1
      ? `(${(driftPx * 0.72).toFixed(2)}*cos(1.15*t)+${(driftPx * 0.35).toFixed(2)}*sin(2.3*t))`
      : "0";

  const shakeXTerms = shakeEvents.map((e, idx) => {
    const t0 = e.timeSec.toFixed(3);
    const t1 = (e.timeSec + 0.25).toFixed(3);
    const amp = (shakePx * e.intensity).toFixed(2);
    const sign = idx % 2 === 0 ? "" : "-";
    return `between(t,${t0},${t1})*${sign}${amp}*sin(76*(t-${t0}))*exp(-13.5*(t-${t0}))`;
  });

  const shakeYTerms = shakeEvents.map((e, idx) => {
    const t0 = e.timeSec.toFixed(3);
    const t1 = (e.timeSec + 0.25).toFixed(3);
    const amp = (shakePx * 0.68 * e.intensity).toFixed(2);
    const sign = idx % 2 === 0 ? "-" : "";
    return `between(t,${t0},${t1})*${sign}${amp}*cos(62*(t-${t0}))*exp(-13.5*(t-${t0}))`;
  });

  const shakeXExpr = [driftXExpr, ...shakeXTerms].join("+");
  const shakeYExpr = [driftYExpr, ...virtualCutYTerms, ...shakeYTerms].join("+");

  // 5. Damped Dutch-tilt rotational kick on major impacts & heavy drop hits (Punchy & Hard)
  const rollTerms: string[] = [];
  if (cfg.rollRad > 0) {
    const rollCandidates: EditRecipeFxEvent[] = [];
    for (const fe of flashEvents) {
      if (fe.intensity >= (recipe.preset === "hard" ? 0.4 : 0.72)) {
        rollCandidates.push(fe);
      }
    }
    if (recipe.preset === "hard") {
      let shakeSkip = 0;
      for (const se of shakeEvents) {
        if (se.intensity < 0.72) continue;
        shakeSkip++;
        if (shakeSkip % 2 !== 0) continue;
        if (!rollCandidates.some((r) => Math.abs(r.timeSec - se.timeSec) < 0.45)) {
          rollCandidates.push({ ...se, intensity: se.intensity * 0.68 });
        }
      }
    }
    const maxRollHits = Math.min(24, Math.round((recipe.preset === "hard" ? 12 : 6) * fxDurScale));
    rollCandidates
      .sort((a, b) => a.timeSec - b.timeSec)
      .slice(0, maxRollHits)
      .forEach((e, idx) => {
        const t0 = e.timeSec.toFixed(3);
        const t1 = (e.timeSec + 0.28).toFixed(3);
        const rad = (cfg.rollRad * Math.min(1, e.intensity)).toFixed(4);
        const sign = idx % 2 === 0 ? "" : "-";
        // Peaks cleanly on the kick transient (cos(0)=1) and springs back smoothly in 280ms
        rollTerms.push(`between(t,${t0},${t1})*${sign}${rad}*cos(20*(t-${t0}))*exp(-11.5*(t-${t0}))`);
      });
  }

  // 6. Drop impact flash + bass-reactive contrast punch
  const flashTerms = flashEvents.map((e) => {
    const t0 = e.timeSec.toFixed(3);
    const t1 = (e.timeSec + 0.22).toFixed(3);
    const amp = (cfg.flashBrightness * e.intensity).toFixed(4);
    return `between(t,${t0},${t1})*${amp}*exp(-13.5*(t-${t0}))`;
  });
  const brightnessExpr = flashTerms.length > 0 ? flashTerms.join("+") : "0";

  const contrastPulseTerms: string[] = [];
  if (cfg.contrastPulse > 0 && flashEvents.length > 0) {
    for (const e of flashEvents.slice(0, Math.min(18, Math.round(10 * fxDurScale)))) {
      const t0 = e.timeSec.toFixed(3);
      const t1 = (e.timeSec + 0.26).toFixed(3);
      const amp = (cfg.contrastPulse * e.intensity).toFixed(4);
      contrastPulseTerms.push(`between(t,${t0},${t1})*${amp}*exp(-12*(t-${t0}))`);
    }
  }
  const contrastBoostExpr =
    contrastPulseTerms.length > 0 ? contrastPulseTerms.join("+") : undefined;

  const chain: string[] = [
    // Normalize vertical 9:16 canvas at constant fps
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    `fps=${fps}`,
    `setsar=1`,
    // Optional damped Dutch-tilt camera roll on CONSTANT WxH frame BEFORE dynamic scale
    // (prevents FFmpeg "Frame size or format changed without filter graph reinitialization" in filter_complex)
    ...(rollTerms.length > 0
      ? [`rotate=a='${rollTerms.join("+")}':ow=${width}:oh=${height}:c=black:bilinear=1`]
      : []),
    // Beat-synced dynamic punch-zoom + buildup ramp + virtual lens reframing (overscan cleanly crops away rotate corners)
    `scale=w='trunc(${width}*(1+${zoomExpr})/2)*2':h='trunc(${height}*(1+${zoomExpr})/2)*2':eval=frame:flags=fast_bilinear`,
    // Handheld breathing drift + multi-axis damped kick shake
    `crop=${width}:${height}:x='max(0,min(iw-${width},(iw-${width})/2+(${shakeXExpr})))':y='max(0,min(ih-${height},(ih-${height})/2+(${shakeYExpr})))'`,
    // Signature brand color grade + drop flash + bass-reactive contrast pump
    ...buildColorGradeFilters(
      recipe.colorGrade,
      cfg.contrast,
      cfg.saturation,
      brightnessExpr,
      contrastBoostExpr,
    ),
    // Subtle dark-edge club vignette to frame the artist cleanly against static apartment walls
    ...(cfg.vignetteAngle > 0 ? [`vignette=a=${cfg.vignetteAngle.toFixed(2)}`] : []),
    // Crisp detail pop on Hard preset when raw_hard isn't already sharpening
    ...(recipe.preset === "hard" && recipe.colorGrade !== "raw_hard"
      ? [`unsharp=3:3:0.28:3:3:0.0`]
      : []),
  ];

  // Optional burned-in hook text: crisp bold safe-zone pill with intro fade-in & timed fade-out
  if (recipe.burnHookOverlay && recipe.hookOverlayText) {
    const lines = wrapHookOverlayLines(recipe.hookOverlayText);
    const tempFiles: string[] = [];
    if (lines.length > 0) {
      const fontFile = findDrawtextFontFile();
      const fontArg = fontFile ? `fontfile='${escapeFfmpegFilterPath(fontFile)}':` : "";
      const fontSize = Math.max(26, Math.round(width * (lines.length > 1 ? 0.042 : 0.047)));
      const lineStepPx = Math.round(fontSize * 1.42);
      const fadeInEnd = 0.25;
      const holdUntil = Math.max(1.8, Math.min(4.2, Number((durationSec * 0.42).toFixed(2))));
      const fadeOutEnd = Number(Math.min(durationSec, holdUntil + 0.35).toFixed(2));
      const alphaExpr =
        `if(lt(t,${fadeInEnd}),t/${fadeInEnd},` +
        `if(lt(t,${holdUntil}),1,` +
        `if(lt(t,${fadeOutEnd}),(${fadeOutEnd}-t)/${Math.max(0.05, Number((fadeOutEnd - holdUntil).toFixed(2)))},0)))`;

      lines.forEach((line, idx) => {
        const { arg: textFileArg } = createSafeDrawtextFileArg(line, tempFiles);
        const yExpr = `h*0.165+${idx * lineStepPx}`;
        chain.push(
          `drawtext=${fontArg}${textFileArg}:fontcolor=white:fontsize=${fontSize}:` +
            `borderw=2:bordercolor=black@0.65:shadowcolor=black@0.75:shadowx=2:shadowy=3:` +
            `box=1:boxcolor=0x151124@0.72:boxborderw=20:` +
            `alpha='${alphaExpr}':x=(w-text_w)/2:y=${yExpr}`,
        );
      });
    }
    return {
      videoFilter: [...chain, "format=yuv420p"].join(","),
      audioFilter: `volume=${recipe.audioHeadroomDb.toFixed(2)}dB,afade=t=in:st=0:d=${Math.min(0.12, durationSec * 0.1).toFixed(3)},afade=t=out:st=${Math.max(0, Number((durationSec - Math.min(0.35, durationSec * 0.18)).toFixed(3)))}:d=${Math.min(0.35, durationSec * 0.18).toFixed(3)}`,
      durationSec,
      tempFiles,
    };
  }

  chain.push("format=yuv420p");

  const fadeInSec = Math.min(0.12, durationSec * 0.1);
  const fadeOutSec = Math.min(0.35, durationSec * 0.18);
  const fadeOutStart = Math.max(0, Number((durationSec - fadeOutSec).toFixed(3)));

  // Master audio used directly at full uptempo loudness with light headroom trim (no -14 LUFS flattening!)
  const audioFilter = `volume=${recipe.audioHeadroomDb.toFixed(2)}dB,afade=t=in:st=0:d=${fadeInSec.toFixed(3)},afade=t=out:st=${fadeOutStart}:d=${fadeOutSec.toFixed(3)}`;

  return {
    videoFilter: chain.join(","),
    audioFilter,
    durationSec,
    tempFiles: [] as string[],
  };
}

const DEFAULT_FFMPEG_TIMEOUT_MS = 10 * 60_000;

function runFfmpeg(args: string[], timeoutMs = DEFAULT_FFMPEG_TIMEOUT_MS): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const safeArgs = ["-protocol_whitelist", "file,pipe", ...args];
    const proc = spawn("ffmpeg", safeArgs, { windowsHide: true });
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, timeoutMs);

    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 24_000) {
        stderr += chunk.toString("utf8");
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`FFmpeg spawn failed: ${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error(`FFmpeg timed out after ${Math.round(timeoutMs / 1000)}s`));
        return;
      }
      if (code !== 0) {
        rejectPromise(new Error(`FFmpeg exited (${code}): ${stderr.slice(-500).trim()}`));
        return;
      }
      resolvePromise();
    });
  });
}

export interface SyncedTakeInput {
  clipId: string;
  durationSec: number;
  detectedOffsetSec: number;
  syncConfidence?: number;
}

export interface ContentPackPlannedWindow {
  index: number;
  label: string;
  masterStartSec: number;
  durationSec: number;
  variationSeed: number;
  preferredTakeOrder: number[];
}

function buildRotatedTakeOrder(takeCount: number, rotation: number): number[] {
  if (takeCount <= 1) return [0];
  const order: number[] = [];
  for (let i = 0; i < takeCount; i++) {
    order.push((i + rotation) % takeCount);
  }
  return order;
}

/**
 * Plans 2–8 distinct, high-impact video windows across a track's Drops, Kick Switches,
 * and Highlights (works for both 1 full-song clip and 2–6 multi-angle takes).
 * Windows may overlap musically while targeting different phases of each drop
 * (buildup -> impact, mid-drop kick switch, late-drop climax) and rotating camera angles.
 */
export function planContentPackWindows(input: {
  takes: Array<{ detectedOffsetSec: number; durationSec: number }>;
  trackAnalysis: TrackAudioAnalysis;
  requestedCount?: "auto" | number;
}): ContentPackPlannedWindow[] {
  const { takes, trackAnalysis, requestedCount = "auto" } = input;
  const takeCount = Math.max(1, takes.length);

  // Compute coverage bounds in master track coordinates
  const ranges = takes.map((t) => ({
    masterMin: Math.max(0, t.detectedOffsetSec),
    masterMax: Math.min(
      trackAnalysis.durationSec,
      t.detectedOffsetSec + Math.max(4, t.durationSec),
    ),
  }));

  const unionMin = Math.min(...ranges.map((r) => r.masterMin));
  const unionMax = Math.max(...ranges.map((r) => r.masterMax));

  let windowMin = unionMin;
  let windowMax = unionMax;
  if (ranges.length > 1) {
    const sortedStarts = [...ranges].map((r) => r.masterMin).sort((a, b) => a - b);
    const sortedEnds = [...ranges].map((r) => r.masterMax).sort((a, b) => a - b);
    const overlapMin = sortedStarts[Math.min(1, sortedStarts.length - 1)] ?? unionMin;
    const overlapMax = sortedEnds[Math.max(0, sortedEnds.length - 2)] ?? unionMax;
    if (overlapMax - overlapMin >= 10) {
      windowMin = overlapMin;
      windowMax = overlapMax;
    }
  }

  const availableSpan = Math.max(4, windowMax - windowMin);

  interface CandidateWindow {
    label: string;
    masterStartSec: number;
    durationSec: number;
    score: number;
  }

  const candidates: CandidateWindow[] = [];
  const clampWindow = (
    rawStart: number,
    rawDur: number,
    maxDur = 42,
  ): { start: number; dur: number } => {
    const dur = Math.min(availableSpan, Math.max(8, Math.min(maxDur, rawDur)));
    const start = Math.max(windowMin, Math.min(windowMax - dur, rawStart));
    return { start: Number(start.toFixed(2)), dur: Number(dur.toFixed(2)) };
  };

  const structuralDrops = trackAnalysis.drops.filter(
    (d) =>
      (d.kind ?? "drop") === "drop" &&
      d.dropImpactSec >= windowMin + 1 &&
      d.dropImpactSec <= windowMax - 3,
  );
  const highlights = trackAnalysis.drops.filter(
    (d) =>
      (d.kind ?? "drop") !== "drop" &&
      d.dropImpactSec >= windowMin + 1 &&
      d.dropImpactSec <= windowMax - 3,
  );

  // Generate up to 3 distinct musical phases per structural Drop:
  // 1) Full Drop Arc (buildup -> Part 1 -> Part 2 / kick switch -> clean bar finish, up to 42s)
  // 2) Part 2 / Kick Switch Spotlight (tighter reel focused directly on the 2nd half to drop finish)
  // 3) Late-Drop Climax / Tight Punch Cut (snappy 13–18s climax closer)
  structuralDrops.forEach((drop, dropIdx) => {
    const dropLabel = drop.label.replace(/\s*\/\s*Kick Switch/i, "") || `Drop ${dropIdx + 1}`;
    const dropLength = Math.max(8, drop.endSec - drop.dropImpactSec);
    const bpm = drop.bpm || trackAnalysis.bpm || 180;
    const barSec = (60 / Math.max(60, bpm)) * 4;

    // Phase 1: Complete Musical Drop Arc (never chops a 2-part drop short at 16s!)
    const fullArc = planMusicalDropWindow({
      drop,
      trackAnalysis,
      windowMin,
      windowMax,
      maxDurationSec: 42,
    });
    candidates.push({
      label: fullArc.includesSecondHalf
        ? `${dropLabel} — Full Drop`
        : `${dropLabel} — Buildup & Impact`,
      masterStartSec: fullArc.masterStartSec,
      durationSec: fullArc.durationSec,
      score: 100 + drop.peakEnergy * 20 - dropIdx * 2,
    });

    // Phase 2: Part 2 / Kick Switch Spotlight (runs from ~2 bars before switch cleanly to drop finish)
    if (dropLength >= 12 || availableSpan >= 24) {
      const innerHighlights = highlights.filter(
        (h) => h.dropImpactSec > drop.dropImpactSec + 3 && h.dropImpactSec < drop.endSec - 5,
      );
      const innerHighlight =
        innerHighlights.find(
          (h) => h.dropImpactSec >= drop.dropImpactSec + dropLength * 0.32,
        ) ?? innerHighlights[0];
      const leadIn = Math.max(1.8, Math.min(3.0, barSec * 2));
      const rawMidAnchor = innerHighlight
        ? innerHighlight.dropImpactSec - leadIn
        : drop.dropImpactSec + Math.min(10, dropLength * 0.42);
      const targetMidEnd = snapEndToMusicalPhrase({
        rawEndSec: Math.min(windowMax, drop.endSec),
        anchorSec: innerHighlight?.dropImpactSec ?? drop.dropImpactSec,
        barSec,
        barsSec: trackAnalysis.barsSec ?? [],
        minEndSec: Math.min(windowMax, drop.dropImpactSec + 8),
        maxEndSec: Math.min(windowMax, drop.endSec + 0.6),
        preferFourBarPhrase: true,
      });
      // Keep Phase 2 ending cleanly at drop finish instead of spilling into the post-drop breakdown
      const midAnchor = Math.max(
        drop.dropImpactSec - 1,
        Math.min(rawMidAnchor, targetMidEnd - 12),
      );
      const midDur = Math.max(10, Math.min(26, targetMidEnd - midAnchor));
      const midWin = clampWindow(midAnchor, midDur, 26);
      candidates.push({
        label: innerHighlight
          ? `${dropLabel} — Part 2 / Kick Switch`
          : `${dropLabel} — Second Half Pressure`,
        masterStartSec: midWin.start,
        durationSec: midWin.dur,
        score: 90 + drop.peakEnergy * 15 - dropIdx * 2,
      });
    }

    // Phase 3: Late-Drop Climax / Tight Punch Cut (only when drop is long enough to avoid spilling past end)
    if (dropLength >= 20) {
      const climaxDur = Math.min(18, Math.max(13, Math.round(dropLength * 0.42)));
      const lateEnd = snapEndToMusicalPhrase({
        rawEndSec: Math.min(windowMax, drop.endSec),
        anchorSec: drop.dropImpactSec,
        barSec,
        barsSec: trackAnalysis.barsSec ?? [],
        minEndSec: Math.min(windowMax, drop.dropImpactSec + 10),
        maxEndSec: Math.min(windowMax, drop.endSec + 0.6),
      });
      const lateAnchor = Math.max(
        drop.dropImpactSec + Math.min(14, dropLength * 0.5),
        lateEnd - climaxDur,
      );
      const lateWin = clampWindow(lateAnchor, Math.max(11, lateEnd - lateAnchor), 20);
      candidates.push({
        label: `${dropLabel} — Drop Climax`,
        masterStartSec: lateWin.start,
        durationSec: lateWin.dur,
        score: 82 + drop.peakEnergy * 12 - dropIdx * 2,
      });
    }
  });

  // Add standalone Highlights (kickrolls / switches outside existing starts & not right at drop tail)
  highlights.forEach((hl, hlIdx) => {
    const parentDrop = structuralDrops.find(
      (d) => hl.dropImpactSec >= d.dropImpactSec && hl.dropImpactSec <= d.endSec + 1,
    );
    if (parentDrop && parentDrop.endSec - hl.dropImpactSec < 7) {
      return;
    }
    const desiredEnd = parentDrop ? Math.min(windowMax, parentDrop.endSec) : hl.dropImpactSec + 16;
    const rawStart = hl.dropImpactSec - 2.5;
    const win = clampWindow(rawStart, Math.max(12, desiredEnd - rawStart), 24);
    const tooClose = candidates.some((c) => Math.abs(c.masterStartSec - win.start) < 2.5);
    if (!tooClose) {
      candidates.push({
        label: `Highlight ${hlIdx + 1} — Kick Switch`,
        masterStartSec: win.start,
        durationSec: win.dur,
        score: 85 + hl.peakEnergy * 10,
      });
    }
  });

  // Deduplicate candidates whose start timestamps are nearly identical (< 2.5s apart)
  const deduped: CandidateWindow[] = [];
  for (const cand of candidates.sort((a, b) => b.score - a.score)) {
    if (!deduped.some((d) => Math.abs(d.masterStartSec - cand.masterStartSec) < 2.5)) {
      deduped.push(cand);
    }
  }

  // Decide final target count — NEVER pad extra fallback edits into verses / pre-drops!
  let targetCount: number;
  if (deduped.length > 0) {
    if (requestedCount === "auto") {
      targetCount = Math.min(8, deduped.length);
    } else {
      targetCount = Math.max(1, Math.min(8, Math.round(requestedCount), deduped.length));
    }
  } else {
    // Recording spans zero real Drops/Highlights -> fall back to a single highest-energy moment
    // so single-clip editing still works without fabricating multi-edit packs out of verses.
    let bestSec = windowMin + Math.max(0, (availableSpan - 15) * 0.5);
    const env = trackAnalysis.energyEnvelope ?? [];
    const step = trackAnalysis.envelopeStepSec || 0;
    if (env.length > 0 && step > 0) {
      let bestEnergy = -1;
      for (let i = 0; i < env.length; i++) {
        const t = i * step;
        if (t < windowMin + 1 || t > windowMax - 4) continue;
        const e = env[i] ?? 0;
        if (e > bestEnergy) {
          bestEnergy = e;
          bestSec = t - 3.5;
        }
      }
    }
    const win = clampWindow(bestSec, 15);
    deduped.push({
      label: `Peak Energy (${Math.round(win.start)}s)`,
      masterStartSec: win.start,
      durationSec: win.dur,
      score: 60,
    });
    targetCount = 1;
  }

  // Pick top `targetCount` candidates, then sort chronologically for clean numbering
  const selected = deduped
    .sort((a, b) => b.score - a.score)
    .slice(0, targetCount)
    .sort((a, b) => a.masterStartSec - b.masterStartSec);

  return selected.map((win, idx) => ({
    index: idx,
    label: win.label,
    masterStartSec: win.masterStartSec,
    durationSec: win.durationSec,
    variationSeed: idx + 1,
    preferredTakeOrder: buildRotatedTakeOrder(takeCount, idx),
  }));
}

export interface MultiTakePlanInput {
  takes: SyncedTakeInput[];
  trackAnalysis: TrackAudioAnalysis;
  preset: EditPreset;
  colorGrade?: ColorGradePreset;
  audioHeadroomDb: number;
  burnHookOverlay?: boolean;
  hookOverlayText?: string;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
  preferredTakeOrder?: number[];
  variationSeed?: number;
}

/**
 * Plans a frame-accurate multi-take beat-cut mashup across 2–5 synced takes:
 * - Finds the strongest buildup -> drop window with maximum take overlap
 * - Slices along exact bar boundaries & drop impact moments (slower cuts in buildup,
 *   tighter 1-bar / half-bar cuts during peak zaag drops)
 * - Alternates cleanly across takes covering each segment (never repeating the same take twice in a row)
 */
export function buildMultiTakeEditRecipe(input: MultiTakePlanInput): PostEditRecipe {
  const {
    takes,
    trackAnalysis,
    preset,
    audioHeadroomDb,
    burnHookOverlay = false,
    hookOverlayText,
    variationSeed = 0,
  } = input;

  if (takes.length <= 1) {
    const only = takes[0];
    if (!only) {
      throw new Error("Multi-take planner requires at least one take.");
    }
    return buildSingleTakeEditRecipe({
      clipId: only.clipId,
      clipDurationSec: only.durationSec,
      detectedOffsetSec: only.detectedOffsetSec,
      trackAnalysis,
      preset,
      colorGrade: input.colorGrade,
      audioHeadroomDb,
      burnHookOverlay,
      hookOverlayText,
      overrideMasterStartSec: input.overrideMasterStartSec,
      overrideDurationSec: input.overrideDurationSec,
    });
  }

  // Compute valid master coverage for each take
  const ranges = takes.map((t, idx) => ({
    ...t,
    takeIndex: idx,
    masterMin: Math.max(0, t.detectedOffsetSec),
    masterMax: Math.min(trackAnalysis.durationSec, t.detectedOffsetSec + Math.max(0.5, t.durationSec)),
  }));

  const unionMin = Math.min(...ranges.map((r) => r.masterMin));
  const unionMax = Math.max(...ranges.map((r) => r.masterMax));

  // Prefer the intersection window where >= 2 takes overlap, falling back to union if disjoint
  const sortedStarts = [...ranges].map((r) => r.masterMin).sort((a, b) => a - b);
  const sortedEnds = [...ranges].map((r) => r.masterMax).sort((a, b) => a - b);
  const overlapMin = sortedStarts[Math.min(1, sortedStarts.length - 1)] ?? unionMin;
  const overlapMax = sortedEnds[Math.max(0, sortedEnds.length - 2)] ?? unionMax;
  const hasMultiOverlap = overlapMax - overlapMin >= 5;

  // When explicit window overrides are provided (e.g. staggered B-Roll Vault mashups),
  // allow the full union span across takes instead of shrinking to the multi-take intersection.
  const hasExplicitWindow =
    input.overrideMasterStartSec !== undefined &&
    Number.isFinite(input.overrideMasterStartSec) &&
    input.overrideDurationSec !== undefined &&
    Number.isFinite(input.overrideDurationSec);

  const windowMin = !hasExplicitWindow && hasMultiOverlap ? overlapMin : unionMin;
  const windowMax = !hasExplicitWindow && hasMultiOverlap ? overlapMax : unionMax;
  const availableSpan = Math.max(1, windowMax - windowMin);

  const structuralDrops = trackAnalysis.drops.filter((d) => (d.kind ?? "drop") === "drop");

  const overlappingDrop =
    structuralDrops.find(
      (d) => d.dropImpactSec >= windowMin + 1.0 && d.dropImpactSec <= windowMax - 3.0,
    ) ??
    trackAnalysis.drops.find(
      (d) => d.dropImpactSec >= windowMin + 1.0 && d.dropImpactSec <= windowMax - 3.0,
    );

  let masterStartSec: number;
  let desiredDuration: number;

  if (
    input.overrideMasterStartSec !== undefined &&
    Number.isFinite(input.overrideMasterStartSec)
  ) {
    const matchedDrop =
      structuralDrops.find(
        (d) =>
          d.dropImpactSec >= input.overrideMasterStartSec! - 1 &&
          d.dropImpactSec <= input.overrideMasterStartSec! + 6,
      ) ?? overlappingDrop;
    const autoDur =
      matchedDrop && input.overrideDurationSec === undefined
        ? planMusicalDropWindow({
            drop: matchedDrop,
            trackAnalysis,
            windowMin: Math.max(windowMin, input.overrideMasterStartSec),
            windowMax,
            maxDurationSec: 42,
          }).durationSec
        : availableSpan > 28
          ? 24
          : availableSpan;
    desiredDuration = Math.min(
      availableSpan,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? autoDur)),
    );
    masterStartSec = Math.max(
      windowMin,
      Math.min(windowMax - desiredDuration, input.overrideMasterStartSec),
    );
  } else if (overlappingDrop) {
    const planned = planMusicalDropWindow({
      drop: overlappingDrop,
      trackAnalysis,
      windowMin,
      windowMax,
      maxDurationSec: 42,
    });
    desiredDuration = Math.min(
      availableSpan,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? planned.durationSec)),
    );
    masterStartSec = Math.max(
      windowMin,
      Math.min(windowMax - desiredDuration, planned.masterStartSec),
    );
  } else {
    desiredDuration = Math.min(
      availableSpan,
      Math.max(4, Math.min(45, input.overrideDurationSec ?? (availableSpan > 26 ? 20 : availableSpan))),
    );
    masterStartSec = windowMin;
  }

  const masterEndSec = Number(Math.min(windowMax, masterStartSec + desiredDuration).toFixed(3));
  const finalDuration = Math.max(0.5, masterEndSec - masterStartSec);

  const isInDrop = (t: number) =>
    trackAnalysis.drops.some((d) => t >= d.dropImpactSec - 0.12 && t <= d.endSec + 0.15);

  // Build cut boundary timestamps inside [masterStartSec, masterEndSec]
  const rawBoundaries: number[] = [masterStartSec];

  // Always force a hard angle cut right on any Drop OR Highlight inside the window
  const impactTimes = trackAnalysis.drops
    .map((d) => d.dropImpactSec)
    .filter((t) => t > masterStartSec + 0.6 && t < masterEndSec - 0.6);

  const barsInWindow = trackAnalysis.barsSec.filter(
    (b) => b > masterStartSec + 0.5 && b < masterEndSec - 0.5,
  );
  const beatsInWindow = trackAnalysis.beatsSec.filter(
    (b) => b > masterStartSec + 0.4 && b < masterEndSec - 0.4,
  );

  // Target cut spacing based on preset & musical energy:
  // buildup = 2 bars (~2.4s at 200 BPM); drop = 1 bar (~1.2s) for punchy, 2 beats (~0.6s) for hard, 2 bars for subtle
  const minCutGapBuildup = preset === "hard" ? 1.8 : 2.2;
  const minCutGapDrop = preset === "hard" ? 0.58 : preset === "punchy" ? 1.05 : 1.9;

  const candidates =
    preset === "hard" && beatsInWindow.length > 0
      ? [...impactTimes, ...barsInWindow, ...beatsInWindow.filter((_, idx) => idx % 2 === 0)]
      : [...impactTimes, ...barsInWindow];

  // Fallback rhythmic cuts every ~1.8s if a track has sparse bars
  if (candidates.length === 0) {
    const step = preset === "hard" ? 1.2 : preset === "punchy" ? 1.8 : 2.4;
    for (let t = masterStartSec + step; t < masterEndSec - 0.8; t += step) {
      candidates.push(Number(t.toFixed(3)));
    }
  }

  const sortedCandidates = Array.from(new Set(candidates)).sort((a, b) => a - b);
  // Scale segment budget with duration so 30–42s full-drop mashups keep cutting cleanly through Part 2
  const maxCuts = Math.min(34, Math.max(14, Math.round(finalDuration * 1.05)));

  for (const cand of sortedCandidates) {
    if (rawBoundaries.length >= maxCuts) break;
    const prev = rawBoundaries[rawBoundaries.length - 1]!;
    const isImpact = impactTimes.some((imp) => Math.abs(imp - cand) < 0.15);
    const minGap = isImpact ? 0.55 : isInDrop(cand) ? minCutGapDrop : minCutGapBuildup;
    if (cand - prev >= minGap && masterEndSec - cand >= 0.55) {
      rawBoundaries.push(Number(cand.toFixed(3)));
    }
  }
  rawBoundaries.push(masterEndSec);

  // Establish take rotation order (optionally guided by Gemini preferredTakeOrder & variationSeed)
  const baseOrder =
    input.preferredTakeOrder && input.preferredTakeOrder.length > 0
      ? input.preferredTakeOrder.filter((idx) => idx >= 0 && idx < ranges.length)
      : ranges.map((_, idx) => idx);
  for (let i = 0; i < ranges.length; i++) {
    if (!baseOrder.includes(i)) baseOrder.push(i);
  }
  const rotatedOrder = baseOrder.map(
    (_, i) => baseOrder[(i + Math.abs(variationSeed)) % baseOrder.length]!,
  );

  // Assign each cut segment to a take that actually covers [segStart, segEnd]
  const segments: EditRecipeSegment[] = [];
  let prevClipId: string | null = null;
  let cursor = 0;

  for (let i = 0; i < rawBoundaries.length - 1; i++) {
    const segStart = rawBoundaries[i]!;
    const segEnd = rawBoundaries[i + 1]!;
    const segDur = segEnd - segStart;
    if (segDur < 0.25) continue;

    // Eligible takes covering this exact master segment (with 0.08s tolerance)
    const covering = rotatedOrder
      .map((idx) => ranges[idx]!)
      .filter((r) => r.masterMin <= segStart + 0.08 && r.masterMax >= segEnd - 0.08);

    const pool = covering.length > 0 ? covering : ranges;
    // Rotate cleanly & avoid picking the exact same take back-to-back if another covers it
    let chosen = pool[cursor % pool.length]!;
    if (pool.length > 1 && chosen.clipId === prevClipId) {
      chosen = pool[(cursor + 1) % pool.length]!;
    }
    cursor++;

    // Merge consecutive segments if only 1 take covered both
    const prevSeg = segments[segments.length - 1];
    if (prevSeg && prevSeg.clipId === chosen.clipId) {
      const clampedEnd = Math.min(
        chosen.durationSec,
        Number((segEnd - chosen.detectedOffsetSec).toFixed(3)),
      );
      prevSeg.sourceEndSec = Math.max(prevSeg.sourceStartSec + 0.25, clampedEnd);
      continue;
    }

    const sourceStartSec = Number(
      Math.max(0, Math.min(chosen.durationSec - 0.3, segStart - chosen.detectedOffsetSec)).toFixed(3),
    );
    const sourceEndSec = Number(
      Math.max(
        sourceStartSec + 0.25,
        Math.min(chosen.durationSec, sourceStartSec + segDur),
      ).toFixed(3),
    );

    segments.push({
      clipId: chosen.clipId,
      sourceStartSec,
      sourceEndSec,
      masterStartSec: Number(segStart.toFixed(3)),
    });
    prevClipId = chosen.clipId;
  }

  // Reuse our beat-synced FX planner for punch-zooms, shakes & drop flash aligned to cuts + beats
  const fxReference = buildSingleTakeEditRecipe({
    clipId: ranges[0]!.clipId,
    clipDurationSec: finalDuration,
    detectedOffsetSec: masterStartSec,
    trackAnalysis,
    preset,
    colorGrade: input.colorGrade,
    audioHeadroomDb,
    burnHookOverlay,
    hookOverlayText,
    overrideMasterStartSec: masterStartSec,
    overrideDurationSec: finalDuration,
  });

  // Emphasize angle cut transitions inside drops with punch-zooms + subtle flash snap
  const fxEvents = [...fxReference.fxEvents];
  for (let i = 1; i < segments.length; i++) {
    const cutMasterSec = segments[i]!.masterStartSec;
    const cutRelSec = Number((cutMasterSec - masterStartSec).toFixed(3));
    if (cutRelSec > 0.2 && cutRelSec < finalDuration - 0.2) {
      const cutInDrop = isInDrop(cutMasterSec);
      const hasNearbyZoom = fxEvents.some(
        (e) => e.type === "punch_zoom" && Math.abs(e.timeSec - cutRelSec) < 0.22,
      );
      if (!hasNearbyZoom) {
        fxEvents.push({
          timeSec: cutRelSec,
          type: "punch_zoom",
          intensity: cutInDrop ? 0.78 : 0.45,
        });
      }
      if (cutInDrop) {
        const hasNearbyFlash = fxEvents.some(
          (e) => e.type === "drop_flash" && Math.abs(e.timeSec - cutRelSec) < 0.35,
        );
        if (!hasNearbyFlash) {
          fxEvents.push({
            timeSec: cutRelSec,
            type: "drop_flash",
            intensity: 0.48,
          });
        }
      }
    }
  }
  fxEvents.sort((a, b) => a.timeSec - b.timeSec);

  return {
    mode: "multi_take",
    preset,
    colorGrade: input.colorGrade ?? "clean_natural",
    masterStartSec: Number(masterStartSec.toFixed(3)),
    masterEndSec,
    audioHeadroomDb: Number(Math.max(-6, Math.min(0, audioHeadroomDb)).toFixed(2)),
    burnHookOverlay,
    hookOverlayText: hookOverlayText?.trim() || undefined,
    segments,
    fxEvents,
  };
}

export interface PlannedSegmentFrameTiming {
  segmentIndex: number;
  clipId: string;
  /** Exact 0-based output frame index where this segment begins */
  startFrame: number;
  /** Exact exclusive output frame index where this segment ends */
  endFrame: number;
  /** Exact number of frames FFmpeg must emit for this segment (>= 1) */
  frameCount: number;
  /** Exact output timestamp (seconds) where this cut lands (startFrame / fps) */
  outputStartSec: number;
  /** Exact rendered segment duration (frameCount / fps) */
  exactDurationSec: number;
  /** Source seek timestamp adjusted to the quantized output frame boundary */
  sourceSeekSec: number;
  /** Padded input demux duration (-t) so FFmpeg never stops short before trim=end_frame */
  inputReadDurationSec: number;
}

/**
 * Quantizes cumulative cut boundaries onto the exact constant-fps output frame grid so
 * per-cut rounding/demuxer differences NEVER accumulate across angle switches.
 * Every cut lands within <= 0.5 frame (±16.7ms at 30fps) of its exact musical masterStartSec,
 * regardless of how many cuts occur or whether source clips are 24/29.97/60fps or VFR.
 */
export function planMultiTakeFrameTimings(
  recipe: PostEditRecipe,
  fps: number,
): {
  totalFrames: number;
  totalDurationSec: number;
  segments: PlannedSegmentFrameTiming[];
} {
  const safeFps = Math.max(1, fps);
  const rawSegments = recipe.segments;
  if (rawSegments.length === 0) {
    return { totalFrames: 0, totalDurationSec: 0, segments: [] };
  }

  const recipeDurationSec = Math.max(
    0.5,
    Number((recipe.masterEndSec - recipe.masterStartSec).toFixed(3)),
  );

  // Prefer the recipe's authoritative master timeline whenever segments carry strictly
  // increasing masterStartSec coordinates inside [masterStartSec, masterEndSec).
  const hasMonotonicMasterTimeline =
    rawSegments.every((seg, idx) => {
      if (!Number.isFinite(seg.masterStartSec)) return false;
      if (idx === 0) return true;
      return seg.masterStartSec > rawSegments[idx - 1]!.masterStartSec + 1e-4;
    }) && rawSegments[rawSegments.length - 1]!.masterStartSec < recipe.masterEndSec - 1e-4;

  const relStartsSec: number[] = [];
  let effectiveDurationSec = recipeDurationSec;

  if (hasMonotonicMasterTimeline) {
    for (let i = 0; i < rawSegments.length; i++) {
      const rel = i === 0 ? 0 : Math.max(0, rawSegments[i]!.masterStartSec - recipe.masterStartSec);
      relStartsSec.push(rel);
    }
  } else {
    let cumSec = 0;
    for (let i = 0; i < rawSegments.length; i++) {
      relStartsSec.push(cumSec);
      const seg = rawSegments[i]!;
      cumSec += Math.max(0.05, seg.sourceEndSec - seg.sourceStartSec);
    }
    effectiveDurationSec = Math.max(0.5, Number(cumSec.toFixed(3)));
  }

  const totalFrames = Math.max(rawSegments.length, Math.round(effectiveDurationSec * safeFps));

  // Snap cumulative cut boundaries (not individual segment lengths!) onto integer frame indices
  const boundaryFrames: number[] = [0];
  for (let i = 1; i < rawSegments.length; i++) {
    const rawFrame = Math.round(relStartsSec[i]! * safeFps);
    const minAllowed = boundaryFrames[i - 1]! + 1;
    const maxAllowed = totalFrames - (rawSegments.length - i);
    boundaryFrames.push(Math.max(minAllowed, Math.min(maxAllowed, rawFrame)));
  }
  boundaryFrames.push(totalFrames);

  const planned: PlannedSegmentFrameTiming[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i]!;
    const startFrame = boundaryFrames[i]!;
    const endFrame = boundaryFrames[i + 1]!;
    const frameCount = Math.max(1, endFrame - startFrame);
    const outputStartSec = startFrame / safeFps;
    const exactDurationSec = frameCount / safeFps;

    // Micro-adjust source seek by the sub-frame quantization delta (<= ±0.5 frame) so video
    // action/lip-sync stays locked to the exact quantized output frame timestamp
    const seekDeltaSec = hasMonotonicMasterTimeline ? outputStartSec - relStartsSec[i]! : 0;
    const sourceSeekSec = Math.max(0, Number((seg.sourceStartSec + seekDeltaSec).toFixed(4)));
    // Pad demuxer -t by +0.5s so B-frames/VFR/24fps never starve trim=end_frame=frameCount
    const inputReadDurationSec = Number((exactDurationSec + 0.5).toFixed(3));

    planned.push({
      segmentIndex: i,
      clipId: seg.clipId,
      startFrame,
      endFrame,
      frameCount,
      outputStartSec: Number(outputStartSec.toFixed(4)),
      exactDurationSec: Number(exactDurationSec.toFixed(4)),
      sourceSeekSec,
      inputReadDurationSec,
    });
  }

  return {
    totalFrames,
    totalDurationSec: Number((totalFrames / safeFps).toFixed(4)),
    segments: planned,
  };
}

/**
 * Renders a multi-take beat-cut mashup via native FFmpeg:
 * - Seeks directly into each take segment (fast, low RAM)
 * - Normalizes & frame-accurately trims every segment to exact cumulative frame boundaries
 *   so angle switches NEVER accumulate timing drift across cuts
 * - Applies unified beat-synced punch-zooms, damped kick shakes, drop flash & grade
 * - Swaps continuous master audio directly at full uptempo loudness (-1.5dB trim)
 */
export async function renderMultiTakeVideo(params: {
  clipsById: Map<string, string>; // clipId -> storageKey or local path
  masterAudioLocalPath: string;
  recipe: PostEditRecipe;
  outputTitleSlug: string;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<RenderedVideoResult> {
  if (params.recipe.segments.length === 0) {
    throw new Error("Multi-take edit recipe has no segments to render.");
  }

  // Single segment shortcut
  if (params.recipe.segments.length === 1) {
    const onlySeg = params.recipe.segments[0]!;
    const clipSource = params.clipsById.get(onlySeg.clipId);
    if (!clipSource) throw new Error(`Missing source file for clip ${onlySeg.clipId}`);
    return renderSingleTakeVideo({
      rawClipStorageKeyOrPath: clipSource,
      masterAudioLocalPath: params.masterAudioLocalPath,
      recipe: params.recipe,
      outputTitleSlug: params.outputTitleSlug,
      width: params.width,
      height: params.height,
      fps: params.fps,
    });
  }

  const width = params.width ?? 1080;
  const height = params.height ?? 1920;
  const fps = params.fps ?? 30;

  // Ensure every unique raw clip referenced is locally readable
  const resolvedLocalClips = new Map<string, { localPath: string; isTemporary: boolean }>();
  const scratch = getScratchDir();
  const stamp = randomUUID();
  const outMp4Path = join(scratch, `mashup-${stamp}.mp4`);
  const outThumbPath = join(scratch, `mashup-thumb-${stamp}.jpg`);
  const drawtextTempFiles: string[] = [];

  try {
    for (const seg of params.recipe.segments) {
      if (resolvedLocalClips.has(seg.clipId)) continue;
      const source = params.clipsById.get(seg.clipId);
      if (!source) throw new Error(`Missing clip source for ${seg.clipId}`);
      const loc =
        isWithinManagedMediaDirs(source) && existsSync(source)
          ? { localPath: source, isTemporary: false }
          : await ensureLocalMediaFile(source);
      resolvedLocalClips.set(seg.clipId, loc);
    }

    const { videoFilter, audioFilter, durationSec, tempFiles } = buildSingleTakeFiltergraph(
      params.recipe,
      {
        width,
        height,
        fps,
      },
    );
    drawtextTempFiles.push(...tempFiles);

    // Quantize cumulative cut boundaries onto the exact constant-fps frame grid so each
    // segment emits an exact integer frameCount and cuts never drift behind the master audio.
    const framePlan = planMultiTakeFrameTimings(params.recipe, fps);

    // Build FFmpeg args: one video-only fast-seek input per cut segment + final input for master audio
    const ffmpegArgs: string[] = ["-y", "-v", "error"];
    const filterParts: string[] = [];
    const concatInputs: string[] = [];

    // Strip the leading normalize steps from videoFilter since each segment normalizes before concat
    const normalizePrefix = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,`;
    const postConcatFx = videoFilter.startsWith(normalizePrefix)
      ? videoFilter.slice(normalizePrefix.length)
      : videoFilter;

    for (let i = 0; i < framePlan.segments.length; i++) {
      const item = framePlan.segments[i]!;
      const localPath = resolvedLocalClips.get(item.clipId)!.localPath;

      // -an skips redundant audio decoding for video-only cuts; padded -t guarantees enough
      // decoded frames for exact filter-level trim=end_frame, while tpad guards EOF edge cases.
      ffmpegArgs.push(
        "-an",
        "-ss",
        item.sourceSeekSec.toFixed(4),
        "-t",
        item.inputReadDurationSec.toFixed(3),
        "-i",
        localPath,
      );
      filterParts.push(
        `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,` +
          `crop=${width}:${height},` +
          `fps=${fps}:start_time=0:round=near,` +
          `tpad=stop_mode=clone:stop=${item.frameCount},` +
          `trim=start_frame=0:end_frame=${item.frameCount},` +
          `setsar=1,setpts=PTS-STARTPTS[s${i}]`,
      );
      concatInputs.push(`[s${i}]`);
    }

    const audioInputIdx = framePlan.segments.length;
    ffmpegArgs.push(
      "-ss",
      params.recipe.masterStartSec.toFixed(3),
      "-t",
      durationSec.toFixed(3),
      "-i",
      params.masterAudioLocalPath,
    );

    // Re-stamp concatenated frames directly onto exact 1/fps timestamps (N/(fps*TB)) so
    // downstream beat-synced FX and master audio remain locked to the exact frame grid.
    filterParts.push(
      `${concatInputs.join("")}concat=n=${framePlan.segments.length}:v=1:a=0,setpts=N/(${fps}*TB)[vcat]`,
    );
    filterParts.push(`[vcat]${postConcatFx}[vout]`);
    filterParts.push(`[${audioInputIdx}:a]${audioFilter}[aout]`);

    ffmpegArgs.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outMp4Path,
    );

    await runFfmpeg(ffmpegArgs);

    const firstFlash = params.recipe.fxEvents.find((e) => e.type === "drop_flash");
    const thumbTimeSec = Math.min(
      Math.max(0.1, durationSec - 0.2),
      firstFlash ? firstFlash.timeSec + 0.25 : durationSec * 0.35,
    );

    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-ss",
      thumbTimeSec.toFixed(3),
      "-i",
      outMp4Path,
      "-vframes",
      "1",
      "-q:v",
      "3",
      outThumbPath,
    ]);

    const cleanSlug =
      params.outputTitleSlug
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .slice(0, 36) || "mashup";

    const videoFileName = `${cleanSlug}-mashup-${params.recipe.preset}.mp4`;
    const videoKey = buildStorageKey("rendered", videoFileName);
    const thumbKey = buildStorageKey("thumbs", `${cleanSlug}-mashup.jpg`);

    const [storedVideo, storedThumb, coverCandidates] = await Promise.all([
      putMediaObject(videoKey, outMp4Path, "video/mp4"),
      putMediaObject(thumbKey, outThumbPath, "image/jpeg"),
      extractCoverCandidatesFromLocalMp4({
        localMp4Path: outMp4Path,
        durationSec,
        dropImpactRelSec: firstFlash?.timeSec,
        cleanSlug: `${cleanSlug}-mashup`,
      }),
    ]);

    return {
      videoStorageKey: storedVideo.key,
      videoUrl: storedVideo.publicUrl,
      videoFileName,
      videoSizeBytes: storedVideo.sizeBytes,
      thumbnailStorageKey: storedThumb.key,
      thumbnailUrl: storedThumb.publicUrl,
      coverOffsetSec: Number(thumbTimeSec.toFixed(2)),
      coverCandidates,
      durationSec,
    };
  } finally {
    cleanupTempFiles(drawtextTempFiles);
    for (const p of [outMp4Path, outThumbPath]) {
      if (existsSync(p)) {
        try {
          unlinkSync(p);
        } catch {
          // Ignore scratch cleanup
        }
      }
    }
    for (const loc of resolvedLocalClips.values()) {
      if (loc.isTemporary && existsSync(loc.localPath)) {
        try {
          unlinkSync(loc.localPath);
        } catch {
          // Ignore scratch cleanup
        }
      }
    }
  }
}

export interface RenderedVideoResult {
  videoStorageKey: string;
  videoUrl: string;
  videoFileName: string;
  videoSizeBytes: number;
  thumbnailStorageKey: string;
  thumbnailUrl: string;
  coverOffsetSec: number;
  coverCandidates: CoverFrameCandidate[];
  durationSec: number;
}

/**
 * Extracts 5 evenly distributed sharp JPEG cover candidates from a local MP4 file
 * (snapping one candidate directly onto the drop impact when available).
 */
export async function extractCoverCandidatesFromLocalMp4(params: {
  localMp4Path: string;
  durationSec: number;
  dropImpactRelSec?: number;
  cleanSlug: string;
}): Promise<CoverFrameCandidate[]> {
  const safeDur = Math.max(1, params.durationSec);
  const rawOffsets = [0.12, 0.32, 0.52, 0.72, 0.88].map((pct) =>
    Number(Math.max(0.1, Math.min(safeDur - 0.15, safeDur * pct)).toFixed(2)),
  );

  if (
    params.dropImpactRelSec !== undefined &&
    Number.isFinite(params.dropImpactRelSec) &&
    params.dropImpactRelSec > 0.1 &&
    params.dropImpactRelSec < safeDur - 0.2
  ) {
    const target = Number(Math.min(safeDur - 0.15, params.dropImpactRelSec + 0.2).toFixed(2));
    let closestIdx = 1;
    let bestDiff = Infinity;
    for (let i = 0; i < rawOffsets.length; i++) {
      const diff = Math.abs(rawOffsets[i]! - target);
      if (diff < bestDiff) {
        bestDiff = diff;
        closestIdx = i;
      }
    }
    rawOffsets[closestIdx] = target;
  }

  const uniqueOffsets = Array.from(new Set(rawOffsets)).sort((a, b) => a - b);
  const scratch = getScratchDir();
  const candidates: CoverFrameCandidate[] = [];

  for (let i = 0; i < uniqueOffsets.length; i++) {
    const offsetSec = uniqueOffsets[i]!;
    const localThumb = join(
      scratch,
      `cov-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}.jpg`,
    );
    try {
      await runFfmpeg([
        "-y",
        "-v",
        "error",
        "-ss",
        offsetSec.toFixed(3),
        "-i",
        params.localMp4Path,
        "-vframes",
        "1",
        "-vf",
        "scale=540:-2:flags=lanczos",
        "-q:v",
        "4",
        localThumb,
      ]);
      if (existsSync(localThumb)) {
        const key = buildStorageKey("thumbs", `${params.cleanSlug}-cand-${i}.jpg`);
        const stored = await putMediaObject(key, localThumb, "image/jpeg");
        candidates.push({ offsetSec, url: stored.publicUrl });
      }
    } catch {
      // Skip candidate if seek fails near EOF
    } finally {
      if (existsSync(localThumb)) {
        try {
          unlinkSync(localThumb);
        } catch {
          // ignore
        }
      }
    }
  }

  return candidates;
}

/**
 * Extracts a full-res 1080×1920 cover JPEG at an exact timestamp, optionally burning
 * a clean centered cover title inside the Instagram 1:1 grid safe zone.
 */
export async function renderCustomCoverFrame(params: {
  videoStorageKeyOrPath: string;
  offsetSec: number;
  titleText?: string;
  outputSlug: string;
}): Promise<{ storageKey: string; url: string; offsetSec: number }> {
  const localVideo =
    isWithinManagedMediaDirs(params.videoStorageKeyOrPath) &&
    existsSync(params.videoStorageKeyOrPath)
      ? { localPath: params.videoStorageKeyOrPath, isTemporary: false }
      : await ensureLocalMediaFile(params.videoStorageKeyOrPath);

  const scratch = getScratchDir();
  const outThumbPath = join(scratch, `custom-cover-${randomUUID()}.jpg`);
  const drawtextTempFiles: string[] = [];

  try {
    const safeOffset = Math.max(0, Number(params.offsetSec.toFixed(3)));
    const vfParts: string[] = ["scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"];
    const cleanTitle = params.titleText?.trim();
    if (cleanTitle) {
      const lines = wrapHookOverlayLines(cleanTitle, 22);
      if (lines.length > 0) {
        const fontFile = findDrawtextFontFile();
        const fontArg = fontFile ? `fontfile='${escapeFfmpegFilterPath(fontFile)}':` : "";
        const fontSize = lines.length > 1 ? 52 : 60;
        const lineStepPx = Math.round(fontSize * 1.42);
        const startY = lines.length > 1 ? "h*0.44" : "h*0.47";
        lines.forEach((line, idx) => {
          const { arg: textFileArg } = createSafeDrawtextFileArg(line, drawtextTempFiles);
          vfParts.push(
            `drawtext=${fontArg}${textFileArg}:fontcolor=white:fontsize=${fontSize}:` +
              `borderw=2:bordercolor=black@0.7:shadowcolor=black@0.8:shadowx=2:shadowy=3:` +
              `box=1:boxcolor=0x130e24@0.76:boxborderw=24:` +
              `x=(w-text_w)/2:y=${startY}+${idx * lineStepPx}`,
          );
        });
      }
    }

    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-ss",
      safeOffset.toFixed(3),
      "-i",
      localVideo.localPath,
      "-vframes",
      "1",
      "-vf",
      vfParts.join(","),
      "-q:v",
      "2",
      outThumbPath,
    ]);

    const cleanSlug =
      params.outputSlug
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .slice(0, 40) || "cover";
    const key = buildStorageKey("thumbs", `${cleanSlug}-cover.jpg`);
    const stored = await putMediaObject(key, outThumbPath, "image/jpeg");
    return {
      storageKey: stored.key,
      url: stored.publicUrl,
      offsetSec: safeOffset,
    };
  } finally {
    cleanupTempFiles(drawtextTempFiles);
    if (existsSync(outThumbPath)) {
      try {
        unlinkSync(outThumbPath);
      } catch {
        // ignore
      }
    }
    if (localVideo.isTemporary && existsSync(localVideo.localPath)) {
      try {
        unlinkSync(localVideo.localPath);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Renders a single-take beat-synced vertical video + JPEG poster thumbnail via native FFmpeg
 * and uploads both outputs to MediaStorage (Local NVMe or Cloudflare R2 / S3).
 */
export async function renderSingleTakeVideo(params: {
  rawClipStorageKeyOrPath: string;
  masterAudioLocalPath: string;
  recipe: PostEditRecipe;
  outputTitleSlug: string;
  width?: number;
  height?: number;
  fps?: number;
}): Promise<RenderedVideoResult> {
  const seg = params.recipe.segments[0];
  if (!seg) {
    throw new Error("Edit recipe contains no video segment to render.");
  }

  const clipLocal =
    isWithinManagedMediaDirs(params.rawClipStorageKeyOrPath) &&
    existsSync(params.rawClipStorageKeyOrPath)
      ? { localPath: params.rawClipStorageKeyOrPath, isTemporary: false }
      : await ensureLocalMediaFile(params.rawClipStorageKeyOrPath);

  const scratch = getScratchDir();
  const stamp = randomUUID();
  const outMp4Path = join(scratch, `render-${stamp}.mp4`);
  const outThumbPath = join(scratch, `thumb-${stamp}.jpg`);
  const drawtextTempFiles: string[] = [];

  try {
    const { videoFilter, audioFilter, durationSec, tempFiles } = buildSingleTakeFiltergraph(
      params.recipe,
      {
        width: params.width,
        height: params.height,
        fps: params.fps,
      },
    );
    drawtextTempFiles.push(...tempFiles);

    // 1. Render vertical H.264 + direct master AAC
    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-ss",
      seg.sourceStartSec.toFixed(3),
      "-t",
      durationSec.toFixed(3),
      "-i",
      clipLocal.localPath,
      "-ss",
      params.recipe.masterStartSec.toFixed(3),
      "-t",
      durationSec.toFixed(3),
      "-i",
      params.masterAudioLocalPath,
      "-filter_complex",
      `[0:v]${videoFilter}[vout];[1:a]${audioFilter}[aout]`,
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "-movflags",
      "+faststart",
      outMp4Path,
    ]);

    // 2. Extract crisp poster thumbnail near the drop impact (or 35% into clip)
    const firstFlash = params.recipe.fxEvents.find((e) => e.type === "drop_flash");
    const thumbTimeSec = Math.min(
      Math.max(0.1, durationSec - 0.2),
      firstFlash ? firstFlash.timeSec + 0.25 : durationSec * 0.35,
    );

    await runFfmpeg([
      "-y",
      "-v",
      "error",
      "-ss",
      thumbTimeSec.toFixed(3),
      "-i",
      outMp4Path,
      "-vframes",
      "1",
      "-q:v",
      "3",
      outThumbPath,
    ]);

    const cleanSlug =
      params.outputTitleSlug
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .slice(0, 40) || "auto-edit";

    const videoFileName = `${cleanSlug}-${params.recipe.preset}.mp4`;
    const videoKey = buildStorageKey("rendered", videoFileName);
    const thumbKey = buildStorageKey("thumbs", `${cleanSlug}.jpg`);

    const [storedVideo, storedThumb, coverCandidates] = await Promise.all([
      putMediaObject(videoKey, outMp4Path, "video/mp4"),
      putMediaObject(thumbKey, outThumbPath, "image/jpeg"),
      extractCoverCandidatesFromLocalMp4({
        localMp4Path: outMp4Path,
        durationSec,
        dropImpactRelSec: firstFlash?.timeSec,
        cleanSlug,
      }),
    ]);

    return {
      videoStorageKey: storedVideo.key,
      videoUrl: storedVideo.publicUrl,
      videoFileName,
      videoSizeBytes: storedVideo.sizeBytes,
      thumbnailStorageKey: storedThumb.key,
      thumbnailUrl: storedThumb.publicUrl,
      coverOffsetSec: Number(thumbTimeSec.toFixed(2)),
      coverCandidates,
      durationSec,
    };
  } finally {
    cleanupTempFiles(drawtextTempFiles);
    for (const p of [outMp4Path, outThumbPath]) {
      if (existsSync(p)) {
        try {
          unlinkSync(p);
        } catch {
          // Ignore scratch cleanup errors
        }
      }
    }
    if (clipLocal.isTemporary && existsSync(clipLocal.localPath)) {
      try {
        unlinkSync(clipLocal.localPath);
      } catch {
        // Ignore scratch cleanup errors
      }
    }
  }
}
