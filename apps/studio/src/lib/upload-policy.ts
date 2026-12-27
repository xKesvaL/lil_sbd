/**
 * Shared upload policy for the chunked media pipeline.
 *
 * Pure module (no Node or DOM APIs) so the exact same ceilings drive both the
 * browser-side WebCodecs optimizer and the server-side FFmpeg safety net.
 */

export type UploadPurpose = "raw" | "vault" | "direct" | "master";
export type VideoUploadPurpose = Exclude<UploadPurpose, "master">;

export const UPLOAD_PURPOSES: readonly UploadPurpose[] = ["raw", "vault", "direct", "master"];

/**
 * Initial client chunk size (2 MB). Small enough to give instant progress ticks
 * and avoid timeouts on mobile/slow uplinks; dynamically ramps up 2 -> 4 -> 8 -> 16 MB
 * within seconds on fast links or steps down to `MIN_UPLOAD_CHUNK_BYTES` on unstable connections.
 */
export const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
/** Minimum adaptive chunk size (256 KB) for very slow or unstable connections. */
export const MIN_UPLOAD_CHUNK_BYTES = 256 * 1024;
/** Maximum adaptive chunk size (16 MB) used when the connection proves fast. */
export const MAX_ADAPTIVE_CHUNK_BYTES = 16 * 1024 * 1024;
/** Hard server-side ceiling per chunk request. */
export const MAX_UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
/** Single-request atomic upload ceiling (skips init + chunking + finalize RTTs). */
export const ONESHOT_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;
/** Default parallel chunk workers for proxy chunked uploads. */
export const DEFAULT_PROXY_CHUNK_CONCURRENCY = 6;
/** Default parallel part workers for direct S3/R2 multipart uploads. */
export const DEFAULT_S3_CHUNK_CONCURRENCY = 6;
/** Streaming transcode-while-upload chunk flush size (4 MB). */
export const STREAMING_ENCODE_CHUNK_BYTES = 4 * 1024 * 1024;

export const MAX_VIDEO_DURATION_SEC = 300;
export const VIDEO_DURATION_TOLERANCE_SEC = 5;
/** Temporary ingest ceiling for raw video. Oversized files are shrunk and the original deleted. */
export const MAX_VIDEO_INGEST_BYTES = 1536 * 1024 * 1024;
export const MAX_MASTER_AUDIO_BYTES = 300 * 1024 * 1024;

export const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm"] as const;
export const AUDIO_EXTENSIONS = [".wav", ".mp3", ".flac", ".m4a", ".ogg"] as const;

export interface VideoTargetProfile {
  maxLongEdge: number;
  maxShortEdge: number;
  /** Frame rate above which a clip gets normalized. */
  maxFps: number;
  /** Frame rate used when normalizing. */
  targetFps: number;
  /** Overall file bitrate (bits/s) above which a clip gets normalized. */
  maxTotalBitrate: number;
  /** Video bitrate (bits/s) targeted by browser + FFmpeg encodes. */
  targetVideoBitrate: number;
  crf: number;
  audioBitrate: number;
  audioChannels: number | null;
  /** Codecs accepted untouched (normalized names). `null` accepts any codec. */
  allowedCodecs: readonly string[] | null;
}

const RAW_PROFILE: VideoTargetProfile = {
  maxLongEdge: 1920,
  maxShortEdge: 1080,
  maxFps: 32,
  targetFps: 30,
  maxTotalBitrate: 8_000_000,
  targetVideoBitrate: 5_500_000,
  crf: 21,
  audioBitrate: 128_000,
  audioChannels: null,
  allowedCodecs: ["h264", "vp8", "vp9"],
};

export const VIDEO_PROFILES: Record<VideoUploadPurpose, VideoTargetProfile> = {
  raw: RAW_PROFILE,
  vault: RAW_PROFILE,
  direct: {
    maxLongEdge: 1920,
    maxShortEdge: 1080,
    maxFps: 61,
    targetFps: 60,
    maxTotalBitrate: 15_000_000,
    targetVideoBitrate: 10_000_000,
    crf: 19,
    audioBitrate: 192_000,
    audioChannels: 2,
    allowedCodecs: null,
  },
};

export function isUploadPurpose(value: unknown): value is UploadPurpose {
  return typeof value === "string" && (UPLOAD_PURPOSES as readonly string[]).includes(value);
}

export function isVideoPurpose(purpose: UploadPurpose): purpose is VideoUploadPurpose {
  return purpose !== "master";
}

export function getMaxUploadBytes(purpose: UploadPurpose): number {
  return purpose === "master" ? MAX_MASTER_AUDIO_BYTES : MAX_VIDEO_INGEST_BYTES;
}

export function getFileExtension(fileName: string): string {
  const match = /\.[^./\\]+$/.exec(fileName.trim().toLowerCase());
  return match ? match[0] : "";
}

export function hasAllowedExtension(fileName: string, purpose: UploadPurpose): boolean {
  const ext = getFileExtension(fileName);
  const allowed: readonly string[] = purpose === "master" ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  return allowed.includes(ext);
}

export function isDurationWithinLimit(durationSec: number | null | undefined): boolean {
  if (!durationSec || !Number.isFinite(durationSec)) return true;
  return durationSec <= MAX_VIDEO_DURATION_SEC + VIDEO_DURATION_TOLERANCE_SEC;
}

/** Maps ffprobe / WebCodecs / Mediabunny codec names onto one vocabulary. */
export function normalizeVideoCodecName(codec: string | null | undefined): string | null {
  if (!codec) return null;
  const c = codec.trim().toLowerCase();
  if (c === "avc" || c === "h264" || c.startsWith("avc1") || c.startsWith("avc3")) return "h264";
  if (c === "hevc" || c === "h265" || c.startsWith("hvc1") || c.startsWith("hev1")) return "hevc";
  if (c === "vp8") return "vp8";
  if (c === "vp9" || c.startsWith("vp09")) return "vp9";
  if (c === "av1" || c.startsWith("av01")) return "av1";
  return c;
}

/**
 * Computes even output dimensions that fit within the profile box (orientation-aware)
 * without ever upscaling.
 */
export function computeTargetDimensions(
  width: number,
  height: number,
  profile: Pick<VideoTargetProfile, "maxLongEdge" | "maxShortEdge">,
): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  const scale = Math.min(1, profile.maxLongEdge / longEdge, profile.maxShortEdge / shortEdge);
  const toEven = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return { width: toEven(width * scale), height: toEven(height * scale) };
}

export interface VideoPolicyInput {
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  durationSec?: number | null;
  codec?: string | null;
  isHdr?: boolean;
}

export type NormalizationReason = "resolution" | "frame_rate" | "bitrate" | "codec" | "hdr_tonemap";

export function estimateTotalBitrate(
  sizeBytes: number,
  durationSec: number | null | undefined,
): number | null {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  return (sizeBytes * 8) / durationSec;
}

/**
 * Returns why a clip exceeds its target profile. An empty array means the clip is
 * already compact and should be stored untouched (no double-encoding).
 */
export function getVideoNormalizationReasons(
  meta: VideoPolicyInput,
  sizeBytes: number,
  purpose: VideoUploadPurpose,
): NormalizationReason[] {
  const profile = VIDEO_PROFILES[purpose];
  const reasons: NormalizationReason[] = [];

  if (meta.width && meta.height) {
    const longEdge = Math.max(meta.width, meta.height);
    const shortEdge = Math.min(meta.width, meta.height);
    if (longEdge > profile.maxLongEdge || shortEdge > profile.maxShortEdge) {
      reasons.push("resolution");
    }
  }

  if (meta.fps && meta.fps > profile.maxFps) {
    reasons.push("frame_rate");
  }

  const bitrate = estimateTotalBitrate(sizeBytes, meta.durationSec);
  if (bitrate !== null && bitrate > profile.maxTotalBitrate) {
    reasons.push("bitrate");
  }

  const codec = normalizeVideoCodecName(meta.codec);
  if (profile.allowedCodecs && codec && !profile.allowedCodecs.includes(codec)) {
    reasons.push("codec");
  }

  if (meta.isHdr) {
    reasons.push("hdr_tonemap");
  }

  return reasons;
}

export function formatUploadBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
