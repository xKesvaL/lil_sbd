import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";

export type StorageNamespace =
  | "raw"
  | "vault"
  | "rendered"
  | "masters"
  | "thumbs"
  | "stories"
  | "socials";
export type StorageMode = "s3_r2" | "local_nvme";

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl?: string;
}

export const ALLOWED_STORAGE_NAMESPACES: readonly StorageNamespace[] = [
  "raw",
  "vault",
  "rendered",
  "masters",
  "thumbs",
  "stories",
  "socials",
] as const;

const ALLOWED_NAMESPACES = new Set<string>(ALLOWED_STORAGE_NAMESPACES);

export function getSocialDataDir(): string {
  const custom = process.env.SOCIAL_DATA_DIR?.trim();
  if (!custom) {
    return join(process.cwd(), ".data");
  }
  return isAbsolute(custom) ? custom : resolve(process.cwd(), custom);
}

export function getUploadsRootDir(): string {
  const dir = join(getSocialDataDir(), "uploads");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function getScratchDir(): string {
  const dir = join(getSocialDataDir(), "scratch");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function getLegacySocialsDir(): string {
  const dir = join(getUploadsRootDir(), "socials");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function getS3Config(): S3Config | null {
  const endpoint = process.env.S3_ENDPOINT?.trim().replace(/\/$/, "");
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint,
    bucket,
    region: process.env.S3_REGION?.trim() || "auto",
    accessKeyId,
    secretAccessKey,
    publicUrl: process.env.S3_PUBLIC_URL?.trim().replace(/\/$/, "") || undefined,
  };
}

export function getStorageMode(): StorageMode {
  return getS3Config() ? "s3_r2" : "local_nvme";
}

/**
 * Normalizes and validates a storage key to prevent directory traversal.
 * Supports namespaced keys ("rendered/abc.mp4", "masters/demo.wav")
 * as well as legacy flat keys ("abc.mp4" -> resolved under "socials/").
 */
export function normalizeStorageKey(rawKey: string): string {
  const trimmed = rawKey
    .replace(/^\/api\/socials\/media\//, "")
    .replace(/^\/+/, "")
    .replaceAll("\\", "/")
    .trim();

  if (!trimmed || trimmed.includes("..") || trimmed.includes("\0")) {
    throw new Error(`Invalid storage key: ${rawKey}`);
  }

  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length === 1) {
    const file = basename(parts[0]!);
    if (!file || file === "." || file === "..") {
      throw new Error(`Invalid storage filename: ${rawKey}`);
    }
    return `socials/${file}`;
  }

  if (parts.length === 2 && ALLOWED_NAMESPACES.has(parts[0]!)) {
    const file = basename(parts[1]!);
    if (!file || file === "." || file === "..") {
      throw new Error(`Invalid storage filename: ${rawKey}`);
    }
    return `${parts[0]}/${file}`;
  }

  throw new Error(`Unsupported storage key path: ${rawKey}`);
}

export function tryNormalizeStorageKey(rawKeyOrUrl: string | null | undefined): string | null {
  if (!rawKeyOrUrl) return null;
  let candidate = rawKeyOrUrl.trim();
  if (!candidate) return null;

  const s3Public = getS3Config()?.publicUrl;
  if (s3Public && candidate.startsWith(`${s3Public}/`)) {
    candidate = candidate.slice(s3Public.length + 1);
  } else if (/^https?:\/\//i.test(candidate)) {
    return null;
  } else if (candidate.startsWith("/") && !candidate.startsWith("/api/socials/media/")) {
    return null;
  }

  try {
    return normalizeStorageKey(candidate);
  } catch {
    return null;
  }
}

export function buildStorageKey(namespace: StorageNamespace, originalFileName: string): string {
  const ext = extname(originalFileName).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin";
  const safeBase = originalFileName
    .replace(/\.[^/.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 48);
  const rand = randomUUID().replaceAll("-", "").slice(0, 12);
  return `${namespace}/${Date.now()}-${rand}-${safeBase || "asset"}${ext}`;
}

export function resolveLocalMediaPath(rawKey: string): string {
  const key = normalizeStorageKey(rawKey);
  const root = resolve(getUploadsRootDir());
  const fullPath = resolve(root, key);
  if (!fullPath.startsWith(`${root}${sep}`)) {
    throw new Error("Path traversal blocked");
  }
  return fullPath;
}

export function guessContentType(fileNameOrKey: string): string {
  const lower = fileNameOrKey.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

// ============================================================================
// Minimal Zero-Dependency AWS SigV4 Signer (Cloudflare R2 / Hetzner S3 / AWS)
// ============================================================================

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeRfc3986Component(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeRfc3986Path(path: string): string {
  return path.split("/").map(encodeRfc3986Component).join("/");
}

async function signedS3Fetch(
  config: S3Config,
  method: "GET" | "PUT" | "POST" | "DELETE" | "HEAD",
  key: string,
  body?: Uint8Array,
  contentType?: string,
  queryParams?: Record<string, string>,
): Promise<Response> {
  const endpointUrl = new URL(config.endpoint);
  const objectPath = key ? `/${config.bucket}/${normalizeStorageKey(key)}` : `/${config.bucket}`;
  const canonicalUri = encodeRfc3986Path(objectPath);
  const canonicalQuery = queryParams
    ? Object.keys(queryParams)
        .sort()
        .map((k) => `${encodeRfc3986Component(k)}=${encodeRfc3986Component(queryParams[k] ?? "")}`)
        .join("&")
    : "";
  const targetUrl = canonicalQuery
    ? `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}`
    : `${endpointUrl.origin}${canonicalUri}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body ?? new Uint8Array());

  const headersToSign: Record<string, string> = {
    host: endpointUrl.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) {
    headersToSign["content-type"] = contentType;
  }

  const sortedKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: authorization,
  };
  if (contentType) {
    fetchHeaders["Content-Type"] = contentType;
  }

  return fetch(targetUrl, {
    method,
    headers: fetchHeaders,
    body: body ? Buffer.from(body) : undefined,
  });
}

/**
 * Generates a zero-dependency AWS SigV4 presigned URL (compatible with Cloudflare R2,
 * AWS S3, Hetzner S3, MinIO) so browsers upload/download directly from edge storage
 * without proxying gigabytes through the Bun web tier.
 */
export function createPresignedS3Url(
  config: S3Config,
  params: {
    method: "GET" | "PUT" | "HEAD";
    key: string;
    expiresInSec?: number;
    queryParams?: Record<string, string>;
    now?: Date;
  },
): string {
  const endpointUrl = new URL(config.endpoint);
  const normalizedKey = normalizeStorageKey(params.key);
  const canonicalUri = encodeRfc3986Path(`/${config.bucket}/${normalizedKey}`);

  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const expires = Math.max(60, Math.min(7 * 86_400, Math.round(params.expiresInSec ?? 900)));

  const allQuery: Record<string, string> = {
    ...(params.queryParams ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": "host",
  };

  const canonicalQuery = Object.keys(allQuery)
    .sort()
    .map((k) => `${encodeRfc3986Component(k)}=${encodeRfc3986Component(allQuery[k] ?? "")}`)
    .join("&");

  const canonicalHeaders = `host:${endpointUrl.host}\n`;
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  return `${endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function isDirectS3MultipartSupported(): boolean {
  const s3 = getS3Config();
  if (!s3) return false;
  return (process.env.STUDIO_DIRECT_S3_UPLOADS ?? "true").toLowerCase() !== "false";
}

export async function createS3MultipartUpload(
  rawKey: string,
  contentType?: string,
): Promise<{ uploadId: string; key: string }> {
  const s3 = getS3Config();
  if (!s3) throw new Error("S3/R2 storage is not configured");
  const key = normalizeStorageKey(rawKey);
  const res = await signedS3Fetch(
    s3,
    "POST",
    key,
    undefined,
    contentType || guessContentType(key),
    { uploads: "" },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`S3 CreateMultipartUpload failed (${res.status}): ${text.slice(0, 240)}`);
  }
  const match = /<UploadId>([^<]+)<\/UploadId>/i.exec(text);
  const uploadId = match?.[1]?.trim();
  if (!uploadId) {
    throw new Error("S3 CreateMultipartUpload response missing <UploadId>");
  }
  return { uploadId, key };
}

export function signS3UploadPartUrl(
  rawKey: string,
  uploadId: string,
  partNumber: number,
  expiresInSec = 1800,
): string {
  const s3 = getS3Config();
  if (!s3) throw new Error("S3/R2 storage is not configured");
  return createPresignedS3Url(s3, {
    method: "PUT",
    key: rawKey,
    expiresInSec,
    queryParams: {
      partNumber: String(partNumber),
      uploadId,
    },
  });
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export async function completeS3MultipartUpload(
  rawKey: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>,
): Promise<{ key: string; publicUrl: string }> {
  const s3 = getS3Config();
  if (!s3) throw new Error("S3/R2 storage is not configured");
  const key = normalizeStorageKey(rawKey);
  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
  const xmlParts = sorted
    .map((p) => {
      const cleanEtag = p.etag.trim().replace(/^"|"$/g, "");
      return `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${escapeXmlText(cleanEtag)}"</ETag></Part>`;
    })
    .join("");
  const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${xmlParts}</CompleteMultipartUpload>`;

  const res = await signedS3Fetch(
    s3,
    "POST",
    key,
    new TextEncoder().encode(xmlBody),
    "application/xml",
    { uploadId },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`S3 CompleteMultipartUpload failed (${res.status}): ${text.slice(0, 240)}`);
  }
  return { key, publicUrl: getPublicMediaUrl(key) };
}

export async function abortS3MultipartUpload(rawKey: string, uploadId: string): Promise<void> {
  const s3 = getS3Config();
  if (!s3) return;
  const key = normalizeStorageKey(rawKey);
  await signedS3Fetch(s3, "DELETE", key, undefined, undefined, { uploadId }).catch(() => {});
}

export async function headMediaObject(rawKey: string): Promise<{
  exists: boolean;
  sizeBytes: number;
  contentType: string;
}> {
  const key = normalizeStorageKey(rawKey);
  const s3 = getS3Config();
  if (s3) {
    const res = await signedS3Fetch(s3, "HEAD", key);
    if (!res.ok) {
      return { exists: false, sizeBytes: 0, contentType: guessContentType(key) };
    }
    return {
      exists: true,
      sizeBytes: Number(res.headers.get("content-length") ?? "0") || 0,
      contentType: res.headers.get("content-type") || guessContentType(key),
    };
  }
  const localPath = resolveLocalMediaPath(key);
  if (!existsSync(localPath)) {
    return { exists: false, sizeBytes: 0, contentType: guessContentType(key) };
  }
  return {
    exists: true,
    sizeBytes: statSync(localPath).size,
    contentType: guessContentType(key),
  };
}

/**
 * Streaming SHA-256 hash for content-addressed deduplication & render caching
 * (constant ~64 KB RAM even on multi-gigabyte 4K60 video files).
 */
export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolvePromise(hash.digest("hex")));
    stream.on("error", rejectPromise);
  });
}

// ============================================================================
// Public MediaStorage API
// ============================================================================

export function getPublicMediaUrl(rawKey: string): string {
  const key = normalizeStorageKey(rawKey);
  const s3 = getS3Config();
  if (s3?.publicUrl) {
    return `${s3.publicUrl}/${key}`;
  }
  return `/api/socials/media/${key}`;
}

/**
 * Moves a file into place without duplicating it on disk. Falls back to
 * copy + unlink when source and destination live on different devices.
 */
export function moveSourceFile(sourcePath: string, destPath: string): void {
  if (resolve(sourcePath) === resolve(destPath)) return;
  mkdirSync(dirname(destPath), { recursive: true });
  try {
    renameSync(sourcePath, destPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EXDEV" && code !== "EPERM") throw err;
    copyFileSync(sourcePath, destPath);
    try {
      unlinkSync(sourcePath);
    } catch {
      // Staging cleanup will remove the leftover source
    }
  }
}

export interface PutMediaObjectOptions {
  /** When `input` is a file path, move it into storage instead of copying it. */
  moveSource?: boolean;
}

export async function putMediaObject(
  rawKey: string,
  input: Uint8Array | Buffer | string,
  contentType?: string,
  options?: PutMediaObjectOptions,
): Promise<{ key: string; publicUrl: string; sizeBytes: number; storageMode: StorageMode }> {
  const key = normalizeStorageKey(rawKey);
  const resolvedContentType = contentType || guessContentType(key);
  const s3 = getS3Config();

  if (s3) {
    const bytes =
      typeof input === "string" ? new Uint8Array(readFileSync(input)) : new Uint8Array(input);
    const res = await signedS3Fetch(s3, "PUT", key, bytes, resolvedContentType);
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`S3/R2 upload failed (${res.status}): ${errText.slice(0, 200)}`);
    }
    if (typeof input === "string" && options?.moveSource) {
      try {
        unlinkSync(input);
      } catch {
        // Ignore staging cleanup errors
      }
    }
    return {
      key,
      publicUrl: getPublicMediaUrl(key),
      sizeBytes: bytes.byteLength,
      storageMode: "s3_r2",
    };
  }

  const destPath = resolveLocalMediaPath(key);
  mkdirSync(dirname(destPath), { recursive: true });
  let sizeBytes: number;
  if (typeof input === "string") {
    if (options?.moveSource) {
      moveSourceFile(input, destPath);
    } else if (resolve(input) !== resolve(destPath)) {
      copyFileSync(input, destPath);
    }
    sizeBytes = statSync(destPath).size;
  } else {
    writeFileSync(destPath, input);
    sizeBytes = input.byteLength;
  }

  return {
    key,
    publicUrl: getPublicMediaUrl(key),
    sizeBytes,
    storageMode: "local_nvme",
  };
}

export async function readMediaBuffer(rawKey: string): Promise<Uint8Array> {
  const key = normalizeStorageKey(rawKey);
  const localPath = resolveLocalMediaPath(key);
  if (existsSync(localPath)) {
    return new Uint8Array(readFileSync(localPath));
  }

  const s3 = getS3Config();
  if (s3) {
    const res = await signedS3Fetch(s3, "GET", key);
    if (!res.ok) {
      throw new Error(`S3/R2 download failed (${res.status}) for ${key}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  throw new Error(`Media object not found: ${key}`);
}

/**
 * Ensures a media object is readable from the local filesystem (for FFmpeg/ffprobe).
 * Zero-copy on local NVMe; downloads into local scratch when stored on S3/R2.
 */
export async function ensureLocalMediaFile(rawKey: string): Promise<{
  localPath: string;
  isTemporary: boolean;
}> {
  const key = normalizeStorageKey(rawKey);
  const localPath = resolveLocalMediaPath(key);
  if (existsSync(localPath)) {
    return { localPath, isTemporary: false };
  }

  const s3 = getS3Config();
  if (s3) {
    const bytes = await readMediaBuffer(key);
    const scratchPath = join(
      getScratchDir(),
      `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${basename(key)}`,
    );
    writeFileSync(scratchPath, bytes);
    return { localPath: scratchPath, isTemporary: true };
  }

  throw new Error(`Media file not found locally or in S3/R2: ${key}`);
}

export async function mediaObjectExists(rawKey: string): Promise<boolean> {
  try {
    const key = normalizeStorageKey(rawKey);
    const localPath = resolveLocalMediaPath(key);
    if (existsSync(localPath)) return true;

    const s3 = getS3Config();
    if (s3) {
      const res = await signedS3Fetch(s3, "HEAD", key);
      return res.ok;
    }
    return false;
  } catch {
    return false;
  }
}

export async function deleteMediaObject(rawKey: string): Promise<void> {
  const key = normalizeStorageKey(rawKey);
  const localPath = resolveLocalMediaPath(key);
  if (existsSync(localPath)) {
    unlinkSync(localPath);
  }

  const s3 = getS3Config();
  if (s3) {
    await signedS3Fetch(s3, "DELETE", key).catch(() => {});
  }
}

export interface StoredMediaObject {
  key: string;
  namespace: StorageNamespace;
  fileName: string;
  sizeBytes: number;
  lastModifiedAt: string;
  contentType: string;
  publicUrl: string;
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function parseS3ListXml(xml: string): {
  entries: Array<{ key: string; sizeBytes: number; lastModifiedAt: string }>;
  nextContinuationToken: string | null;
} {
  const entries: Array<{ key: string; sizeBytes: number; lastModifiedAt: string }> = [];
  const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
  for (const match of xml.matchAll(contentsRegex)) {
    const block = match[1] ?? "";
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
    if (!keyMatch?.[1]) continue;
    const rawKey = decodeXmlEntities(keyMatch[1].trim());
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    const modMatch = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block);
    const sizeBytes = sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) : 0;
    const lastModifiedAt = modMatch?.[1]?.trim() || new Date().toISOString();
    entries.push({
      key: rawKey,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
      lastModifiedAt,
    });
  }

  const isTruncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  const nextContinuationToken =
    isTruncated && tokenMatch?.[1] ? decodeXmlEntities(tokenMatch[1].trim()) : null;

  return { entries, nextContinuationToken };
}

async function listS3NamespaceObjects(
  config: S3Config,
  namespace: StorageNamespace,
): Promise<StoredMediaObject[]> {
  const results: StoredMediaObject[] = [];
  let continuationToken: string | null = null;
  let pages = 0;

  while (pages < 20) {
    pages++;
    const query: Record<string, string> = {
      "list-type": "2",
      prefix: `${namespace}/`,
      "max-keys": "1000",
    };
    if (continuationToken) {
      query["continuation-token"] = continuationToken;
    }

    const res = await signedS3Fetch(config, "GET", "", undefined, undefined, query);
    if (!res.ok) {
      throw new Error(`S3/R2 list failed (${res.status}) for prefix ${namespace}/`);
    }
    const xml = await res.text();
    const parsed = parseS3ListXml(xml);
    for (const entry of parsed.entries) {
      let normalized: string;
      try {
        normalized = normalizeStorageKey(entry.key);
      } catch {
        continue;
      }
      const [ns, fileName] = normalized.split("/") as [StorageNamespace, string];
      if (!fileName || ns !== namespace) continue;
      results.push({
        key: normalized,
        namespace: ns,
        fileName,
        sizeBytes: entry.sizeBytes,
        lastModifiedAt: entry.lastModifiedAt,
        contentType: guessContentType(normalized),
        publicUrl: getPublicMediaUrl(normalized),
      });
    }

    if (!parsed.nextContinuationToken) break;
    continuationToken = parsed.nextContinuationToken;
  }

  return results;
}

export function listLocalMediaObjects(options?: {
  namespace?: StorageNamespace;
}): StoredMediaObject[] {
  const uploadsRoot = getUploadsRootDir();
  const namespaces = options?.namespace ? [options.namespace] : ALLOWED_STORAGE_NAMESPACES;
  const items: StoredMediaObject[] = [];

  for (const ns of namespaces) {
    const nsDir = join(uploadsRoot, ns);
    if (!existsSync(nsDir)) continue;
    for (const entry of readdirSync(nsDir)) {
      const fullPath = join(nsDir, entry);
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        const key = normalizeStorageKey(`${ns}/${entry}`);
        items.push({
          key,
          namespace: ns,
          fileName: entry,
          sizeBytes: st.size,
          lastModifiedAt: st.mtime.toISOString(),
          contentType: guessContentType(key),
          publicUrl: getPublicMediaUrl(key),
        });
      } catch {
        // Ignore transient or invalid files
      }
    }
  }

  items.sort((a, b) => b.lastModifiedAt.localeCompare(a.lastModifiedAt));
  return items;
}

export async function listMediaObjects(options?: {
  namespace?: StorageNamespace;
}): Promise<StoredMediaObject[]> {
  const byKey = new Map<string, StoredMediaObject>();
  for (const localItem of listLocalMediaObjects(options)) {
    byKey.set(localItem.key, localItem);
  }

  const s3 = getS3Config();
  if (s3) {
    const namespaces = options?.namespace ? [options.namespace] : ALLOWED_STORAGE_NAMESPACES;
    const remoteLists = await Promise.all(
      namespaces.map((ns) => listS3NamespaceObjects(s3, ns).catch(() => [])),
    );
    for (const list of remoteLists) {
      for (const remoteItem of list) {
        byKey.set(remoteItem.key, remoteItem);
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) =>
    b.lastModifiedAt.localeCompare(a.lastModifiedAt),
  );
}

export function getLocalStorageStats(): {
  storageMode: StorageMode;
  dataDir: string;
  totalBytes: number;
  byNamespace: Record<string, { files: number; bytes: number }>;
} {
  const uploadsRoot = getUploadsRootDir();
  const byNamespace: Record<string, { files: number; bytes: number }> = {};
  let totalBytes = 0;

  for (const ns of ALLOWED_STORAGE_NAMESPACES) {
    const nsDir = join(uploadsRoot, ns);
    let files = 0;
    let bytes = 0;
    if (existsSync(nsDir)) {
      for (const entry of readdirSync(nsDir)) {
        try {
          const st = statSync(join(nsDir, entry));
          if (st.isFile()) {
            files++;
            bytes += st.size;
          }
        } catch {
          // Ignore transient files
        }
      }
    }
    byNamespace[ns] = { files, bytes };
    totalBytes += bytes;
  }

  return {
    storageMode: getStorageMode(),
    dataDir: getSocialDataDir(),
    totalBytes,
    byNamespace,
  };
}

export function buildStorageStatsFromObjects(objects: StoredMediaObject[]): {
  storageMode: StorageMode;
  dataDir: string;
  totalBytes: number;
  byNamespace: Record<string, { files: number; bytes: number }>;
} {
  const byNamespace: Record<string, { files: number; bytes: number }> = {};
  for (const ns of ALLOWED_STORAGE_NAMESPACES) {
    byNamespace[ns] = { files: 0, bytes: 0 };
  }
  let totalBytes = 0;
  for (const item of objects) {
    const bucket = byNamespace[item.namespace] ?? { files: 0, bytes: 0 };
    bucket.files += 1;
    bucket.bytes += item.sizeBytes;
    byNamespace[item.namespace] = bucket;
    totalBytes += item.sizeBytes;
  }

  return {
    storageMode: getStorageMode(),
    dataDir: getSocialDataDir(),
    totalBytes,
    byNamespace,
  };
}

export async function getMediaStorageStats(): Promise<{
  storageMode: StorageMode;
  dataDir: string;
  totalBytes: number;
  byNamespace: Record<string, { files: number; bytes: number }>;
}> {
  if (!getS3Config()) {
    return getLocalStorageStats();
  }
  try {
    const objects = await listMediaObjects();
    return buildStorageStatsFromObjects(objects);
  } catch {
    return getLocalStorageStats();
  }
}
