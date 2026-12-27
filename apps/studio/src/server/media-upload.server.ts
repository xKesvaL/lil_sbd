import { type ChildProcess, spawn } from "node:child_process";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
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
import { type FileHandle, open, rename, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@lilsbd/db";
import {
  artistCatalogItems,
  type SocialBrollClipRecord,
  socialBrollClips,
  socialPosts,
  socialRawClips,
  type TrackAudioAnalysis,
} from "@lilsbd/db/schema";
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
  ONESHOT_UPLOAD_MAX_BYTES,
  UPLOAD_CHUNK_BYTES,
  type UploadPurpose,
  VIDEO_PROFILES,
  type VideoUploadPurpose,
} from "#/lib/upload-policy";
import {
  analyzeAudioFile,
  probeMediaFile,
  resolveCatalogAudioFile,
} from "./audio-analysis.server";
import { syncRawClipFileToMasterFile } from "./audio-sync.server";
import {
  extractVaultThumbnail,
  sanitizeBrollTags,
  sanitizeEnergyLevel,
} from "./broll-vault.server";
import {
  buildStorageKey,
  deleteMediaObject,
  ensureLocalMediaFile,
  getPublicMediaUrl,
  getScratchDir,
  putMediaObject,
  tryNormalizeStorageKey,
} from "./media-storage.server";
import { captureServerPostHogError, captureServerPostHogEvent } from "./posthog.server";
import { emitWorkspaceEvent } from "./realtime.server";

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
  /** `null` when initialized in streaming mode (final size provided at finalize). */
  totalSize: number | null;
  receivedBytes: number;
  /** Merged half-open byte intervals `[start, end)` written to `payload.part`. */
  receivedRanges?: Array<[number, number]>;
  status: UploadSessionStatus;
  progressPct: number | null;
  clientDurationSec: number | null;
  optimizedOnDevice: boolean;
  /** Optional catalog track ID to run zero-RTT inline acoustic sync during raw finalize. */
  syncTrackId?: string | null;
  vault: { tags: string[]; energyLevel: string; label: string | null } | null;
  normalizationReasons: NormalizationReason[];
  result: unknown;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InlineRawSyncPayload {
  offsetSec: number;
  confidence: number;
  method: "acoustic_xcorr" | "drop_snap_fallback";
  audioRmsDb: number;
  needsManualSync: boolean;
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
  normalizingInBackground?: boolean;
  /** Populated automatically when `syncTrackId` is passed at upload init (zero extra RTT!). */
  sync?: InlineRawSyncPayload;
  trackAnalysis?: TrackAudioAnalysis;
}

export interface DirectUploadResult {
  storageKey: string;
  videoUrl: string;
  videoFileName: string;
  videoSizeBytes: number;
  storageMode: string;
  normalized: boolean;
  normalizingInBackground?: boolean;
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
  normalizingInBackground?: boolean;
}

export type FinalizeUploadResponse =
  | { status: "ready"; result: unknown; uploadId?: string }
  | { status: "processing"; progressPct: number; uploadId?: string };

export interface UploadStatusResponse {
  uploadId: string;
  status: UploadSessionStatus;
  progressPct: number | null;
  receivedBytes: number;
  receivedRanges?: Array<[number, number]>;
  totalSize: number | null;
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
// Zero-DB HMAC Upload Session Tokens (eliminates per-chunk Better Auth DB calls)
// ============================================================================

const DEFAULT_UPLOAD_TOKEN_TTL_SEC = 2 * 60 * 60;

function resolveUploadTokenKey(): Buffer {
  const configured =
    process.env.MEDIA_SIGNING_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim();
  const material = configured
    ? `studio:upload-token:${configured}`
    : "studio:dev-only:upload-token";
  return createHash("sha256").update(material, "utf8").digest();
}

export function createUploadSessionToken(
  uploadId: string,
  userId: string,
  ttlSeconds = DEFAULT_UPLOAD_TOKEN_TTL_SEC,
): string {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.round(ttlSeconds));
  const userB64 = Buffer.from(userId, "utf8").toString("base64url");
  const sig = createHmac("sha256", resolveUploadTokenKey())
    .update(`${uploadId}:${userB64}:${exp}`, "utf8")
    .digest("base64url");
  return `${userB64}.${exp}.${sig}`;
}

export function verifyUploadSessionToken(
  token: string | null | undefined,
  uploadId: string,
): { userId: string } | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;
  const [userB64, rawExp, rawSig] = parts;
  if (!userB64 || !rawExp || !rawSig) return null;
  const exp = Number.parseInt(rawExp, 10);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return null;

  const expected = createHmac("sha256", resolveUploadTokenKey())
    .update(`${uploadId}:${userB64}:${exp}`, "utf8")
    .digest("base64url");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(rawSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const userId = Buffer.from(userB64, "base64url").toString("utf8");
    return userId ? { userId } : null;
  } catch {
    return null;
  }
}

// ============================================================================
// Staging layout: <SOCIAL_DATA_DIR>/scratch/uploads/<uploadId>/{meta.json,payload.part,normalized.mp4}
// ============================================================================

const UPLOAD_ID_PATTERN = /^[a-f0-9-]{36}$/;
const MAX_ACTIVE_SESSIONS_PER_USER = 24;
const ACTIVE_UPLOAD_IDLE_WINDOW_MS = 10 * 60_000;
const NORMALIZE_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_WRITE_INTERVAL_MS = 500;
const META_FLUSH_DEBOUNCE_MS = 1000;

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

// ============================================================================
// In-Memory Active Session Cache (eliminates per-chunk open/close + sync meta I/O)
// ============================================================================

interface ActiveUploadSession {
  meta: UploadSessionMeta;
  dir: string;
  fileHandle: FileHandle | null;
  openHandlePromise: Promise<FileHandle> | null;
  inFlightWrites: number;
  dirty: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
}

const activeSessions = new Map<string, ActiveUploadSession>();

function readMetaFromDisk(uploadId: string): UploadSessionMeta | null {
  const file = metaPath(uploadId);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as UploadSessionMeta;
  } catch {
    return null;
  }
}

function readMeta(uploadId: string): UploadSessionMeta | null {
  const cached = activeSessions.get(uploadId);
  if (cached && cached.dir === sessionDir(uploadId)) {
    return cached.meta;
  }
  return readMetaFromDisk(uploadId);
}

function writeMetaSync(meta: UploadSessionMeta): void {
  const dir = sessionDir(meta.id);
  if (!existsSync(dir)) return;
  meta.updatedAt = new Date().toISOString();
  const tmp = join(dir, `meta.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`);
  writeFileSync(tmp, JSON.stringify(meta));
  renameSync(tmp, metaPath(meta.id));
}

async function flushSessionMetaAsync(entry: ActiveUploadSession): Promise<void> {
  if (entry.closed || !entry.dirty) return;
  if (!existsSync(entry.dir)) {
    entry.dirty = false;
    return;
  }
  entry.dirty = false;
  entry.meta.updatedAt = new Date().toISOString();
  const serialized = JSON.stringify(entry.meta);
  const tmp = join(
    entry.dir,
    `meta.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  try {
    await writeFile(tmp, serialized);
    if (!entry.closed && existsSync(entry.dir)) {
      await rename(tmp, join(entry.dir, "meta.json"));
    } else {
      removeFileQuietly(tmp);
    }
  } catch {
    removeFileQuietly(tmp);
  }
}

function scheduleSessionMetaFlush(entry: ActiveUploadSession): void {
  entry.dirty = true;
  if (entry.flushTimer || entry.closed) return;
  entry.flushTimer = setTimeout(() => {
    entry.flushTimer = null;
    void flushSessionMetaAsync(entry);
  }, META_FLUSH_DEBOUNCE_MS);
  if (typeof entry.flushTimer.unref === "function") {
    entry.flushTimer.unref();
  }
}

async function getSessionFileHandle(entry: ActiveUploadSession): Promise<FileHandle> {
  if (entry.fileHandle) return entry.fileHandle;
  if (!entry.openHandlePromise) {
    entry.openHandlePromise = open(join(entry.dir, "payload.part"), "r+").then((handle) => {
      entry.fileHandle = handle;
      return handle;
    });
  }
  try {
    return await entry.openHandlePromise;
  } catch (err) {
    entry.openHandlePromise = null;
    throw err;
  }
}

async function closeActiveSession(uploadId: string, flushMeta = true): Promise<void> {
  const entry = activeSessions.get(uploadId);
  if (!entry) return;
  if (entry.flushTimer) {
    clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
  }
  if (flushMeta && entry.dirty && !entry.closed) {
    await flushSessionMetaAsync(entry);
  }
  entry.closed = true;
  activeSessions.delete(uploadId);
  notifyFinalizeIdleIfReady();

  const handle = entry.fileHandle ?? (await entry.openHandlePromise?.catch(() => null));
  entry.fileHandle = null;
  entry.openHandlePromise = null;
  if (handle) {
    await handle.close().catch(() => {});
  }
}

function getOrHydrateActiveSession(userId: string, uploadId: string): ActiveUploadSession {
  const expectedDir = sessionDir(uploadId);
  const existing = activeSessions.get(uploadId);
  if (existing && !existing.closed && existing.dir === expectedDir) {
    if (existing.meta.userId !== userId) {
      throw new UploadError(404, "Upload session not found");
    }
    return existing;
  }
  const meta = readMetaFromDisk(uploadId);
  if (!meta || meta.userId !== userId) {
    throw new UploadError(404, "Upload session not found");
  }
  const entry: ActiveUploadSession = {
    meta,
    dir: expectedDir,
    fileHandle: null,
    openHandlePromise: null,
    inFlightWrites: 0,
    dirty: false,
    flushTimer: null,
    closed: false,
  };
  if (meta.status === "uploading") {
    activeSessions.set(uploadId, entry);
  }
  return entry;
}

function removeSessionDir(uploadId: string): void {
  const existing = activeSessions.get(uploadId);
  if (existing) {
    if (existing.flushTimer) {
      clearTimeout(existing.flushTimer);
      existing.flushTimer = null;
    }
    existing.closed = true;
    activeSessions.delete(uploadId);
    notifyFinalizeIdleIfReady();
    if (existing.fileHandle) {
      void existing.fileHandle.close().catch(() => {});
      existing.fileHandle = null;
    }
  }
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

// Per-session mutex used for finalize/abort so lifecycle transitions never race.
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

// ============================================================================
// Parallel Server FFmpeg Worker Pool + Startup Hardware Encoder Detection
// ============================================================================

interface ActiveJob {
  proc: ChildProcess | null;
  cancelled: boolean;
}
const activeJobs = new Map<string, ActiveJob>();

// Tracks in-flight and completed background normalizations keyed by normalized original storageKey
// so multi-clip batches, PreEditSyncStudio, `render_video`, and `publish_post` stay 100% race-free.
interface PendingBackgroundNorm {
  promise: Promise<string>;
  isHdr: boolean;
}

export interface CompletedBackgroundNorm {
  storageKey: string;
  publicUrl: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  completedAt: number;
}

const COMPLETED_NORM_CACHE_MAX = 500;
const pendingNormalizationsByKey = new Map<string, PendingBackgroundNorm>();
const completedNormalizationsByKey = new Map<string, CompletedBackgroundNorm>();
const activeReaderRefCounts = new Map<string, number>();
const deferredDeleteOriginalKeys = new Set<string>();

function recordCompletedNormalization(
  originalKey: string,
  entry: CompletedBackgroundNorm,
): void {
  if (completedNormalizationsByKey.size >= COMPLETED_NORM_CACHE_MAX) {
    const oldest = completedNormalizationsByKey.keys().next().value;
    if (oldest) completedNormalizationsByKey.delete(oldest);
  }
  completedNormalizationsByKey.delete(originalKey);
  completedNormalizationsByKey.set(originalKey, entry);
}

/**
 * Resolves metadata for a media key/URL that has already finished background normalization.
 * Returns `null` if the key has not been superseded in this process.
 */
export function resolveNormalizedMediaMeta(
  storageKeyOrUrl: string | null | undefined,
): CompletedBackgroundNorm | null {
  if (!storageKeyOrUrl) return null;
  const key = tryNormalizeStorageKey(storageKeyOrUrl);
  if (!key) return null;
  return completedNormalizationsByKey.get(key) ?? null;
}

/**
 * Resolves a storage key or media URL to its post-normalization replacement if background
 * normalization already completed; preserves URL vs bare storageKey format.
 */
export function resolveNormalizedMediaKey(storageKeyOrUrl: string): string {
  const completed = resolveNormalizedMediaMeta(storageKeyOrUrl);
  if (!completed) return storageKeyOrUrl;
  if (
    storageKeyOrUrl.startsWith("/api/socials/media/") ||
    /^https?:\/\//i.test(storageKeyOrUrl)
  ) {
    return completed.publicUrl;
  }
  return completed.storageKey;
}

async function hasRemainingDbReferences(storageKey: string): Promise<boolean> {
  const publicUrl = getPublicMediaUrl(storageKey);
  try {
    const [rawRows, brollRows, postRows] = await Promise.all([
      db
        .select({ id: socialRawClips.id })
        .from(socialRawClips)
        .where(eq(socialRawClips.storageKey, storageKey))
        .limit(1),
      db
        .select({ id: socialBrollClips.id })
        .from(socialBrollClips)
        .where(eq(socialBrollClips.storageKey, storageKey))
        .limit(1),
      db
        .select({ id: socialPosts.id })
        .from(socialPosts)
        .where(eq(socialPosts.videoUrl, publicUrl))
        .limit(1),
    ]);
    return rawRows.length > 0 || brollRows.length > 0 || postRows.length > 0;
  } catch {
    // If DB isn't initialized in a standalone unit test, conservatively avoid deleting
    return true;
  }
}

/**
 * Safely reclaims a superseded original media file AFTER the caller has committed its
 * normalized replacement key into Postgres (never deletes while readers or DB refs exist).
 */
export async function reclaimSupersededOriginalMedia(
  originalStorageKeyOrUrl: string,
): Promise<void> {
  const origKey = tryNormalizeStorageKey(originalStorageKeyOrUrl);
  if (!origKey) return;
  const completed = completedNormalizationsByKey.get(origKey);
  if (!completed || completed.storageKey === origKey) return;

  if ((activeReaderRefCounts.get(origKey) ?? 0) > 0) {
    deferredDeleteOriginalKeys.add(origKey);
    return;
  }
  if (await hasRemainingDbReferences(origKey)) {
    return;
  }
  await deleteMediaObject(origKey).catch(() => {});
}

/** Test-only helper to simulate a server restart wiping in-memory normalization maps. */
export function __resetCompletedNormalizationsForTest(): void {
  completedNormalizationsByKey.clear();
  deferredDeleteOriginalKeys.clear();
}

export function acquireMediaReadRef(storageKeyOrUrl: string): () => void {
  const key = tryNormalizeStorageKey(storageKeyOrUrl) ?? storageKeyOrUrl;
  activeReaderRefCounts.set(key, (activeReaderRefCounts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeReaderRefCounts.get(key) ?? 1) - 1;
    if (next <= 0) {
      activeReaderRefCounts.delete(key);
      if (deferredDeleteOriginalKeys.has(key)) {
        deferredDeleteOriginalKeys.delete(key);
        void hasRemainingDbReferences(key)
          .then((stillReferenced) => {
            if (!stillReferenced && (activeReaderRefCounts.get(key) ?? 0) <= 0) {
              return deleteMediaObject(key).catch(() => {});
            }
          })
          .catch(() => {});
      }
    } else {
      activeReaderRefCounts.set(key, next);
    }
  };
}

export function isPendingNormalization(storageKeyOrUrl: string): boolean {
  const key = tryNormalizeStorageKey(storageKeyOrUrl) ?? storageKeyOrUrl;
  return pendingNormalizationsByKey.has(key);
}

/**
 * Resolves a completed normalization immediately or awaits an in-flight background
 * normalization for `storageKeyOrUrl`.
 * When `hdrOnly: true`:
 * - Already-completed normalizations ALWAYS return the normalized key immediately (0ms wait)
 *   so consumers never try to open a reclaimed original key.
 * - Non-HDR in-flight normalizations return the still-alive original key immediately (0ms wait),
 *   while HDR 10-bit clips wait cleanly for BT.709 tone-mapping.
 */
export async function waitForPendingNormalization(
  storageKeyOrUrl: string,
  options?: { hdrOnly?: boolean },
): Promise<string> {
  const key = tryNormalizeStorageKey(storageKeyOrUrl) ?? storageKeyOrUrl;
  const completed = completedNormalizationsByKey.get(key);
  if (completed) {
    return storageKeyOrUrl.startsWith("/api/socials/media/") ||
      /^https?:\/\//i.test(storageKeyOrUrl)
      ? completed.publicUrl
      : completed.storageKey;
  }

  const pending = pendingNormalizationsByKey.get(key);
  if (!pending) return storageKeyOrUrl;
  if (options?.hdrOnly && !pending.isHdr) return storageKeyOrUrl;
  try {
    const nextKey = await pending.promise;
    if (storageKeyOrUrl.startsWith("/api/socials/media/") || /^https?:\/\//i.test(storageKeyOrUrl)) {
      return getPublicMediaUrl(nextKey);
    }
    return nextKey;
  } catch {
    return storageKeyOrUrl;
  }
}

export function getNormalizeConcurrency(): number {
  const envRaw = Number(process.env.STUDIO_UPLOAD_FFMPEG_CONCURRENCY);
  if (Number.isInteger(envRaw) && envRaw >= 1 && envRaw <= 8) {
    return envRaw;
  }
  const coreCount = Math.max(1, cpus().length);
  return Math.max(1, Math.min(3, Math.floor(coreCount / 2)));
}

let runningNormalizeCount = 0;
const normalizeWaitQueue: Array<() => void> = [];

async function acquireNormalizeSlot(): Promise<void> {
  const max = getNormalizeConcurrency();
  if (runningNormalizeCount < max) {
    runningNormalizeCount++;
    return;
  }
  await new Promise<void>((resolveSlot) => {
    normalizeWaitQueue.push(() => {
      runningNormalizeCount++;
      resolveSlot();
    });
  });
}

function releaseNormalizeSlot(): void {
  runningNormalizeCount = Math.max(0, runningNormalizeCount - 1);
  const next = normalizeWaitQueue.shift();
  if (next) next();
}

function enqueueNormalization<T>(task: () => Promise<T>): Promise<T> {
  return (async () => {
    await acquireNormalizeSlot();
    try {
      return await task();
    } finally {
      releaseNormalizeSlot();
    }
  })();
}

export type ServerVideoEncoder =
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_videotoolbox"
  | "libx264";

let detectedEncoderPromise: Promise<ServerVideoEncoder> | null = null;

async function testFfmpegEncoder(encoder: ServerVideoEncoder): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const proc = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=64x64:r=1:d=0.05",
        "-frames:v",
        "1",
        "-c:v",
        encoder,
        "-f",
        "null",
        "-",
      ],
      { windowsHide: true },
    );
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolvePromise(false);
    }, 2500);
    proc.on("error", () => {
      clearTimeout(timer);
      resolvePromise(false);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise(code === 0);
    });
  });
}

export function detectServerVideoEncoder(): Promise<ServerVideoEncoder> {
  if ((process.env.STUDIO_FFMPEG_HWACCEL ?? "true").toLowerCase() === "false") {
    return Promise.resolve("libx264");
  }
  if (detectedEncoderPromise) return detectedEncoderPromise;
  detectedEncoderPromise = (async () => {
    const candidates: ServerVideoEncoder[] =
      process.platform === "darwin"
        ? ["h264_videotoolbox"]
        : ["h264_nvenc", "h264_qsv"];
    for (const candidate of candidates) {
      if (await testFfmpegEncoder(candidate)) {
        return candidate;
      }
    }
    return "libx264";
  })();
  return detectedEncoderPromise;
}

export function isUploadSessionBusy(uploadId: string): boolean {
  const entry = activeSessions.get(uploadId);
  return (
    activeJobs.has(uploadId) ||
    sessionLocks.has(uploadId) ||
    Boolean(entry && entry.inFlightWrites > 0)
  );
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
  /** Optional `null` for streaming transcode-while-upload mode (final size supplied on POST finalize). */
  totalSize: unknown;
  mimeType?: unknown;
  clientDurationSec?: unknown;
  optimizedOnDevice?: unknown;
  /** Optional catalog track ID for zero-RTT inline acoustic sync on raw clip uploads. */
  syncTrackId?: unknown;
  vault?: VaultUploadOptions | null;
}

function countActiveSessionsForUser(userId: string): number {
  const staleCutoffMs = Date.now() - ACTIVE_UPLOAD_IDLE_WINDOW_MS;
  const root = getUploadStagingRoot();

  // Fast path: count in-memory active sessions + active FFmpeg jobs first.
  // Only scan disk when the user could potentially be near the 24-session ceiling
  // or when there are many directories on disk.
  const entries = readdirSync(root);
  if (entries.length < MAX_ACTIVE_SESSIONS_PER_USER) {
    let fastCount = 0;
    for (const entry of entries) {
      if (!UPLOAD_ID_PATTERN.test(entry)) continue;
      const meta = readMetaFromDisk(entry);
      if (!meta || meta.userId !== userId) continue;
      if (meta.status === "processing") {
        fastCount++;
      } else if (meta.status === "uploading") {
        const updatedMs = Date.parse(meta.updatedAt || meta.createdAt || "");
        if (isUploadSessionBusy(entry) || !Number.isFinite(updatedMs) || updatedMs >= staleCutoffMs) {
          fastCount++;
        }
      }
    }
    return fastCount;
  }

  let count = 0;
  for (const entry of entries) {
    if (!UPLOAD_ID_PATTERN.test(entry)) continue;
    const meta = readMetaFromDisk(entry);
    if (!meta || meta.userId !== userId) continue;
    if (meta.status === "processing") {
      count++;
      continue;
    }
    if (meta.status === "uploading") {
      const updatedMs = Date.parse(meta.updatedAt || meta.createdAt || "");
      if (isUploadSessionBusy(entry) || !Number.isFinite(updatedMs) || updatedMs >= staleCutoffMs) {
        count++;
      }
    }
  }
  return count;
}

function parseVaultInput(
  purpose: UploadPurpose,
  vaultInput?: VaultUploadOptions | null,
): UploadSessionMeta["vault"] {
  if (purpose !== "vault") return null;
  let rawTags: unknown = vaultInput?.tags;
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
    typeof vaultInput?.label === "string" && vaultInput.label.trim()
      ? vaultInput.label.trim().slice(0, 80)
      : null;
  return {
    tags: sanitizeBrollTags(rawTags),
    energyLevel: sanitizeEnergyLevel(vaultInput?.energyLevel),
    label,
  };
}

export function initUploadSession(
  userId: string,
  input: InitUploadInput & { workspaceId?: string | null },
): {
  uploadId: string;
  uploadToken: string;
  chunkSize: number;
  minChunkSize: number;
  maxChunkSize: number;
} {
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

  let totalSize: number | null = null;
  const maxBytes = getMaxUploadBytes(purpose);
  if (input.totalSize !== null && input.totalSize !== undefined) {
    const parsedSize = Number(input.totalSize);
    if (!Number.isSafeInteger(parsedSize) || parsedSize <= 0) {
      throw new UploadError(400, "Invalid file size");
    }
    if (parsedSize > maxBytes) {
      throw new UploadError(
        413,
        purpose === "master"
          ? `Audio file is ${formatUploadBytes(parsedSize)}. The limit is ${formatUploadBytes(maxBytes)}.`
          : `Video is ${formatUploadBytes(parsedSize)}. The limit is ${formatUploadBytes(maxBytes)} per clip.`,
      );
    }
    totalSize = parsedSize;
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

  const vault = parseVaultInput(purpose, input.vault);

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
    syncTrackId:
      typeof input.syncTrackId === "string" && input.syncTrackId.trim()
        ? input.syncTrackId.trim().slice(0, 120)
        : null,
    vault,
    normalizationReasons: [],
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  writeMetaSync(meta);

  activeSessions.set(uploadId, {
    meta,
    dir,
    fileHandle: null,
    openHandlePromise: null,
    inFlightWrites: 0,
    dirty: false,
    flushTimer: null,
    closed: false,
  });

  return {
    uploadId,
    uploadToken: createUploadSessionToken(uploadId, userId),
    chunkSize: UPLOAD_CHUNK_BYTES,
    minChunkSize: MIN_UPLOAD_CHUNK_BYTES,
    maxChunkSize: MAX_UPLOAD_CHUNK_BYTES,
  };
}

/**
 * Single-request atomic upload fast path for small/medium files (<= 12 MB).
 * Skips init + multi-chunk PUTs + finalize round-trips by writing the full payload
 * directly and running finalization in one HTTP call.
 */
export async function ingestOneShotUpload(
  userId: string,
  input: Omit<InitUploadInput, "totalSize"> & {
    workspaceId?: string | null;
    bytes: Uint8Array;
  },
): Promise<FinalizeUploadResponse> {
  if (input.bytes.byteLength <= 0) {
    throw new UploadError(400, "Empty upload payload");
  }
  if (input.bytes.byteLength > ONESHOT_UPLOAD_MAX_BYTES) {
    throw new UploadError(
      413,
      `File exceeds single-shot limit (${formatUploadBytes(ONESHOT_UPLOAD_MAX_BYTES)}). Use chunked upload.`,
    );
  }

  const created = initUploadSession(userId, {
    workspaceId: input.workspaceId,
    purpose: input.purpose,
    fileName: input.fileName,
    totalSize: input.bytes.byteLength,
    mimeType: input.mimeType,
    clientDurationSec: input.clientDurationSec,
    optimizedOnDevice: input.optimizedOnDevice,
    syncTrackId: input.syncTrackId,
    vault: input.vault,
  });

  const entry = activeSessions.get(created.uploadId);
  try {
    await writeFile(payloadPath(created.uploadId), input.bytes);
    if (entry) {
      entry.meta.receivedRanges = [[0, input.bytes.byteLength]];
      entry.meta.receivedBytes = input.bytes.byteLength;
      entry.dirty = true;
    }
    const finalized = await finalizeUploadSession(userId, created.uploadId);
    return { ...finalized, uploadId: created.uploadId };
  } catch (err) {
    await abortUploadSession(userId, created.uploadId).catch(() => {});
    throw err;
  }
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
  totalSize: number | null;
  complete: boolean;
}> {
  assertUploadId(uploadId);

  const entry = getOrHydrateActiveSession(userId, uploadId);
  const meta = entry.meta;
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
  const initialRanges = getNormalizedRanges(meta);

  // Idempotent retry: this exact chunk was already persisted (response got lost).
  if (isRangeCovered(initialRanges, offset, endOffset)) {
    return {
      receivedBytes: meta.receivedBytes,
      receivedRanges: initialRanges,
      totalSize: meta.totalSize,
      complete: meta.totalSize !== null && isFileComplete(initialRanges, meta.totalSize),
    };
  }

  if (!options?.allowOutOfOrder) {
    const contiguous = contiguousBytesFromZero(initialRanges);
    if (offset !== contiguous) {
      throw new UploadError(409, "Chunk offset mismatch", { receivedBytes: contiguous });
    }
  }

  const maxAllowedSize = meta.totalSize ?? getMaxUploadBytes(meta.purpose);
  if (endOffset > maxAllowedSize) {
    throw new UploadError(
      meta.totalSize === null ? 413 : 400,
      meta.totalSize === null
        ? `Upload exceeds maximum size (${formatUploadBytes(maxAllowedSize)})`
        : "Chunk exceeds declared file size",
    );
  }

  // Lock-free parallel pwrite: multiple out-of-order chunks write concurrently to distinct offsets.
  entry.inFlightWrites++;
  try {
    const handle = await getSessionFileHandle(entry);
    await handle.write(chunk, 0, chunk.byteLength, offset);
  } finally {
    entry.inFlightWrites--;
  }

  if (entry.closed || meta.status !== "uploading") {
    throw new UploadError(409, "Upload is no longer accepting data", {
      receivedBytes: meta.receivedBytes,
    });
  }

  const nextRanges = mergeByteRanges(getNormalizedRanges(meta), offset, endOffset);
  meta.receivedRanges = nextRanges;
  meta.receivedBytes = countBytesInRanges(nextRanges);
  const complete = meta.totalSize !== null && isFileComplete(nextRanges, meta.totalSize);
  scheduleSessionMetaFlush(entry);

  return {
    receivedBytes: meta.receivedBytes,
    receivedRanges: nextRanges,
    totalSize: meta.totalSize,
    complete,
  };
}

/**
 * Sets the size of a session that was opened without one because the file was
 * still being compressed. Later chunks are bounds-checked against it.
 */
export function declareUploadSize(
  userId: string,
  uploadId: string,
  totalSize: number,
): { totalSize: number } {
  assertUploadId(uploadId);

  const entry = getOrHydrateActiveSession(userId, uploadId);
  const meta = entry.meta;
  if (meta.status !== "uploading") {
    throw new UploadError(409, "Upload is no longer accepting data");
  }
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new UploadError(400, "Invalid file size");
  }
  const maxBytes = getMaxUploadBytes(meta.purpose);
  if (totalSize > maxBytes) {
    throw new UploadError(413, `Upload exceeds maximum size (${formatUploadBytes(maxBytes)})`);
  }
  if (meta.totalSize !== null && meta.totalSize !== totalSize) {
    throw new UploadError(409, "File size was already declared");
  }
  if (totalSize < (getNormalizedRanges(meta).at(-1)?.[1] ?? 0)) {
    throw new UploadError(400, "File size is smaller than the data already received");
  }

  meta.totalSize = totalSize;
  scheduleSessionMetaFlush(entry);
  return { totalSize };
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
  options?: {
    prebuiltThumbnailUrl?: string | null;
    normalizingInBackground?: boolean;
    inlineSync?: { sync: InlineRawSyncPayload; trackAnalysis: TrackAudioAnalysis } | null;
  },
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
      ...(options?.normalizingInBackground ? { normalizingInBackground: true } : {}),
      ...(options?.inlineSync
        ? {
            sync: options.inlineSync.sync,
            trackAnalysis: options.inlineSync.trackAnalysis,
          }
        : {}),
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
      ...(options?.normalizingInBackground ? { normalizingInBackground: true } : {}),
    };
    return result;
  }

  // Vault: thumbnail is cut from the staged file before it moves into storage (or reused if prebuilt).
  const thumbnailUrl =
    options?.prebuiltThumbnailUrl !== undefined
      ? options.prebuiltThumbnailUrl
      : await extractVaultThumbnail(sourcePath, durationSec, meta.fileName || "broll");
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
  const result: VaultUploadResult = {
    clip: created!,
    normalized,
    ...(options?.normalizingInBackground ? { normalizingInBackground: true } : {}),
  };
  return result;
}

export interface BuildNormalizeArgsOptions {
  encoder?: ServerVideoEncoder;
  threads?: number;
}

export function computeExpectedNormalizedProbe(
  probe: UploadedVideoProbe,
  purpose: VideoUploadPurpose,
): UploadedVideoProbe {
  const profile = VIDEO_PROFILES[purpose];
  const target =
    probe.width && probe.height
      ? computeTargetDimensions(probe.width, probe.height, profile)
      : { width: probe.width, height: probe.height };
  const fps =
    probe.fps && probe.fps > profile.maxFps ? profile.targetFps : probe.fps;
  return {
    ...probe,
    width: target.width,
    height: target.height,
    fps,
    videoCodec: "h264",
    audioCodec: probe.hasAudio ? "aac" : null,
    isHdr: false,
  };
}

export function buildNormalizeArgs(
  inputPath: string,
  outputPath: string,
  probe: UploadedVideoProbe,
  purpose: VideoUploadPurpose,
  options?: BuildNormalizeArgsOptions,
): string[] {
  const profile = VIDEO_PROFILES[purpose];
  const filters: string[] = [];

  // CRITICAL ORDER: drop redundant frames FIRST (e.g., 60fps/120fps -> 30fps)
  // so downscaling and HDR tone-mapping only process the frames we actually keep (2x-4x faster!).
  if (probe.fps && probe.fps > profile.maxFps) {
    filters.push(`fps=${profile.targetFps}`);
  }
  if (probe.width && probe.height) {
    const target = computeTargetDimensions(probe.width, probe.height, profile);
    if (target.width !== probe.width || target.height !== probe.height) {
      const scaleFlags = purpose === "direct" ? "bicubic" : "bilinear";
      filters.push(`scale=${target.width}:${target.height}:flags=${scaleFlags}`);
    }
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

  const encoder = options?.encoder ?? "libx264";
  const concurrency = getNormalizeConcurrency();
  const threads =
    options?.threads ?? Math.max(2, Math.floor(Math.max(2, cpus().length) / concurrency));

  let videoEncoderArgs: string[];
  if (encoder === "h264_nvenc") {
    videoEncoderArgs = [
      "-c:v",
      "h264_nvenc",
      "-preset",
      purpose === "direct" ? "p4" : "p1",
      "-rc",
      "vbr",
      "-cq",
      String(profile.crf + 2),
      "-b:v",
      String(profile.targetVideoBitrate),
      "-maxrate",
      String(profile.targetVideoBitrate),
      "-bufsize",
      String(profile.targetVideoBitrate * 2),
      "-profile:v",
      "high",
    ];
  } else if (encoder === "h264_videotoolbox") {
    videoEncoderArgs = [
      "-c:v",
      "h264_videotoolbox",
      "-b:v",
      String(profile.targetVideoBitrate),
      "-maxrate",
      String(profile.targetVideoBitrate),
      "-profile:v",
      "high",
    ];
  } else if (encoder === "h264_qsv") {
    videoEncoderArgs = [
      "-c:v",
      "h264_qsv",
      "-preset",
      purpose === "direct" ? "fast" : "veryfast",
      "-b:v",
      String(profile.targetVideoBitrate),
      "-maxrate",
      String(profile.targetVideoBitrate),
      "-bufsize",
      String(profile.targetVideoBitrate * 2),
    ];
  } else {
    // Intermediate raw/vault clips are always re-encoded on final render, so ultrafast is 3x-4x faster.
    videoEncoderArgs = [
      "-c:v",
      "libx264",
      "-preset",
      purpose === "direct" ? "superfast" : "ultrafast",
      "-crf",
      String(profile.crf),
      "-maxrate",
      String(profile.targetVideoBitrate),
      "-bufsize",
      String(profile.targetVideoBitrate * 2),
      "-profile:v",
      "high",
    ];
  }

  return [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-protocol_whitelist",
    "file,pipe",
    "-threads",
    String(threads),
    "-filter_threads",
    "2",
    "-i",
    inputPath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    filters.join(","),
    ...videoEncoderArgs,
    ...(probe.isHdr
      ? ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
      : []),
    "-vsync",
    "cfr",
    ...audioArgs,
    // Raw clips are local FFmpeg inputs & served via Range requests; skip expensive 2nd-pass faststart rewrite.
    ...(purpose === "raw" ? [] : ["-movflags", "+faststart"]),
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
    const encoder = await detectServerVideoEncoder();
    const runWithEncoder = async (enc: ServerVideoEncoder) => {
      await runNormalizeFfmpeg(
        uploadId,
        buildNormalizeArgs(input, output, probe, purpose, { encoder: enc }),
        probe.durationSec,
        (pct) => {
          const now = Date.now();
          if (now - lastWrite < PROGRESS_WRITE_INTERVAL_MS) return;
          lastWrite = now;
          const current = readMeta(uploadId);
          if (!current || current.status !== "processing") return;
          current.progressPct = pct;
          writeMetaSync(current);
          emitWorkspaceEvent({
            type: "upload.progress",
            userId: current.userId,
            workspaceId: current.workspaceId ?? null,
            payload: { uploadId, progressPct: pct },
          });
        },
      );
    };

    try {
      await runWithEncoder(encoder);
    } catch (hwErr) {
      if (encoder !== "libx264" && !job.cancelled) {
        // Safe fallback to libx264 if hardware encoder fails on unusual pixel format/dimensions
        await runWithEncoder("libx264");
      } else {
        throw hwErr;
      }
    }

    // Bloated original is no longer needed once the compact version exists.
    removeFileQuietly(input);
    if (job.cancelled) throw new UploadError(499, "Upload cancelled");

    // Compute exact normalized dimensions/fps deterministically — no redundant 2nd ffprobe spawn!
    const outputProbe = computeExpectedNormalizedProbe(probe, purpose);

    const result = await storeFinalMedia(meta, output, outputProbe, true);
    const done = readMeta(uploadId) ?? meta;
    done.status = "ready";
    done.progressPct = 100;
    done.result = result;
    done.error = null;
    writeMetaSync(done);
    removeFileQuietly(output);

    emitWorkspaceEvent({
      type: "upload.completed",
      userId: done.userId,
      workspaceId: done.workspaceId ?? null,
      payload: { uploadId, result },
    });
  } catch (err) {
    if (job.cancelled) {
      removeSessionDir(uploadId);
      return;
    }
    const failed = readMeta(uploadId) ?? meta;
    failed.status = "failed";
    failed.error = err instanceof Error ? err.message : "Video optimization failed";
    writeMetaSync(failed);
    removeFileQuietly(input);
    removeFileQuietly(output);

    emitWorkspaceEvent({
      type: "upload.failed",
      userId: failed.userId,
      workspaceId: failed.workspaceId ?? null,
      payload: { uploadId, error: failed.error },
    });
  } finally {
    activeJobs.delete(uploadId);
  }
}

const inFlightTrackAnalyses = new Map<string, Promise<TrackAudioAnalysis>>();
let activeFinalizeCount = 0;
const finalizeIdleWaiters: Array<() => void> = [];

function notifyFinalizeIdleIfReady(): void {
  if (activeFinalizeCount > 0 || activeSessions.size > 0 || finalizeIdleWaiters.length === 0) {
    return;
  }
  const waiters = finalizeIdleWaiters.splice(0, finalizeIdleWaiters.length);
  for (const fn of waiters) fn();
}

/**
 * Yields before starting CPU-heavy background libx264 normalization whenever another
 * upload is actively transferring chunks (`activeSessions.size > 0`) OR probing/syncing
 * (`activeFinalizeCount > 0`), preventing Clip 1's background encode from starving
 * Clips 2 & 3 on local NVMe production servers.
 */
async function waitForActiveFinalizesToSettle(maxWaitMs = 45_000): Promise<void> {
  if (activeFinalizeCount <= 0 && activeSessions.size <= 0) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      const idx = finalizeIdleWaiters.indexOf(onIdle);
      if (idx >= 0) finalizeIdleWaiters.splice(idx, 1);
      resolve();
    }, maxWaitMs);
    const onIdle = () => {
      clearTimeout(timer);
      resolve();
    };
    finalizeIdleWaiters.push(onIdle);
  });
}

/**
 * Runs zero-RTT inline FFT acoustic sync for a newly uploaded raw clip against a
 * catalog track (using cached master envelopes), returning null cleanly on any miss.
 */
async function runInlineRawSync(
  userId: string,
  trackId: string,
  localClipPath: string,
): Promise<{ sync: InlineRawSyncPayload; trackAnalysis: TrackAudioAnalysis } | null> {
  try {
    const rows = await db
      .select()
      .from(artistCatalogItems)
      .where(and(eq(artistCatalogItems.id, trackId), eq(artistCatalogItems.userId, userId)))
      .limit(1);
    const track = rows[0];
    if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) return null;

    const masterFile = await resolveCatalogAudioFile(track);
    try {
      let trackAnalysis = track.audioAnalysis;
      if (!trackAnalysis || (trackAnalysis.version ?? 1) < 3) {
        let pendingAnalysis = inFlightTrackAnalyses.get(track.id);
        if (!pendingAnalysis) {
          pendingAnalysis = (async () => {
            const analyzed = await analyzeAudioFile(masterFile.localPath, track.bpm, {
              lockedBpm: track.audioAnalysis?.bpmLocked && track.bpm ? track.bpm : null,
            });
            const manualMarkers = (track.audioAnalysis?.drops ?? []).filter((d) => d.isManual);
            if (manualMarkers.length > 0) {
              const merged = [...analyzed.drops];
              for (const m of manualMarkers) {
                if (!merged.some((d) => Math.abs(d.dropImpactSec - m.dropImpactSec) < 0.75)) {
                  merged.push(m);
                }
              }
              merged.sort((a, b) => a.dropImpactSec - b.dropImpactSec);
              analyzed.drops = merged;
            }
            await db
              .update(artistCatalogItems)
              .set({
                bpm:
                  track.audioAnalysis?.bpmLocked && track.bpm
                    ? track.bpm
                    : Math.round(analyzed.bpm),
                audioAnalysis: analyzed,
                updatedAt: new Date(),
              })
              .where(eq(artistCatalogItems.id, track.id));
            return analyzed;
          })();
          inFlightTrackAnalyses.set(track.id, pendingAnalysis);
          void pendingAnalysis.finally(() => {
            inFlightTrackAnalyses.delete(track.id);
          });
        }
        trackAnalysis = await pendingAnalysis;
      }

      const syncRes = await syncRawClipFileToMasterFile({
        rawClipStorageKeyOrPath: localClipPath,
        masterAudioLocalPath: masterFile.localPath,
        trackAnalysis,
      });

      return {
        trackAnalysis,
        sync: {
          offsetSec: syncRes.offsetSec,
          confidence: syncRes.confidence,
          method: syncRes.method,
          audioRmsDb: syncRes.audioRmsDb ?? -60,
          needsManualSync:
            syncRes.method === "drop_snap_fallback" || syncRes.confidence < 0.35,
        },
      };
    } finally {
      if (masterFile.isTemporary && existsSync(masterFile.localPath)) {
        removeFileQuietly(masterFile.localPath);
      }
    }
  } catch {
    return null;
  }
}

/**
 * Non-blocking background server normalization for ALL video upload purposes (`vault`, `raw`, `direct`):
 * Runs asynchronously in the parallel FFmpeg worker pool after the upload has already returned `ready`
 * (~100ms user wait), then atomically swaps the stored media key + DB references and notifies SSE.
 */
function scheduleBackgroundNormalization(params: {
  purpose: VideoUploadPurpose;
  userId: string;
  workspaceId?: string | null;
  originalStorageKey: string;
  originalPublicUrl?: string;
  vaultClipId?: string;
  fileName: string;
  probe: UploadedVideoProbe;
}): Promise<string> {
  const normalizedOrigKey =
    tryNormalizeStorageKey(params.originalStorageKey) ?? params.originalStorageKey;
  const bgJobId = `bg-norm-${params.purpose}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const taskPromise = enqueueNormalization(async () => {
    // Let any sibling uploads in a multi-clip batch finish probing & inline audio sync first
    await waitForActiveFinalizesToSettle();
    const normStartMs = Date.now();
    activeJobs.set(bgJobId, { proc: null, cancelled: false });
    const tempOutput = join(getScratchDir(), `${bgJobId}.mp4`);
    let localSource: { localPath: string; isTemporary: boolean } | null = null;

    try {
      localSource = await ensureLocalMediaFile(params.originalStorageKey);
      const encoder = await detectServerVideoEncoder();
      const runWithEncoder = async (enc: ServerVideoEncoder) => {
        await runNormalizeFfmpeg(
          bgJobId,
          buildNormalizeArgs(localSource!.localPath, tempOutput, params.probe, params.purpose, {
            encoder: enc,
          }),
          params.probe.durationSec,
          () => {},
        );
      };

      try {
        await runWithEncoder(encoder);
      } catch {
        if (encoder !== "libx264") {
          await runWithEncoder("libx264");
        } else {
          throw new Error(`Background ${params.purpose} normalization failed`);
        }
      }

      const expected = computeExpectedNormalizedProbe(params.probe, params.purpose);
      const nextFileName = replaceExtension(params.fileName, ".mp4");
      const targetNamespace =
        params.purpose === "vault" ? "vault" : params.purpose === "direct" ? "rendered" : "raw";
      const stored = await putMediaObject(
        buildStorageKey(targetNamespace, nextFileName),
        tempOutput,
        "video/mp4",
        { moveSource: true },
      );

      // Record completion BEFORE DB swaps or deletion so any concurrent submit / sync / render
      // holding `originalStorageKey` resolves seamlessly to `stored.key`.
      recordCompletedNormalization(normalizedOrigKey, {
        storageKey: stored.key,
        publicUrl: stored.publicUrl,
        sizeBytes: stored.sizeBytes,
        width: expected.width,
        height: expected.height,
        fps: expected.fps,
        completedAt: Date.now(),
      });

      let migratedRowCount = 0;
      try {
        if (params.purpose === "vault" && params.vaultClipId) {
          const [vaultUpdated, rawUpdated] = await Promise.all([
            db
              .update(socialBrollClips)
              .set({
                storageKey: stored.key,
                sizeBytes: stored.sizeBytes,
                width: expected.width,
                height: expected.height,
                fps: expected.fps,
                updatedAt: new Date(),
              })
              .where(eq(socialBrollClips.id, params.vaultClipId))
              .returning({ id: socialBrollClips.id }),
            // Also migrate any post that already attached this vault clip mid-normalization
            db
              .update(socialRawClips)
              .set({
                storageKey: stored.key,
                sizeBytes: stored.sizeBytes,
                width: expected.width,
                height: expected.height,
                fps: expected.fps,
              })
              .where(eq(socialRawClips.storageKey, params.originalStorageKey))
              .returning({ id: socialRawClips.id }),
          ]);
          migratedRowCount = vaultUpdated.length + rawUpdated.length;
        } else if (params.purpose === "raw") {
          const updated = await db
            .update(socialRawClips)
            .set({
              storageKey: stored.key,
              sizeBytes: stored.sizeBytes,
              width: expected.width,
              height: expected.height,
              fps: expected.fps,
            })
            .where(eq(socialRawClips.storageKey, params.originalStorageKey))
            .returning({ id: socialRawClips.id });
          migratedRowCount = updated.length;
        } else if (params.purpose === "direct" && params.originalPublicUrl) {
          const updated = await db
            .update(socialPosts)
            .set({
              videoUrl: stored.publicUrl,
              videoSizeBytes: stored.sizeBytes,
              updatedAt: new Date(),
            })
            .where(eq(socialPosts.videoUrl, params.originalPublicUrl))
            .returning({ id: socialPosts.id });
          migratedRowCount = updated.length;
        }
      } catch {
        // DB may not be initialized in standalone unit tests; stored file is still valid
      }

      // CRITICAL: Only reclaim `originalStorageKey` here when at least one DB row was actually
      // migrated to `stored.key`. If `migratedRowCount === 0`, the client has NOT submitted the
      // post/pack yet (e.g. clips 2–3 are still uploading or user is in PreEditSyncStudio), so
      // deleting the original now would cause `Media file not found` if a render/worker or
      // post-restart request references it. Instead, `createContentPackImpl` / `createAutoEditPostImpl`
      // / `createAutopilotDraftImpl` resolve `originalStorageKey -> stored.key` via
      // `resolveNormalizedMediaMeta()` and reclaim the original safely once committed.
      if (stored.key !== params.originalStorageKey && migratedRowCount > 0) {
        if ((activeReaderRefCounts.get(normalizedOrigKey) ?? 0) <= 0) {
          await deleteMediaObject(params.originalStorageKey).catch(() => {});
        } else {
          deferredDeleteOriginalKeys.add(normalizedOrigKey);
        }
      }

      emitWorkspaceEvent({
        type: "post.updated",
        userId: params.userId,
        workspaceId: params.workspaceId ?? null,
        payload: {
          purpose: params.purpose,
          originalStorageKey: params.originalStorageKey,
          storageKey: stored.key,
          normalized: true,
        },
      });

      captureServerPostHogEvent({
        distinctId: params.userId,
        workspaceId: params.workspaceId,
        event: "studio_server_bg_normalization_completed",
        properties: {
          purpose: params.purpose,
          duration_ms: Date.now() - normStartMs,
          normalized_bytes: stored.sizeBytes,
          migrated_rows: migratedRowCount,
          is_hdr: Boolean(params.probe.isHdr),
        },
      });

      return stored.key;
    } catch (normErr) {
      captureServerPostHogError({
        distinctId: params.userId,
        workspaceId: params.workspaceId,
        source: "background_normalization",
        error: normErr,
        properties: {
          purpose: params.purpose,
          duration_ms: Date.now() - normStartMs,
          file_name: params.fileName,
        },
      });
      // Original uploaded media remains valid and playable; graceful fallback
      return params.originalStorageKey;
    } finally {
      activeJobs.delete(bgJobId);
      pendingNormalizationsByKey.delete(normalizedOrigKey);
      removeFileQuietly(tempOutput);
      if (localSource?.isTemporary) {
        removeFileQuietly(localSource.localPath);
      }
    }
  });

  const wrappedPromise = taskPromise.then(
    (key) => (typeof key === "string" ? key : params.originalStorageKey),
    () => params.originalStorageKey,
  );
  pendingNormalizationsByKey.set(normalizedOrigKey, {
    promise: wrappedPromise,
    isHdr: Boolean(params.probe.isHdr),
  });
  return wrappedPromise;
}

export async function finalizeUploadSession(
  userId: string,
  uploadId: string,
  options?: { finalTotalSize?: number | null; waitForNormalization?: boolean },
): Promise<FinalizeUploadResponse> {
  assertUploadId(uploadId);
  return withSessionLock(uploadId, async () => {
    // Wait briefly if any parallel pwrite is still completing and close cached handle
    const cached = activeSessions.get(uploadId);
    if (cached && cached.inFlightWrites > 0) {
      const waitDeadline = Date.now() + 10_000;
      while (cached.inFlightWrites > 0 && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    await closeActiveSession(uploadId, true);

    const meta = loadOwnedSession(userId, uploadId);

    if (meta.status === "ready") return { status: "ready", result: meta.result };
    if (meta.status === "processing") {
      return { status: "processing", progressPct: meta.progressPct ?? 0 };
    }
    if (meta.status !== "uploading") {
      throw new UploadError(409, meta.error || "Upload is no longer active");
    }

    if (meta.totalSize === null) {
      const declared = Number(options?.finalTotalSize);
      const maxBytes = getMaxUploadBytes(meta.purpose);
      if (!Number.isSafeInteger(declared) || declared <= 0 || declared > maxBytes) {
        throw new UploadError(400, "Invalid final size for streaming upload");
      }
      meta.totalSize = declared;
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
      writeMetaSync(meta);
      removeFileQuietly(source);
      return { status: "ready", result };
    }

    // Run ffprobe AND zero-RTT inline acoustic sync concurrently when `syncTrackId` is set!
    let probe: UploadedVideoProbe;
    let inlineSync: { sync: InlineRawSyncPayload; trackAnalysis: TrackAudioAnalysis } | null = null;
    const finalizeStartMs = Date.now();
    activeFinalizeCount++;
    try {
      const [probed, synced] = await Promise.all([
        probeUploadedVideo(source),
        meta.purpose === "raw" && meta.syncTrackId
          ? runInlineRawSync(meta.userId, meta.syncTrackId, source)
          : Promise.resolve(null),
      ]);
      probe = probed;
      inlineSync = synced;
    } catch {
      removeSessionDir(uploadId);
      throw new UploadError(400, "Could not read this video file. Export it as MP4 or MOV.");
    } finally {
      activeFinalizeCount = Math.max(0, activeFinalizeCount - 1);
      notifyFinalizeIdleIfReady();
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
      const result = await storeFinalMedia(meta, source, probe, false, { inlineSync });
      meta.status = "ready";
      meta.progressPct = 100;
      meta.result = result;
      meta.error = null;
      writeMetaSync(meta);
      removeFileQuietly(source);
      captureServerPostHogEvent({
        distinctId: meta.userId,
        workspaceId: meta.workspaceId,
        event: "studio_server_upload_finalized",
        properties: {
          purpose: meta.purpose,
          size_bytes: meta.totalSize,
          duration_sec: probe.durationSec,
          normalizing_in_background: false,
          finalize_duration_ms: Date.now() - finalizeStartMs,
          sync_method: inlineSync?.sync.method,
          sync_offset_sec: inlineSync?.sync.offsetSec,
          sync_confidence: inlineSync?.sync.confidence,
        },
      });
      return { status: "ready", result };
    }

    // Non-blocking background server optimization across ALL video purposes (raw, direct, vault)!
    // User gets `ready` instantaneously (~100ms) while FFmpeg normalizes asynchronously in the background.
    if (!options?.waitForNormalization) {
      const result = await storeFinalMedia(meta, source, probe, false, {
        normalizingInBackground: true,
        inlineSync,
      });
      meta.status = "ready";
      meta.progressPct = 100;
      meta.normalizationReasons = reasons;
      meta.result = result;
      meta.error = null;
      writeMetaSync(meta);
      removeFileQuietly(source);

      if (meta.purpose === "vault") {
        const vaultRes = result as VaultUploadResult;
        void scheduleBackgroundNormalization({
          purpose: "vault",
          userId: meta.userId,
          workspaceId: meta.workspaceId,
          originalStorageKey: vaultRes.clip.storageKey,
          vaultClipId: vaultRes.clip.id,
          fileName: meta.fileName,
          probe,
        });
      } else if (meta.purpose === "raw") {
        const rawRes = result as RawUploadResult;
        void scheduleBackgroundNormalization({
          purpose: "raw",
          userId: meta.userId,
          workspaceId: meta.workspaceId,
          originalStorageKey: rawRes.storageKey,
          fileName: meta.fileName,
          probe,
        });
      } else if (meta.purpose === "direct") {
        const directRes = result as DirectUploadResult;
        void scheduleBackgroundNormalization({
          purpose: "direct",
          userId: meta.userId,
          workspaceId: meta.workspaceId,
          originalStorageKey: directRes.storageKey,
          originalPublicUrl: directRes.videoUrl,
          fileName: meta.fileName,
          probe,
        });
      }

      captureServerPostHogEvent({
        distinctId: meta.userId,
        workspaceId: meta.workspaceId,
        event: "studio_server_upload_finalized",
        properties: {
          purpose: meta.purpose,
          size_bytes: meta.totalSize,
          duration_sec: probe.durationSec,
          normalizing_in_background: true,
          normalization_reasons: reasons,
          finalize_duration_ms: Date.now() - finalizeStartMs,
          sync_method: inlineSync?.sync.method,
          sync_offset_sec: inlineSync?.sync.offsetSec,
          sync_confidence: inlineSync?.sync.confidence,
        },
      });

      return { status: "ready", result };
    }

    meta.status = "processing";
    meta.progressPct = 0;
    meta.normalizationReasons = reasons;
    writeMetaSync(meta);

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
    writeMetaSync(meta);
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
    await closeActiveSession(uploadId, false);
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
      const cached = activeSessions.get(entry);
      if (cached) {
        if (cached.flushTimer) clearTimeout(cached.flushTimer);
        cached.closed = true;
        activeSessions.delete(entry);
        if (cached.fileHandle) {
          void cached.fileHandle.close().catch(() => {});
          cached.fileHandle = null;
        }
      }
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
