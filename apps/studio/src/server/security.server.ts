import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { lookup } from "node:dns/promises";
import { unlinkSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join, resolve, sep } from "node:path";
import { getScratchDir, getUploadsRootDir, normalizeStorageKey } from "./media-storage.server";

// ============================================================================
// 1. Secret Envelope Encryption (AES-256-GCM) for OAuth Tokens at Rest
// ============================================================================

const ENCRYPTED_PREFIX = "enc:v1:";

function resolveSecretKeyMaterial(purpose: "token-encryption" | "media-signing"): Buffer {
  const configured =
    purpose === "token-encryption"
      ? process.env.TOKEN_ENCRYPTION_KEY?.trim() || process.env.BETTER_AUTH_SECRET?.trim()
      : process.env.MEDIA_SIGNING_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim();

  if (configured) {
    return createHash("sha256")
      .update(`studio:${purpose}:${configured}`, "utf8")
      .digest();
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `Missing required security key (${purpose === "token-encryption" ? "TOKEN_ENCRYPTION_KEY or BETTER_AUTH_SECRET" : "MEDIA_SIGNING_SECRET or BETTER_AUTH_SECRET"}) in production.`,
    );
  }

  return createHash("sha256")
    .update(`studio:dev-only:${purpose}`, "utf8")
    .digest();
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith(ENCRYPTED_PREFIX));
}

export function encryptSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith(ENCRYPTED_PREFIX)) return trimmed;

  const key = resolveSecretKeyMaterial("token-encryption");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

export function encryptOptionalSecret(plaintext: string | null | undefined): string | null {
  const trimmed = plaintext?.trim();
  if (!trimmed) return null;
  return encryptSecret(trimmed);
}

/**
 * Decrypts AES-256-GCM envelope-encrypted secrets.
 * Transparently passes through legacy plaintext values so existing DB records
 * continue working seamlessly until re-encrypted on next write/refresh.
 */
export function decryptSecret(stored: string): string {
  const trimmed = stored.trim();
  if (!trimmed) return "";
  if (!trimmed.startsWith(ENCRYPTED_PREFIX)) {
    return trimmed;
  }

  const parts = trimmed.slice(ENCRYPTED_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted secret envelope");
  }

  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64!, "base64url");
  const tag = Buffer.from(tagB64!, "base64url");
  const ciphertext = Buffer.from(dataB64!, "base64url");

  const key = resolveSecretKeyMaterial("token-encryption");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function decryptOptionalSecret(stored: string | null | undefined): string | null {
  if (!stored || !stored.trim()) return null;
  return decryptSecret(stored);
}

// ============================================================================
// 2. Signed Media URLs (HMAC-SHA256) for External Platform Ingestion
// ============================================================================

const DEFAULT_SIGNED_MEDIA_TTL_SEC = 2 * 60 * 60; // 2 hours

function computeMediaSignature(key: string, expiresAtSec: number): string {
  const signingKey = resolveSecretKeyMaterial("media-signing");
  return createHmac("sha256", signingKey)
    .update(`${key}:${expiresAtSec}`, "utf8")
    .digest("base64url");
}

/**
 * Attaches a short-lived HMAC signature (`?exp=...&sig=...`) to `/api/socials/media/<key>` URLs
 * so trusted external consumers (e.g., Meta Graph API fetching a Reel/Story) can read a specific
 * render without opening the entire media endpoint to the public internet.
 */
export function signMediaUrl(
  rawUrlOrKey: string,
  ttlSeconds = DEFAULT_SIGNED_MEDIA_TTL_SEC,
): string {
  const trimmed = rawUrlOrKey.trim();
  if (!trimmed) return trimmed;

  const isAbsoluteHttp = /^https?:\/\//i.test(trimmed);
  let pathname: string;
  let parsedUrl: URL | null = null;

  if (isAbsoluteHttp) {
    parsedUrl = new URL(trimmed);
    pathname = parsedUrl.pathname;
  } else {
    pathname = trimmed.startsWith("/api/socials/media/")
      ? trimmed.split("?")[0]!
      : `/api/socials/media/${normalizeStorageKey(trimmed)}`;
  }

  if (!pathname.startsWith("/api/socials/media/")) {
    return trimmed;
  }

  const key = normalizeStorageKey(pathname);
  const exp = Math.floor(Date.now() / 1000) + Math.max(30, Math.round(ttlSeconds));
  const sig = computeMediaSignature(key, exp);

  if (parsedUrl) {
    parsedUrl.searchParams.set("exp", String(exp));
    parsedUrl.searchParams.set("sig", sig);
    return parsedUrl.toString();
  }

  return `/api/socials/media/${key}?exp=${exp}&sig=${sig}`;
}

export function verifySignedMediaRequest(request: Request, normalizedKey: string): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }

  const rawExp = url.searchParams.get("exp");
  const rawSig = url.searchParams.get("sig");
  if (!rawExp || !rawSig) return false;

  const exp = Number.parseInt(rawExp, 10);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }

  const expected = computeMediaSignature(normalizedKey, exp);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(rawSig, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ============================================================================
// 3. SSRF-Safe External Fetch & Local Path Containment
// ============================================================================

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, 127/8
  if (a === 169 && b === 254) return true; // Link-local & AWS/GCP/Azure metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  const version = isIP(normalized);
  if (version === 4) return isPrivateOrReservedIpv4(normalized);
  if (version === 6) {
    if (normalized === "::1" || normalized === "::") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA fc00::/7
    if (
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb")
    ) {
      return true; // Link-local fe80::/10
    }
    if (normalized.startsWith("::ffff:")) {
      const mappedV4 = normalized.slice(7);
      if (isIP(mappedV4) === 4) return isPrivateOrReservedIpv4(mappedV4);
    }
    return false;
  }
  return true;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid external URL");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Blocked unsupported URL protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error(`Blocked internal hostname: ${host}`);
  }

  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked private/reserved IP address: ${host}`);
    }
    return parsed;
  }

  const records = await lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error(`Could not resolve hostname: ${host}`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`Blocked private/reserved DNS target for ${host}`);
    }
  }

  return parsed;
}

export async function safeExternalFetchBuffer(
  rawUrl: string,
  options?: { timeoutMs?: number; maxBytes?: number },
): Promise<{ buffer: Uint8Array; contentType: string | null }> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const maxBytes = options?.maxBytes ?? 25 * 1024 * 1024;
  const parsed = await assertSafeExternalUrl(rawUrl);

  const res = await fetch(parsed.toString(), {
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`External URL redirected without Location header (${res.status})`);
    }
    const nextUrl = new URL(location, parsed).toString();
    await assertSafeExternalUrl(nextUrl);
    const redirected = await fetch(nextUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!redirected.ok) {
      throw new Error(`External fetch failed (${redirected.status})`);
    }
    return {
      buffer: await readStreamWithLimit(redirected.body, maxBytes),
      contentType: redirected.headers.get("content-type"),
    };
  }

  if (!res.ok) {
    throw new Error(`External fetch failed (${res.status})`);
  }

  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`External payload exceeds limit (${maxBytes} bytes)`);
  }

  return {
    buffer: await readStreamWithLimit(res.body, maxBytes),
    contentType: res.headers.get("content-type"),
  };
}

export async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Payload size limit exceeded").catch(() => {});
        throw new Error(`Payload exceeds maximum allowed size of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Verifies that a local file path resides strictly inside one of the app's
 * managed storage directories (uploads or scratch) to prevent arbitrary file reads.
 */
export function isWithinManagedMediaDirs(candidatePath: string): boolean {
  const resolvedCandidate = resolve(candidatePath);
  const allowedRoots = [resolve(getUploadsRootDir()), resolve(getScratchDir())];
  return allowedRoots.some(
    (root) => resolvedCandidate === root || resolvedCandidate.startsWith(`${root}${sep}`),
  );
}

// ============================================================================
// 4. Safe FFmpeg drawtext File Helper (Prevents Filtergraph Injection)
// ============================================================================

/**
 * Formats an OS file path for safe inclusion inside an FFmpeg single-quoted
 * filter option (e.g. `textfile='...'` or `fontfile='...'`) on Windows & Linux.
 */
export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replaceAll("\\", "/")
    .replaceAll(":", "\\:")
    .replaceAll("'", "\\'");
}

/**
 * Writes untrusted overlay text to a UUID temp file in the scratch directory and
 * returns a safe `textfile='<path>':expansion=none` drawtext option fragment.
 * This completely eliminates FFmpeg filtergraph injection (such as breaking out
 * of single-quoted `text='...'` to inject `:textfile=/etc/passwd`).
 */
export function createSafeDrawtextFileArg(
  rawText: string,
  tempFilesCollector?: string[],
): { arg: string; filePath: string } {
  const clean = rawText.replace(/[\r\n\0]+/g, " ").trim();
  const filePath = join(getScratchDir(), `drawtext-${randomUUID()}.txt`);
  writeFileSync(filePath, clean, "utf8");
  tempFilesCollector?.push(filePath);
  return {
    arg: `textfile='${escapeFfmpegFilterPath(filePath)}':expansion=none`,
    filePath,
  };
}

export function cleanupTempFiles(paths: string[]): void {
  for (const filePath of paths) {
    try {
      unlinkSync(filePath);
    } catch {
      // ignore already-removed temp files
    }
  }
}
