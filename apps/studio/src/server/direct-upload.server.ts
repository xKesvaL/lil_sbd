import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { mediaObjects, socialBrollClips } from "@lilsbd/db/schema";
import {
  formatUploadBytes,
  getMaxUploadBytes,
  hasAllowedExtension,
  isDurationWithinLimit,
  isUploadPurpose,
  isVideoPurpose,
  MAX_VIDEO_DURATION_SEC,
  type UploadPurpose,
} from "#/lib/upload-policy";
import { sanitizeBrollTags, sanitizeEnergyLevel } from "./broll-vault.server";
import { recordUsageEvent } from "./entitlements.server";
import {
  abortS3MultipartUpload,
  buildStorageKey,
  completeS3MultipartUpload,
  createPresignedS3Url,
  createS3MultipartUpload,
  getPublicMediaUrl,
  getS3Config,
  guessContentType,
  headMediaObject,
  isDirectS3MultipartSupported,
  signS3UploadPartUrl,
  type StorageNamespace,
} from "./media-storage.server";
import {
  type DirectUploadResult,
  type MasterUploadResult,
  type RawUploadResult,
  UploadError,
  type VaultUploadResult,
} from "./media-upload.server";

/** S3/R2 minimum multipart chunk size is 5 MiB (except the last part). */
export const S3_MULTIPART_MIN_PART_BYTES = 5 * 1024 * 1024;
export const S3_MULTIPART_DEFAULT_PART_BYTES = 8 * 1024 * 1024;
export const S3_MULTIPART_LARGE_PART_BYTES = 16 * 1024 * 1024;
export const S3_SINGLE_PUT_MAX_BYTES = S3_MULTIPART_MIN_PART_BYTES;
export const S3_MULTIPART_MAX_PARTS = 1000;

export function purposeToNamespace(purpose: UploadPurpose): StorageNamespace {
  if (purpose === "master") return "masters";
  if (purpose === "raw") return "raw";
  if (purpose === "vault") return "vault";
  return "socials";
}

export function computeMultipartPartSize(totalSize: number): {
  partSize: number;
  partCount: number;
} {
  let partSize =
    totalSize >= 100 * 1024 * 1024
      ? S3_MULTIPART_LARGE_PART_BYTES
      : S3_MULTIPART_DEFAULT_PART_BYTES;
  let partCount = Math.max(1, Math.ceil(totalSize / partSize));
  if (partCount > S3_MULTIPART_MAX_PARTS) {
    partSize = Math.ceil(totalSize / S3_MULTIPART_MAX_PARTS);
    partSize = Math.max(S3_MULTIPART_MIN_PART_BYTES, partSize);
    partCount = Math.ceil(totalSize / partSize);
  }
  return { partSize, partCount };
}

export type DirectPresignInitResponse =
  | { strategy: "proxy_chunked" }
  | {
      strategy: "direct_s3_single";
      objectId: string;
      storageKey: string;
      putUrl: string;
      contentType: string;
    }
  | {
      strategy: "direct_s3";
      objectId: string;
      uploadId: string;
      storageKey: string;
      partSize: number;
      partCount: number;
      parts: Array<{ partNumber: number; url: string }>;
    };

export async function initDirectMultipartUpload(params: {
  userId: string;
  workspaceId: string;
  purpose: unknown;
  fileName: unknown;
  totalSize: unknown;
  mimeType?: unknown;
  clientDurationSec?: unknown;
}): Promise<DirectPresignInitResponse> {
  if (!isUploadPurpose(params.purpose)) {
    throw new UploadError(400, "Unknown upload type");
  }
  const purpose = params.purpose;

  const fileName =
    typeof params.fileName === "string" ? params.fileName.trim().slice(0, 200) : "";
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

  const totalSize = Number(params.totalSize);
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new UploadError(400, "Invalid file size");
  }
  const maxBytes = getMaxUploadBytes(purpose);
  if (totalSize > maxBytes) {
    throw new UploadError(
      413,
      `File is ${formatUploadBytes(totalSize)} (max ${formatUploadBytes(maxBytes)}).`,
    );
  }

  const clientDurationRaw = Number(params.clientDurationSec);
  const clientDurationSec =
    Number.isFinite(clientDurationRaw) && clientDurationRaw > 0 ? clientDurationRaw : null;
  if (isVideoPurpose(purpose) && !isDurationWithinLimit(clientDurationSec)) {
    throw new UploadError(
      413,
      `Clip is ${Math.round(clientDurationSec ?? 0)}s long. Max duration is ${MAX_VIDEO_DURATION_SEC / 60} minutes.`,
    );
  }

  if (!isDirectS3MultipartSupported()) {
    return { strategy: "proxy_chunked" };
  }

  await ensureSchemaInitialized();
  const namespace = purposeToNamespace(purpose);
  const storageKey = buildStorageKey(namespace, fileName);
  const mimeType =
    typeof params.mimeType === "string" && params.mimeType.trim()
      ? params.mimeType.trim().slice(0, 120)
      : guessContentType(fileName);

  const objectId = `mobj-${randomUUID()}`;
  const now = new Date();

  // Fast path: single-part presigned PUT for files <= 16 MB (skips CreateMultipartUpload & CompleteMultipartUpload!)
  const s3Config = getS3Config();
  if (s3Config && totalSize <= S3_SINGLE_PUT_MAX_BYTES) {
    const putUrl = createPresignedS3Url(s3Config, {
      method: "PUT",
      key: storageKey,
      expiresInSec: 3600,
    });
    await db.insert(mediaObjects).values({
      id: objectId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      storageKey,
      namespace,
      fileName,
      mimeType,
      sizeBytes: totalSize,
      s3UploadId: null,
      lifecycleTier: "hot",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return {
      strategy: "direct_s3_single",
      objectId,
      storageKey,
      putUrl,
      contentType: mimeType,
    };
  }

  const { uploadId } = await createS3MultipartUpload(storageKey, mimeType);
  const { partSize, partCount } = computeMultipartPartSize(totalSize);
  const parts = Array.from({ length: partCount }, (_, idx) => {
    const partNumber = idx + 1;
    return {
      partNumber,
      url: signS3UploadPartUrl(storageKey, uploadId, partNumber, 3600),
    };
  });

  await db.insert(mediaObjects).values({
    id: objectId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    storageKey,
    namespace,
    fileName,
    mimeType,
    sizeBytes: totalSize,
    s3UploadId: uploadId,
    lifecycleTier: "hot",
    status: "pending",
    createdAt: now,
    updatedAt: now,
  });

  return {
    strategy: "direct_s3",
    objectId,
    uploadId,
    storageKey,
    partSize,
    partCount,
    parts,
  };
}

export async function completeDirectMultipartUpload(params: {
  userId: string;
  organizationId?: string | null;
  workspaceId: string;
  objectId: string;
  purpose: UploadPurpose;
  parts: Array<{ partNumber: number; etag: string }>;
  clientDurationSec?: number | null;
  width?: number | null;
  height?: number | null;
  sha256?: string | null;
  vault?: {
    tags?: unknown;
    energyLevel?: unknown;
    label?: unknown;
  } | null;
}): Promise<MasterUploadResult | RawUploadResult | DirectUploadResult | VaultUploadResult> {
  await ensureSchemaInitialized();
  const rows = await db
    .select()
    .from(mediaObjects)
    .where(and(eq(mediaObjects.id, params.objectId), eq(mediaObjects.userId, params.userId)))
    .limit(1);

  const obj = rows[0];
  if (!obj) {
    throw new UploadError(404, "Upload object not found");
  }

  let completedKey = obj.storageKey;
  if (obj.s3UploadId) {
    if (params.parts.length === 0) {
      throw new UploadError(400, "At least one uploaded part is required");
    }
    const completed = await completeS3MultipartUpload(obj.storageKey, obj.s3UploadId, params.parts);
    completedKey = completed.key;
  }
  const head = await headMediaObject(obj.storageKey);
  if (!obj.s3UploadId && !head.exists) {
    throw new UploadError(400, "Uploaded object not found in storage");
  }
  const completed = { key: completedKey };
  const verifiedSize = head.exists && head.sizeBytes > 0 ? head.sizeBytes : obj.sizeBytes;
  const now = new Date();

  await db
    .update(mediaObjects)
    .set({
      sizeBytes: verifiedSize,
      ...(params.sha256 ? { sha256: params.sha256 } : {}),
      status: "ready",
      updatedAt: now,
    })
    .where(eq(mediaObjects.id, obj.id));

  await recordUsageEvent({
    organizationId: params.organizationId ?? null,
    workspaceId: params.workspaceId,
    userId: params.userId,
    eventType: "storage_upload",
    quantity: verifiedSize,
    unit: "bytes",
    metadata: {
      objectId: obj.id,
      namespace: obj.namespace,
      strategy: "direct_s3",
    },
  });

  if (params.purpose === "master") {
    const publicUrl = getPublicMediaUrl(completed.key);
    return {
      masterAudioPath: completed.key,
      audioPreviewUrl: publicUrl,
      fileName: obj.fileName,
      sizeBytes: verifiedSize,
      storageMode: "s3_r2",
    };
  }

  if (params.purpose === "raw") {
    return {
      storageKey: completed.key,
      fileName: obj.fileName,
      sizeBytes: verifiedSize,
      durationSec: Number(params.clientDurationSec ?? 0) || 0,
      width: params.width ?? null,
      height: params.height ?? null,
      fps: null,
      normalized: false,
    };
  }

  if (params.purpose === "direct") {
    return {
      storageKey: completed.key,
      videoUrl: getPublicMediaUrl(completed.key),
      videoFileName: obj.fileName,
      videoSizeBytes: verifiedSize,
      storageMode: "s3_r2",
      normalized: false,
    };
  }

  // Vault purpose
  const tags = sanitizeBrollTags(params.vault?.tags ?? []);
  const defaultLabel = obj.fileName.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim();
  const [clip] = await db
    .insert(socialBrollClips)
    .values({
      id: `broll-${params.userId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: params.userId,
      workspaceId: params.workspaceId,
      storageKey: completed.key,
      thumbnailUrl: null,
      label:
        (typeof params.vault?.label === "string" && params.vault.label.trim().slice(0, 80)) ||
        defaultLabel.slice(0, 80) ||
        "B-Roll Clip",
      fileName: obj.fileName,
      sizeBytes: verifiedSize,
      durationSec: params.clientDurationSec && params.clientDurationSec > 0 ? params.clientDurationSec : null,
      width: params.width ?? null,
      height: params.height ?? null,
      fps: null,
      tags: tags.length > 0 ? tags : ["performance"],
      energyLevel: sanitizeEnergyLevel(params.vault?.energyLevel),
      usageCount: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return { clip: clip!, normalized: false };
}

export async function abortDirectMultipartUpload(params: {
  userId: string;
  objectId: string;
}): Promise<{ ok: true }> {
  await ensureSchemaInitialized();
  const rows = await db
    .select()
    .from(mediaObjects)
    .where(and(eq(mediaObjects.id, params.objectId), eq(mediaObjects.userId, params.userId)))
    .limit(1);

  const obj = rows[0];
  if (obj?.s3UploadId && obj.status === "pending") {
    await abortS3MultipartUpload(obj.storageKey, obj.s3UploadId);
    await db
      .update(mediaObjects)
      .set({ status: "deleted", updatedAt: new Date() })
      .where(eq(mediaObjects.id, obj.id));
  }
  return { ok: true };
}
