import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { db } from "@lilsbd/db";
import { type SocialBrollClipRecord, socialBrollClips } from "@lilsbd/db/schema";
import {
  computeTargetDimensions,
  formatUploadBytes,
  getMaxUploadBytes,
  getVideoNormalizationReasons,
  hasAllowedExtension,
  isDurationWithinLimit,
  isUploadPurpose,
  isVideoPurpose,
  MAX_UPLOAD_CHUNK_BYTES,
  MAX_VIDEO_DURATION_SEC,
  MIN_UPLOAD_CHUNK_BYTES,
  type NormalizationReason,
  UPLOAD_CHUNK_BYTES,
  type UploadPurpose,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";
import { probeMediaFile } from "./audio-analysis.server";
import {
  extractVaultThumbnail,
  sanitizeBrollTags,
  sanitizeEnergyLevel,
} from "./broll-vault.server";
import { buildStorageKey, getScratchDir, putMediaObject } from "./media-storage.server";

// ============================================================================
// Types
// ============================================================================

export type UploadSessionStatus = "uploading" | "processing" | "ready" | "failed" | "aborted";

export interface VaultUploadOptions {
  tags?: unknown;
  energyLevel?: unknown;
  label?: unknown;
}

export interface UploadSessionMeta {
  id: string;
  userId: string;
  workspaceId?: string | null;
  purpose: UploadPurpose;
  fileName: string;
  mimeType: string;
  totalSize: number;
  receivedBytes: number;
  /** Merged half-open byte intervals `[start, end)` written to `payload.part`. */
  receivedRanges?: Array<[number, number]>;
  status: UploadSessionStatus;
  progressPct: number | null;
  clientDurationSec: number | null;
  optimizedOnDevice: boolean;
  vault: { tags: string[]; energyLevel: string; label: string | null } | null;
  normalizationReasons: NormalizationReason[];
  result: unknown;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RawUploadResult {
  storageKey: string;
  fileName: string;
  sizeBytes: number;
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  normalized: boolean;
}

export interface DirectUploadResult {
  storageKey: string;
  videoUrl: string;
  videoFileName: string;
  videoSizeBytes: number;
  storageMode: string;
  normalized: boolean;
}

export interface MasterUploadResult {
  masterAudioPath: string;
  audioPreviewUrl: string;
  fileName: string;
  sizeBytes: number;
  storageMode: string;
}

export interface VaultUploadResult {
  clip: SocialBrollClipRecord;
  normalized: boolean;
}

export type FinalizeUploadResponse =
  | { status: "ready"; result: unknown }
  | { status: "processing"; progressPct: number };

export interface UploadStatusResponse {
  uploadId: string;
  status: UploadSessionStatus;
  progressPct: number | null;
  receivedBytes: number;
  receivedRanges?: Array<[number, number]>;
  totalSize: number;
  result?: unknown;
  error?: string;
}

export class UploadError extends Error {
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.details = details;
  }
}

// ============================================================================
// Staging layout: <SOCIAL_DATA_DIR>/scratch/uploads/<uploadId>/{meta.json,payload.part,normalized.mp4}
// ============================================================================

const UPLOAD_ID_PATTERN = /^[a-f0-9-]{36}$/;
const MAX_ACTIVE_SESSIONS_PER_USER = 24;
const ACTIVE_UPLOAD_IDLE_WINDOW_MS = 10 * 60_000;
const NORMALIZE_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_WRITE_INTERVAL_MS = 1000;

export function getUploadStagingRoot(): string {
  const dir = join(getScratchDir(), "uploads");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function assertUploadId(uploadId: string): void {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) {
    throw new UploadError(404, "Upload session not found");
  }
}

function sessionDir(uploadId: string): string {
  assertUploadId(uploadId);
  return join(getUploadStagingRoot(), uploadId);
}

function payloadPath(uploadId: string): string {
  return join(sessionDir(uploadId), "payload.part");
}

function normalizedPath(uploadId: string): string {
  return join(sessionDir(uploadId), "normalized.mp4");
}

function metaPath(uploadId: string): string {
  return join(sessionDir(uploadId), "meta.json");
}

function readMeta(uploadId: string): UploadSessionMeta | null {
  const file = metaPath(uploadId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as UploadSessionMeta;
  } catch {
    return null;
  }
}

function writeMeta(meta: UploadSessionMeta): void {
  const dir = sessionDir(meta.id);
  if (!existsSync(dir)) return;
  meta.updatedAt = new Date().toISOString();
  const tmp = join(dir, `meta.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, metaPath(meta.id));
}

function removeSessionDir(uploadId: string): void {
  try {
    rmSync(sessionDir(uploadId), { recursive: true, force: true });
  } catch {
    // Stale-session pruning will retry later
  }
}

function removeFileQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Ignore
  }
}

function loadOwnedSession(userId: string, uploadId: string): UploadSessionMeta {
  const meta = readMeta(uploadId);
  if (!meta || meta.userId !== userId) {
    throw new UploadError(404, "Upload session not found");
  }
  return meta;
}

// Per-session mutex so retried/overlapping chunk requests never race on offsets.
const sessionLocks = new Map<string, Promise<unknown>>();

async function withSessionLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
  const previous = sessionLocks.get(uploadId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolveLock) => {
    release = resolveLock;
  });
  const chained = previous.then(() => current);
  sessionLocks.set(uploadId, chained);
  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (sessionLocks.get(uploadId) === chained) {
      sessionLocks.delete(uploadId);
    }
  }
}

// Background FFmpeg jobs (serialized so the VPS never runs several heavy encodes at once).
interface ActiveJob {
  proc: ChildProcess | null;
  cancelled: boolean;
}
const activeJobs = new Map<string, ActiveJob>();
let normalizeQueue: Promise<void> = Promise.resolve();

function enqueueNormalization(task: () => Promise<void>): Promise<void> {
  const run = normalizeQueue.then(task, task);
  normalizeQueue = run.catch(() => {});
  return run;
}

export function isUploadSessionBusy(uploadId: string): boolean {
  return activeJobs.has(uploadId) || sessionLocks.has(uploadId);
}

// ============================================================================
// Probing
// ============================================================================

export interface UploadedVideoProbe {
  durationSec: number;
  /** Display-oriented width (rotation metadata applied). */
  width: number | null;
  /** Display-oriented height (rotation metadata applied). */
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  pixFmt?: string | null;
  colorTransfer?: string | null;
  colorPrimaries?: string | null;
  isHdr?: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
}

export function isHdrVideoStream(stream: {
  pix_fmt?: string | null;
  color_transfer?: string | null;
  color_primaries?: string | null;
}): boolean {
  const transfer = (stream.color_transfer ?? "").toLowerCase();
  const primaries = (stream.color_primaries ?? "").toLowerCase();
  const pixFmt = (stream.pix_fmt ?? "").toLowerCase();
  if (transfer === "smpte2084" || transfer === "arib-std-b67") return true;
  if (primaries === "bt2020") return true;
  if (pixFmt.includes("10le") || pixFmt.includes("10be") || pixFmt.includes("p010")) return true;
  return false;
}

function runCapture(command: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn(command, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 4_000_000) stdout += chunk.toString("utf8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 8_000) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => rejectPromise(new Error(`Failed to spawn ${command}: ${err.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`${command} exited with code ${code}: ${stderr.slice(-300).trim()}`));
        return;
      }
      resolvePromise(stdout);
    });
  });
}

function parseFrameRate(raw: string | undefined): number | null {
  if (!raw || !raw.includes("/")) return null;
  const [num, den] = raw.split("/").map(Number);
  if (!num || !den || den <= 0) return null;
  const fps = num / den;
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Number(fps.toFixed(2)) : null;
}

export async function probeUploadedVideo(filePath: string): Promise<UploadedVideoProbe> {
  const stdout = await runCapture("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      pix_fmt?: string;
      color_transfer?: string;
      color_primaries?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
      tags?: { rotate?: string };
      side_data_list?: Array<{ rotation?: number | string }>;
      disposition?: { attached_pic?: number };
    }>;
  };

  const streams = parsed.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === "audio");

  const rotationRaw =
    video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video?.tags?.rotate;
  const rotation = Math.abs(Number(rotationRaw) || 0) % 180;
  const swap = rotation === 90;

  const width = video?.width ?? null;
  const height = video?.height ?? null;
  const durationSec = Number(parsed.format?.duration || video?.duration || audio?.duration || 0);

  return {
    durationSec: Number.isFinite(durationSec) ? durationSec : 0,
    width: swap ? height : width,
    height: swap ? width : height,
    fps: parseFrameRate(video?.avg_frame_rate) ?? parseFrameRate(video?.r_frame_rate),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    pixFmt: video?.pix_fmt ?? null,
    colorTransfer: video?.color_transfer ?? null,
    colorPrimaries: video?.color_primaries ?? null,
    isHdr: video ? isHdrVideoStream(video) : false,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
  };
}

// ============================================================================
// Session lifecycle
// ============================================================================

export interface InitUploadInput {
  purpose: unknown;
  fileName: unknown;
  totalSize: unknown;
  mimeType?: unknown;
  clientDurationSec?: unknown;
  optimizedOnDevice?: unknown;
  vault?: VaultUploadOptions | null;
}

function countActiveSessionsForUser(userId: string): number {
  const root = getUploadStagingRoot();
  const staleCutoffMs = Date.now() - ACTIVE_UPLOAD_IDLE_WINDOW_MS;
  let count = 0;
  for (const entry of readdirSync(root)) {
    if (!UPLOAD_ID_PATTERN.test(entry)) continue;
    const meta = readMeta(entry);
    if (!meta || meta.userId !== userId) continue;
    if (meta.status === "processing") {
      count++;
      continue;
    }
    if (meta.status === "uploading") {
      // Ignore abandoned mobile upload sessions that have had zero chunk activity for >10 min
      // so interrupted retries never trigger phantom HTTP 429 limits.
      const updatedMs = Date.parse(meta.updatedAt || meta.createdAt || "");
      if (isUploadSessionBusy(entry) || !Number.isFinite(updatedMs) || updatedMs >= staleCutoffMs) {
        count++;
      }
    }
  }
  return count;
}

export function initUploadSession(
  userId: string,
  input: InitUploadInput & { workspaceId?: string | null },
): { uploadId: string; chunkSize: number; minChunkSize: number; maxChunkSize: number } {
  if (!isUploadPurpose(input.purpose)) {
    throw new UploadError(400, "Unknown upload type");
  }
  const purpose = input.purpose;

  const fileName =
    typeof input.fileName === "string" ? input.fileName.trim().slice(0, 200) : "";
  if (!fileName) {
    throw new UploadError(400, "Missing file name");
  }
  if (!hasAllowedExtension(fileName, purpose)) {
    throw new UploadError(
      400,
      purpose === "master"
        ? "Unsupported audio format. Upload WAV, MP3, FLAC, M4A, or OGG."
        : "Unsupported video format. Upload MP4, MOV, M4V, or WebM.",
    );
  }

  const totalSize = Number(input.totalSize);
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new UploadError(400, "Invalid file size");
  }
  const maxBytes = getMaxUploadBytes(purpose);
  if (totalSize > maxBytes) {
    throw new UploadError(
      413,
      purpose === "master"
        ? `Audio file is ${formatUploadBytes(totalSize)}. The limit is ${formatUploadBytes(maxBytes)}.`
        : `Video is ${formatUploadBytes(totalSize)}. The limit is ${formatUploadBytes(maxBytes)} per clip.`,
    );
  }

  const clientDurationRaw = Number(input.clientDurationSec);
  const clientDurationSec =
    Number.isFinite(clientDurationRaw) && clientDurationRaw > 0 ? clientDurationRaw : null;
  if (isVideoPurpose(purpose) && !isDurationWithinLimit(clientDurationSec)) {
    throw new UploadError(
      413,
      `Clip is ${Math.round(clientDurationSec ?? 0)}s long. Clips can be up to ${MAX_VIDEO_DURATION_SEC / 60} minutes.`,
    );
  }

  if (countActiveSessionsForUser(userId) >= MAX_ACTIVE_SESSIONS_PER_USER) {
    throw new UploadError(429, "Too many uploads in progress. Wait for the current ones to finish.");
  }

  let vault: UploadSessionMeta["vault"] = null;
  if (purpose === "vault") {
    let rawTags: unknown = input.vault?.tags;
    if (typeof rawTags === "string") {
      const rawTagsStr = rawTags;
      try {
        const maybeJson = JSON.parse(rawTagsStr) as unknown;
        rawTags = Array.isArray(maybeJson) ? maybeJson : rawTagsStr.split(",");
      } catch {
        rawTags = rawTagsStr.split(",");
      }
    }
    const label =
      typeof input.vault?.label === "string" && input.vault.label.trim()
        ? input.vault.label.trim().slice(0, 80)
        : null;
    vault = {
      tags: sanitizeBrollTags(rawTags),
      energyLevel: sanitizeEnergyLevel(input.vault?.energyLevel),
      label,
    };
  }

  const uploadId = randomUUID();
  const dir = sessionDir(uploadId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(payloadPath(uploadId), new Uint8Array(0));

  const now = new Date().toISOString();
  const meta: UploadSessionMeta = {
    id: uploadId,
    userId,
    workspaceId: input.workspaceId ?? null,
    purpose,
    fileName,
    mimeType: typeof input.mimeType === "string" ? input.mimeType.slice(0, 100) : "",
    totalSize,
    receivedBytes: 0,
    receivedRanges: [],
    status: "uploading",
    progressPct: null,
    clientDurationSec,
    optimizedOnDevice: input.optimizedOnDevice === true,
    vault,
    normalizationReasons: [],
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  writeMeta(meta);

  return {
    uploadId,
    chunkSize: UPLOAD_CHUNK_BYTES,
    minChunkSize: MIN_UPLOAD_CHUNK_BYTES,
    maxChunkSize: MAX_UPLOAD_CHUNK_BYTES,
  };
}

function getNormalizedRanges(meta: UploadSessionMeta): Array<[number, number]> {
  if (Array.isArray(meta.receivedRanges)) {
    return meta.receivedRanges.map(([s, e]) => [s, e]);
  }
  return meta.receivedBytes > 0 ? [[0, meta.receivedBytes]] : [];
}

function mergeByteRanges(
  existing: Array<[number, number]>,
  start: number,
  end: number,
): Array<[number, number]> {
  const sorted = [...existing, [start, end] as [number, number]].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    if (e <= s) continue;
    const prev = merged[merged.length - 1];
    if (!prev || s > prev[1]) {
      merged.push([s, e]);
    } else if (e > prev[1]) {
      prev[1] = e;
    }
  }
  return merged;
}

function countBytesInRanges(ranges: Array<[number, number]>): number {
  let total = 0;
  for (const [s, e] of ranges) total += Math.max(0, e - s);
  return total;
}

function isRangeCovered(ranges: Array<[number, number]>, start: number, end: number): boolean {
  return ranges.some(([s, e]) => s <= start && e >= end);
}

function contiguousBytesFromZero(ranges: Array<[number, number]>): number {
  const first = ranges[0];
  return first && first[0] === 0 ? first[1] : 0;
}

function isFileComplete(ranges: Array<[number, number]>, totalSize: number): boolean {
  return ranges.length === 1 && ranges[0]![0] === 0 && ranges[0]![1] === totalSize;
}

export async function appendUploadChunk(
  userId: string,
  uploadId: string,
  offset: number,
  chunk: Uint8Array,
  options?: { allowOutOfOrder?: boolean },
): Promise<{
  receivedBytes: number;
  receivedRanges: Array<[number, number]>;
  totalSize: number;
  complete: boolean;
}> {
  assertUploadId(uploadId);
  return withSessionLock(uploadId, async () => {
    const meta = loadOwnedSession(userId, uploadId);
    if (meta.status !== "uploading") {
      throw new UploadError(409, "Upload is no longer accepting data", {
        receivedBytes: meta.receivedBytes,
      });
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new UploadError(400, "Invalid chunk offset");
    }
    if (chunk.byteLength === 0) {
      throw new UploadError(400, "Empty chunk");
    }
    if (chunk.byteLength > MAX_UPLOAD_CHUNK_BYTES) {
      throw new UploadError(413, "Chunk too large");
    }

    const endOffset = offset + chunk.byteLength;
    const ranges = getNormalizedRanges(meta);

    // Idempotent retry: this exact chunk was already persisted (response got lost).
    if (isRangeCovered(ranges, offset, endOffset)) {
      return {
        receivedBytes: meta.receivedBytes,
        receivedRanges: ranges,
        totalSize: meta.totalSize,
        complete: isFileComplete(ranges, meta.totalSize),
      };
    }

    if (!options?.allowOutOfOrder) {
      const contiguous = contiguousBytesFromZero(ranges);
      if (offset !== contiguous) {
        throw new UploadError(409, "Chunk offset mismatch", { receivedBytes: contiguous });
      }
    }

    if (endOffset > meta.totalSize) {
      throw new UploadError(400, "Chunk exceeds declared file size");
    }

    const handle = await open(payloadPath(uploadId), "r+");
    try {
      await handle.write(chunk, 0, chunk.byteLength, offset);
    } finally {
      await handle.close();
    }

    const nextRanges = mergeByteRanges(ranges, offset, endOffset);
    meta.receivedRanges = nextRanges;
    meta.receivedBytes = countBytesInRanges(nextRanges);
    writeMeta(meta);
    return {
      receivedBytes: meta.receivedBytes,
      receivedRanges: nextRanges,
      totalSize: meta.totalSize,
      complete: isFileComplete(nextRanges, meta.totalSize),
    };
  });
}

function replaceExtension(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^/.]+$/, "");
  return `${base || "clip"}${ext}`;
}

async function storeFinalMedia(
  meta: UploadSessionMeta,
  sourcePath: string,
  probe: UploadedVideoProbe | null,
  normalized: boolean,
): Promise<unknown> {
  const storedName = normalized ? replaceExtension(meta.fileName, ".mp4") : meta.fileName;

  if (meta.purpose === "master") {
    const stored = await putMediaObject(buildStorageKey("masters", meta.fileName), sourcePath, undefined, {
      moveSource: true,
    });
    const result: MasterUploadResult = {
      masterAudioPath: stored.key,
      audioPreviewUrl: stored.publicUrl,
      fileName: meta.fileName,
      sizeBytes: stored.sizeBytes,
      storageMode: stored.storageMode,
    };
    return result;
  }

  const durationSec =
    probe && probe.durationSec > 0 ? probe.durationSec : Math.max(0, meta.clientDurationSec ?? 0);

  if (meta.purpose === "raw") {
    const stored = await putMediaObject(buildStorageKey("raw", storedName), sourcePath, undefined, {
      moveSource: true,
    });
    const result: RawUploadResult = {
      storageKey: stored.key,
      fileName: meta.fileName,
      sizeBytes: stored.sizeBytes,
      durationSec,
      width: probe?.width ?? null,
      height: probe?.height ?? null,
      fps: probe?.fps ?? null,
      normalized,
    };
    return result;
  }

  if (meta.purpose === "direct") {
    const stored = await putMediaObject(
      buildStorageKey("rendered", storedName),
      sourcePath,
      undefined,
      { moveSource: true },
    );
    const result: DirectUploadResult = {
      storageKey: stored.key,
      videoUrl: stored.publicUrl,
      videoFileName: meta.fileName,
      videoSizeBytes: stored.sizeBytes,
      storageMode: stored.storageMode,
      normalized,
    };
    return result;
  }

  // Vault: thumbnail is cut from the staged file before it moves into storage.
  const thumbnailUrl = await extractVaultThumbnail(sourcePath, durationSec, meta.fileName || "broll");
  const stored = await putMediaObject(buildStorageKey("vault", storedName), sourcePath, undefined, {
    moveSource: true,
  });
  const defaultLabel = meta.fileName.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim();
  const tags = sanitizeBrollTags(meta.vault?.tags ?? []);
  const now = new Date();
  const [created] = await db
    .insert(socialBrollClips)
    .values({
      id: `broll-${meta.userId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: meta.userId,
      workspaceId: meta.workspaceId ?? null,
      storageKey: stored.key,
      thumbnailUrl,
      label: meta.vault?.label || defaultLabel.slice(0, 80) || "B-Roll Clip",
      fileName: meta.fileName || "broll-clip.mp4",
      sizeBytes: stored.sizeBytes,
      durationSec: durationSec > 0 ? durationSec : null,
      width: probe?.width ?? null,
      height: probe?.height ?? null,
      fps: probe?.fps ?? null,
      tags: tags.length > 0 ? tags : ["rave"],
      energyLevel: sanitizeEnergyLevel(meta.vault?.energyLevel),
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const result: VaultUploadResult = { clip: created!, normalized };
  return result;
}

export function buildNormalizeArgs(
  inputPath: string,
  outputPath: string,
  probe: UploadedVideoProbe,
  purpose: VideoUploadPurpose,
): string[] {
  const profile = VIDEO_PROFILES[purpose];
  const filters: string[] = [];

  if (probe.width && probe.height) {
    const target = computeTargetDimensions(probe.width, probe.height, profile);
    if (target.width !== probe.width || target.height !== probe.height) {
      filters.push(`scale=${target.width}:${target.height}:flags=lanczos`);
    }
  }
  if (probe.fps && probe.fps > profile.maxFps) {
    filters.push(`fps=${profile.targetFps}`);
  }
  if (probe.isHdr) {
    // Broadcast-grade HDR (Dolby Vision / PQ / HLG / 10-bit BT.2020) -> SDR BT.709 tone-mapping
    filters.push(
      "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p",
    );
  } else {
    filters.push("format=yuv420p");
  }

  const audioArgs =
    probe.audioCodec === "aac"
      ? ["-c:a", "copy"]
      : [
          "-c:a",
          "aac",
          "-b:a",
          String(profile.audioBitrate),
          "-ar",
          "48000",
          ...(profile.audioChannels ? ["-ac", String(profile.audioChannels)] : []),
        ];

  return [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-protocol_whitelist",
    "file,pipe",
    "-i",
    inputPath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(profile.crf),
    "-maxrate",
    String(profile.targetVideoBitrate),
    "-bufsize",
    String(profile.targetVideoBitrate * 2),
    "-profile:v",
    "high",
    ...(probe.isHdr
      ? ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
      : []),
    "-vsync",
    "cfr",
    ...audioArgs,
    "-movflags",
    "+faststart",
    "-progress",
    "pipe:1",
    "-nostats",
    outputPath,
  ];
}

function runNormalizeFfmpeg(
  uploadId: string,
  args: string[],
  durationSec: number,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const job = activeJobs.get(uploadId);
    if (job?.cancelled) {
      rejectPromise(new UploadError(499, "Upload cancelled"));
      return;
    }
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    if (job) job.proc = proc;

    let stderr = "";
    let stdoutBuffer = "";
    const timeout = setTimeout(() => {
      proc.kill("SIGKILL");
    }, NORMALIZE_TIMEOUT_MS);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
        if (match && durationSec > 0) {
          const seconds = Number(match[1]) / 1_000_000;
          onProgress(Math.max(0, Math.min(99, Math.round((seconds / durationSec) * 100))));
        }
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 16_000) stderr = stderr.slice(-8_000);
    });
    proc.on("error", (err) => {
      clearTimeout(timeout);
      rejectPromise(new Error(`Failed to start FFmpeg: ${err.message}`));
    });
    proc.on("close", (code) => {
      clearTimeout(timeout);
      if (job) job.proc = null;
      if (job?.cancelled) {
        rejectPromise(new UploadError(499, "Upload cancelled"));
        return;
      }
      if (code !== 0) {
        rejectPromise(new Error(`Video optimization failed: ${stderr.slice(-300).trim()}`));
        return;
      }
      resolvePromise();
    });
  });
}

async function runServerNormalization(uploadId: string, probe: UploadedVideoProbe): Promise<void> {
  const job = activeJobs.get(uploadId);
  const meta = readMeta(uploadId);
  if (!job || !meta || job.cancelled) return;
  const purpose = meta.purpose;
  if (!isVideoPurpose(purpose)) return;

  const input = payloadPath(uploadId);
  const output = normalizedPath(uploadId);
  let lastWrite = 0;

  try {
    await runNormalizeFfmpeg(
      uploadId,
      buildNormalizeArgs(input, output, probe, purpose),
      probe.durationSec,
      (pct) => {
        const now = Date.now();
        if (now - lastWrite < PROGRESS_WRITE_INTERVAL_MS) return;
        lastWrite = now;
        const current = readMeta(uploadId);
        if (!current || current.status !== "processing") return;
        current.progressPct = pct;
        writeMeta(current);
      },
    );

    // Bloated original is no longer needed once the compact version exists.
    removeFileQuietly(input);
    const outputProbe = await probeUploadedVideo(output);
    if (job.cancelled) throw new UploadError(499, "Upload cancelled");

    const result = await storeFinalMedia(meta, output, outputProbe, true);
    const done = readMeta(uploadId) ?? meta;
    done.status = "ready";
    done.progressPct = 100;
    done.result = result;
    done.error = null;
    writeMeta(done);
    removeFileQuietly(output);
  } catch (err) {
    if (job.cancelled) {
      removeSessionDir(uploadId);
      return;
    }
    const failed = readMeta(uploadId) ?? meta;
    failed.status = "failed";
    failed.error = err instanceof Error ? err.message : "Video optimization failed";
    writeMeta(failed);
    removeFileQuietly(input);
    removeFileQuietly(output);
  } finally {
    activeJobs.delete(uploadId);
  }
}

export async function finalizeUploadSession(
  userId: string,
  uploadId: string,
): Promise<FinalizeUploadResponse> {
  assertUploadId(uploadId);
  return withSessionLock(uploadId, async () => {
    const meta = loadOwnedSession(userId, uploadId);

    if (meta.status === "ready") return { status: "ready", result: meta.result };
    if (meta.status === "processing") return { status: "processing", progressPct: meta.progressPct ?? 0 };
    if (meta.status !== "uploading") {
      throw new UploadError(409, meta.error || "Upload is no longer active");
    }
    const ranges = getNormalizedRanges(meta);
    if (meta.receivedBytes !== meta.totalSize || !isFileComplete(ranges, meta.totalSize)) {
      throw new UploadError(400, "Upload is incomplete", {
        receivedBytes: meta.receivedBytes,
        totalSize: meta.totalSize,
      });
    }

    const source = payloadPath(uploadId);
    const actualSize = statSync(source).size;
    if (actualSize !== meta.totalSize) {
      removeSessionDir(uploadId);
      throw new UploadError(400, "Upload is corrupted. Try again.");
    }

    if (meta.purpose === "master") {
      try {
        const probe = await probeMediaFile(source);
        if (!probe.hasAudio) throw new Error("no audio");
      } catch {
        removeSessionDir(uploadId);
        throw new UploadError(400, "Could not read this audio file. Export it as WAV or MP3.");
      }
      const result = await storeFinalMedia(meta, source, null, false);
      meta.status = "ready";
      meta.progressPct = 100;
      meta.result = result;
      meta.error = null;
      writeMeta(meta);
      removeFileQuietly(source);
      return { status: "ready", result };
    }

    let probe: UploadedVideoProbe;
    try {
      probe = await probeUploadedVideo(source);
    } catch {
      removeSessionDir(uploadId);
      throw new UploadError(400, "Could not read this video file. Export it as MP4 or MOV.");
    }
    if (!probe.hasVideo) {
      removeSessionDir(uploadId);
      throw new UploadError(400, "This file has no video stream.");
    }
    if (!isDurationWithinLimit(probe.durationSec)) {
      removeSessionDir(uploadId);
      throw new UploadError(
        413,
        `Clip is ${Math.round(probe.durationSec)}s long. Clips can be up to ${MAX_VIDEO_DURATION_SEC / 60} minutes.`,
      );
    }

    const reasons = getVideoNormalizationReasons(
      {
        width: probe.width,
        height: probe.height,
        fps: probe.fps,
        durationSec: probe.durationSec,
        codec: probe.videoCodec,
        isHdr: probe.isHdr,
      },
      meta.totalSize,
      meta.purpose,
    );

    if (reasons.length === 0) {
      const result = await storeFinalMedia(meta, source, probe, false);
      meta.status = "ready";
      meta.progressPct = 100;
      meta.result = result;
      meta.error = null;
      writeMeta(meta);
      removeFileQuietly(source);
      return { status: "ready", result };
    }

    meta.status = "processing";
    meta.progressPct = 0;
    meta.normalizationReasons = reasons;
    writeMeta(meta);

    activeJobs.set(uploadId, { proc: null, cancelled: false });
    void enqueueNormalization(() => runServerNormalization(uploadId, probe));
    return { status: "processing", progressPct: 0 };
  });
}

export function getUploadSessionStatus(userId: string, uploadId: string): UploadStatusResponse {
  const meta = loadOwnedSession(userId, uploadId);
  if (meta.status === "processing" && !activeJobs.has(uploadId)) {
    meta.status = "failed";
    meta.error = "Server restarted while optimizing this video. Please try uploading again.";
    writeMeta(meta);
    removeFileQuietly(payloadPath(uploadId));
    removeFileQuietly(normalizedPath(uploadId));
  }
  return {
    uploadId: meta.id,
    status: meta.status,
    progressPct: meta.progressPct,
    receivedBytes: meta.receivedBytes,
    receivedRanges: getNormalizedRanges(meta),
    totalSize: meta.totalSize,
    ...(meta.status === "ready" ? { result: meta.result } : {}),
    ...(meta.error ? { error: meta.error } : {}),
  };
}

export async function abortUploadSession(userId: string, uploadId: string): Promise<void> {
  assertUploadId(uploadId);
  const meta = readMeta(uploadId);
  if (!meta || meta.userId !== userId) return;

  const job = activeJobs.get(uploadId);
  if (job) {
    job.cancelled = true;
    if (job.proc) {
      job.proc.kill("SIGKILL");
    } else {
      // Still queued: drop the staging data now; the queued task exits early.
      activeJobs.delete(uploadId);
      removeSessionDir(uploadId);
    }
    return;
  }

  await withSessionLock(uploadId, async () => {
    removeSessionDir(uploadId);
  });
}

function directorySize(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    try {
      const st = statSync(join(dir, entry));
      if (st.isFile()) total += st.size;
    } catch {
      // Ignore
    }
  }
  return total;
}

/**
 * Removes abandoned upload staging directories whose last activity is older than `maxAgeMs`.
 */
export function pruneStaleUploadSessions(
  now = new Date(),
  maxAgeMs = 2 * 3600_000,
): { deleted: number; bytesFreed: number } {
  const root = getUploadStagingRoot();
  const cutoffMs = now.getTime() - maxAgeMs;
  let deleted = 0;
  let bytesFreed = 0;

  for (const entry of readdirSync(root)) {
    const full = join(root, entry);
    try {
      const st = statSync(full);
      if (!st.isDirectory()) continue;
      if (UPLOAD_ID_PATTERN.test(entry) && isUploadSessionBusy(entry)) continue;
      const metaFile = join(full, "meta.json");
      const lastActivityMs = existsSync(metaFile) ? statSync(metaFile).mtimeMs : st.mtimeMs;
      if (lastActivityMs > cutoffMs) continue;
      bytesFreed += directorySize(full);
      rmSync(full, { recursive: true, force: true });
      deleted++;
    } catch {
      // Ignore directories removed concurrently
    }
  }

  return { deleted, bytesFreed };
}

export function uploadErrorToResponse(err: unknown, fallbackMessage: string): Response {
  if (err instanceof UploadError) {
    return Response.json({ error: err.message, ...err.details }, { status: err.status });
  }
  return Response.json(
    { error: err instanceof Error ? err.message : fallbackMessage },
    { status: 500 },
  );
}

