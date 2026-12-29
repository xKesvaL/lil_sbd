import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateText, Output } from "ai";
import { z } from "zod";
import type {
  CaptionStylePreset,
  CreatorEditConfig,
  HookOverlayStyle,
  PostEditRecipe,
  SilenceCutMode,
  TimedCaptionWord,
} from "@lilsbd/db/schema";
import { createAiLanguageModel, resolveAiProviderConfig } from "./ai-provider.server";
import {
  buildStudioAiTelemetryOptions,
  flushAiTelemetry,
  type StudioAiCallContext,
} from "./ai-telemetry.server";
import {
  extractAndUploadThumbnail,
  runFfmpeg,
  sanitizeMediaSlug,
} from "./ffmpeg-utils.server";
import { buildStorageKey, getScratchDir, putMediaObject } from "./media-storage.server";
import { cleanupTempFiles, escapeFfmpegFilterPath } from "./security.server";

export interface SpeechSegment {
  startSec: number;
  endSec: number;
}

const geminiTranscriptSchema = z.object({
  words: z
    .array(
      z.object({
        word: z.string().min(1).max(40),
        startSec: z.number().min(0),
        endSec: z.number().min(0),
      }),
    )
    .max(600),
});

function runCreatorFfmpeg(
  args: string[],
  timeoutMs = 180_000,
): Promise<{ stdout: string; stderr: string }> {
  return runFfmpeg(args, {
    timeoutMs,
    label: "FFmpeg creator pipeline",
    maxStdoutBytes: 32_000,
    maxStderrBytes: 64_000,
  });
}

/**
 * Pure parser for FFmpeg `silencedetect` stderr logs.
 * Converts detected silence spans into active speech intervals with lead/tail padding
 * and merges micro-gaps so talking-head jump cuts feel crisp without clipping consonants.
 */
export function parseSilencedetectStderr(
  stderr: string,
  totalDurationSec: number,
  mode: SilenceCutMode,
): SpeechSegment[] {
  const safeTotal = Math.max(0.5, Number(totalDurationSec) || 0.5);
  if (mode === "off") {
    return [{ startSec: 0, endSec: Number(safeTotal.toFixed(3)) }];
  }

  const padSec = mode === "tight" ? 0.06 : 0.09;
  const minGapSec = mode === "tight" ? 0.14 : 0.22;

  const silences: Array<{ start: number; end: number }> = [];
  let pendingStart: number | null = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = /silence_start:\s*([0-9.]+)/.exec(line);
    if (startMatch) {
      const val = Number.parseFloat(startMatch[1]!);
      if (Number.isFinite(val)) pendingStart = Math.max(0, val);
      continue;
    }
    const endMatch = /silence_end:\s*([0-9.]+)/.exec(line);
    if (endMatch) {
      const endVal = Number.parseFloat(endMatch[1]!);
      if (Number.isFinite(endVal)) {
        silences.push({
          start: pendingStart ?? 0,
          end: Math.min(safeTotal, Math.max(pendingStart ?? 0, endVal)),
        });
      }
      pendingStart = null;
    }
  }

  if (pendingStart !== null && pendingStart < safeTotal) {
    silences.push({ start: pendingStart, end: safeTotal });
  }

  if (silences.length === 0) {
    return [{ startSec: 0, endSec: Number(safeTotal.toFixed(3)) }];
  }

  silences.sort((a, b) => a.start - b.start);

  const rawSpeech: SpeechSegment[] = [];
  let cursor = 0;
  for (const s of silences) {
    const segStart = Math.max(0, cursor - padSec);
    const segEnd = Math.min(safeTotal, s.start + padSec);
    if (segEnd - segStart >= 0.15) {
      rawSpeech.push({ startSec: segStart, endSec: segEnd });
    }
    cursor = Math.max(cursor, s.end);
  }
  if (safeTotal - cursor >= 0.15) {
    rawSpeech.push({
      startSec: Math.max(0, cursor - padSec),
      endSec: safeTotal,
    });
  }

  if (rawSpeech.length === 0) {
    return [{ startSec: 0, endSec: Number(safeTotal.toFixed(3)) }];
  }

  const merged: SpeechSegment[] = [rawSpeech[0]!];
  for (let i = 1; i < rawSpeech.length; i++) {
    const next = rawSpeech[i]!;
    const prev = merged[merged.length - 1]!;
    if (next.startSec - prev.endSec <= minGapSec) {
      prev.endSec = Math.max(prev.endSec, next.endSec);
    } else {
      merged.push({ ...next });
    }
  }

  return merged
    .slice(0, 40)
    .map((s) => ({
      startSec: Number(s.startSec.toFixed(3)),
      endSec: Number(s.endSec.toFixed(3)),
    }))
    .filter((s) => s.endSec - s.startSec >= 0.12);
}

export async function detectSpeechSegments(
  localVideoPath: string,
  totalDurationSec: number,
  mode: SilenceCutMode,
): Promise<SpeechSegment[]> {
  if (mode === "off") {
    return [{ startSec: 0, endSec: Number(Math.max(0.5, totalDurationSec).toFixed(3)) }];
  }

  const minSilenceSec = mode === "tight" ? 0.35 : 0.55;
  const noiseDb = mode === "tight" ? -32 : -35;
  try {
    const { stderr } = await runCreatorFfmpeg(
      [
        "-v",
        "info",
        "-i",
        localVideoPath,
        "-af",
        `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
        "-f",
        "null",
        "-",
      ],
      45_000,
    );
    return parseSilencedetectStderr(stderr, totalDurationSec, mode);
  } catch {
    return [{ startSec: 0, endSec: Number(Math.max(0.5, totalDurationSec).toFixed(3)) }];
  }
}

/**
 * Remaps word timestamps from original source coordinates into post-jump-cut output coordinates.
 * Single two-pointer pass (O(S + W)) guaranteeing each word is emitted at most once.
 */
export function remapTranscriptToSegments(
  words: TimedCaptionWord[],
  segments: SpeechSegment[],
): TimedCaptionWord[] {
  if (words.length === 0 || segments.length === 0) return [];
  const sortedWords = [...words].sort((a, b) => a.startSec - b.startSec);
  const remapped: TimedCaptionWord[] = [];
  let outputOffset = 0;
  let wIdx = 0;

  for (const seg of segments) {
    const segDur = Math.max(0, seg.endSec - seg.startSec);
    // Advance past words whose midpoint precedes this segment
    while (wIdx < sortedWords.length) {
      const w = sortedWords[wIdx]!;
      if ((w.startSec + w.endSec) / 2 < seg.startSec - 0.04) {
        wIdx++;
      } else {
        break;
      }
    }
    // Emit all words falling within this segment (each consumed exactly once)
    while (wIdx < sortedWords.length) {
      const w = sortedWords[wIdx]!;
      const mid = (w.startSec + w.endSec) / 2;
      if (mid > seg.endSec + 0.04) break;
      const relStart = Math.max(0, w.startSec - seg.startSec);
      const relEnd = Math.min(segDur, Math.max(relStart + 0.08, w.endSec - seg.startSec));
      remapped.push({
        word: w.word,
        startSec: Number((outputOffset + relStart).toFixed(3)),
        endSec: Number((outputOffset + relEnd).toFixed(3)),
      });
      wIdx++;
    }
    outputOffset += segDur;
  }

  return remapped;
}

function formatAssTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const cs = Math.min(99, Math.round((safe - Math.floor(safe)) * 100));
  return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function escapeAssText(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/**
 * Compiles word-timed transcript into safe-zone positioned 9:16 ASS kinetic subtitles
 * with active-word highlighting (2–4 words per chunk, strictly inside IG/TT/YT safe zones).
 */
export function buildKineticAssSubtitles(
  words: TimedCaptionWord[],
  options?: {
    style?: CaptionStylePreset;
    playResX?: number;
    playResY?: number;
  },
): string {
  const style: CaptionStylePreset = options?.style ?? "studio_clean";
  const playResX = options?.playResX ?? 1080;
  const playResY = options?.playResY ?? 1920;

  // ASS colors are &HAABBGGRR&
  const styleCfg =
    style === "kinetic_pop"
      ? {
          fontName: "DejaVu Sans",
          fontSize: 70,
          primary: "&H00FFFFFF&",
          highlight: "&H00FA8BA7&", // Royal Violet (#a78bfa -> BGR fa 8b a7)
          outline: "&H00120A1E&",
          back: "&H9610081A&",
          borderStyle: 1,
          outlineW: 6,
          shadow: 3,
          marginV: 470,
          uppercase: true,
        }
      : style === "minimal_mono"
        ? {
            fontName: "DejaVu Sans Mono",
            fontSize: 54,
            primary: "&H00F4F0FF&",
            highlight: "&H0024BFFB&", // Signal Amber (#fbbf24 -> BGR 24 bf fb)
            outline: "&H00120A1E&",
            back: "&HB80F091A&",
            borderStyle: 3,
            outlineW: 12,
            shadow: 0,
            marginV: 460,
            uppercase: false,
          }
        : {
            fontName: "DejaVu Sans",
            fontSize: 62,
            primary: "&H00FFFFFF&",
            highlight: "&H00FA8BA7&",
            outline: "&H00120A1E&",
            back: "&H800D0816&",
            borderStyle: 1,
            outlineW: 5,
            shadow: 2,
            marginV: 470,
            uppercase: false,
          };

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${styleCfg.fontName},${styleCfg.fontSize},${styleCfg.primary},${styleCfg.highlight},${styleCfg.outline},${styleCfg.back},-1,0,0,0,100,100,0,0,${styleCfg.borderStyle},${styleCfg.outlineW},${styleCfg.shadow},2,90,90,${styleCfg.marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const cleanWords = words
    .map((w) => ({
      word: escapeAssText(styleCfg.uppercase ? w.word.toUpperCase() : w.word),
      startSec: Math.max(0, w.startSec),
      endSec: Math.max(w.startSec + 0.08, w.endSec),
    }))
    .filter((w) => w.word.length > 0);

  if (cleanWords.length === 0) {
    return `${header.join("\n")}\n`;
  }

  // Group into punchy 2-4 word chunks, breaking early on pauses > 0.45s or sentence punctuation
  const chunks: TimedCaptionWord[][] = [];
  let current: TimedCaptionWord[] = [];
  for (const w of cleanWords) {
    const prev = current[current.length - 1];
    const longPause = prev ? w.startSec - prev.endSec > 0.45 : false;
    const prevSentenceEnd = prev ? /[.!?]$/.test(prev.word) : false;
    const charLen = current.reduce((acc, item) => acc + item.word.length + 1, 0);

    if (current.length >= 4 || charLen >= 22 || longPause || prevSentenceEnd) {
      if (current.length > 0) chunks.push(current);
      current = [w];
    } else {
      current.push(w);
    }
  }
  if (current.length > 0) chunks.push(current);

  // Emit one dialogue line per active word inside each chunk so the active word pops cleanly
  const events: string[] = [];
  for (const chunk of chunks) {
    for (let activeIdx = 0; activeIdx < chunk.length; activeIdx++) {
      const activeWord = chunk[activeIdx]!;
      const nextWord = chunk[activeIdx + 1];
      const lineStart = activeWord.startSec;
      const lineEnd = nextWord
        ? Math.max(activeWord.endSec, nextWord.startSec)
        : activeWord.endSec;

      const renderedTokens = chunk.map((w, idx) => {
        if (idx === activeIdx) {
          const popTag =
            style === "kinetic_pop"
              ? `{\\c${styleCfg.highlight}\\fscx110\\fscy110\\t(0,90,\\fscx100\\fscy100)}`
              : `{\\c${styleCfg.highlight}}`;
          return `${popTag}${w.word}{\\c${styleCfg.primary}}`;
        }
        return w.word;
      });

      events.push(
        `Dialogue: 0,${formatAssTimestamp(lineStart)},${formatAssTimestamp(lineEnd)},Default,,0,0,0,,${renderedTokens.join(" ")}`,
      );
    }
  }

  return `${[...header, ...events].join("\n")}\n`;
}

/**
 * Compiles a kinetic beat-synced Music Mode opening hook overlay (.ass) with
 * spring pop-in animation and timed fade-out right before or on the drop impact.
 */
export function buildMusicHookAssSubtitles(params: {
  hookText: string;
  style: Exclude<HookOverlayStyle, "clean_pill">;
  durationSec: number;
  dropImpactRelSec?: number | null;
  playResX?: number;
  playResY?: number;
}): string {
  const playResX = params.playResX ?? 1080;
  const playResY = params.playResY ?? 1920;
  const isBoldHeadline = params.style === "bold_headline";
  const raw = params.hookText.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 72);
  const formatted = escapeAssText(isBoldHeadline ? raw.toUpperCase() : raw);

  // Hold through buildup into drop (or up to 4.2s)
  const dropHold =
    typeof params.dropImpactRelSec === "number" &&
    params.dropImpactRelSec >= 1.5 &&
    params.dropImpactRelSec <= 5.5
      ? params.dropImpactRelSec + 0.45
      : Math.min(4.2, Math.max(1.8, params.durationSec * 0.42));
  const endSec = Math.min(params.durationSec, Math.max(1.4, dropHold));

  const fontSize = isBoldHeadline ? 64 : 58;
  const outlineW = isBoldHeadline ? 6 : 5;
  const primaryColor = isBoldHeadline ? "&H00FFFFFF&" : "&H00F8F5FF&";
  const outlineColor = "&H00120A1E&";
  const backColor = isBoldHeadline ? "&H96150E24&" : "&HA8160F28&";
  const borderStyle = isBoldHeadline ? 1 : 3;

  // Alignment=8 (top-center), MarginV=310 keeps hook strictly inside IG/TT/YT safe zone
  const animTag = isBoldHeadline
    ? `{\\fad(160,260)\\fscx92\\fscy92\\t(0,180,\\fscx100\\fscy100)}`
    : `{\\fad(140,260)\\fscx80\\fscy80\\t(0,140,\\fscx106\\fscy106)\\t(140,240,\\fscx100\\fscy100)}`;

  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Hook,DejaVu Sans,${fontSize},${primaryColor},&H00FA8BA7&,${outlineColor},${backColor},-1,0,0,0,100,100,0,0,${borderStyle},${outlineW},3,8,95,95,310,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,${formatAssTimestamp(0.06)},${formatAssTimestamp(endSec)},Hook,,0,0,0,,${animTag}${formatted}`,
    "",
  ].join("\n");
}

/**
 * Extracts lightweight 16kHz mono MP3 audio from a video clip and transcribes word-level
 * timestamps using the existing Gemini provider (zero extra external APIs).
 */
export async function transcribeVideoWithGemini(params: {
  localVideoPath: string;
  profileModelOverride?: string | null;
  telemetryContext?: StudioAiCallContext;
}): Promise<{ words: TimedCaptionWord[]; source: "gemini" | "skipped" }> {
  const { apiKey, model } = resolveAiProviderConfig(params.profileModelOverride);
  if (!apiKey) {
    return { words: [], source: "skipped" };
  }

  const scratch = getScratchDir();
  const audioScratch = join(scratch, `creator-stt-${randomUUID()}.mp3`);
  try {
    await runCreatorFfmpeg(
      [
        "-y",
        "-v",
        "error",
        "-i",
        params.localVideoPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "48k",
        "-t",
        "90",
        audioScratch,
      ],
      45_000,
    );

    if (!existsSync(audioScratch)) {
      return { words: [], source: "skipped" };
    }

    const audioBytes = readFileSync(audioScratch);
    const languageModel = createAiLanguageModel({ apiKey, model });
    const aiTelemetry = buildStudioAiTelemetryOptions({
      functionId: "studio.creator_transcribe",
      context: params.telemetryContext,
    });
    const { output } = await generateText({
      model: languageModel,
      output: Output.object({ schema: geminiTranscriptSchema }),
      abortSignal: AbortSignal.timeout(45_000),
      ...aiTelemetry,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Transcribe every spoken word in this short-form artist video with accurate startSec and endSec timestamps in seconds. Keep punctuation attached to words. If there is no speech, return an empty words array.",
            },
            {
              type: "file",
              data: audioBytes,
              mediaType: "audio/mpeg",
            },
          ],
        },
      ],
    });

    void flushAiTelemetry().catch(() => {});
    const words = (output?.words ?? [])
      .map((w) => ({
        word: w.word.trim(),
        startSec: Number(Math.max(0, w.startSec).toFixed(3)),
        endSec: Number(Math.max(w.startSec + 0.08, w.endSec).toFixed(3)),
      }))
      .filter((w) => w.word.length > 0);
    return { words, source: "gemini" };
  } catch {
    return { words: [], source: "skipped" };
  } finally {
    cleanupTempFiles([audioScratch]);
  }
}

/**
 * Pure filter_complex builder for Creator Brand retention edits:
 * optional silence jump-cutting + 9:16 framing + optional ASS captions + optional sidechain-ducked background track.
 */
export function buildCreatorRetentionFilterComplex(params: {
  segments: SpeechSegment[];
  width: number;
  height: number;
  fps: number;
  assFilePath?: string | null;
  hasBackgroundTrack: boolean;
  musicVolumeDb: number;
}): { filterComplex: string; videoMapLabel: string; audioMapLabel: string } {
  const { segments, width, height, fps, assFilePath, hasBackgroundTrack, musicVolumeDb } = params;
  const parts: string[] = [];

  if (segments.length <= 1) {
    const seg = segments[0];
    const trimV = seg ? `trim=start=${seg.startSec}:end=${seg.endSec},setpts=PTS-STARTPTS,` : "";
    const trimA = seg ? `atrim=start=${seg.startSec}:end=${seg.endSec},asetpts=PTS-STARTPTS,` : "";
    parts.push(
      `[0:v]${trimV}scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1[vbase]`,
      `[0:a]${trimA}aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[voice]`,
    );
  } else {
    const concatInputs: string[] = [];
    segments.forEach((seg, idx) => {
      parts.push(
        `[0:v]trim=start=${seg.startSec}:end=${seg.endSec},setpts=PTS-STARTPTS,` +
          `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1[v${idx}]`,
        `[0:a]atrim=start=${seg.startSec}:end=${seg.endSec},asetpts=PTS-STARTPTS,` +
          `aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${idx}]`,
      );
      concatInputs.push(`[v${idx}][a${idx}]`);
    });
    parts.push(`${concatInputs.join("")}concat=n=${segments.length}:v=1:a=1[vbase][voice]`);
  }

  if (assFilePath) {
    parts.push(`[vbase]ass='${escapeFfmpegFilterPath(assFilePath)}',format=yuv420p[outv]`);
  } else {
    parts.push(`[vbase]format=yuv420p[outv]`);
  }

  if (hasBackgroundTrack) {
    const safeVol = Math.max(-30, Math.min(-6, Number(musicVolumeDb) || -18));
    parts.push(
      `[voice]asplit=2[voice_mix][voice_sc]`,
      `[1:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=${safeVol.toFixed(1)}dB[music_lvl]`,
      `[music_lvl][voice_sc]sidechaincompress=threshold=0.02:ratio=6:attack=25:release=350[music_ducked]`,
      `[voice_mix][music_ducked]amix=inputs=2:duration=first:dropout_transition=0.25,alimiter=limit=0.95[outa]`,
    );
    return { filterComplex: parts.join(";"), videoMapLabel: "[outv]", audioMapLabel: "[outa]" };
  }

  parts.push(`[voice]alimiter=limit=0.95[outa]`);
  return { filterComplex: parts.join(";"), videoMapLabel: "[outv]", audioMapLabel: "[outa]" };
}

export interface RenderCreatorRetentionInput {
  sourceVideoLocalPath: string;
  sourceDurationSec: number;
  config: CreatorEditConfig;
  backgroundTrackLocalPath?: string | null;
  profileModelOverride?: string | null;
  outputSlug: string;
  width?: number;
  height?: number;
  fps?: number;
  telemetryContext?: StudioAiCallContext;
}

export interface RenderedCreatorRetentionResult {
  videoUrl: string;
  videoFileName: string;
  videoSizeBytes: number;
  thumbnailUrl: string | null;
  durationSec: number;
  segmentsKept: number;
  transcript: TimedCaptionWord[];
  recipe: PostEditRecipe;
}

/**
 * Full Creator Brand retention pipeline:
 * 1. Detects active speech segments via FFmpeg `silencedetect` (optional jump-cut).
 * 2. Generates word-level transcript via Gemini (or reuses user-edited transcript).
 * 3. Compiles safe-zone kinetic ASS captions.
 * 4. Renders 1080×1920 MP4 with optional sidechain-ducked background track + thumbnail.
 */
export async function renderCreatorRetentionVideo(
  input: RenderCreatorRetentionInput,
): Promise<RenderedCreatorRetentionResult> {
  const width = input.width ?? 1080;
  const height = input.height ?? 1920;
  const fps = input.fps ?? 30;
  const silenceCutMode: SilenceCutMode = input.config.silenceCutMode ?? "natural";
  const captionsEnabled = Boolean(input.config.captionsEnabled);
  const captionStyle: CaptionStylePreset = input.config.captionStyle ?? "studio_clean";
  const musicVolumeDb = input.config.musicVolumeDb ?? -18;
  const bgStartSec = Math.max(0, input.config.backgroundTrackStartSec ?? 0);

  const needsTranscription =
    captionsEnabled && !(input.config.transcript && input.config.transcript.length > 0);

  // Run silence detection and Gemini speech transcription concurrently when both are needed
  const [segments, transcribed] = await Promise.all([
    detectSpeechSegments(input.sourceVideoLocalPath, input.sourceDurationSec, silenceCutMode),
    needsTranscription
      ? transcribeVideoWithGemini({
          localVideoPath: input.sourceVideoLocalPath,
          profileModelOverride: input.profileModelOverride,
          telemetryContext: input.telemetryContext,
        })
      : Promise.resolve(null),
  ]);

  const outputDurationSec = Number(
    Math.max(
      0.5,
      segments.reduce((acc, s) => acc + Math.max(0, s.endSec - s.startSec), 0),
    ).toFixed(3),
  );

  let finalTranscript: TimedCaptionWord[] = [];
  if (captionsEnabled) {
    if (input.config.transcript && input.config.transcript.length > 0) {
      finalTranscript = input.config.transcript;
    } else if (transcribed) {
      finalTranscript =
        silenceCutMode === "off"
          ? transcribed.words
          : remapTranscriptToSegments(transcribed.words, segments);
    }
  }

  const scratch = getScratchDir();
  const outMp4Path = join(scratch, `creator-edit-${randomUUID()}.mp4`);
  const tempFiles: string[] = [];
  let assPath: string | null = null;

  try {
    if (captionsEnabled && finalTranscript.length > 0) {
      assPath = join(scratch, `creator-captions-${randomUUID()}.ass`);
      writeFileSync(
        assPath,
        buildKineticAssSubtitles(finalTranscript, {
          style: captionStyle,
          playResX: width,
          playResY: height,
        }),
        "utf8",
      );
      tempFiles.push(assPath);
    }

    const hasBackgroundTrack = Boolean(
      input.backgroundTrackLocalPath && existsSync(input.backgroundTrackLocalPath),
    );
    const { filterComplex, videoMapLabel, audioMapLabel } = buildCreatorRetentionFilterComplex({
      segments,
      width,
      height,
      fps,
      assFilePath: assPath,
      hasBackgroundTrack,
      musicVolumeDb,
    });

    const args: string[] = ["-y", "-v", "error", "-i", input.sourceVideoLocalPath];
    if (hasBackgroundTrack && input.backgroundTrackLocalPath) {
      args.push(
        "-ss",
        bgStartSec.toFixed(2),
        "-t",
        (outputDurationSec + 2).toFixed(2),
        "-i",
        input.backgroundTrackLocalPath,
      );
    }

    args.push(
      "-filter_complex",
      filterComplex,
      "-map",
      videoMapLabel,
      "-map",
      audioMapLabel,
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
      "-movflags",
      "+faststart",
      outMp4Path,
    );

    await runCreatorFfmpeg(args, 240_000);

    const cleanSlug = sanitizeMediaSlug(input.outputSlug, "creator-clip", 40);
    const videoFileName = `${cleanSlug}-retention.mp4`;
    const videoKey = buildStorageKey("rendered", videoFileName);
    const thumbSeek = Math.max(0.15, Math.min(outputDurationSec * 0.3, 1.5));

    const [storedVideo, storedThumb] = await Promise.all([
      putMediaObject(videoKey, outMp4Path, "video/mp4"),
      extractAndUploadThumbnail({
        localMp4Path: outMp4Path,
        seekSec: thumbSeek,
        storageFileName: `${cleanSlug}-retention.jpg`,
        scaleFilter: "scale=540:-2:flags=lanczos",
        quality: 3,
      }),
    ]);
    const thumbnailUrl = storedThumb?.publicUrl ?? null;

    const recipe: PostEditRecipe = {
      mode: "manual",
      preset: "subtle",
      masterStartSec: 0,
      masterEndSec: outputDurationSec,
      audioHeadroomDb: 0,
      burnHookOverlay: false,
      segments: [],
      fxEvents: [],
      creatorEdit: {
        silenceCutMode,
        captionsEnabled,
        captionStyle,
        transcript: finalTranscript,
        backgroundTrackId: input.config.backgroundTrackId ?? null,
        backgroundTrackStartSec: bgStartSec,
        musicVolumeDb,
      },
    };

    return {
      videoUrl: storedVideo.publicUrl,
      videoFileName,
      videoSizeBytes: storedVideo.sizeBytes,
      thumbnailUrl,
      durationSec: outputDurationSec,
      segmentsKept: segments.length,
      transcript: finalTranscript,
      recipe,
    };
  } finally {
    cleanupTempFiles([...tempFiles, outMp4Path]);
  }
}
