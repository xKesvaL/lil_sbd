import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { EditPreset, PlatformCopyVariants, TrackAudioAnalysis } from "@lilsbd/db/schema";
import { ensureLocalMediaFile, getScratchDir } from "./media-storage.server";
import { planMusicalDropWindow } from "./video-editor.server";
import {
  buildTrackDownloadLink,
  buildTrackSmartLink,
  computeReleasePhase,
  extractCollaborators,
  normalizeCollaboratorHandles,
} from "./release-campaigns.server";

export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

export const platformCopyVariantsSchema = z
  .object({
    youtube_shorts: z
      .object({
        title: z.string().max(100).optional(),
        description: z.string().max(900).optional(),
      })
      .optional(),
    instagram_reels: z
      .object({
        caption: z.string().max(600).optional(),
        hashtags: z.array(z.string().min(1)).max(8).optional(),
      })
      .optional(),
    tiktok: z
      .object({
        caption: z.string().max(400).optional(),
        hashtags: z.array(z.string().min(1)).max(8).optional(),
      })
      .optional(),
  })
  .optional();

export const geminiDirectionOutputSchema = z.object({
  activeDancingStartSec: z.number().min(0),
  activeDancingEndSec: z.number().min(0),
  recommendedMasterStartSec: z.number().min(0),
  recommendedDurationSec: z.number().min(4).max(45),
  recommendedPreset: z.enum(["subtle", "punchy", "hard"]),
  preferredTakeOrder: z.array(z.number().int().min(0)).optional(),
  sceneSummary: z.string().min(1).max(180),
  directorNotes: z.string().min(1).max(260),
  title: z.string().min(1).max(100),
  caption: z.string().min(1).max(600),
  hookOverlayText: z.string().max(90),
  hashtags: z.array(z.string().min(1)).min(1).max(8),
  platformCopy: platformCopyVariantsSchema,
});

export type GeminiDirectionOutput = z.infer<typeof geminiDirectionOutputSchema>;

export const geminiCopyOutputSchema = z.object({
  title: z.string().min(1).max(100),
  caption: z.string().min(1).max(600),
  hookOverlayText: z.string().max(90),
  hashtags: z.array(z.string().min(1)).min(1).max(8),
  platformCopy: platformCopyVariantsSchema,
});

export type GeminiCopyOutput = z.infer<typeof geminiCopyOutputSchema>;

export interface DirectorTrackContext {
  title: string;
  slug?: string | null;
  bpm: number;
  albumOrChapter?: string | null;
  releaseDate?: Date | string | null;
  scheduledFor?: Date | string | null;
  stageName: string;
  defaultBioLink: string;
  streamingUrl?: string | null;
  smartLinkUrl?: string | null;
  downloadUrl?: string | null;
  artists?: string[] | null;
  collaboratorHandles?: string[] | null;
  isFreeDownload?: boolean | null;
}

function resolveDirectorCopyContext(trackContext: DirectorTrackContext) {
  const isFree = Boolean(trackContext.isFreeDownload);
  const phase = computeReleasePhase(
    trackContext.releaseDate,
    trackContext.scheduledFor,
    isFree,
  );
  const collaborators = extractCollaborators(trackContext.artists, trackContext.stageName);
  const handles = normalizeCollaboratorHandles(trackContext.collaboratorHandles);
  const collabMention =
    handles.length > 0
      ? ` w/ ${handles.join(" ")}`
      : collaborators.length > 0
        ? ` w/ ${collaborators.join(" & ")}`
        : "";
  const primaryLink = isFree
    ? trackContext.downloadUrl ||
      (trackContext.slug
        ? buildTrackDownloadLink(trackContext.slug, trackContext.defaultBioLink)
        : `${trackContext.defaultBioLink.replace(/\/$/, "")}/download`)
    : trackContext.smartLinkUrl ||
      (trackContext.slug
        ? buildTrackSmartLink(trackContext.slug, trackContext.defaultBioLink)
        : trackContext.streamingUrl || trackContext.defaultBioLink || "https://lilsbd.com");

  return {
    isFree,
    phase,
    collaborators,
    handles,
    collabMention,
    primaryLink,
  };
}

export interface DirectClipResult {
  direction: GeminiDirectionOutput;
  source: "gemini" | "deterministic_fallback";
  model: string;
  fallbackReason?: string;
}

export function resolveGeminiConfig(profileModelOverride?: string | null): {
  apiKey: string | null;
  model: string;
} {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || null;
  const model =
    profileModelOverride?.trim() || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  return { apiKey, model };
}

function normalizeHashtags(tags: string[]): string[] {
  const cleaned = tags
    .map((t) => t.trim().replace(/\s+/g, ""))
    .filter(Boolean)
    .map((t) => (t.startsWith("#") ? t.toLowerCase() : `#${t.toLowerCase()}`));
  return Array.from(new Set(cleaned)).slice(0, 6);
}

/**
 * Ensures every directed or fallback post has tailored YouTube Shorts, Instagram Reels,
 * and TikTok copy variants (merging Gemini output with smart defaults when partial).
 */
export function buildNormalizedPlatformCopy(params: {
  baseTitle: string;
  baseCaption: string;
  baseHashtags: string[];
  trackContext: DirectorTrackContext;
  rawPlatformCopy?: PlatformCopyVariants | null;
}): PlatformCopyVariants {
  const ctx = resolveDirectorCopyContext(params.trackContext);
  const raw = params.rawPlatformCopy ?? {};
  const normalizedBaseTags = normalizeHashtags(params.baseHashtags);

  const ytTitleRaw =
    raw.youtube_shorts?.title?.trim() ||
    `${params.trackContext.stageName} - ${params.trackContext.title}${ctx.collabMention} (${params.trackContext.bpm} BPM Uptempo)`;
  const ytTitle = ytTitleRaw.length <= 100 ? ytTitleRaw : `${ytTitleRaw.slice(0, 97)}...`;

  const ytDescRaw =
    raw.youtube_shorts?.description?.trim() ||
    `${params.baseCaption}\n\nTrack: ${params.trackContext.title} (${params.trackContext.bpm} BPM)\n${ctx.isFree ? "Free Download" : "Listen"}: ${ctx.primaryLink}\n\n${normalizedBaseTags.join(" ")}`;

  const igCaption = raw.instagram_reels?.caption?.trim() || params.baseCaption;
  const igTags = raw.instagram_reels?.hashtags?.length
    ? normalizeHashtags(raw.instagram_reels.hashtags)
    : normalizedBaseTags.slice(0, 5);

  const ttCaption =
    raw.tiktok?.caption?.trim() ||
    (ctx.phase.canSayOutNow
      ? `${params.trackContext.title}${ctx.collabMention} · ${params.trackContext.bpm} BPM — ${ctx.isFree ? "free DL in bio" : "out everywhere"}`
      : `${params.trackContext.title}${ctx.collabMention} · ${params.trackContext.bpm} BPM (${ctx.phase.badgeSuggestion.toLowerCase()})`);
  const ttTags = raw.tiktok?.hashtags?.length
    ? normalizeHashtags(raw.tiktok.hashtags)
    : normalizedBaseTags.slice(0, 4);

  return {
    youtube_shorts: {
      title: ytTitle,
      description: ytDescRaw.slice(0, 900),
    },
    instagram_reels: {
      caption: igCaption.slice(0, 600),
      hashtags: igTags,
    },
    tiktok: {
      caption: ttCaption.slice(0, 400),
      hashtags: ttTags,
    },
  };
}

function runFfmpegProxy(args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 12_000) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => rejectPromise(new Error(`FFmpeg proxy error: ${err.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`FFmpeg proxy exited (${code}): ${stderr.slice(-400).trim()}`));
        return;
      }
      resolvePromise();
    });
  });
}

/**
 * Generates a tiny, token-efficient 360p @ 2fps muted H.264 proxy (typically 200KB–1MB)
 * in local NVMe scratch so Gemini can inspect visual energy & camera walk-up without burning tokens.
 */
export async function createGeminiVideoProxy(
  rawClipLocalPath: string,
  maxDurationSec = 75,
  startSec = 0,
): Promise<{ proxyPath: string; sizeBytes: number }> {
  const scratch = getScratchDir();
  const proxyPath = join(
    scratch,
    `gemini-proxy-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`,
  );

  const safeStart = Math.max(0, Number(startSec.toFixed(2)));
  await runFfmpegProxy([
    "-y",
    "-v",
    "error",
    ...(safeStart > 0 ? ["-ss", String(safeStart)] : []),
    "-t",
    String(maxDurationSec),
    "-i",
    rawClipLocalPath,
    "-an",
    "-vf",
    "fps=2,scale=360:-2:flags=fast_bilinear,format=yuv420p",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "34",
    "-movflags",
    "+faststart",
    proxyPath,
  ]);

  const sizeBytes = statSync(proxyPath).size;
  return { proxyPath, sizeBytes };
}

/**
 * Deterministic direct/non-corny fallback when GEMINI_API_KEY is unset or rate-limited.
 */
export function buildDeterministicDirectionFallback(params: {
  clipDurationSec: number;
  detectedOffsetSec: number;
  trackAnalysis: TrackAudioAnalysis;
  trackContext: DirectorTrackContext;
  preferredPreset?: EditPreset;
  variationIndex?: number;
}): GeminiDirectionOutput {
  const {
    clipDurationSec,
    detectedOffsetSec,
    trackAnalysis,
    trackContext,
    preferredPreset = "punchy",
    variationIndex = 0,
  } = params;

  const validMin = Math.max(0, detectedOffsetSec);
  const validMax = Math.min(trackAnalysis.durationSec, detectedOffsetSec + clipDurationSec);
  const overlap = Math.max(1, validMax - validMin);

  const structuralDrops = trackAnalysis.drops.filter(
    (d) =>
      (d.kind ?? "drop") === "drop" &&
      d.dropImpactSec >= validMin + 1 &&
      d.dropImpactSec <= validMax - 2.5,
  );
  const overlappingDrops =
    structuralDrops.length > 0
      ? structuralDrops
      : trackAnalysis.drops.filter(
          (d) => d.dropImpactSec >= validMin + 1 && d.dropImpactSec <= validMax - 2.5,
        );
  const chosenDrop =
    overlappingDrops.length > 0
      ? overlappingDrops[variationIndex % overlappingDrops.length]
      : undefined;

  let masterStartSec = validMin;
  let durationSec = Math.min(overlap, Math.max(4, Math.min(24, overlap > 24 ? 20 : overlap)));
  if (chosenDrop) {
    const planned = planMusicalDropWindow({
      drop: chosenDrop,
      trackAnalysis,
      windowMin: validMin,
      windowMax: validMax,
      maxDurationSec: 42,
    });
    masterStartSec = planned.masterStartSec;
    durationSec = planned.durationSec;
  } else if (overlap > durationSec + 1.2) {
    masterStartSec = validMin + Math.min(1.5, (overlap - durationSec) * 0.4);
  }

  const rawStart = Math.max(0, Number((masterStartSec - detectedOffsetSec).toFixed(2)));
  const rawEnd = Math.min(clipDurationSec, Number((rawStart + durationSec).toFixed(2)));

  const ctx = resolveDirectorCopyContext(trackContext);
  const isUnreleased = !ctx.phase.canSayOutNow;
  const link = ctx.primaryLink;
  const countdownPhrase =
    ctx.phase.phase === "countdown"
      ? ctx.phase.daysUntilRelease === 1
        ? "Drops tomorrow"
        : `Drops in ${ctx.phase.daysUntilRelease} days`
      : "Dropping soon";
  const liveCta = ctx.isFree
    ? `Free WAV & MP3 download — ${link}`
    : `Out everywhere — ${link}`;

  const copyVariations: GeminiCopyOutput[] = [
    {
      title: `${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM) — ${trackContext.stageName}`,
      caption: isUnreleased
        ? `Testing ${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). ${countdownPhrase}. ${link}`
        : `${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). ${liveCta}`,
      hookOverlayText: isUnreleased
        ? `${trackContext.title} · ${ctx.phase.badgeSuggestion}`
        : `${trackContext.title} · ${trackContext.bpm} BPM`,
      hashtags: ["#uptempohardcore", "#zaagkick", "#harddance", "#lilsbd"],
    },
    {
      title: `${trackContext.title} — Drop Check (${trackContext.bpm} BPM)`,
      caption: isUnreleased
        ? `Unreleased ${trackContext.bpm} BPM cut: ${trackContext.title}${ctx.collabMention}. ${countdownPhrase}.`
        : ctx.isFree
          ? `Main drop from ${trackContext.title}${ctx.collabMention}. Grab the free DJ download — ${link}`
          : `Main drop from ${trackContext.title}${ctx.collabMention}. Full track everywhere — ${link}`,
      hookOverlayText: `Kick switch — ${trackContext.title}`,
      hashtags: ["#uptempo", "#zaagkicks", "#hardcore", "#lilsbd"],
    },
    {
      title: `${trackContext.stageName} — ${trackContext.title} (${trackContext.bpm} BPM)`,
      caption: isUnreleased
        ? `Preview of ${trackContext.title}${ctx.collabMention}. ${countdownPhrase}.`
        : ctx.isFree
          ? `${trackContext.title}${ctx.collabMention} — free bootleg / DJ tool live now at ${link}`
          : `${trackContext.title}${ctx.collabMention} — sharp zaag kicks, zero filler. Listen at ${link}`,
      hookOverlayText: `${trackContext.bpm} BPM zaag pressure`,
      hashtags: ["#uptempohardcore", "#harddance", "#rawtempo", "#lilsbd"],
    },
    {
      title: `${trackContext.title} — Second Half Switch (${trackContext.bpm} BPM)`,
      caption: isUnreleased
        ? `Another section from ${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). ${countdownPhrase}.`
        : ctx.isFree
          ? `Favorite kick switch on ${trackContext.title}${ctx.collabMention}. Free download live now — ${link}`
          : `Favorite kick switch on ${trackContext.title}${ctx.collabMention}. Full track live now — ${link}`,
      hookOverlayText: `${trackContext.title} — switch`,
      hashtags: ["#uptempohardcore", "#zaag", "#hardcoremusic", "#lilsbd"],
    },
    {
      title: `${trackContext.title} · Zaag Cut (${trackContext.bpm} BPM)`,
      caption: isUnreleased
        ? `Pre-release check on ${trackContext.title}${ctx.collabMention}. ${countdownPhrase}.`
        : ctx.isFree
          ? `Heavy cut from ${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). Free WAV/MP3 at ${link}`
          : `Heavy cut from ${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). Listen at ${link}`,
      hookOverlayText: `Zaag cut · ${trackContext.bpm} BPM`,
      hashtags: ["#zaagkick", "#uptempo", "#hardstyle", "#lilsbd"],
    },
    {
      title: `${trackContext.title} — Peak Drop (${trackContext.stageName})`,
      caption: isUnreleased
        ? `Late drop section of ${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM). ${countdownPhrase}.`
        : ctx.isFree
          ? `Peak section from ${trackContext.title}${ctx.collabMention}. Free download for DJs & fans — ${link}`
          : `Peak section from ${trackContext.title}${ctx.collabMention}. Full release at ${link}`,
      hookOverlayText: `${trackContext.stageName} — ${trackContext.title}`,
      hashtags: ["#uptempohardcore", "#harddance", "#kickroll", "#lilsbd"],
    },
    {
      title: `${trackContext.bpm} BPM — ${trackContext.title}`,
      caption: isUnreleased
        ? `Upcoming uptempo cut: ${trackContext.title}${ctx.collabMention}. ${countdownPhrase}.`
        : ctx.isFree
          ? `Still one of my favorite tools to play out: ${trackContext.title}${ctx.collabMention}. Free DL — ${link}`
          : `Still one of my favorite drops to play out: ${trackContext.title}${ctx.collabMention}. Full track — ${link}`,
      hookOverlayText: `${trackContext.bpm} BPM · ${trackContext.title}`,
      hashtags: ["#uptempo", "#hardcore", "#zaagkicks", "#lilsbd"],
    },
    {
      title: `${trackContext.title} — Live Energy Cut`,
      caption: isUnreleased
        ? `Testing how ${trackContext.title}${ctx.collabMention} translates at full volume. ${countdownPhrase}.`
        : `${trackContext.title}${ctx.collabMention} (${trackContext.bpm} BPM) — loud, sharp, musical. ${link}`,
      hookOverlayText: isUnreleased
        ? `${ctx.phase.badgeSuggestion} — ${trackContext.title}`
        : ctx.isFree
          ? `Free DL — ${trackContext.title}`
          : `Out now — ${trackContext.title}`,
      hashtags: ["#uptempohardcore", "#zaagkick", "#rawtempo", "#lilsbd"],
    },
  ];

  const chosenCopy = copyVariations[Math.abs(variationIndex) % copyVariations.length]!;
  const platformCopy = buildNormalizedPlatformCopy({
    baseTitle: chosenCopy.title,
    baseCaption: chosenCopy.caption,
    baseHashtags: chosenCopy.hashtags,
    trackContext,
  });

  return {
    activeDancingStartSec: rawStart,
    activeDancingEndSec: rawEnd,
    recommendedMasterStartSec: Number(masterStartSec.toFixed(2)),
    recommendedDurationSec: Number(durationSec.toFixed(2)),
    recommendedPreset: preferredPreset,
    sceneSummary: "Vertical performance take synced to track drop.",
    directorNotes: chosenDrop
      ? `DSP framed ${chosenDrop.label} (${chosenDrop.dropImpactSec.toFixed(1)}s) with buildup lead-in.`
      : "DSP trimmed start/end buffer and aligned beat grid.",
    ...chosenCopy,
    platformCopy,
  };
}

function parseJsonFromGeminiResponse(rawJson: unknown): unknown {
  const response = rawJson as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    error?: { message?: string };
  };

  if (response.error?.message) {
    throw new Error(`Gemini API error: ${response.error.message}`);
  }

  const text = response.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();

  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }

  // Strip optional markdown code fences if present
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  return JSON.parse(cleaned);
}

/**
 * Enforces Gemini's detected activeDancingStartSec / activeDancingEndSec bounds
 * (in raw clip time) against master track coordinates so camera walk-up / walk-away
 * dead air never slips into the final rendered window.
 */
export function clampDirectionToActiveDancingWindow(params: {
  recommendedMasterStartSec: number;
  recommendedDurationSec: number;
  activeDancingStartSec: number;
  activeDancingEndSec: number;
  clipDurationSec: number;
  detectedOffsetSec: number;
  trackDurationSec: number;
}): {
  recommendedMasterStartSec: number;
  recommendedDurationSec: number;
  activeDancingStartSec: number;
  activeDancingEndSec: number;
} {
  const validMasterMin = Math.max(0, params.detectedOffsetSec);
  const validMasterMax = Math.min(
    params.trackDurationSec,
    params.detectedOffsetSec + Math.max(0.5, params.clipDurationSec),
  );

  const safeRawStart = Math.max(
    0,
    Math.min(params.clipDurationSec, params.activeDancingStartSec),
  );
  const safeRawEnd = Math.max(
    safeRawStart,
    Math.min(params.clipDurationSec, params.activeDancingEndSec),
  );

  const activeMasterMin = Math.max(validMasterMin, params.detectedOffsetSec + safeRawStart);
  const activeMasterMax = Math.min(validMasterMax, params.detectedOffsetSec + safeRawEnd);

  // Use active dancing bounds whenever they leave at least 4s of usable footage;
  // otherwise fall back cleanly to the full clip/master overlap.
  const hasUsableActiveWindow = activeMasterMax - activeMasterMin >= 4.0;
  const boundMin = hasUsableActiveWindow ? activeMasterMin : validMasterMin;
  const boundMax = hasUsableActiveWindow ? activeMasterMax : validMasterMax;

  const maxAllowedDur = Math.max(0.5, boundMax - boundMin);
  const targetDur = Math.min(maxAllowedDur, Math.max(4, Math.min(45, params.recommendedDurationSec)));
  const clampedDur = maxAllowedDur < 4 ? maxAllowedDur : targetDur;
  const clampedMasterStart = Math.max(
    boundMin,
    Math.min(boundMax - clampedDur, params.recommendedMasterStartSec),
  );

  return {
    recommendedMasterStartSec: Number(clampedMasterStart.toFixed(2)),
    recommendedDurationSec: Number(clampedDur.toFixed(2)),
    activeDancingStartSec: Number(safeRawStart.toFixed(2)),
    activeDancingEndSec: Number(safeRawEnd.toFixed(2)),
  };
}

/**
 * Calls Gemini with a tiny 360p @ 2fps proxy + DSP beat/drop JSON in one structured call.
 * Automatically falls back to deterministic DSP direction if API key is missing or rate-limited.
 */
export async function directClipWithGemini(params: {
  rawClipStorageKeyOrPath: string;
  clipDurationSec: number;
  detectedOffsetSec: number;
  syncConfidence: number;
  trackAnalysis: TrackAudioAnalysis;
  trackContext: DirectorTrackContext;
  preferredPreset?: EditPreset;
  profileGeminiModel?: string | null;
  variationSeed?: number;
  previousTitle?: string | null;
  takeCount?: number;
  packSectionHint?: string;
  targetMasterStartSec?: number;
  targetDurationSec?: number;
}): Promise<DirectClipResult> {
  const { apiKey, model } = resolveGeminiConfig(params.profileGeminiModel);
  const fallback = () =>
    buildDeterministicDirectionFallback({
      clipDurationSec: params.clipDurationSec,
      detectedOffsetSec: params.detectedOffsetSec,
      trackAnalysis: params.trackAnalysis,
      trackContext: params.trackContext,
      preferredPreset: params.preferredPreset,
      variationIndex: params.variationSeed ?? 0,
    });

  if (!apiKey) {
    return {
      direction: fallback(),
      source: "deterministic_fallback",
      model,
      fallbackReason: "GEMINI_API_KEY not configured",
    };
  }

  const clipLocal = existsSync(params.rawClipStorageKeyOrPath)
    ? { localPath: params.rawClipStorageKeyOrPath, isTemporary: false }
    : await ensureLocalMediaFile(params.rawClipStorageKeyOrPath);

  let proxyPath: string | null = null;
  try {
    const proxyStartSec =
      typeof params.targetMasterStartSec === "number" && Number.isFinite(params.targetMasterStartSec)
        ? Math.max(0, params.targetMasterStartSec - params.detectedOffsetSec - 2)
        : 0;
    const proxyMaxDur =
      typeof params.targetDurationSec === "number" && Number.isFinite(params.targetDurationSec)
        ? Math.max(24, Math.min(45, params.targetDurationSec + 10))
        : 75;
    const proxy = await createGeminiVideoProxy(clipLocal.localPath, proxyMaxDur, proxyStartSec);
    proxyPath = proxy.proxyPath;

    // Inline upload cap (~14 MB safety ceiling; 360p@2fps is normally < 1.5 MB)
    if (proxy.sizeBytes > 14 * 1024 * 1024) {
      throw new Error("Video proxy exceeds 14MB inline limit");
    }

    const proxyBase64 = readFileSync(proxyPath).toString("base64");
    const validMasterMin = Math.max(0, params.detectedOffsetSec);
    const validMasterMax = Math.min(
      params.trackAnalysis.durationSec,
      params.detectedOffsetSec + params.clipDurationSec,
    );

    const dropsInRange = params.trackAnalysis.drops.map((d) => {
      const kind = d.kind ?? "drop";
      const isStructural = kind === "drop";
      const planned =
        isStructural &&
        d.dropImpactSec >= validMasterMin + 1 &&
        d.dropImpactSec <= validMasterMax - 3
          ? planMusicalDropWindow({
              drop: d,
              trackAnalysis: params.trackAnalysis,
              windowMin: validMasterMin,
              windowMax: validMasterMax,
              maxDurationSec: 42,
            })
          : null;
      return {
        kind,
        label: d.label,
        buildupStartMasterSec: d.startSec,
        dropImpactMasterSec: d.dropImpactSec,
        endMasterSec: d.endSec,
        dropLengthSec: Number(Math.max(0, d.endSec - d.dropImpactSec).toFixed(1)),
        ...(planned
          ? {
              suggestedFullArcStartSec: planned.masterStartSec,
              suggestedFullArcDurationSec: planned.durationSec,
            }
          : {}),
      };
    });

    const copyCtx = resolveDirectorCopyContext(params.trackContext);

    const promptText = [
      `You are the video editor & copywriter for ${params.trackContext.stageName}, an uptempo hardcore / hard dance artist (zaag kicks with a real musical backbone).`,
      `Watch this 2fps low-res proxy of a raw vertical dancing clip and inspect the DSP audio timeline below.`,
      ``,
      `TRACK & SYNC DATA:`,
      `- Track: "${params.trackContext.title}" (${params.trackContext.bpm} BPM) [${copyCtx.phase.label}]`,
      copyCtx.collaborators.length > 0
        ? `- Collaborators / Co-Artists: ${copyCtx.collaborators.join(", ")}${copyCtx.handles.length > 0 ? ` (tag handles: ${copyCtx.handles.join(" ")})` : ""}. Credit them naturally in the caption.`
        : "",
      `- Release type: ${copyCtx.isFree ? "FREE BOOTLEG / DJ TOOL DOWNLOAD (direct listeners to the free download URL, NOT Spotify)" : "OFFICIAL STREAMING RELEASE (use the /listen smart link)"}`,
      `- Release phase guardrail: ${copyCtx.phase.aiCopyDirective}`,
      `- Raw clip duration: ${params.clipDurationSec.toFixed(2)}s`,
      `- Acoustic sync mapping: masterTimeSec = rawClipTimeSec + ${params.detectedOffsetSec.toFixed(2)} (confidence ${Math.round(params.syncConfidence * 100)}%)`,
      `- Valid overlap in master track: ${validMasterMin.toFixed(2)}s to ${validMasterMax.toFixed(2)}s`,
      `- Detected drops in track: ${JSON.stringify(dropsInRange)}`,
      `- Primary CTA link: ${copyCtx.primaryLink}`,
      params.takeCount && params.takeCount > 1
        ? `- MULTI-TAKE MASHUP: ${params.takeCount} synced camera angles will be beat-cut together on bars & kick switches. Optionally return preferredTakeOrder (0-based array of take indices) for the cut order.`
        : "",
      params.variationSeed
        ? `- VARIATION REQUEST #${params.variationSeed}: Pick a fresh angle/caption different from "${params.previousTitle || "previous draft"}".`
        : "",
      params.packSectionHint
        ? `- CONTENT PACK SLICE: This video is specifically highlighting "${params.packSectionHint}". Write a unique, non-repetitive title, caption, and hook tailored to this specific moment of the track.`
        : "",
      ``,
      `EDITING & TONE RULES:`,
      `1. Trim out any dead air at the start/end where the artist is setting up the phone, walking back, or walking toward the camera to stop recording.`,
      `2. Choose recommendedMasterStartSec inside [${validMasterMin.toFixed(2)}, ${Math.max(validMasterMin, validMasterMax - 4).toFixed(2)}] and recommendedDurationSec between 12 and 42s (clamped to available active dancing overlap). Follow the FULL musical arc of the chosen drop (use suggestedFullArcStartSec / suggestedFullArcDurationSec when available): start ~2 bars before the drop impact and let the edit run through any 2nd half / kick switch to the drop's natural end instead of cutting a long drop short at 16s.`,
      `3. Pick recommendedPreset ("subtle" | "punchy" | "hard") matching the clip's energy and lighting.`,
      `4. Write English-only copy in a professional, human, direct, NON-CORNY artist voice.`,
      `   Pure music showcase ONLY (focus on the track, BPM, kick/sound energy, and the primary CTA link). NEVER mention any production course, free course, lessons, or tutorials.`,
      `   STRICTLY AVOID cringe engagement bait or clichés (no "WAIT TILL THE END", "ARE YOU READY?!", "DROP A 🔥", "THIS SLAPS", or emoji spam).`,
      `5. Also return tailored per-platform copy inside "platformCopy" in this same call:`,
      `   - youtube_shorts: searchable title (<= 100 chars, include track name, BPM, uptempo/zaag keywords) + description with ${copyCtx.primaryLink}.`,
      `   - instagram_reels: short, direct, human caption + 4–5 focused hashtags.`,
      `   - tiktok: punchy short native hook + 3–4 concise hashtags.`,
      `6. Return ONLY valid JSON matching this exact shape:`,
      `{"activeDancingStartSec":number,"activeDancingEndSec":number,"recommendedMasterStartSec":number,"recommendedDurationSec":number,"recommendedPreset":"subtle"|"punchy"|"hard","sceneSummary":string,"directorNotes":string,"title":string,"caption":string,"hookOverlayText":string,"hashtags":string[],"platformCopy":{"youtube_shorts":{"title":string,"description":string},"instagram_reels":{"caption":string,"hashtags":string[]},"tiktok":{"caption":string,"hashtags":string[]}}}`,
    ]
      .filter(Boolean)
      .join("\n");

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                inline_data: {
                  mime_type: "video/mp4",
                  data: proxyBase64,
                },
              },
              { text: promptText },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: params.variationSeed ? 0.85 : 0.45,
        },
      }),
    });

    const json = await res.json();
    if (!res.ok) {
      const msg = (json as { error?: { message?: string } })?.error?.message || `HTTP ${res.status}`;
      throw new Error(msg);
    }

    const parsedRaw = parseJsonFromGeminiResponse(json);
    const validated = geminiDirectionOutputSchema.parse(parsedRaw);

    // Clamp Gemini's timestamps strictly inside active dancing bounds & valid overlap
    const clampedWindow = clampDirectionToActiveDancingWindow({
      recommendedMasterStartSec: validated.recommendedMasterStartSec,
      recommendedDurationSec: validated.recommendedDurationSec,
      activeDancingStartSec: validated.activeDancingStartSec,
      activeDancingEndSec: validated.activeDancingEndSec,
      clipDurationSec: params.clipDurationSec,
      detectedOffsetSec: params.detectedOffsetSec,
      trackDurationSec: params.trackAnalysis.durationSec,
    });

    const normalizedTags = normalizeHashtags(validated.hashtags);
    const platformCopy = buildNormalizedPlatformCopy({
      baseTitle: validated.title,
      baseCaption: validated.caption,
      baseHashtags: normalizedTags,
      trackContext: params.trackContext,
      rawPlatformCopy: validated.platformCopy,
    });

    return {
      direction: {
        ...validated,
        ...clampedWindow,
        hashtags: normalizedTags,
        platformCopy,
      },
      source: "gemini",
      model,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Gemini direction failed";
    return {
      direction: fallback(),
      source: "deterministic_fallback",
      model,
      fallbackReason: reason.slice(0, 200),
    };
  } finally {
    if (proxyPath && existsSync(proxyPath)) {
      try {
        unlinkSync(proxyPath);
      } catch {
        // Ignore scratch cleanup errors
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

/**
 * Fast text-only copy re-roll (<1s, ~300 tokens) when the user likes the rendered edit
 * and wants fresh non-corny title, caption, hook overlay text, and hashtags.
 */
export async function rerollCopyWithGemini(params: {
  trackContext: DirectorTrackContext;
  sceneSummary?: string | null;
  previousCaption?: string | null;
  profileGeminiModel?: string | null;
  variationSeed?: number;
}): Promise<{
  copy: GeminiCopyOutput;
  source: "gemini" | "deterministic_fallback";
  model: string;
}> {
  const { apiKey, model } = resolveGeminiConfig(params.profileGeminiModel);
  const seed = params.variationSeed ?? Math.floor(Math.random() * 1000) + 1;

  const copyCtx = resolveDirectorCopyContext(params.trackContext);

  const fallbackCopy = (): GeminiCopyOutput => {
    const link = copyCtx.primaryLink;
    const isUnreleased = !copyCtx.phase.canSayOutNow;
    const countdownPhrase =
      copyCtx.phase.phase === "countdown"
        ? copyCtx.phase.daysUntilRelease === 1
          ? "Drops tomorrow"
          : `Drops in ${copyCtx.phase.daysUntilRelease} days`
        : "Dropping soon";

    const variations: GeminiCopyOutput[] = [
      {
        title: `${params.trackContext.title}${copyCtx.collabMention} — ${params.trackContext.bpm} BPM`,
        caption: isUnreleased
          ? `Full drop energy from ${params.trackContext.title}${copyCtx.collabMention}. ${countdownPhrase} — ${link}`
          : copyCtx.isFree
            ? `Full drop energy from ${params.trackContext.title}${copyCtx.collabMention}. Free WAV/MP3 download: ${link}`
            : `Full drop energy from ${params.trackContext.title}${copyCtx.collabMention}. Built around crisp zaag pressure and a real melodic backbone. Listen: ${link}`,
        hookOverlayText: isUnreleased
          ? `${params.trackContext.title} · ${copyCtx.phase.badgeSuggestion}`
          : `${params.trackContext.title} · ${params.trackContext.bpm} BPM`,
        hashtags: ["#uptempohardcore", "#zaagkick", "#harddance", "#lilsbd"],
      },
      {
        title: `${params.trackContext.stageName} — ${params.trackContext.title} Drop`,
        caption: isUnreleased
          ? `Testing ${params.trackContext.title}${copyCtx.collabMention} at ${params.trackContext.bpm} BPM. ${countdownPhrase}. ${link}`
          : copyCtx.isFree
            ? `Testing ${params.trackContext.title}${copyCtx.collabMention} at ${params.trackContext.bpm} BPM. Free DJ download: ${link}`
            : `Testing ${params.trackContext.title}${copyCtx.collabMention} at ${params.trackContext.bpm} BPM. No filler, straight to impact. ${link}`,
        hookOverlayText: `Kick switch · ${params.trackContext.title}`,
        hashtags: ["#uptempo", "#zaagkicks", "#hardcore", "#lilsbd"],
      },
      {
        title: `${params.trackContext.title} (${params.trackContext.bpm} BPM Cut)`,
        caption: isUnreleased
          ? `${params.trackContext.title}${copyCtx.collabMention} (${params.trackContext.bpm} BPM) — ${countdownPhrase}. ${link}`
          : copyCtx.isFree
            ? `${params.trackContext.title}${copyCtx.collabMention} free bootleg download live now — ${link}`
            : `${params.trackContext.title}${copyCtx.collabMention} out now on all platforms — ${link}`,
        hookOverlayText: `${params.trackContext.bpm} BPM uptempo`,
        hashtags: ["#uptempohardcore", "#harddance", "#lilsbd", "#newmusic"],
      },
    ];
    const base = variations[seed % variations.length]!;
    return {
      ...base,
      platformCopy: buildNormalizedPlatformCopy({
        baseTitle: base.title,
        baseCaption: base.caption,
        baseHashtags: base.hashtags,
        trackContext: params.trackContext,
      }),
    };
  };

  if (!apiKey) {
    return { copy: fallbackCopy(), source: "deterministic_fallback", model };
  }

  try {
    const prompt = [
      `Write a fresh short-form video copy pack (YouTube Shorts, Instagram Reels, TikTok) for artist ${params.trackContext.stageName}.`,
      `Track: "${params.trackContext.title}" (${params.trackContext.bpm} BPM) [${copyCtx.phase.label}].`,
      copyCtx.collaborators.length > 0
        ? `Collaborators: ${copyCtx.collaborators.join(", ")}${copyCtx.handles.length > 0 ? ` (tag: ${copyCtx.handles.join(" ")})` : ""}. Credit them naturally.`
        : "",
      `Release type: ${copyCtx.isFree ? "FREE BOOTLEG / DJ DOWNLOAD (direct to free download URL, never Spotify)" : "OFFICIAL STREAMING RELEASE (use the /listen smart link)"}.`,
      `Release phase guardrail: ${copyCtx.phase.aiCopyDirective}`,
      params.sceneSummary ? `Visual scene: ${params.sceneSummary}.` : "",
      `Primary CTA link: ${copyCtx.primaryLink}.`,
      params.previousCaption ? `Avoid repeating this previous caption: "${params.previousCaption.slice(0, 180)}"` : "",
      `Tone: English-only, direct, human, professional, zero corny hype clichés or emoji spam. Pure music showcase ONLY — never mention any production course, lessons, or tutorials.`,
      `Include tailored platformCopy variants: youtube_shorts (searchable title <=100 chars + description with link), instagram_reels (short human caption + 4-5 tags), tiktok (punchy hook + 3-4 tags).`,
      `Return ONLY valid JSON: {"title":string,"caption":string,"hookOverlayText":string,"hashtags":string[],"platformCopy":{"youtube_shorts":{"title":string,"description":string},"instagram_reels":{"caption":string,"hashtags":string[]},"tiktok":{"caption":string,"hashtags":string[]}}}`,
    ]
      .filter(Boolean)
      .join("\n");

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.9,
        },
      }),
    });

    const json = await res.json();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const parsed = geminiCopyOutputSchema.parse(parseJsonFromGeminiResponse(json));
    const normalizedTags = normalizeHashtags(parsed.hashtags);
    return {
      copy: {
        ...parsed,
        hashtags: normalizedTags,
        platformCopy: buildNormalizedPlatformCopy({
          baseTitle: parsed.title,
          baseCaption: parsed.caption,
          baseHashtags: normalizedTags,
          trackContext: params.trackContext,
          rawPlatformCopy: parsed.platformCopy,
        }),
      },
      source: "gemini",
      model,
    };
  } catch {
    return { copy: fallbackCopy(), source: "deterministic_fallback", model };
  }
}
