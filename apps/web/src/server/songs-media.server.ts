import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

const SAFE_SONG_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

export function resolveSongsDirectory(): string {
  const configured = process.env.SONGS_DIR?.trim();
  if (configured && existsSync(configured)) {
    return resolve(configured);
  }

  const cwd = process.cwd();
  const candidates = [
    resolve(cwd, "media", "songs"),
    resolve(cwd, "apps", "web", "media", "songs"),
    resolve(cwd, "public", "songs"),
    resolve(cwd, "apps", "web", "public", "songs"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0]!;
}

export function sanitizeSongFileName(rawSplat: string): string | null {
  let decoded = rawSplat.trim();
  if (!decoded) return null;

  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return null;
  }

  decoded = decoded.replace(/^\/+/, "");
  if (
    !decoded ||
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("\0") ||
    decoded.includes("..") ||
    decoded.startsWith(".") ||
    !SAFE_SONG_FILENAME_RE.test(decoded)
  ) {
    return null;
  }

  const ext = extname(decoded).toLowerCase();
  if (!(ext in AUDIO_MIME_BY_EXT)) {
    return null;
  }

  return decoded;
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | "invalid" | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;

  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) return "invalid";

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return "invalid";
    start = Math.max(0, totalSize - suffixLen);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return "invalid";
  const clampedEnd = Math.min(end, totalSize - 1);
  if (start < 0 || start > clampedEnd || start >= totalSize) {
    return "invalid";
  }

  return { start, end: clampedEnd };
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  return trimmed
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => candidate === etag || candidate === `W/${etag}`);
}

export async function handleSongAssetRequest(
  request: Request,
  rawSplat: string,
  songsDir = resolveSongsDirectory(),
): Promise<Response> {
  const fileName = sanitizeSongFileName(rawSplat);
  if (!fileName) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const resolvedDir = resolve(songsDir);
  const fullPath = resolve(resolvedDir, fileName);
  if (!fullPath.startsWith(`${resolvedDir}${sep}`) || !existsSync(fullPath)) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const stat = statSync(fullPath);
  if (!stat.isFile()) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const totalSize = stat.size;
  const ext = extname(fileName).toLowerCase();
  const contentType = AUDIO_MIME_BY_EXT[ext] ?? "application/octet-stream";
  const etag = `"${totalSize.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();
  const isHead = request.method === "HEAD";

  const commonHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: etag,
    "Last-Modified": lastModified,
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: commonHeaders });
  }

  const rangeHeader = request.headers.get("range");
  const ifRange = request.headers.get("if-range");
  const canApplyRange = !ifRange || ifRange === etag || ifRange === lastModified;

  if (rangeHeader && canApplyRange && totalSize > 0) {
    const parsedRange = parseByteRange(rangeHeader, totalSize);
    if (parsedRange === "invalid") {
      return new Response("Range Not Satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${totalSize}`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (parsedRange) {
      const { start, end } = parsedRange;
      const chunkSize = end - start + 1;
      const headers = {
        ...commonHeaders,
        "Content-Range": `bytes ${start}-${end}/${totalSize}`,
        "Content-Length": String(chunkSize),
      };

      if (isHead) {
        return new Response(null, { status: 206, headers });
      }

      const webStream = Readable.toWeb(createReadStream(fullPath, { start, end })) as ReadableStream<Uint8Array>;
      return new Response(webStream, { status: 206, headers });
    }
  }

  const headers = {
    ...commonHeaders,
    "Content-Length": String(totalSize),
  };

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }

  const webStream = Readable.toWeb(createReadStream(fullPath)) as ReadableStream<Uint8Array>;
  return new Response(webStream, { status: 200, headers });
}
