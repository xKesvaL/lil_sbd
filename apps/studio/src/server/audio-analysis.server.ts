import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import type { TrackAudioAnalysis, TrackDropSection } from "@lilsbd/db/schema";
import { ensureLocalMediaFile } from "./media-storage.server";
import { isWithinManagedMediaDirs } from "./security.server";
import { resolvePublicWebAsset } from "./web-assets.server";

const ANALYSIS_SAMPLE_RATE = 22050;
const ANALYSIS_FRAME_RATE = 100; // 10ms hop for crisp sub-10ms beat & kickroll resolution

export interface MediaProbeResult {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

function runProcessCapture(
  command: string,
  args: string[],
  maxBytes = 128 * 1024 * 1024,
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(command, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderr = "";

    proc.stdout.on("data", (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes <= maxBytes) {
        chunks.push(chunk);
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 16_000) {
        stderr += chunk.toString("utf8");
      }
    });

    proc.on("error", (err) => {
      rejectPromise(new Error(`Failed to spawn ${command}: ${err.message}`));
    });

    proc.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(
          new Error(`${command} exited with code ${code}: ${stderr.slice(-400).trim()}`),
        );
        return;
      }
      resolvePromise({ stdout: Buffer.concat(chunks), stderr });
    });
  });
}

export async function probeMediaFile(filePath: string): Promise<MediaProbeResult> {
  const { stdout } = await runProcessCapture("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);

  const parsed = JSON.parse(stdout.toString("utf8")) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  let fps: number | undefined;
  const rawFps = videoStream?.avg_frame_rate || videoStream?.r_frame_rate;
  if (rawFps && rawFps.includes("/")) {
    const [num, den] = rawFps.split("/").map(Number);
    if (num && den && den > 0) {
      fps = Number((num / den).toFixed(2));
    }
  }

  const durationSec = Number(
    parsed.format?.duration || videoStream?.duration || audioStream?.duration || 0,
  );

  return {
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    width: videoStream?.width,
    height: videoStream?.height,
    fps,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream),
  };
}

/**
 * Decodes an audio/video file to stereo 32-bit float PCM (plus downmixed mono) via FFmpeg.
 * Stereo channels enable true ITU-R BS.1770 K-weighted stereo LUFS & Mid/Side width analysis.
 */
export async function decodeAudioToStereoPcm(
  filePath: string,
  sampleRate = ANALYSIS_SAMPLE_RATE,
): Promise<{ left: Float32Array; right: Float32Array; mono: Float32Array }> {
  const { stdout } = await runProcessCapture(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      filePath,
      "-vn",
      "-ac",
      "2",
      "-ar",
      String(sampleRate),
      "-f",
      "f32le",
      "pipe:1",
    ],
    256 * 1024 * 1024,
  );

  const frameCount = Math.floor(stdout.byteLength / 8);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  const mono = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const l = stdout.readFloatLE(i * 8);
    const r = stdout.readFloatLE(i * 8 + 4);
    left[i] = l;
    right[i] = r;
    mono[i] = 0.5 * (l + r);
  }
  return { left, right, mono };
}

/**
 * Decodes an audio/video file to mono 32-bit float PCM via FFmpeg.
 * Optional `maxDurationSec` caps decoding (e.g. first 60s for fast raw-clip acoustic sync).
 */
export async function decodeAudioToMonoPcm(
  filePath: string,
  sampleRate = ANALYSIS_SAMPLE_RATE,
  options?: { maxDurationSec?: number },
): Promise<Float32Array> {
  const durationArgs =
    options?.maxDurationSec && Number.isFinite(options.maxDurationSec) && options.maxDurationSec > 0
      ? ["-t", String(options.maxDurationSec)]
      : [];
  const { stdout } = await runProcessCapture("ffmpeg", [
    "-v",
    "error",
    "-threads",
    "2",
    "-i",
    filePath,
    ...durationArgs,
    "-vn",
    "-sn",
    "-dn",
    "-ac",
    "1",
    "-ar",
    String(sampleRate),
    "-f",
    "f32le",
    "pipe:1",
  ]);

  const sampleCount = Math.floor(stdout.byteLength / 4);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    floats[i] = stdout.readFloatLE(i * 4);
  }
  return floats;
}

export interface MultiBandEnvelopes {
  rms: Float32Array;
  onset: Float32Array;
  lowOnset: Float32Array;
  /** 4 frequency bands per frame: sub (<110Hz), punch (110-350Hz), mid (350-1400Hz), high (>1400Hz) */
  bandSub: Float32Array;
  bandPunch: Float32Array;
  bandMid: Float32Array;
  bandHigh: Float32Array;
  frameRate: number;
}

/**
 * Computes 4-band energy & onset envelopes (default 100 Hz / 10ms hop).
 * Also exported for acoustic auto-sync (at 50 Hz when sampleRate=8000).
 */
export function computeOnsetAndEnergyEnvelopes(
  samples: Float32Array,
  sampleRate = ANALYSIS_SAMPLE_RATE,
  targetFrameRate?: number,
): MultiBandEnvelopes {
  const desiredRate = targetFrameRate ?? (sampleRate <= 8500 ? 50 : ANALYSIS_FRAME_RATE);
  const hop = Math.max(1, Math.round(sampleRate / desiredRate));
  const win = hop * 2;
  const frameRate = sampleRate / hop;
  const frameCount = Math.max(0, Math.floor((samples.length - win) / hop) + 1);

  const rms = new Float32Array(frameCount);
  const bandSub = new Float32Array(frameCount);
  const bandPunch = new Float32Array(frameCount);
  const bandMid = new Float32Array(frameCount);
  const bandHigh = new Float32Array(frameCount);
  const onset = new Float32Array(frameCount);
  const lowOnset = new Float32Array(frameCount);

  if (frameCount === 0) {
    return { rms, onset, lowOnset, bandSub, bandPunch, bandMid, bandHigh, frameRate };
  }

  // 3 cascaded 1-pole low-pass cutoffs -> 4 clean bands: <110Hz, 110-350Hz, 350-1400Hz, >1400Hz
  const alphaFor = (hz: number) => {
    const rc = 1 / (2 * Math.PI * hz);
    const dt = 1 / sampleRate;
    return dt / (rc + dt);
  };
  const a1 = alphaFor(110);
  const a2 = alphaFor(350);
  const a3 = alphaFor(1400);

  let lp1 = 0;
  let lp2 = 0;
  let lp3 = 0;

  const sSub = new Float32Array(samples.length);
  const sPunch = new Float32Array(samples.length);
  const sMid = new Float32Array(samples.length);
  const sHigh = new Float32Array(samples.length);

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    lp1 += a1 * (x - lp1);
    lp2 += a2 * (x - lp2);
    lp3 += a3 * (x - lp3);
    sSub[i] = lp1;
    sPunch[i] = lp2 - lp1;
    sMid[i] = lp3 - lp2;
    sHigh[i] = x - lp3;
  }

  const logSub = new Float32Array(frameCount);
  const logPunch = new Float32Array(frameCount);
  const logMid = new Float32Array(frameCount);
  const logHigh = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * hop;
    let sumSq = 0;
    let qSub = 0;
    let qPunch = 0;
    let qMid = 0;
    let qHigh = 0;
    for (let j = 0; j < win; j++) {
      const idx = start + j;
      const x = samples[idx]!;
      const b0 = sSub[idx]!;
      const b1 = sPunch[idx]!;
      const b2 = sMid[idx]!;
      const b3 = sHigh[idx]!;
      sumSq += x * x;
      qSub += b0 * b0;
      qPunch += b1 * b1;
      qMid += b2 * b2;
      qHigh += b3 * b3;
    }
    const rAll = Math.sqrt(sumSq / win);
    const r0 = Math.sqrt(qSub / win);
    const r1 = Math.sqrt(qPunch / win);
    const r2 = Math.sqrt(qMid / win);
    const r3 = Math.sqrt(qHigh / win);

    rms[f] = rAll;
    bandSub[f] = r0;
    bandPunch[f] = r1;
    bandMid[f] = r2;
    bandHigh[f] = r3;

    logSub[f] = Math.log1p(30 * r0);
    logPunch[f] = Math.log1p(30 * r1);
    logMid[f] = Math.log1p(30 * r2);
    logHigh[f] = Math.log1p(30 * r3);
  }

  // Positive multi-band log-flux (kick punch + sub transient + zaag attack)
  let maxOn = 1e-6;
  let maxLowOn = 1e-6;
  for (let f = 1; f < frameCount; f++) {
    const d0 = Math.max(0, logSub[f]! - logSub[f - 1]!);
    const d1 = Math.max(0, logPunch[f]! - logPunch[f - 1]!);
    const d2 = Math.max(0, logMid[f]! - logMid[f - 1]!);
    const d3 = Math.max(0, logHigh[f]! - logHigh[f - 1]!);

    const low = d0 * 1.1 + d1 * 1.5;
    const all = d0 * 1.0 + d1 * 1.45 + d2 * 0.8 + d3 * 0.6;
    lowOnset[f] = low;
    onset[f] = all;
    if (all > maxOn) maxOn = all;
    if (low > maxLowOn) maxLowOn = low;
  }

  const sharpen = (arr: Float32Array, peak: number): Float32Array => {
    const half = Math.max(3, Math.round(frameRate * 0.12));
    const out = new Float32Array(frameCount);
    let maxOut = 1e-6;
    for (let f = 0; f < frameCount; f++) {
      const lo = Math.max(0, f - half);
      const hi = Math.min(frameCount - 1, f + half);
      let mean = 0;
      for (let k = lo; k <= hi; k++) mean += arr[k]! / peak;
      mean /= hi - lo + 1;
      const v = Math.max(0, arr[f]! / peak - mean * 0.72);
      out[f] = v;
      if (v > maxOut) maxOut = v;
    }
    for (let f = 0; f < frameCount; f++) out[f] = out[f]! / maxOut;
    return out;
  };

  return {
    rms,
    onset: sharpen(onset, maxOn),
    lowOnset: sharpen(lowOnset, maxLowOn),
    bandSub,
    bandPunch,
    bandMid,
    bandHigh,
    frameRate,
  };
}

interface ActiveRegion {
  startFrame: number;
  endFrame: number;
  impactFrame: number;
  peakEnergy: number;
  lufs: number;
  dropIndex: number;
  fakeoutSlamFrames: number[];
}

function movingAverageFloat32(arr: Float32Array, win: number): Float32Array {
  const out = new Float32Array(arr.length);
  if (arr.length === 0) return out;
  const clampedWin = Math.max(1, win);
  const half = Math.floor(clampedWin / 2);
  let sum = 0;
  const initEnd = Math.min(arr.length, half + 1);
  for (let i = 0; i < initEnd; i++) sum += arr[i]!;
  let count = initEnd;
  for (let i = 0; i < arr.length; i++) {
    if (i > 0) {
      const addIdx = i + half;
      const remIdx = i - half - 1;
      if (addIdx < arr.length) {
        sum += arr[addIdx]!;
        count++;
      }
      if (remIdx >= 0) {
        sum -= arr[remIdx]!;
        count--;
      }
    }
    out[i] = sum / Math.max(1, count);
  }
  return out;
}

function sortedPercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)));
  return sorted[idx]!;
}

/**
 * Exact ITU-R BS.1770-4 two-stage K-weighting biquad cascade for arbitrary sample rates:
 * - Stage 1: +4 dB high-shelf above ~1682 Hz (weights upper-mid/high zaag density perceptually)
 * - Stage 2: 2nd-order RLB high-pass at ~38.1 Hz (removes sub-sonic DC/rumble)
 */
function applyKWeightingFilter(samples: Float32Array, sampleRate: number): Float32Array {
  const out = new Float32Array(samples.length);
  if (samples.length === 0) return out;

  // Stage 1: High-shelf (+4 dB, fc = 1681.97 Hz clamped safely below Nyquist)
  const db = 3.999843853973347;
  const f0_1 = Math.min(1681.974450955533, sampleRate * 0.42);
  const q1 = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f0_1) / sampleRate);
  const vh = 10 ** (db / 20);
  const vb = vh ** 0.4996667741545416;
  const a0_1 = 1 + k1 / q1 + k1 * k1;
  const b0_1 = (vh + (vb * k1) / q1 + k1 * k1) / a0_1;
  const b1_1 = (2 * (k1 * k1 - vh)) / a0_1;
  const b2_1 = (vh - (vb * k1) / q1 + k1 * k1) / a0_1;
  const a1_1 = (2 * (k1 * k1 - 1)) / a0_1;
  const a2_1 = (1 - k1 / q1 + k1 * k1) / a0_1;

  // Stage 2: RLB High-pass (fc = 38.135 Hz)
  const f0_2 = Math.min(38.13547087602444, sampleRate * 0.1);
  const q2 = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f0_2) / sampleRate);
  const a0_2 = 1 + k2 / q2 + k2 * k2;
  const b0_2 = 1 / a0_2;
  const b1_2 = -2 / a0_2;
  const b2_2 = 1 / a0_2;
  const a1_2 = (2 * (k2 * k2 - 1)) / a0_2;
  const a2_2 = (1 - k2 / q2 + k2 * k2) / a0_2;

  let x1_1 = 0;
  let x2_1 = 0;
  let y1_1 = 0;
  let y2_1 = 0;
  let x1_2 = 0;
  let x2_2 = 0;
  let y1_2 = 0;
  let y2_2 = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    const y1 = b0_1 * x + b1_1 * x1_1 + b2_1 * x2_1 - a1_1 * y1_1 - a2_1 * y2_1;
    x2_1 = x1_1;
    x1_1 = x;
    y2_1 = y1_1;
    y1_1 = y1;

    const y2 = b0_2 * y1 + b1_2 * x1_2 + b2_2 * x2_2 - a1_2 * y1_2 - a2_2 * y2_2;
    x2_2 = x1_2;
    x1_2 = y1;
    y2_2 = y1_2;
    y1_2 = y2;
    out[i] = y2;
  }
  return out;
}

function refineImpactFrame(
  rawStartFrame: number,
  env: MultiBandEnvelopes,
  isContinuousSplit: boolean,
): number {
  const { rms, onset, bandHigh, frameRate } = env;
  const searchLo = Math.max(1, rawStartFrame - Math.round(frameRate * 0.6));
  const searchHi = Math.min(rms.length - 2, rawStartFrame + Math.round(frameRate * 0.9));
  let bestFrame = Math.max(0, Math.min(rms.length - 1, rawStartFrame));
  let bestJump = -1;

  const shortWin = Math.max(2, Math.round(frameRate * 0.25));
  for (let f = searchLo; f <= searchHi; f++) {
    let beforeRms = 0;
    let afterRms = 0;
    let beforeHi = 0;
    let afterHi = 0;
    for (let k = 1; k <= shortWin; k++) {
      const idxB = Math.max(0, f - k);
      const idxA = Math.min(rms.length - 1, f + k);
      beforeRms += rms[idxB]!;
      afterRms += rms[idxA]!;
      beforeHi += bandHigh[idxB]!;
      afterHi += bandHigh[idxA]!;
    }
    const rmsJump = Math.max(0, (afterRms - beforeRms) / shortWin);
    const hiJump = Math.max(0, (afterHi - beforeHi) / shortWin);
    const score = isContinuousSplit
      ? rmsJump * 1.4 + hiJump * 2.2 + (onset[f] ?? 0) * 0.55
      : rmsJump * 1.8 + hiJump * 0.6 + (onset[f] ?? 0) * 0.45;
    if (score > bestJump) {
      bestJump = score;
      bestFrame = f;
    }
  }
  return bestFrame;
}

/**
 * Audio Brain v3 — Perceptual LUFS + Timbre + Stereo Width Drop vs. Pre-drop/Verse Classifier:
 * - Uses ITU-R BS.1770 K-weighted momentary LUFS (400ms window), upper-band crunch (>1.6 kHz),
 *   and stereo side energy (L-R) to separate gabber-kick verses/pre-drops/intros from real drops.
 * - Splits continuous verse -> drop transitions even when no silence breakdown separates them.
 * - Errs strict on auto-drops so verses never leak into auto-edits; demoted regions are preserved
 *   separately as preDrops so users can audition or 1-click promote a lighter drop if desired.
 */
function findAndClassifyActiveRegionsV3(
  mono: Float32Array,
  left: Float32Array | null,
  right: Float32Array | null,
  sampleRate: number,
  env: MultiBandEnvelopes,
): { dropRegions: ActiveRegion[]; preDropRegions: ActiveRegion[] } {
  const durationSec = mono.length / Math.max(1, sampleRate);
  if (durationSec < 3 || env.rms.length < Math.round(env.frameRate * 3)) {
    return { dropRegions: [], preDropRegions: [] };
  }

  const hasStereoInput = Boolean(left && right && left.length === mono.length && right.length === mono.length);
  const chL = hasStereoInput ? left! : mono;
  const chR = hasStereoInput ? right! : mono;

  const kwL = applyKWeightingFilter(chL, sampleRate);
  const kwR = hasStereoInput ? applyKWeightingFilter(chR, sampleRate) : kwL;

  // High-pass > 1600 Hz (clamped below Nyquist) to measure zaag / harmonic distortion crunch
  const hiCutoff = Math.min(1600, sampleRate * 0.36);
  const dt = 1 / sampleRate;
  const aHi = dt / (1 / (2 * Math.PI * hiCutoff) + dt);

  let lpHiL = 0;
  let lpHiR = 0;
  const hiSqArr = new Float32Array(mono.length);
  const kwSqArr = new Float32Array(mono.length);
  const sideSqArr = new Float32Array(mono.length);
  const midSqArr = new Float32Array(mono.length);

  for (let i = 0; i < mono.length; i++) {
    const l = chL[i]!;
    const r = chR[i]!;
    const m = 0.5 * (l + r);
    const s = 0.5 * (l - r);
    lpHiL += aHi * (l - lpHiL);
    lpHiR += aHi * (r - lpHiR);
    const hL = l - lpHiL;
    const hR = r - lpHiR;
    hiSqArr[i] = 0.5 * (hL * hL + hR * hR);
    // ITU-R BS.1770 channel-summed K-weighted power (stereo L^2 + R^2; mono 1*M^2)
    kwSqArr[i] = hasStereoInput ? kwL[i]! * kwL[i]! + kwR[i]! * kwR[i]! : kwL[i]! * kwL[i]!;
    sideSqArr[i] = s * s;
    midSqArr[i] = m * m;
  }

  // 10 Hz (100ms hop) with 400ms momentary EBU R128 window
  const pRate = 10;
  const hop = Math.max(1, Math.round(sampleRate / pRate));
  const win400 = Math.max(hop, Math.round(sampleRate * 0.4));
  const nF = Math.max(0, Math.floor((mono.length - win400) / hop) + 1);
  if (nF < pRate * 3) {
    return { dropRegions: [], preDropRegions: [] };
  }

  const lufs = new Float32Array(nF);
  const hiDb = new Float32Array(nF);
  const sideDb = new Float32Array(nF);
  const rmsLin = new Float32Array(nF);
  const sideRatio = new Float32Array(nF);

  for (let f = 0; f < nF; f++) {
    const st = f * hop;
    let kwS = 0;
    let hiS = 0;
    let siS = 0;
    let miS = 0;
    for (let j = 0; j < win400; j++) {
      const idx = st + j;
      kwS += kwSqArr[idx]!;
      hiS += hiSqArr[idx]!;
      siS += sideSqArr[idx]!;
      miS += midSqArr[idx]!;
    }
    lufs[f] = -0.691 + 10 * Math.log10(Math.max(kwS / win400, 1e-12));
    hiDb[f] = 10 * Math.log10(Math.max(hiS / win400, 1e-12));
    sideDb[f] = 10 * Math.log10(Math.max(siS / win400, 1e-12));
    rmsLin[f] = Math.sqrt((miS + siS) / win400);
    sideRatio[f] = Math.sqrt(siS / Math.max(miS, 1e-12));
  }

  const smRms = movingAverageFloat32(rmsLin, Math.round(pRate * 0.8));
  let maxSm = 1e-6;
  for (let i = 0; i < nF; i++) if (smRms[i]! > maxSm) maxSm = smRms[i]!;
  for (let i = 0; i < nF; i++) smRms[i] = smRms[i]! / maxSm;

  const smLufs = movingAverageFloat32(lufs, Math.round(pRate * 0.8));
  const smHi = movingAverageFloat32(hiDb, Math.round(pRate * 0.8));
  const smSide = movingAverageFloat32(sideDb, Math.round(pRate * 0.8));

  // Find ALL sustained kick/high-energy candidate regions (both verses and drops)
  const activeSmRms: number[] = [];
  for (let i = 0; i < nF; i++) {
    if (smRms[i]! > 0.08 && smLufs[i]! > -42) {
      activeSmRms.push(smRms[i]!);
    }
  }
  if (activeSmRms.length < 10) {
    return { dropRegions: [], preDropRegions: [] };
  }
  activeSmRms.sort((a, b) => a - b);
  const p55Rms = sortedPercentile(activeSmRms, 0.55);
  const enterRms = Math.max(0.50, Math.min(0.78, p55Rms));
  const exitRms = enterRms * 0.82;

  const raw: Array<{ startF: number; endF: number; peakEnergy: number }> = [];
  let inReg = false;
  let regStart = 0;
  let regPeak = 0;

  for (let i = 0; i < nF; i++) {
    const v = smRms[i]!;
    if (!inReg && v >= enterRms) {
      inReg = true;
      regStart = i;
      regPeak = v;
    } else if (inReg) {
      if (v > regPeak) regPeak = v;
      if (v < exitRms || i === nF - 1) {
        inReg = false;
        raw.push({ startF: regStart, endF: i, peakEnergy: regPeak });
      }
    }
  }

  // Merge micro-gaps (<= 1.5s) before classification so verses & drops separated by a 2s vocal pause stay distinct
  const mergedRaw: typeof raw = [];
  const microBridgeFrames = Math.round(pRate * 1.5);
  for (const r of raw) {
    const prev = mergedRaw[mergedRaw.length - 1];
    if (prev && r.startF - prev.endF <= microBridgeFrames) {
      prev.endF = r.endF;
      prev.peakEnergy = Math.max(prev.peakEnergy, r.peakEnergy);
    } else {
      mergedRaw.push({ ...r });
    }
  }

  const minCandFrames = Math.round(pRate * 4.0);
  const candidates = mergedRaw.filter((r) => r.endF - r.startF >= minCandFrames);
  if (candidates.length === 0) {
    return { dropRegions: [], preDropRegions: [] };
  }

  // Establish per-track Drop Benchmark from p75 of active candidate frames
  // (self-normalizing across master loudness & immune to a single 5s clipped climax)
  const activeLufs: number[] = [];
  const activeHi: number[] = [];
  const activeSide: number[] = [];
  const activeSideRatio: number[] = [];
  for (const r of candidates) {
    for (let i = r.startF; i < r.endF; i++) {
      activeLufs.push(lufs[i]!);
      activeHi.push(hiDb[i]!);
      activeSide.push(sideDb[i]!);
      activeSideRatio.push(sideRatio[i]!);
    }
  }
  activeLufs.sort((a, b) => a - b);
  activeHi.sort((a, b) => a - b);
  activeSide.sort((a, b) => a - b);
  activeSideRatio.sort((a, b) => a - b);

  const refLufs = sortedPercentile(activeLufs, 0.75);
  const refHi = sortedPercentile(activeHi, 0.75);
  const refSide = sortedPercentile(activeSide, 0.75);
  const trackHasStereo = hasStereoInput && sortedPercentile(activeSideRatio, 0.8) >= 0.16;

  // Frame-level composite Drop Intensity deficit relative to track reference
  const frameDropScore = new Float32Array(nF);
  for (let i = 0; i < nF; i++) {
    const dL = Math.min(0.4, smLufs[i]! - refLufs);
    const dH = Math.min(0.6, smHi[i]! - refHi);
    const dS = Math.min(0.6, smSide[i]! - refSide);
    frameDropScore[i] = dL * 0.65 + dH * 0.3 + (trackHasStereo ? dS * 0.14 : 0);
  }

  // Split continuous verse -> drop transitions (no silence gap, large sustained LUFS/timbre jump)
  const splitCandidates: Array<{
    startF: number;
    endF: number;
    peakEnergy: number;
    fromContinuousSplit: boolean;
  }> = [];
  const winCheck = Math.round(pRate * 4.0);

  for (const r of candidates) {
    const len = r.endF - r.startF;
    if (len < Math.round(pRate * 14)) {
      splitCandidates.push({ ...r, fromContinuousSplit: false });
      continue;
    }

    let bestSplit = -1;
    let bestJump = 0;
    const minPrefix = Math.round(pRate * 4.0);
    const minSuffix = Math.round(pRate * 6.0);
    for (let i = r.startF + minPrefix; i <= r.endF - minSuffix; i++) {
      const b0 = Math.max(r.startF, i - winCheck);
      const a1 = Math.min(r.endF, i + winCheck);
      const bn = Math.max(1, i - b0);
      const an = Math.max(1, a1 - i);
      let bef = 0;
      let aft = 0;
      let befH = 0;
      let aftH = 0;
      let befL = 0;
      let aftL = 0;
      for (let k = b0; k < i; k++) {
        bef += frameDropScore[k]!;
        befH += hiDb[k]!;
        befL += lufs[k]!;
      }
      for (let k = i; k < a1; k++) {
        aft += frameDropScore[k]!;
        aftH += hiDb[k]!;
        aftL += lufs[k]!;
      }
      bef /= bn;
      aft /= an;
      befH /= bn;
      aftH /= an;
      befL /= bn;
      aftL /= an;

      const jump = aft - bef;
      if (
        bef < -1.35 &&
        aft > -0.55 &&
        jump >= 1.35 &&
        (aftL - befL >= 1.1 || aftH - befH >= 2.8)
      ) {
        if (jump > bestJump) {
          bestJump = jump;
          bestSplit = i;
        }
      }
    }

    if (bestSplit > 0) {
      let peakA = 0;
      let peakB = 0;
      for (let k = r.startF; k < bestSplit; k++) if (smRms[k]! > peakA) peakA = smRms[k]!;
      for (let k = bestSplit; k < r.endF; k++) if (smRms[k]! > peakB) peakB = smRms[k]!;
      splitCandidates.push({
        startF: r.startF,
        endF: bestSplit,
        peakEnergy: peakA,
        fromContinuousSplit: false,
      });
      splitCandidates.push({
        startF: bestSplit,
        endF: r.endF,
        peakEnergy: peakB,
        fromContinuousSplit: true,
      });
    } else {
      splitCandidates.push({ ...r, fromContinuousSplit: false });
    }
  }

  // Score every candidate apples-to-apples (core p65 vs track p75), skipping internal bridged micro-pauses
  const scored = splitCandidates.map((r) => {
    const trim = Math.min(Math.round(pRate * 0.4), Math.floor((r.endF - r.startF) * 0.15));
    const c0 = r.startF + trim;
    const c1 = Math.max(c0 + 1, r.endF - trim);
    const regLufs: number[] = [];
    const regHi: number[] = [];
    const regSide: number[] = [];
    for (let i = c0; i < c1; i++) {
      if (smRms[i]! < exitRms) continue;
      regLufs.push(lufs[i]!);
      regHi.push(hiDb[i]!);
      regSide.push(sideDb[i]!);
    }
    if (regLufs.length === 0) {
      for (let i = c0; i < c1; i++) {
        regLufs.push(lufs[i]!);
        regHi.push(hiDb[i]!);
        regSide.push(sideDb[i]!);
      }
    }
    regLufs.sort((a, b) => a - b);
    regHi.sort((a, b) => a - b);
    regSide.sort((a, b) => a - b);

    const coreLufs = sortedPercentile(regLufs, 0.65);
    const coreHi = sortedPercentile(regHi, 0.65);
    const coreSide = sortedPercentile(regSide, 0.65);
    const floorLufs = sortedPercentile(regLufs, 0.25);

    const dLufs = coreLufs - refLufs;
    const dHi = coreHi - refHi;
    const dSide = coreSide - refSide;

    const startSec = r.startF / pRate;
    const endSec = r.endF / pRate;
    const durSec = endSec - startSec;

    let penalty = 0;
    const isVeryEarlyIntro = durationSec >= 70 && startSec < 14 && endSec < 36;
    const isShortOutro = durationSec >= 70 && endSec >= durationSec - 5 && durSec < 10;
    if (isVeryEarlyIntro && (dLufs < -0.35 || dHi < -1.5)) penalty += 0.65;
    if (isShortOutro && (dLufs < -0.45 || dHi < -1.2)) penalty += 0.55;
    const sustainDip = refLufs - floorLufs;
    if (sustainDip > 2.6 && dLufs < -0.55) penalty += 0.25;

    const dropIndex =
      Math.min(0.25, dLufs) * 0.65 +
      Math.min(0.4, dHi) * 0.3 +
      (trackHasStereo ? Math.min(0.4, dSide) * 0.14 : 0) -
      penalty;

    return {
      ...r,
      startSec,
      endSec,
      coreLufs,
      dropIndex,
      isDrop: false,
    };
  });

  // Pre-drop context penalty: a noticeably weaker kick region followed immediately (<= 14s) by a much harder drop
  for (let i = 0; i < scored.length - 1; i++) {
    const cur = scored[i]!;
    const next = scored[i + 1]!;
    const gapSec = next.startSec - cur.endSec;
    if (gapSec <= 14 && next.dropIndex - cur.dropIndex >= 0.85 && cur.dropIndex < -0.5) {
      cur.dropIndex -= 0.4;
    }
  }

  // Strict drop gate: prefer zero false-positive verses in auto-edits (borderline drops go to preDrops for 1-click promote)
  const STRICT_DROP_THRESHOLD = -1.05;
  for (const s of scored) {
    s.isDrop = s.dropIndex >= STRICT_DROP_THRESHOLD;
  }
  if (scored.length > 0 && !scored.some((s) => s.isDrop)) {
    const best = [...scored].sort((a, b) => b.dropIndex - a.dropIndex)[0]!;
    best.isDrop = true;
  }

  const dropRegions: ActiveRegion[] = [];
  const rawPreDrops: ActiveRegion[] = [];

  for (const s of scored) {
    const startFrame = Math.max(0, Math.min(env.rms.length - 1, Math.round(s.startSec * env.frameRate)));
    const endFrame = Math.max(startFrame + 1, Math.min(env.rms.length - 1, Math.round(s.endSec * env.frameRate)));
    const impactFrame = refineImpactFrame(startFrame, env, s.fromContinuousSplit);
    const region: ActiveRegion = {
      startFrame,
      endFrame,
      impactFrame,
      peakEnergy: Number(s.peakEnergy.toFixed(3)),
      lufs: Number(s.coreLufs.toFixed(2)),
      dropIndex: Number(s.dropIndex.toFixed(3)),
      fakeoutSlamFrames: [],
    };
    if (s.isDrop) {
      dropRegions.push(region);
    } else {
      rawPreDrops.push(region);
    }
  }

  // Merge adjacent pre-drop chunks separated by <= 3.5s so intro/verse pills stay tidy
  const preDropRegions: ActiveRegion[] = [];
  const preBridgeFrames = Math.round(env.frameRate * 3.5);
  for (const p of rawPreDrops) {
    const prev = preDropRegions[preDropRegions.length - 1];
    if (prev && p.startFrame - prev.endFrame <= preBridgeFrames) {
      prev.endFrame = p.endFrame;
      prev.peakEnergy = Math.max(prev.peakEnergy, p.peakEnergy);
      prev.lufs = Math.max(prev.lufs, p.lufs);
      prev.dropIndex = Math.max(prev.dropIndex, p.dropIndex);
    } else {
      preDropRegions.push({ ...p });
    }
  }

  return { dropRegions, preDropRegions };
}

interface SectionTempoEstimate {
  bpm: number;
  confidence: number;
  phaseSec: number;
  rawScore: number;
}

const RATIONAL_TEMPO_RATIOS = [
  3 / 4,
  4 / 3,
  2 / 3,
  3 / 2,
  4 / 5,
  5 / 4,
  3 / 5,
  5 / 3,
  5 / 8,
  8 / 5,
  7 / 8,
  8 / 7,
];

function isRationalTempoAlias(bpmA: number, bpmB: number): boolean {
  if (bpmA <= 0 || bpmB <= 0) return false;
  const ratio = bpmA / bpmB;
  return RATIONAL_TEMPO_RATIOS.some((r) => Math.abs(ratio - r) / r <= 0.028);
}

function evaluateBpmCandidateOnSlice(
  onset: Float32Array,
  lowOnset: Float32Array,
  startFrame: number,
  endFrame: number,
  frameRate: number,
  bpm: number,
): {
  score: number;
  phaseSec: number;
  evenOddRatio: number;
  offBeatRatio: number;
  lowOffBeatRatio: number;
} {
  const periodFrames = (60 * frameRate) / bpm;
  // Use 48 phase bins across 1 beat (~6–9ms per bin!) for high-precision alignment
  const numBins = 48;
  const hist = new Float32Array(numBins);
  const lowHistEven = new Float32Array(numBins);
  const lowHistOdd = new Float32Array(numBins);
  let totalOnset = 0;

  for (let f = startFrame; f < endFrame; f++) {
    const val = onset[f]!;
    const lowVal = lowOnset[f]!;
    if (val <= 0.001 && lowVal <= 0.001) continue;
    const beatIdxFloat = f / periodFrames;
    const beatInt = Math.floor(beatIdxFloat);
    const frac = beatIdxFloat - beatInt;
    const bin = Math.min(numBins - 1, Math.floor(frac * numBins));
    hist[bin]! += val;
    totalOnset += val;
    if (beatInt % 2 === 0) lowHistEven[bin]! += lowVal;
    else lowHistOdd[bin]! += lowVal;
  }

  if (totalOnset <= 1e-6) {
    return { score: 0, phaseSec: 0, evenOddRatio: 1, offBeatRatio: 0, lowOffBeatRatio: 0 };
  }

  // Circular 3-bin window sum (tolerates ±10ms micro-jitter) to find peak beat phase
  let bestBin = 0;
  let bestWindow = -1;
  for (let b = 0; b < numBins; b++) {
    const prev = hist[(b - 1 + numBins) % numBins]!;
    const cur = hist[b]!;
    const next = hist[(b + 1) % numBins]!;
    const w = prev * 0.6 + cur + next * 0.6;
    if (w > bestWindow) {
      bestWindow = w;
      bestBin = b;
    }
  }

  // Check low-end kick symmetry between even & odd beats at bestBin to reject 2x double-time ghosts
  const sumAround = (arr: Float32Array, b: number) =>
    arr[(b - 1 + numBins) % numBins]! + arr[b]! + arr[(b + 1) % numBins]!;
  const eSum = sumAround(lowHistEven, bestBin);
  const oSum = sumAround(lowHistOdd, bestBin);
  const maxEO = Math.max(eSum, oSum, 1e-6);
  const minEO = Math.min(eSum, oSum);
  const evenOddRatio = minEO / maxEO; // ~1.0 for real 4/4 kicks, ~0.0-0.3 for double-time harmonics!

  // Peak-to-average concentration score
  const meanBin = totalOnset / numBins;
  const concentration = bestWindow / Math.max(meanBin * 2.2, 1e-6);

  // Penalize candidates whose odd/even beats are heavily lopsided (double-time ghosting)
  const symmetryFactor = evenOddRatio < 0.45 ? 0.55 + evenOddRatio : 1.0;

  // Also check half-beat (off-beat) energy: true 4/4 kick tempo has strong beat peak vs weaker mid-beat
  const halfBin = (bestBin + Math.floor(numBins / 2)) % numBins;
  const offBeatVal =
    hist[(halfBin - 1 + numBins) % numBins]! * 0.6 +
    hist[halfBin]! +
    hist[(halfBin + 1) % numBins]! * 0.6;
  const beatDominance = bestWindow / Math.max(bestWindow + offBeatVal * 0.55, 1e-6);
  const offBeatRatio = offBeatVal / Math.max(bestWindow, 1e-6);

  // Measure low-end kick energy specifically on the half-beat (off-beat 8th note):
  // High lowOffBeatRatio proves real kicks hit on every 2x beat (half-time subharmonic),
  // whereas off-beat hi-hats in House/Hip-Hop keep lowOffBeatRatio near 0!
  const lowMain = sumAround(lowHistEven, bestBin) + sumAround(lowHistOdd, bestBin);
  const lowHalf = sumAround(lowHistEven, halfBin) + sumAround(lowHistOdd, halfBin);
  const lowOffBeatRatio = lowMain > 1e-6 ? lowHalf / lowMain : 0;

  const score = concentration * symmetryFactor * (0.65 + 0.35 * beatDominance);
  const phaseSec = ((bestBin + 0.5) / numBins) * (60 / bpm);

  return { score, phaseSec, evenOddRatio, offBeatRatio, lowOffBeatRatio };
}

/**
 * High-precision modulo-period phase-folding BPM estimator for a contiguous onset slice.
 * Evaluates every integer BPM in [minBpm, maxBpm] (ZERO 200 BPM bias!) by folding
 * all onset frames modulo (60 / bpm): only the true exact integer BPM stacks 40–100+
 * kicks into a single razor-sharp phase bin!
 */
function estimateTempoForSlice(
  onset: Float32Array,
  lowOnset: Float32Array,
  startFrame: number,
  endFrame: number,
  frameRate: number,
  minBpm = 135,
  maxBpm = 270,
  lockedBpm?: number | null,
): SectionTempoEstimate {
  const sliceLen = Math.max(0, endFrame - startFrame);
  if (sliceLen < Math.round(frameRate * 3)) {
    const fallback = lockedBpm ?? 180;
    return { bpm: fallback, confidence: 0.2, phaseSec: startFrame / frameRate, rawScore: 0 };
  }

  const evaluateCandidate = (bpm: number) =>
    evaluateBpmCandidateOnSlice(onset, lowOnset, startFrame, endFrame, frameRate, bpm);

  if (lockedBpm && lockedBpm >= 60 && lockedBpm <= 320) {
    const res = evaluateCandidate(lockedBpm);
    return {
      bpm: Math.round(lockedBpm),
      confidence: 0.99,
      phaseSec: Number(res.phaseSec.toFixed(4)),
      rawScore: res.score,
    };
  }

  let bestBpm = 180;
  let bestScore = -1;
  let bestPhaseSec = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  const scoresByBpm = new Map<
    number,
    {
      score: number;
      phaseSec: number;
      evenOddRatio: number;
      offBeatRatio: number;
      lowOffBeatRatio: number;
    }
  >();

  for (let bpm = minBpm; bpm <= maxBpm; bpm++) {
    const res = evaluateCandidate(bpm);
    scoresByBpm.set(bpm, res);
    scoreSum += res.score;
    scoreCount++;
    if (res.score > bestScore) {
      bestScore = res.score;
      bestBpm = bpm;
      bestPhaseSec = res.phaseSec;
    }
  }

  // Guard against sub-harmonic / half-time: if 2*bestBpm is in [minBpm, maxBpm] and either
  // scores closely with strong even/odd kick symmetry OR bestBpm has strong low-end kick energy
  // directly on the half-beat (proving kicks land on every 2x beat, not off-beat hi-hats), prefer true tempo.
  const doubleBpm = bestBpm * 2;
  const bestMetaPre = scoresByBpm.get(bestBpm);
  if (doubleBpm <= maxBpm) {
    const dbl = scoresByBpm.get(doubleBpm);
    const strongScoreMatch = Boolean(dbl && dbl.evenOddRatio >= 0.72 && dbl.score >= bestScore * 0.75);
    const strongKickHalfBeat = Boolean(
      dbl &&
        bestMetaPre &&
        bestMetaPre.lowOffBeatRatio >= 0.50 &&
        dbl.evenOddRatio >= 0.45 &&
        dbl.score >= bestScore * 0.48,
    );
    if (dbl && (strongScoreMatch || strongKickHalfBeat)) {
      bestBpm = doubleBpm;
      bestScore = dbl.score;
      bestPhaseSec = dbl.phaseSec;
    }
  }
  // Guard against double-time: only halve bestBpm -> bestBpm/2 when bestBpm has low even/odd
  // low-end symmetry AND the half-beat of halfBpm has quiet low-end (lowOffBeatRatio < 0.35),
  // avoiding false halving of fast tracks with alternating kick timbres (e.g., 220 BPM).
  const halfBpm = Math.round(bestBpm / 2);
  const bestMeta = scoresByBpm.get(bestBpm);
  if (halfBpm >= minBpm && bestMeta && bestMeta.evenOddRatio < 0.55) {
    const half = scoresByBpm.get(halfBpm);
    if (half && half.lowOffBeatRatio < 0.35 && half.score >= bestScore * 0.72) {
      bestBpm = halfBpm;
      bestScore = half.score;
      bestPhaseSec = half.phaseSec;
    }
  }

  const avgScore = scoreCount > 0 ? scoreSum / scoreCount : 1e-6;
  const confidence = Number(
    Math.max(0.15, Math.min(0.99, bestScore / Math.max(avgScore * 2.2, 1e-6))).toFixed(3),
  );

  return {
    bpm: bestBpm,
    confidence,
    phaseSec: Number(bestPhaseSec.toFixed(4)),
    rawScore: Number(bestScore.toFixed(3)),
  };
}

/**
 * Detects mid-drop Kick Switches via 4-band spectral novelty across bar boundaries.
 * Zero AI credits — catches distinct kick changes (raw -> zaag -> piep) inside long drops!
 */
function detectKickSwitchesInRegion(
  region: ActiveRegion,
  sectionBpm: number,
  sectionBarsSec: number[],
  env: MultiBandEnvelopes,
  dropIndex: number,
): TrackDropSection[] {
  const { bandSub, bandPunch, bandMid, bandHigh, rms, frameRate } = env;
  const regionStartSec = region.impactFrame / frameRate;
  const regionEndSec = region.endFrame / frameRate;

  // Bars strictly inside this drop
  const bars = sectionBarsSec.filter(
    (b) => b >= regionStartSec - 0.15 && b <= regionEndSec - 0.5,
  );
  if (bars.length < 5) return [];

  // Compute normalized 4-band spectral profile + energy per bar
  const barProfiles: Array<{
    barSec: number;
    vec: [number, number, number, number];
    rms: number;
  }> = [];

  for (let i = 0; i < bars.length - 1; i++) {
    const f0 = Math.max(0, Math.round(bars[i]! * frameRate));
    const f1 = Math.min(rms.length - 1, Math.round(bars[i + 1]! * frameRate));
    if (f1 <= f0) continue;

    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let sR = 0;
    const n = f1 - f0;
    for (let f = f0; f < f1; f++) {
      s0 += bandSub[f]!;
      s1 += bandPunch[f]!;
      s2 += bandMid[f]!;
      s3 += bandHigh[f]!;
      sR += rms[f]!;
    }
    const total = s0 + s1 + s2 + s3 + 1e-6;
    barProfiles.push({
      barSec: bars[i]!,
      vec: [s0 / total, s1 / total, s2 / total, s3 / total],
      rms: sR / n,
    });
  }

  if (barProfiles.length < 5) return [];

  // Mean RMS across this drop so we only mark switches where BOTH sides are actively slamming
  const meanDropRms =
    barProfiles.reduce((acc, b) => acc + b.rms, 0) / Math.max(1, barProfiles.length);

  // Compute 2-bar-before vs 2-bar-after spectral novelty (L1 distance across 4 kick bands)
  const novelties: Array<{ barIdx: number; barSec: number; novelty: number }> = [];
  for (let i = 2; i <= barProfiles.length - 2; i++) {
    const bBefore1 = barProfiles[i - 2]!;
    const bBefore2 = barProfiles[i - 1]!;
    const bAfter1 = barProfiles[i]!;
    const bAfter2 = barProfiles[i + 1]!;

    // Both sides must have active drop energy (not a breakdown)
    const beforeRms = (bBefore1.rms + bBefore2.rms) / 2;
    const afterRms = (bAfter1.rms + bAfter2.rms) / 2;
    if (beforeRms < meanDropRms * 0.55 || afterRms < meanDropRms * 0.55) continue;

    let l1 = 0;
    for (let band = 0; band < 4; band++) {
      const avgBefore = (bBefore1.vec[band]! + bBefore2.vec[band]!) / 2;
      const avgAfter = (bAfter1.vec[band]! + bAfter2.vec[band]!) / 2;
      l1 += Math.abs(avgAfter - avgBefore);
    }
    // Also factor in noticeable high-end / zaag shift or RMS step
    const rmsJump = Math.abs(afterRms - beforeRms) / Math.max(meanDropRms, 1e-6);
    const novelty = l1 + rmsJump * 0.25;
    novelties.push({ barIdx: i, barSec: barProfiles[i]!.barSec, novelty });
  }

  if (novelties.length === 0) return [];

  // Adaptive threshold: catch true timbral kick changes (typical L1 >= 0.145 & local peak)
  const sortedNov = novelties.map((n) => n.novelty).sort((a, b) => a - b);
  const medianNov = sortedNov[Math.floor(sortedNov.length * 0.5)] ?? 0.08;
  const switchThreshold = Math.max(0.145, medianNov * 1.95);

  const peaks: typeof novelties = [];
  for (let k = 0; k < novelties.length; k++) {
    const cur = novelties[k]!;
    if (cur.novelty < switchThreshold) continue;
    const prev = k > 0 ? novelties[k - 1]!.novelty : 0;
    const next = k + 1 < novelties.length ? novelties[k + 1]!.novelty : 0;
    if (cur.novelty >= prev && cur.novelty >= next) {
      peaks.push(cur);
    }
  }

  // Enforce at least 3 bars separation between consecutive kick switches (and >= 2 bars from drop start)
  const chosen: typeof novelties = [];
  peaks.sort((a, b) => b.novelty - a.novelty);
  for (const p of peaks) {
    if (p.barIdx < 2) continue;
    if (chosen.every((c) => Math.abs(c.barIdx - p.barIdx) >= 3)) {
      chosen.push(p);
    }
  }
  chosen.sort((a, b) => a.barSec - b.barSec);

  return chosen.map((c, idx) => ({
    id: `hl-sw-${dropIndex + 1}-${idx + 1}-${Math.round(c.barSec * 10)}`,
    kind: "highlight",
    label: "Highlight",
    startSec: Number(Math.max(0, c.barSec - 2.5).toFixed(2)),
    endSec: Number(Math.min(regionEndSec, c.barSec + 12).toFixed(2)),
    dropImpactSec: Number(c.barSec.toFixed(2)),
    peakEnergy: Number(Math.min(1, 0.75 + c.novelty).toFixed(3)),
    bpm: sectionBpm,
  }));
}

/**
 * Detects rapid uptempo Kickrolls (1/8th or 1/16th rapid kick bursts: >= 1.8x local beat rate)
 * strictly scoped to real Drops (inside a drop or leading directly into a drop within 3.2s).
 * Never flags isolated kickrolls sitting in verses / pre-drops. Zero AI credits.
 */
function detectKickrolls(
  env: MultiBandEnvelopes,
  durationSec: number,
  primaryBpm: number,
  dropSpans: Array<{ dropImpactSec: number; endSec: number }>,
): TrackDropSection[] {
  const { lowOnset, rms, frameRate } = env;
  if (lowOnset.length < frameRate * 4 || dropSpans.length === 0) return [];

  // Find sharp low-end onset peaks (min separation = 45ms -> supports up to 1/16th at 240 BPM)
  const minPeakSep = Math.max(2, Math.round(frameRate * 0.045));
  const peakTimes: number[] = [];
  let maxRms = 1e-6;
  for (let i = 0; i < rms.length; i++) if (rms[i]! > maxRms) maxRms = rms[i]!;

  let lastPeak = -minPeakSep;
  for (let f = 2; f < lowOnset.length - 2; f++) {
    if (f - lastPeak < minPeakSep) continue;
    const v = lowOnset[f]!;
    if (
      v >= 0.32 &&
      rms[f]! >= maxRms * 0.28 &&
      v >= lowOnset[f - 1]! &&
      v >= lowOnset[f + 1]!
    ) {
      peakTimes.push(f / frameRate);
      lastPeak = f;
    }
  }

  // A kickroll has rapid consecutive inter-onset intervals <= 0.62 * beatPeriodSec (at least 4 rapid hits in a row)
  const beatPeriod = 60 / Math.max(130, primaryBpm);
  const maxRollIoi = beatPeriod * 0.62;
  const rolls: Array<{ startSec: number; endSec: number; count: number; nearImpact: boolean }> = [];

  let runStart = 0;
  let runCount = 1;
  for (let i = 1; i < peakTimes.length; i++) {
    const ioi = peakTimes[i]! - peakTimes[i - 1]!;
    if (ioi <= maxRollIoi && ioi >= 0.04) {
      if (runCount === 1) runStart = peakTimes[i - 1]!;
      runCount++;
    } else {
      if (runCount >= 4) {
        const endSec = peakTimes[i - 1]!;
        const dur = endSec - runStart;
        if (dur >= 0.3 && dur <= 2.6) {
          const leadsIntoDrop = dropSpans.some(
            (d) => d.dropImpactSec >= runStart - 0.5 && d.dropImpactSec <= endSec + 3.2,
          );
          const insideDrop = dropSpans.some(
            (d) => runStart >= d.dropImpactSec - 0.25 && runStart <= d.endSec - 0.4,
          );
          if (leadsIntoDrop || insideDrop) {
            rolls.push({ startSec: runStart, endSec, count: runCount, nearImpact: leadsIntoDrop });
          }
        }
      }
      runCount = 1;
    }
  }

  // Deduplicate rolls within 6s of each other, prioritizing rolls leading into drops or highest hit count
  rolls.sort((a, b) => Number(b.nearImpact) - Number(a.nearImpact) || b.count - a.count);
  const selected: typeof rolls = [];
  for (const r of rolls) {
    if (selected.every((s) => Math.abs(s.startSec - r.startSec) >= 6.0)) {
      selected.push(r);
    }
    if (selected.length >= 6) break;
  }
  selected.sort((a, b) => a.startSec - b.startSec);

  return selected.map((r, idx) => ({
    id: `hl-kr-${idx + 1}-${Math.round(r.startSec * 10)}`,
    kind: "highlight",
    label: "Highlight",
    startSec: Number(Math.max(0, r.startSec - 1.5).toFixed(2)),
    endSec: Number(Math.min(durationSec, r.endSec + 10).toFixed(2)),
    dropImpactSec: Number(r.startSec.toFixed(2)),
    peakEnergy: Number(Math.min(1, 0.65 + r.count * 0.04).toFixed(3)),
    bpm: primaryBpm,
  }));
}

/**
 * Pure-DSP Track Audio Analyzer v3:
 * - High-precision modulo-period phase-folding BPM (no 200 BPM bias!)
 * - Supports multi-BPM tracks natively (e.g. CAFFEINE 140 -> 220 -> 260 BPM)
 * - Separates gabber-kick Pre-drops / Verses / Intros from real Drops via ITU-R BS.1770
 *   K-weighted LUFS, upper-band zaag crunch (>1.6 kHz), stereo side energy (L-R), and structure
 * - Splits continuous verse -> drop transitions and bridges mid-drop fakeouts (<= 4.2s) into Highlights
 * - Scopes Kick Switches & Kickrolls strictly to real Drops
 */
/**
 * Resolves an intelligent BPM search range for any music genre (55–270 BPM)
 * so Hip-Hop, Pop, R&B, House, Techno, DnB, Rock, Latin, Hardstyle, and Uptempo
 * all detect cleanly without octave/half-time drift.
 */
export function resolveGenreBpmBounds(
  genreTag?: string | null,
  hintBpm?: number | null,
  explicitRange?: { minBpm?: number; maxBpm?: number },
): { minBpm: number; maxBpm: number } {
  if (
    explicitRange?.minBpm &&
    explicitRange?.maxBpm &&
    explicitRange.minBpm >= 50 &&
    explicitRange.maxBpm <= 320 &&
    explicitRange.maxBpm > explicitRange.minBpm
  ) {
    return {
      minBpm: Math.round(explicitRange.minBpm),
      maxBpm: Math.round(explicitRange.maxBpm),
    };
  }

  const g = (genreTag ?? "").trim().toLowerCase();
  if (g) {
    if (/(uptempo|hardcore|gabber|frenchcore|terror|speedcore|rawstyle|hardstyle|hard\s*dance|zaag)/.test(g)) {
      return { minBpm: 135, maxBpm: 270 };
    }
    if (/(dnb|drum\s*&?\s*bass|jungle|neurofunk|liquid\s*dnb)/.test(g)) {
      return { minBpm: 150, maxBpm: 195 };
    }
    if (/(house|techno|trance|edm|progressive|electro|dubstep|melodic|future\s*bass|psytrance)/.test(g)) {
      return { minBpm: 105, maxBpm: 155 };
    }
    if (/(hip[\s-]*hop|rap|trap|drill|r&b|rnb|lo[\s-]*fi|afro|reggaeton|dancehall|pop|rock|indie|acoustic|folk|jazz|soul|country|latin)/.test(g)) {
      return { minBpm: 65, maxBpm: 165 };
    }
  }

  if (hintBpm && Number.isFinite(hintBpm)) {
    if (hintBpm >= 145) return { minBpm: 135, maxBpm: 270 };
    if (hintBpm >= 55 && hintBpm < 145) {
      return {
        minBpm: Math.max(55, Math.floor(hintBpm * 0.72)),
        maxBpm: Math.min(185, Math.ceil(hintBpm * 1.4)),
      };
    }
  }

  // Universal fallback: covers slow grooves through uptempo/hardcore with double-time harmonic resolution
  return { minBpm: 65, maxBpm: 270 };
}

export function analyzePcmSamples(
  samples: Float32Array,
  options?: {
    sampleRate?: number;
    hintBpm?: number | null;
    lockedBpm?: number | null;
    genreTag?: string | null;
    minBpm?: number;
    maxBpm?: number;
    leftSamples?: Float32Array | null;
    rightSamples?: Float32Array | null;
  },
): TrackAudioAnalysis {
  const sampleRate = options?.sampleRate ?? ANALYSIS_SAMPLE_RATE;
  const durationSec = Number((samples.length / sampleRate).toFixed(3));
  // Feed onset/BPM analysis at ~11 kHz so high-frequency cymbal/air noise above 5.5 kHz
  // never dilutes kick-transient phase folding, while keeping full 22 kHz stereo for v3 LUFS/timbre!
  let onsetSamples = samples;
  let onsetSampleRate = sampleRate;
  if (sampleRate >= 20000) {
    const halfLen = Math.floor(samples.length / 2);
    const ds = new Float32Array(halfLen);
    for (let i = 0; i < halfLen; i++) {
      ds[i] = 0.5 * (samples[i * 2]! + samples[i * 2 + 1]!);
    }
    onsetSamples = ds;
    onsetSampleRate = sampleRate / 2;
  }
  const env = computeOnsetAndEnergyEnvelopes(onsetSamples, onsetSampleRate);
  const { rms, onset, lowOnset, frameRate } = env;

  const { dropRegions: rawDropRegions, preDropRegions } = findAndClassifyActiveRegionsV3(
    samples,
    options?.leftSamples ?? null,
    options?.rightSamples ?? null,
    sampleRate,
    env,
  );
  const lockedBpm = options?.lockedBpm && options.lockedBpm >= 55 ? options.lockedBpm : null;
  const { minBpm, maxBpm } = resolveGenreBpmBounds(options?.genreTag, options?.hintBpm, {
    minBpm: options?.minBpm,
    maxBpm: options?.maxBpm,
  });

  // First establish the authoritative global tempo across the whole track
  let globalTempo = estimateTempoForSlice(
    onset,
    lowOnset,
    0,
    onset.length,
    frameRate,
    minBpm,
    maxBpm,
    lockedBpm,
  );

  // Estimate local tempo for each classified drop section first so long half-time intros/verses
  // (e.g. 110 BPM intro -> 220 BPM drops) cannot pull the track's global tempo down by an octave
  const localDropTempos = rawDropRegions.map((r) =>
    estimateTempoForSlice(
      onset,
      lowOnset,
      r.impactFrame,
      r.endFrame,
      frameRate,
      minBpm,
      maxBpm,
      lockedBpm,
    ),
  );

  if (!lockedBpm && rawDropRegions.length > 0 && globalTempo.bpm * 2 <= maxBpm) {
    const dblTarget = globalTempo.bpm * 2;
    const dropVotesForDouble = localDropTempos.filter(
      (t) => Math.abs(t.bpm - dblTarget) <= 3,
    ).length;
    if (dropVotesForDouble >= Math.ceil(rawDropRegions.length / 2)) {
      const alignedDbl = evaluateBpmCandidateOnSlice(
        onset,
        lowOnset,
        rawDropRegions[0]!.impactFrame,
        rawDropRegions[rawDropRegions.length - 1]!.endFrame,
        frameRate,
        dblTarget,
      );
      globalTempo = {
        bpm: dblTarget,
        confidence: globalTempo.confidence,
        phaseSec: Number(alignedDbl.phaseSec.toFixed(4)),
        rawScore: alignedDbl.score,
      };
    }
  }

  // Estimate tempo for each classified drop section, rejecting rational aliases (3/4, 4/3, 5/3, etc.)
  // while preserving genuine multi-BPM switches (e.g. CAFFEINE 140 -> 220 -> 260 BPM)
  const rawSectionTempos = rawDropRegions.map((r, idx) => {
    const localTempo = localDropTempos[idx]!;

    if (lockedBpm || Math.abs(localTempo.bpm - globalTempo.bpm) < 6) {
      const alignedGlobal = evaluateBpmCandidateOnSlice(
        onset,
        lowOnset,
        r.impactFrame,
        r.endFrame,
        frameRate,
        globalTempo.bpm,
      );
      return {
        region: r,
        tempo: {
          bpm: globalTempo.bpm,
          confidence: Math.max(globalTempo.confidence, localTempo.confidence),
          phaseSec: Number(alignedGlobal.phaseSec.toFixed(4)),
          rawScore: alignedGlobal.score,
        },
      };
    }

    // Compare how well the global BPM aligns inside this drop vs the local winner
    const globalAtSlice = evaluateBpmCandidateOnSlice(
      onset,
      lowOnset,
      r.impactFrame,
      r.endFrame,
      frameRate,
      globalTempo.bpm,
    );
    const alias = isRationalTempoAlias(localTempo.bpm, globalTempo.bpm);
    const requiredGlobalWeakness = alias ? 0.38 : 0.52;

    const isTrueTempoChange =
      localTempo.rawScore >= 2.35 &&
      localTempo.confidence >= 0.62 &&
      globalAtSlice.score < localTempo.rawScore * requiredGlobalWeakness;

    if (isTrueTempoChange) {
      return { region: r, tempo: localTempo };
    }

    return {
      region: r,
      tempo: {
        bpm: globalTempo.bpm,
        confidence: globalTempo.confidence,
        phaseSec: Number(globalAtSlice.phaseSec.toFixed(4)),
        rawScore: globalAtSlice.score,
      },
    };
  });

  // Bridge adjacent classified DROPS across genuine mid-drop fakeout pauses (<= 4.2s) ONLY when BPM matches
  // so one drop with a 2-3s vocal fakeout stays ONE Drop with a Highlight on the post-fakeout slam.
  const fakeoutBridgeFrames = Math.round(frameRate * 4.2);
  const sectionTempos: typeof rawSectionTempos = [];
  for (const item of rawSectionTempos) {
    const prev = sectionTempos[sectionTempos.length - 1];
    const gapFrames = prev ? item.region.startFrame - prev.region.endFrame : Infinity;
    const sameBpm = prev ? Math.abs(prev.tempo.bpm - item.tempo.bpm) < 6 : false;
    if (prev && gapFrames <= fakeoutBridgeFrames && sameBpm) {
      prev.region = {
        ...prev.region,
        endFrame: item.region.endFrame,
        peakEnergy: Math.max(prev.region.peakEnergy, item.region.peakEnergy),
        lufs: Math.max(prev.region.lufs, item.region.lufs),
        dropIndex: Math.max(prev.region.dropIndex, item.region.dropIndex),
        fakeoutSlamFrames: [...prev.region.fakeoutSlamFrames, item.region.impactFrame],
      };
    } else {
      sectionTempos.push({
        region: { ...item.region, fakeoutSlamFrames: [...item.region.fakeoutSlamFrames] },
        tempo: item.tempo,
      });
    }
  }
  const regions = sectionTempos.map((s) => s.region);

  // Decide whether this track is single-BPM or truly multi-BPM (sections differing >= 6 BPM)
  const bpms = sectionTempos.map((s) => s.tempo.bpm);
  const minBpmFound = bpms.length > 0 ? Math.min(...bpms) : globalTempo.bpm;
  const maxBpmFound = bpms.length > 0 ? Math.max(...bpms) : globalTempo.bpm;
  const isMultiBpm = !lockedBpm && bpms.length >= 2 && maxBpmFound - minBpmFound >= 6;

  // Primary display BPM: global BPM for single-BPM tracks; dominant/longest drop BPM for multi-BPM tracks
  let primaryBpm = globalTempo.bpm;
  let primaryPhaseSec = globalTempo.phaseSec;
  let primaryConfidence = globalTempo.confidence;

  if (isMultiBpm && sectionTempos.length > 0) {
    // Weight each distinct BPM by total drop duration
    const durationByBpm = new Map<number, { dur: number; phaseSec: number; conf: number }>();
    for (const s of sectionTempos) {
      const dur = s.region.endFrame - s.region.startFrame;
      const prev = durationByBpm.get(s.tempo.bpm);
      if (!prev) {
        durationByBpm.set(s.tempo.bpm, {
          dur,
          phaseSec: s.tempo.phaseSec,
          conf: s.tempo.confidence,
        });
      } else {
        prev.dur += dur;
        if (s.tempo.confidence > prev.conf) {
          prev.phaseSec = s.tempo.phaseSec;
          prev.conf = s.tempo.confidence;
        }
      }
    }
    const dominant = [...durationByBpm.entries()].sort((a, b) => b[1].dur - a[1].dur)[0];
    if (dominant) {
      primaryBpm = dominant[0];
      primaryPhaseSec = dominant[1].phaseSec;
      primaryConfidence = dominant[1].conf;
    }
  }

  // Helper to build beat & bar grid for a time span at a given BPM & phase
  const buildSpanGrid = (
    spanStartSec: number,
    spanEndSec: number,
    bpm: number,
    phaseSec: number,
    anchorBarSec?: number,
  ): { beats: number[]; bars: number[] } => {
    const period = 60 / Math.max(60, bpm);
    let t = phaseSec;
    while (t < spanStartSec - 0.001) t += period;
    while (t - period >= spanStartSec) t -= period;

    const beats: number[] = [];
    for (; t < spanEndSec - 0.02; t += period) {
      beats.push(Number(t.toFixed(3)));
    }

    // Align bars to anchorBarSec (e.g. drop impact) or strongest onset bar phase 0..3
    let barOffset = 0;
    if (anchorBarSec !== undefined && beats.length > 0) {
      let closestIdx = 0;
      let minDist = Infinity;
      for (let i = 0; i < beats.length; i++) {
        const d = Math.abs(beats[i]! - anchorBarSec);
        if (d < minDist) {
          minDist = d;
          closestIdx = i;
        }
      }
      barOffset = closestIdx % 4;
    } else {
      let bestBarScore = -1;
      for (let off = 0; off < 4; off++) {
        let sc = 0;
        for (let i = off; i < beats.length; i += 4) {
          const f = Math.round(beats[i]! * frameRate);
          if (f >= 0 && f < onset.length) sc += onset[f]!;
        }
        if (sc > bestBarScore) {
          bestBarScore = sc;
          barOffset = off;
        }
      }
    }

    const bars: number[] = [];
    for (let i = barOffset; i < beats.length; i += 4) {
      bars.push(beats[i]!);
    }
    return { beats, bars };
  };

  // Construct global or piecewise multi-BPM beat/bar grid + ALL Drops + Drop-scoped Kick Switches / Fakeout Slams
  const beatsSec: number[] = [];
  const barsSec: number[] = [];
  const allMarkers: TrackDropSection[] = [];
  const structuralDropSpans: Array<{ dropImpactSec: number; endSec: number }> = [];

  const snapToBeats = (sec: number, gridBeats: number[]): number => {
    if (gridBeats.length === 0) return Number(sec.toFixed(2));
    let best = gridBeats[0]!;
    let minD = Math.abs(best - sec);
    for (const b of gridBeats) {
      const d = Math.abs(b - sec);
      if (d < minD) {
        minD = d;
        best = b;
      }
    }
    return Number((minD <= 0.35 ? best : sec).toFixed(2));
  };

  const pushFakeoutSlams = (
    region: ActiveRegion,
    dropIdx: number,
    sectionBpm: number,
    regionEndSec: number,
    gridBeats: number[],
  ) => {
    region.fakeoutSlamFrames.forEach((slamFrame, slamIdx) => {
      const slamSec = snapToBeats(slamFrame / frameRate, gridBeats);
      const tooClose = allMarkers.some((m) => Math.abs(m.dropImpactSec - slamSec) < 2.2);
      if (!tooClose) {
        allMarkers.push({
          id: `hl-fk-${dropIdx + 1}-${slamIdx + 1}-${Math.round(slamSec * 10)}`,
          kind: "highlight",
          label: "Highlight",
          startSec: Number(Math.max(0, slamSec - 2.5).toFixed(2)),
          endSec: Number(Math.min(regionEndSec, slamSec + 12).toFixed(2)),
          dropImpactSec: slamSec,
          peakEnergy: region.peakEnergy,
          lufs: region.lufs,
          bpm: sectionBpm,
        });
      }
    });
  };

  if (!isMultiBpm || sectionTempos.length === 0) {
    const fullGrid = buildSpanGrid(
      0,
      durationSec,
      primaryBpm,
      primaryPhaseSec,
      regions[0] ? regions[0].impactFrame / frameRate : undefined,
    );
    beatsSec.push(...fullGrid.beats);
    barsSec.push(...fullGrid.bars);

    regions.forEach((region, idx) => {
      const impactSec = snapToBeats(region.impactFrame / frameRate, beatsSec);
      const regionEndSec = Number((region.endFrame / frameRate).toFixed(2));
      structuralDropSpans.push({ dropImpactSec: impactSec, endSec: regionEndSec });
      allMarkers.push({
        id: `drop-${idx + 1}-${Math.round(impactSec * 10)}`,
        kind: "drop",
        label: `Drop ${idx + 1}`,
        startSec: Number(Math.max(0, impactSec - 4).toFixed(2)),
        endSec: regionEndSec,
        dropImpactSec: impactSec,
        peakEnergy: region.peakEnergy,
        lufs: region.lufs,
        bpm: primaryBpm,
      });

      pushFakeoutSlams(region, idx, primaryBpm, regionEndSec, beatsSec);
      const switches = detectKickSwitchesInRegion(region, primaryBpm, barsSec, env, idx);
      for (const sw of switches) {
        if (!allMarkers.some((m) => Math.abs(m.dropImpactSec - sw.dropImpactSec) < 2.2)) {
          allMarkers.push(sw);
        }
      }
    });
  } else {
    // Multi-BPM piecewise grid (e.g. CAFFEINE 140 -> 220 -> 260 BPM!)
    let cursorSec = 0;
    sectionTempos.forEach(({ region, tempo }, idx) => {
      const secStart = cursorSec;
      const nextRegionStart =
        idx + 1 < sectionTempos.length
          ? sectionTempos[idx + 1]!.region.impactFrame / frameRate - 2
          : durationSec;
      const secEnd = Math.min(durationSec, Math.max(region.endFrame / frameRate, nextRegionStart));
      const impactRaw = region.impactFrame / frameRate;

      const spanGrid = buildSpanGrid(secStart, secEnd, tempo.bpm, tempo.phaseSec, impactRaw);
      beatsSec.push(...spanGrid.beats);
      barsSec.push(...spanGrid.bars);
      cursorSec = secEnd;

      const impactSec = Number(impactRaw.toFixed(2));
      const regionEndSec = Number((region.endFrame / frameRate).toFixed(2));
      structuralDropSpans.push({ dropImpactSec: impactSec, endSec: regionEndSec });
      allMarkers.push({
        id: `drop-${idx + 1}-${Math.round(impactSec * 10)}`,
        kind: "drop",
        label: `Drop ${idx + 1}`,
        startSec: Number(Math.max(0, impactSec - 4).toFixed(2)),
        endSec: regionEndSec,
        dropImpactSec: impactSec,
        peakEnergy: region.peakEnergy,
        lufs: region.lufs,
        bpm: tempo.bpm,
      });

      pushFakeoutSlams(region, idx, tempo.bpm, regionEndSec, spanGrid.beats);
      const switches = detectKickSwitchesInRegion(region, tempo.bpm, spanGrid.bars, env, idx);
      for (const sw of switches) {
        if (!allMarkers.some((m) => Math.abs(m.dropImpactSec - sw.dropImpactSec) < 2.2)) {
          allMarkers.push(sw);
        }
      }
    });
  }

  // Merge drop-scoped kickroll highlights with kick-switch / fakeout highlights
  const kickrolls = detectKickrolls(env, durationSec, primaryBpm, structuralDropSpans);
  for (const kr of kickrolls) {
    const tooClose = allMarkers.some((m) => {
      const minSep = (m.kind ?? "drop") === "drop" ? 1.5 : 2.5;
      return Math.abs(m.dropImpactSec - kr.dropImpactSec) < minSep;
    });
    if (!tooClose) {
      allMarkers.push(kr);
    }
  }

  // Fallback if track was completely flat/short
  if (allMarkers.length === 0 && durationSec > 4) {
    const mid = Number((durationSec * 0.35).toFixed(2));
    allMarkers.push({
      id: "drop-1-fallback",
      kind: "drop",
      label: "Drop 1",
      startSec: Number(Math.max(0, mid - 4).toFixed(2)),
      endSec: Number(Math.min(durationSec, mid + 14).toFixed(2)),
      dropImpactSec: mid,
      peakEnergy: 1,
      bpm: primaryBpm,
    });
  }

  allMarkers.sort((a, b) => a.dropImpactSec - b.dropImpactSec);

  // Build separate preDrops list (verses / gabber pre-drops / intros) — strictly excluded from auto-edit drops
  const preDrops: TrackDropSection[] = preDropRegions
    .map((region, idx) => {
      const impactSec = snapToBeats(region.impactFrame / frameRate, beatsSec);
      const regionEndSec = Number((region.endFrame / frameRate).toFixed(2));
      return {
        id: `predrop-${idx + 1}-${Math.round(impactSec * 10)}`,
        kind: "pre_drop" as const,
        label: `Pre-drop ${idx + 1}`,
        startSec: Number(Math.max(0, impactSec).toFixed(2)),
        endSec: regionEndSec,
        dropImpactSec: impactSec,
        peakEnergy: region.peakEnergy,
        lufs: region.lufs,
        bpm: primaryBpm,
      };
    })
    .sort((a, b) => a.dropImpactSec - b.dropImpactSec);

  // Compact 120-point energy envelope for UI waveform display
  const bucketCount = Math.min(120, Math.max(16, rms.length));
  const energyEnvelope: number[] = [];
  let maxRms = 1e-6;
  for (let i = 0; i < rms.length; i++) if (rms[i]! > maxRms) maxRms = rms[i]!;
  for (let b = 0; b < bucketCount; b++) {
    const start = Math.floor((b * rms.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((b + 1) * rms.length) / bucketCount));
    let peak = 0;
    for (let i = start; i < end && i < rms.length; i++) {
      if (rms[i]! > peak) peak = rms[i]!;
    }
    energyEnvelope.push(Number((peak / maxRms).toFixed(3)));
  }

  return {
    version: 3,
    durationSec,
    sampleRate,
    bpm: primaryBpm,
    ...(isMultiBpm ? { bpmRange: [minBpmFound, maxBpmFound] as [number, number] } : {}),
    ...(lockedBpm ? { bpmLocked: true } : {}),
    beatConfidence: primaryConfidence,
    firstBeatSec: Number(primaryPhaseSec.toFixed(3)),
    beatsSec,
    barsSec,
    drops: allMarkers,
    preDrops,
    energyEnvelope,
    envelopeStepSec: Number((durationSec / Math.max(1, bucketCount)).toFixed(3)),
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Resolves a catalog item's audio source to a readable local file path.
 */
export async function resolveCatalogAudioFile(item: {
  masterAudioPath?: string | null;
  audioPreviewUrl?: string | null;
}): Promise<{ localPath: string; isTemporary: boolean }> {
  const candidates = [item.masterAudioPath, item.audioPreviewUrl].filter(
    (v): v is string => Boolean(v && v.trim()),
  );

  for (const candidate of candidates) {
    const trimmed = candidate.trim();

    if (trimmed.startsWith("/songs/") || trimmed.startsWith("songs/")) {
      const resolved = await resolvePublicWebAsset(trimmed);
      if (resolved) {
        return resolved;
      }
    }

    if (
      trimmed.startsWith("/api/socials/media/") ||
      trimmed.startsWith("masters/") ||
      trimmed.startsWith("socials/")
    ) {
      return ensureLocalMediaFile(trimmed);
    }

    if (isWithinManagedMediaDirs(trimmed) && existsSync(trimmed)) {
      return { localPath: trimmed, isTemporary: false };
    }
  }

  throw new Error(
    "No readable master audio file found for this track. Upload a WAV/MP3 demo or sync site releases first.",
  );
}

/**
 * Full end-to-end FFmpeg + DSP v3 analysis for an audio file on disk.
 */
export async function analyzeAudioFile(
  filePath: string,
  hintBpm?: number | null,
  options?: {
    lockedBpm?: number | null;
    genreTag?: string | null;
    minBpm?: number;
    maxBpm?: number;
  },
): Promise<TrackAudioAnalysis> {
  const { left, right, mono } = await decodeAudioToStereoPcm(filePath, ANALYSIS_SAMPLE_RATE);
  if (mono.length === 0) {
    throw new Error("Decoded audio is empty — file may be corrupted or contain no audio stream.");
  }
  return analyzePcmSamples(mono, {
    sampleRate: ANALYSIS_SAMPLE_RATE,
    hintBpm,
    lockedBpm: options?.lockedBpm,
    genreTag: options?.genreTag,
    minBpm: options?.minBpm,
    maxBpm: options?.maxBpm,
    leftSamples: left,
    rightSamples: right,
  });
}

export async function analyzeCatalogItemAudio(item: {
  masterAudioPath?: string | null;
  audioPreviewUrl?: string | null;
  bpm?: number | null;
  genreTag?: string | null;
  audioAnalysis?: TrackAudioAnalysis | null;
}): Promise<TrackAudioAnalysis> {
  const { localPath, isTemporary } = await resolveCatalogAudioFile(item);
  const lockedBpm = item.audioAnalysis?.bpmLocked && item.bpm ? item.bpm : null;
  try {
    return await analyzeAudioFile(localPath, item.bpm, {
      lockedBpm,
      genreTag: item.genreTag,
    });
  } finally {
    if (isTemporary && existsSync(localPath)) {
      try {
        unlinkSync(localPath);
      } catch {
        // Ignore scratch cleanup errors
      }
    }
  }
}
