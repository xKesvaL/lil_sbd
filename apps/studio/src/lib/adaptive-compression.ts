/**
 * Backlog-driven adaptive video compression policy (pure module — no DOM or Node APIs).
 *
 * Strategy:
 * - Clip #1 always runs `fast_hw` (streaming HW H.264) to start uploading immediately
 *   and establish a live uplink measurement.
 * - Clips #2+ compute upload backlog ahead (`backlogBytesAhead / liveUplinkBps`) and build
 *   an ordered hardware-first candidate chain that preserves visual quality (no intentional
 *   quality drop) by switching to more efficient codecs (HW VP9 / HW HEVC / H.264 quantizer
 *   VBR) and, on large backlogs for `raw`/`vault`, watchdog-capped software VP9/AV1.
 * - `direct` (ready-to-publish) clips never use VP9/AV1 so social platforms ingest them
 *   natively with zero server re-encoding, and enforce the stricter CRF-19 quality floor.
 */

import {
  estimateTotalBitrate,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";

export type AdaptiveCompressionCodec = "avc" | "hevc" | "vp9" | "av1";
export type AdaptiveCompressionTier = "fast_hw" | "efficient_hw" | "deep_sw";

export interface CompressionPlan {
  tier: AdaptiveCompressionTier;
  codec: AdaptiveCompressionCodec;
  hardwareAcceleration: "prefer-hardware" | "prefer-software";
  /** Target video bitrate (bits/s) used for upload-savings estimates & VBR fallback. */
  targetVideoBitrate: number;
  /** Explicit quantizer (0..51) for `avc`/`hevc` to preserve visual quality (matches profile CRF). */
  quantizer: number | null;
  /** Qualitative quality (0..1) for `vp9`/`av1` so Mediabunny selects the Chromium-safe quantizer scale. */
  qualitativeQuality: number | null;
  /** Maximum output/original ratio accepted when there are no structural (res/fps/codec) changes. */
  maxSizeRatio: number;
  /** Fraction of live upload backlog ahead this tier is allowed to consume (`null` = standard break-even). */
  deadlineBudgetRatio: number | null;
  /** Hard wall-clock cap in seconds for thermal/battery protection on software tiers. */
  maxEncodeDurationSec: number | null;
  /** Immediately abort this tier when the page becomes hidden (protects mobile SW encodes). */
  abortWhenHidden: boolean;
  /** Allow re-encoding clips that already sit under `maxTotalBitrate` when source bitrate is high enough. */
  allowAlreadyCompact: boolean;
  /** Short human-readable status detail for UI telemetry. */
  label: string;
}

export interface CompressionPlanContext {
  purpose: VideoUploadPurpose;
  /** 0-based index within the batch (0 = Clip #1, always stays on `fast_hw`). */
  batchIndex: number;
  /** Remaining upload bytes for clips ahead of this one in the batch. */
  backlogBytesAhead: number;
  /** Live measured uplink throughput in bits/sec (`null` if unknown). */
  uplinkBps: number | null;
  /** Clip duration in seconds (`null` if unknown). */
  durationSec: number | null;
  /** Original file size in bytes. */
  fileSizeBytes: number;
  /** True on mobile user agents. */
  isMobile: boolean;
  /** `navigator.deviceMemory` in GB when exposed by the browser. */
  deviceMemoryGb?: number | null;
  /** True when the document is currently hidden. */
  isHidden?: boolean;
}

/** Minimum upload backlog (seconds) before engaging Tier 1 efficient HW codecs. */
export const EFFICIENT_HW_MIN_BACKLOG_SEC = 20;
/** Minimum upload backlog (seconds) before engaging Tier 2 software VP9/AV1 (`raw`/`vault`). */
export const DEEP_SW_MIN_BACKLOG_SEC = 60;
/** Fraction of remaining upload backlog ahead that a software encode is allowed to consume. */
export const DEEP_SW_BACKLOG_BUDGET_RATIO = 0.7;
/** Hard wall-clock cap (seconds) on software encodes to avoid phone overheating / battery drain. */
export const DEEP_SW_HARD_CAP_SEC = 110;
/** Longest clip duration (seconds) allowed on mobile software encoding. */
export const DEEP_SW_MOBILE_MAX_CLIP_DURATION_SEC = 90;
/** Minimum reported device RAM (GB) on mobile to allow software VP9/AV1 encoding. */
export const DEEP_SW_MOBILE_MIN_MEMORY_GB = 4;
/** Already-compact clips below this source bitrate are never re-encoded. */
export const ALREADY_COMPACT_MIN_BITRATE_BPS = 3_500_000;
/** Minimum byte reduction required (<= 80% of original) when re-encoding an already-compact clip. */
export const ALREADY_COMPACT_MAX_SIZE_RATIO = 0.8;
/** Minimum byte reduction required (<= 85% of original) when a transport codec triggers server normalization. */
export const TRANSPORT_CODEC_MAX_SIZE_RATIO = 0.85;
/** Standard non-structural size acceptance ceiling (<= 92% of original). */
export const STANDARD_MAX_SIZE_RATIO = 0.92;
/** Minimum upload-time savings (seconds) required before re-encoding an already-compact clip. */
export const ALREADY_COMPACT_MIN_SAVED_SEC = 8;

/**
 * Perceptually equivalent efficiency multipliers relative to H.264 target bitrate.
 * Chosen conservatively so visual fidelity matches or exceeds the baseline H.264 profile.
 */
const CODEC_BITRATE_MULTIPLIER: Record<AdaptiveCompressionCodec, number> = {
  avc: 1.0,
  hevc: 0.68,
  vp9: 0.62,
  av1: 0.5,
};

/**
 * High perceptual quality level on Mediabunny's 0..1 scale for VP9/AV1 (~CRF 21 equivalent),
 * letting Mediabunny select the correct Chromium < 145 vs >= 145 quantizer range automatically.
 */
const DEEP_CODEC_QUALITATIVE_QUALITY = 0.78;

export function computeUploadBacklogSec(
  backlogBytesAhead: number,
  uplinkBps: number | null | undefined,
): number {
  if (!uplinkBps || !Number.isFinite(uplinkBps) || uplinkBps <= 0) return 0;
  if (!Number.isFinite(backlogBytesAhead) || backlogBytesAhead <= 0) return 0;
  return (backlogBytesAhead * 8) / uplinkBps;
}

export function buildFastHardwarePlan(purpose: VideoUploadPurpose): CompressionPlan {
  const profile = VIDEO_PROFILES[purpose];
  return {
    tier: "fast_hw",
    codec: "avc",
    hardwareAcceleration: "prefer-hardware",
    targetVideoBitrate: profile.targetVideoBitrate,
    quantizer: null,
    qualitativeQuality: null,
    maxSizeRatio: STANDARD_MAX_SIZE_RATIO,
    deadlineBudgetRatio: null,
    maxEncodeDurationSec: null,
    abortWhenHidden: false,
    allowAlreadyCompact: false,
    label: "H.264 GPU",
  };
}

function canUseMobileSoftwareEncode(ctx: CompressionPlanContext): boolean {
  if (ctx.isHidden) return false;
  if (!ctx.isMobile) return true;
  if (
    ctx.durationSec !== null &&
    Number.isFinite(ctx.durationSec) &&
    ctx.durationSec > DEEP_SW_MOBILE_MAX_CLIP_DURATION_SEC
  ) {
    return false;
  }
  if (
    ctx.deviceMemoryGb !== undefined &&
    ctx.deviceMemoryGb !== null &&
    Number.isFinite(ctx.deviceMemoryGb) &&
    ctx.deviceMemoryGb < DEEP_SW_MOBILE_MIN_MEMORY_GB
  ) {
    return false;
  }
  return true;
}

/**
 * Checks whether an already-compact clip (no resolution/fps/codec/bitrate normalization reasons)
 * is still worth re-encoding with `plan` on a slow uplink.
 */
export function shouldReencodeAlreadyCompactClip(params: {
  plan: CompressionPlan;
  fileSizeBytes: number;
  durationSec: number | null;
  purpose: VideoUploadPurpose;
  uplinkBps: number | null | undefined;
}): boolean {
  const { plan, fileSizeBytes, durationSec, purpose, uplinkBps } = params;
  if (!plan.allowAlreadyCompact) return false;
  if (!uplinkBps || uplinkBps <= 0) return false;
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return false;

  const sourceBitrate = estimateTotalBitrate(fileSizeBytes, durationSec);
  if (sourceBitrate === null || sourceBitrate <= ALREADY_COMPACT_MIN_BITRATE_BPS) {
    return false;
  }

  const profile = VIDEO_PROFILES[purpose];
  const expectedBytes = ((plan.targetVideoBitrate + profile.audioBitrate) / 8) * durationSec;
  if (expectedBytes > fileSizeBytes * ALREADY_COMPACT_MAX_SIZE_RATIO) {
    return false;
  }

  const savedUploadSec = ((fileSizeBytes - expectedBytes) * 8) / uplinkBps;
  return savedUploadSec >= ALREADY_COMPACT_MIN_SAVED_SEC;
}

/**
 * Builds the ordered priority list of quality-preserving compression plans for a clip.
 * The encoder attempts plans in order, skipping unsupported codecs and stepping down
 * to faster hardware tiers if a slower tier is aborted by the live-deadline watchdog.
 */
export function buildCompressionCandidatePlans(
  ctx: CompressionPlanContext,
): CompressionPlan[] {
  const fastHw = buildFastHardwarePlan(ctx.purpose);
  if (ctx.batchIndex <= 0) {
    return [fastHw];
  }

  const backlogSec = computeUploadBacklogSec(ctx.backlogBytesAhead, ctx.uplinkBps);
  if (backlogSec < EFFICIENT_HW_MIN_BACKLOG_SEC) {
    return [fastHw];
  }

  const profile = VIDEO_PROFILES[ctx.purpose];
  const plans: CompressionPlan[] = [];
  const isDirect = ctx.purpose === "direct";

  const hevcPlan: CompressionPlan = {
    tier: "efficient_hw",
    codec: "hevc",
    hardwareAcceleration: "prefer-hardware",
    targetVideoBitrate: Math.round(profile.targetVideoBitrate * CODEC_BITRATE_MULTIPLIER.hevc),
    quantizer: profile.crf,
    qualitativeQuality: null,
    maxSizeRatio: isDirect ? STANDARD_MAX_SIZE_RATIO : TRANSPORT_CODEC_MAX_SIZE_RATIO,
    deadlineBudgetRatio: null,
    maxEncodeDurationSec: null,
    abortWhenHidden: false,
    allowAlreadyCompact: true,
    label: "HEVC · slow uplink",
  };

  const avcQuantizerPlan: CompressionPlan = {
    tier: "efficient_hw",
    codec: "avc",
    hardwareAcceleration: "prefer-hardware",
    targetVideoBitrate: profile.targetVideoBitrate,
    quantizer: profile.crf,
    qualitativeQuality: null,
    maxSizeRatio: STANDARD_MAX_SIZE_RATIO,
    deadlineBudgetRatio: null,
    maxEncodeDurationSec: null,
    abortWhenHidden: false,
    allowAlreadyCompact: false,
    label: "H.264 VBR · slow uplink",
  };

  if (isDirect) {
    // Direct (ready-to-publish) clips stay strictly on IG/TikTok/YT-native HW HEVC or H.264
    // at CRF 19 parity so they publish cleanly with zero server re-encoding.
    plans.push(hevcPlan, avcQuantizerPlan, fastHw);
    return plans;
  }

  // Raw & Vault: HW VP9 first when available (zero server re-encode, fast & cool)
  const hwVp9Plan: CompressionPlan = {
    tier: "efficient_hw",
    codec: "vp9",
    hardwareAcceleration: "prefer-hardware",
    targetVideoBitrate: Math.round(profile.targetVideoBitrate * CODEC_BITRATE_MULTIPLIER.vp9),
    quantizer: null,
    qualitativeQuality: DEEP_CODEC_QUALITATIVE_QUALITY,
    maxSizeRatio: STANDARD_MAX_SIZE_RATIO,
    deadlineBudgetRatio: null,
    maxEncodeDurationSec: null,
    abortWhenHidden: false,
    allowAlreadyCompact: true,
    label: "VP9 GPU · slow uplink",
  };

  if (backlogSec >= DEEP_SW_MIN_BACKLOG_SEC && canUseMobileSoftwareEncode(ctx)) {
    const swCapSec = Math.min(
      DEEP_SW_HARD_CAP_SEC,
      Math.max(25, Math.round(backlogSec * DEEP_SW_BACKLOG_BUDGET_RATIO)),
    );

    const swVp9Plan: CompressionPlan = {
      tier: "deep_sw",
      codec: "vp9",
      hardwareAcceleration: "prefer-software",
      targetVideoBitrate: Math.round(profile.targetVideoBitrate * CODEC_BITRATE_MULTIPLIER.vp9),
      quantizer: null,
      qualitativeQuality: DEEP_CODEC_QUALITATIVE_QUALITY,
      maxSizeRatio: STANDARD_MAX_SIZE_RATIO,
      deadlineBudgetRatio: DEEP_SW_BACKLOG_BUDGET_RATIO,
      maxEncodeDurationSec: swCapSec,
      abortWhenHidden: ctx.isMobile,
      allowAlreadyCompact: true,
      label: "VP9 · deep compress",
    };

    const swAv1Plan: CompressionPlan = {
      tier: "deep_sw",
      codec: "av1",
      hardwareAcceleration: "prefer-software",
      targetVideoBitrate: Math.round(profile.targetVideoBitrate * CODEC_BITRATE_MULTIPLIER.av1),
      quantizer: null,
      qualitativeQuality: DEEP_CODEC_QUALITATIVE_QUALITY,
      maxSizeRatio: TRANSPORT_CODEC_MAX_SIZE_RATIO,
      deadlineBudgetRatio: DEEP_SW_BACKLOG_BUDGET_RATIO,
      maxEncodeDurationSec: swCapSec,
      abortWhenHidden: ctx.isMobile,
      allowAlreadyCompact: true,
      label: "AV1 · deep compress",
    };

    // Hardware-first (HW VP9 -> HW HEVC), then software VP9 (zero server re-encode) -> SW AV1
    // -> H.264 quantizer VBR -> fast HW H.264.
    // Wait: on devices with HW HEVC but huge backlogs, HW HEVC runs fast & cool first;
    // on devices without HW VP9/HEVC (common on Chrome Android/desktop), SW VP9 kicks in!
    plans.push(hwVp9Plan, hevcPlan, swVp9Plan, swAv1Plan, avcQuantizerPlan, fastHw);
    return plans;
  }

  plans.push(hwVp9Plan, hevcPlan, avcQuantizerPlan, fastHw);
  return plans;
}
