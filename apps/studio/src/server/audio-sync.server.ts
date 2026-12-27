import { existsSync, statSync, unlinkSync } from "node:fs";
import type { TrackAudioAnalysis } from "@lilsbd/db/schema";
import { computeOnsetAndEnergyEnvelopes, decodeAudioToMonoPcm } from "./audio-analysis.server";
import { ensureLocalMediaFile } from "./media-storage.server";
import { isWithinManagedMediaDirs } from "./security.server";

export interface AudioSyncResult {
  /** Timestamp in the master track (seconds) corresponding to t = 0 of the raw clip. */
  offsetSec: number;
  /** Normalized sync confidence in [0, 1]. Values >= 0.35 indicate a strong acoustic lock. */
  confidence: number;
  /** Whether acoustic matching succeeded or fell back to drop-snap heuristic. */
  method: "acoustic_xcorr" | "drop_snap_fallback";
  /** Estimated raw clip audio RMS loudness in dBFS (helps flag ultra-quiet / muted phone takes). */
  audioRmsDb?: number;
}

// ============================================================================
// Pure-TS Radix-2 Cooley-Tukey FFT Cross-Correlation (50x-150x faster than O(M*C))
// ============================================================================

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function fftInPlace(re: Float64Array, im: Float64Array, invert: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (invert ? 1 : -1);
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uIdx = i + j;
        const vIdx = uIdx + half;
        const uRe = re[uIdx]!;
        const uIm = im[uIdx]!;
        const vRe = re[vIdx]! * wRe - im[vIdx]! * wIm;
        const vIm = re[vIdx]! * wIm + im[vIdx]! * wRe;
        re[uIdx] = uRe + vRe;
        im[uIdx] = uIm + vIm;
        re[vIdx] = uRe - vRe;
        im[vIdx] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }

  if (invert) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! * invN;
      im[i] = im[i]! * invN;
    }
  }
}

/**
 * Computes `dot(lag) = sum_i c[i] * m[i + lag]` for all lags in O(N log N) via FFT,
 * returning an array where index `lag + (c.length - 1)` holds `dot(lag)`.
 */
function crossCorrelateFft(m: Float32Array, c: Float32Array): Float64Array {
  const mLen = m.length;
  const cLen = c.length;
  const n = nextPowerOfTwo(mLen + cLen - 1);
  const aRe = new Float64Array(n);
  const aIm = new Float64Array(n);
  const bRe = new Float64Array(n);
  const bIm = new Float64Array(n);

  for (let i = 0; i < mLen; i++) aRe[i] = m[i]!;
  // Reverse `c` so linear convolution equals cross-correlation at idx = lag + (cLen - 1)
  for (let i = 0; i < cLen; i++) bRe[i] = c[cLen - 1 - i]!;

  fftInPlace(aRe, aIm, false);
  fftInPlace(bRe, bIm, false);

  for (let i = 0; i < n; i++) {
    const ar = aRe[i]!;
    const ai = aIm[i]!;
    const br = bRe[i]!;
    const bi = bIm[i]!;
    aRe[i] = ar * br - ai * bi;
    aIm[i] = ar * bi + ai * br;
  }

  fftInPlace(aRe, aIm, true);
  return aRe;
}

function buildSquaredPrefix(arr: Float32Array): Float64Array {
  const prefix = new Float64Array(arr.length + 1);
  let acc = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i]!;
    acc += v * v;
    prefix[i + 1] = acc;
  }
  return prefix;
}

// ============================================================================
// LRU Master Envelope Cache (eliminates repeat FFmpeg master decode on every upload)
// ============================================================================

interface CachedMasterEnvelope {
  onset: Float32Array;
  rms: Float32Array;
  frameRate: number;
}

const MASTER_ENVELOPE_CACHE_MAX = 16;
const masterEnvelopeCache = new Map<string, CachedMasterEnvelope>();
const inFlightMasterEnvelopes = new Map<string, Promise<CachedMasterEnvelope>>();

async function getCachedMasterEnvelope(
  masterAudioLocalPath: string,
  sampleRate = 8000,
): Promise<CachedMasterEnvelope> {
  let cacheKey: string | null = null;
  try {
    const st = statSync(masterAudioLocalPath);
    cacheKey = `${masterAudioLocalPath}:${st.mtimeMs}:${st.size}:${sampleRate}`;
    const hit = masterEnvelopeCache.get(cacheKey);
    if (hit) {
      // Refresh LRU recency
      masterEnvelopeCache.delete(cacheKey);
      masterEnvelopeCache.set(cacheKey, hit);
      return hit;
    }
    const inFlight = inFlightMasterEnvelopes.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
  } catch {
    cacheKey = null;
  }

  const computePromise = (async (): Promise<CachedMasterEnvelope> => {
    const masterSamples = await decodeAudioToMonoPcm(masterAudioLocalPath, sampleRate);
    const env = computeOnsetAndEnergyEnvelopes(masterSamples, sampleRate);
    const entry: CachedMasterEnvelope = {
      onset: env.onset,
      rms: env.rms,
      frameRate: env.frameRate,
    };

    if (cacheKey) {
      if (masterEnvelopeCache.size >= MASTER_ENVELOPE_CACHE_MAX) {
        const oldestKey = masterEnvelopeCache.keys().next().value;
        if (oldestKey) masterEnvelopeCache.delete(oldestKey);
      }
      masterEnvelopeCache.set(cacheKey, entry);
    }
    return entry;
  })();

  if (cacheKey) {
    inFlightMasterEnvelopes.set(cacheKey, computePromise);
    void computePromise.finally(() => {
      inFlightMasterEnvelopes.delete(cacheKey!);
    });
  }

  return computePromise;
}

/**
 * Removes DC offset / sub-20Hz handling rumble (preserving all 30–65Hz uptempo sub-bass!)
 * and gain-normalizes quiet phone recordings so low-volume music still produces crisp onset
 * envelopes for cross-correlation.
 */
function preprocessClipPcmForSync(
  clipSamples: Float32Array,
  sampleRate: number,
): { normalized: Float32Array; rawRms: number; audioRmsDb: number } {
  if (clipSamples.length === 0) {
    return { normalized: clipSamples, rawRms: 0, audioRmsDb: -96 };
  }

  let rawSumSq = 0;
  for (let i = 0; i < clipSamples.length; i++) {
    const x = clipSamples[i]!;
    rawSumSq += x * x;
  }
  const rawRms = Math.sqrt(rawSumSq / clipSamples.length);
  const audioRmsDb = Number((20 * Math.log10(Math.max(rawRms, 1e-5))).toFixed(1));
  if (rawRms <= 4e-5) {
    return { normalized: clipSamples, rawRms, audioRmsDb };
  }

  // 1-pole DC / sub-sonic blocker at 20 Hz (keeps all audible uptempo sub-bass 30–65 Hz intact)
  const dt = 1 / Math.max(1000, sampleRate);
  const rc = 1 / (2 * Math.PI * 20);
  const alpha = rc / (rc + dt);
  const filtered = new Float32Array(clipSamples.length);
  let prevY = 0;
  let prevX = clipSamples[0]!;
  let filtSumSq = 0;
  for (let i = 0; i < clipSamples.length; i++) {
    const x = clipSamples[i]!;
    const y = alpha * (prevY + x - prevX);
    filtered[i] = y;
    filtSumSq += y * y;
    prevY = y;
    prevX = x;
  }

  const filtRms = Math.sqrt(filtSumSq / clipSamples.length);
  if (filtRms <= 3e-5) {
    return { normalized: filtered, rawRms, audioRmsDb };
  }

  // Boost quiet recordings up toward 0.25 RMS (capped at +38 dB / 80x) with soft tanh limiting
  const gain = Math.min(80, 0.25 / filtRms);
  if (gain <= 1.15) {
    return { normalized: filtered, rawRms, audioRmsDb };
  }

  const normalized = new Float32Array(clipSamples.length);
  for (let i = 0; i < clipSamples.length; i++) {
    normalized[i] = Math.tanh(filtered[i]! * gain);
  }
  return { normalized, rawRms, audioRmsDb };
}

/**
 * Pure-DSP FFT-accelerated normalized cross-correlation on onset envelopes (50 Hz / 20ms frames).
 * Finds the exact lag `masterFrame = clipFrame + lag` across EVERY single frame in O(N log N)
 * (~1-3ms instead of ~300ms) with parabolic sub-frame interpolation (~5ms precision).
 */
export function alignOnsetEnvelopes(
  masterOnset: Float32Array,
  clipOnset: Float32Array,
  frameRate = 50,
  masterRms?: Float32Array,
  clipRms?: Float32Array,
): { offsetSec: number; confidence: number; peakCorr: number } {
  const mLen = masterOnset.length;
  const cLen = clipOnset.length;

  if (mLen < 25 || cLen < 25) {
    return { offsetSec: 0, confidence: 0, peakCorr: 0 };
  }

  // Require at least 3 seconds (or 60% of clip if shorter) of overlap between clip and master
  const minOverlap = Math.min(cLen, Math.max(Math.round(frameRate * 3), Math.floor(cLen * 0.6)));
  const minLag = -(cLen - minOverlap);
  const maxLag = mLen - minOverlap;

  if (maxLag < minLag) {
    return { offsetSec: 0, confidence: 0, peakCorr: 0 };
  }

  const center = (arr: Float32Array): Float32Array => {
    let mean = 0;
    for (let i = 0; i < arr.length; i++) mean += arr[i]!;
    mean /= arr.length;
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) out[i] = arr[i]! - mean;
    return out;
  };

  const mOnsetNorm = center(masterOnset);
  const cOnsetNorm = center(clipOnset);
  const onsetDot = crossCorrelateFft(mOnsetNorm, cOnsetNorm);
  const mOnsetSq = buildSquaredPrefix(mOnsetNorm);
  const cOnsetSq = buildSquaredPrefix(cOnsetNorm);

  const useRms = Boolean(
    masterRms && clipRms && masterRms.length === mLen && clipRms.length === cLen,
  );
  let rmsDot: Float64Array | null = null;
  let mRmsSq: Float64Array | null = null;
  let cRmsSq: Float64Array | null = null;
  if (useRms) {
    const mRmsNorm = center(masterRms!);
    const cRmsNorm = center(clipRms!);
    rmsDot = crossCorrelateFft(mRmsNorm, cRmsNorm);
    mRmsSq = buildSquaredPrefix(mRmsNorm);
    cRmsSq = buildSquaredPrefix(cRmsNorm);
  }

  const evalLag = (lag: number): number => {
    const clipStart = lag < 0 ? -lag : 0;
    const clipEnd = mLen - lag < cLen ? mLen - lag : cLen;
    if (clipEnd - clipStart < minOverlap) return -1;

    const idx = lag + cLen - 1;
    const mStart = clipStart + lag;
    const mEnd = clipEnd + lag;

    const sumM = mOnsetSq[mEnd]! - mOnsetSq[mStart]!;
    const sumC = cOnsetSq[clipEnd]! - cOnsetSq[clipStart]!;
    const denom = Math.sqrt(sumC * sumM);
    const onsetCorr = denom > 1e-8 ? onsetDot[idx]! / denom : 0;
    if (!useRms || !rmsDot || !mRmsSq || !cRmsSq) return onsetCorr;

    const sumMR = mRmsSq[mEnd]! - mRmsSq[mStart]!;
    const sumCR = cRmsSq[clipEnd]! - cRmsSq[clipStart]!;
    const denomR = Math.sqrt(sumCR * sumMR);
    const rmsCorr = denomR > 1e-8 ? rmsDot[idx]! / denomR : 0;
    return onsetCorr * 0.65 + rmsCorr * 0.35;
  };

  let bestLag = minLag;
  let bestScore = -2;
  let sumScore = 0;
  let sumScoreSq = 0;
  const lagCount = maxLag - minLag + 1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const s = evalLag(lag);
    sumScore += s;
    sumScoreSq += s * s;
    if (s > bestScore) {
      bestScore = s;
      bestLag = lag;
    }
  }

  const mean = sumScore / Math.max(1, lagCount);
  const variance = Math.max(1e-8, sumScoreSq / Math.max(1, lagCount) - mean * mean);
  const stdDev = Math.sqrt(variance);

  // Parabolic sub-frame interpolation around bestLag for ~5ms precision
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const yL = evalLag(bestLag - 1);
    const y0 = bestScore;
    const yR = evalLag(bestLag + 1);
    const denom = 2 * (yL - 2 * y0 + yR);
    if (Math.abs(denom) > 1e-8) {
      const delta = Math.max(-0.5, Math.min(0.5, (yL - yR) / denom));
      refinedLag = bestLag + delta;
    }
  }

  const zScore = (bestScore - mean) / stdDev;
  const zConf = Math.max(0, Math.min(1, (zScore - 2.2) / 5.5));
  const rConf = Math.max(0, Math.min(1, (bestScore - 0.08) / 0.45));
  const confidence = Number(Math.max(0, Math.min(0.99, zConf * 0.6 + rConf * 0.4)).toFixed(3));

  return {
    offsetSec: Number((refinedLag / frameRate).toFixed(3)),
    confidence,
    peakCorr: Number(bestScore.toFixed(4)),
  };
}

/**
 * Aligns raw phone clip PCM samples against master track PCM samples.
 * Falls back cleanly to snapping onto the track's 1st drop if the clip has silent/unmatched audio.
 */
export function syncClipPcmToMasterPcm(
  masterSamples: Float32Array,
  clipSamples: Float32Array,
  options?: {
    sampleRate?: number;
    trackAnalysis?: TrackAudioAnalysis | null;
  },
): AudioSyncResult {
  const sampleRate = options?.sampleRate ?? 8000;
  const masterEnv = computeOnsetAndEnergyEnvelopes(masterSamples, sampleRate);
  return syncClipPcmToMasterEnvelope(masterEnv, clipSamples, {
    sampleRate,
    trackAnalysis: options?.trackAnalysis,
  });
}

function syncClipPcmToMasterEnvelope(
  masterEnv: CachedMasterEnvelope,
  clipSamples: Float32Array,
  options?: {
    sampleRate?: number;
    trackAnalysis?: TrackAudioAnalysis | null;
  },
): AudioSyncResult {
  const sampleRate = options?.sampleRate ?? 8000;
  const { normalized, rawRms, audioRmsDb } = preprocessClipPcmForSync(clipSamples, sampleRate);

  if (rawRms > 4e-5) {
    const clipEnv = computeOnsetAndEnergyEnvelopes(normalized, sampleRate);
    const aligned = alignOnsetEnvelopes(
      masterEnv.onset,
      clipEnv.onset,
      masterEnv.frameRate,
      masterEnv.rms,
      clipEnv.rms,
    );

    if (aligned.confidence >= 0.28) {
      return {
        offsetSec: aligned.offsetSec,
        confidence: aligned.confidence,
        method: "acoustic_xcorr",
        audioRmsDb,
      };
    }
  }

  // Graceful fallback: snap start of clip slightly before the 1st drop buildup
  const firstDrop = options?.trackAnalysis?.drops?.[0];
  const fallbackOffset = firstDrop ? Math.max(0, Number(firstDrop.startSec.toFixed(2))) : 0;
  return {
    offsetSec: fallbackOffset,
    confidence: 0.15,
    method: "drop_snap_fallback",
    audioRmsDb,
  };
}

/**
 * Full file-to-file acoustic auto-sync between a raw uploaded video clip (in MediaStorage or local path)
 * and a resolved master audio file path.
 */
export async function syncRawClipFileToMasterFile(params: {
  rawClipStorageKeyOrPath: string;
  masterAudioLocalPath: string;
  trackAnalysis?: TrackAudioAnalysis | null;
}): Promise<AudioSyncResult> {
  const results = await syncRawClipFilesToMasterFile({
    rawClipStorageKeysOrPaths: [params.rawClipStorageKeyOrPath],
    masterAudioLocalPath: params.masterAudioLocalPath,
    trackAnalysis: params.trackAnalysis,
  });
  return results[0]!;
}

/**
 * Batch acoustic auto-sync for 1–6 raw uploaded clips against ONE cached master audio envelope.
 * Decodes master PCM once (cached across uploads via LRU) and handles silent/no-audio clips cleanly.
 */
export async function syncRawClipFilesToMasterFile(params: {
  rawClipStorageKeysOrPaths: string[];
  masterAudioLocalPath: string;
  trackAnalysis?: TrackAudioAnalysis | null;
}): Promise<AudioSyncResult[]> {
  if (params.rawClipStorageKeysOrPaths.length === 0) return [];
  const masterEnv = await getCachedMasterEnvelope(params.masterAudioLocalPath, 8000);

  return Promise.all(
    params.rawClipStorageKeysOrPaths.map(async (storageKeyOrPath) => {
      const clipLocal =
        isWithinManagedMediaDirs(storageKeyOrPath) && existsSync(storageKeyOrPath)
          ? { localPath: storageKeyOrPath, isTemporary: false }
          : await ensureLocalMediaFile(storageKeyOrPath);

      try {
        let clipSamples: Float32Array;
        try {
          // Cap raw-clip audio extraction to the first 60s (acoustic FFT lock only needs a few seconds
          // of overlap; avoids decoding 2-5 minutes of phone video audio during upload finalize).
          clipSamples = await decodeAudioToMonoPcm(clipLocal.localPath, 8000, {
            maxDurationSec: 60,
          });
        } catch {
          // Video clip has no audio stream -> clean fallback so UI prompts manual sync
          clipSamples = new Float32Array(0);
        }
        return syncClipPcmToMasterEnvelope(masterEnv, clipSamples, {
          sampleRate: 8000,
          trackAnalysis: params.trackAnalysis,
        });
      } finally {
        if (clipLocal.isTemporary && existsSync(clipLocal.localPath)) {
          try {
            unlinkSync(clipLocal.localPath);
          } catch {
            // Ignore scratch cleanup errors
          }
        }
      }
    }),
  );
}
