import { createReadStream, existsSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { createFileRoute } from "@tanstack/react-router";
import { eq, or } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  mediaObjects,
  socialBrollClips,
  socialPosts,
  socialRawClips,
} from "@lilsbd/db/schema";
import { auth } from "@lilsbd/auth";
import {
  guessContentType,
  normalizeStorageKey,
  readMediaBuffer,
  resolveLocalMediaPath,
} from "#/server/media-storage.server";
import { resolveNormalizedMediaKey } from "#/server/media-upload.server";
import { verifySignedMediaRequest } from "#/server/security.server";

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | "invalid" | null {
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!match) return null;

  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) return "invalid";

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix range: bytes=-500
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

/**
 * Checks whether a storage key is explicitly referenced by a DIFFERENT tenant.
 * Prevents authenticated User A from reading User B's private media even if they guess a key.
 */
async function isOwnedByAnotherUser(key: string, currentUserId: string): Promise<boolean> {
  const mediaUrl = `/api/socials/media/${key}`;
  const [mediaObjRows, rawRows, brollRows, postRows, catalogRows] = await Promise.all([
    db
      .select({ userId: mediaObjects.userId })
      .from(mediaObjects)
      .where(eq(mediaObjects.storageKey, key))
      .limit(5),
    db
      .select({ userId: socialRawClips.userId })
      .from(socialRawClips)
      .where(eq(socialRawClips.storageKey, key))
      .limit(5),
    db
      .select({ userId: socialBrollClips.userId })
      .from(socialBrollClips)
      .where(or(eq(socialBrollClips.storageKey, key), eq(socialBrollClips.thumbnailUrl, mediaUrl)))
      .limit(5),
    db
      .select({ userId: socialPosts.userId })
      .from(socialPosts)
      .where(or(eq(socialPosts.videoUrl, mediaUrl), eq(socialPosts.thumbnailUrl, mediaUrl)))
      .limit(5),
    db
      .select({ userId: artistCatalogItems.userId })
      .from(artistCatalogItems)
      .where(
        or(
          eq(artistCatalogItems.masterAudioPath, key),
          eq(artistCatalogItems.audioPreviewUrl, mediaUrl),
          eq(artistCatalogItems.artworkUrl, mediaUrl),
        ),
      )
      .limit(5),
  ]);

  for (const rows of [mediaObjRows, rawRows, brollRows, postRows, catalogRows]) {
    if (rows.length > 0 && !rows.some((r) => r.userId === currentUserId)) {
      return true;
    }
  }
  return false;
}

export async function handleSocialMediaGet(
  request: Request,
  rawSplat: string,
): Promise<Response> {
  if (!rawSplat) {
    return new Response("Not Found", { status: 404 });
  }

  let key: string;
  try {
    key = normalizeStorageKey(rawSplat);
  } catch {
    return new Response("Invalid media path", { status: 400 });
  }

  const hasValidSignature = verifySignedMediaRequest(request, key);
  if (!hasValidSignature) {
    await ensureSchemaInitialized();
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user?.id) {
      return new Response("Unauthorized", {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (await isOwnedByAnotherUser(key, session.user.id)) {
      return new Response("Forbidden", {
        status: 403,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
  }

  let resolvedKey = key;
  let fullPath = resolveLocalMediaPath(resolvedKey);
  if (!existsSync(fullPath)) {
    const swapped = resolveNormalizedMediaKey(resolvedKey);
    if (swapped !== resolvedKey) {
      try {
        resolvedKey = normalizeStorageKey(swapped);
        fullPath = resolveLocalMediaPath(resolvedKey);
      } catch {
        // Keep original key if normalization fails
      }
    }
  }
  const contentType = guessContentType(resolvedKey);
  const isHead = request.method.toUpperCase() === "HEAD";
  const commonHeaders = {
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  };

  if (existsSync(fullPath)) {
    const stat = statSync(fullPath);
    const totalSize = stat.size;
    const rangeHeader = request.headers.get("range");

    if (rangeHeader) {
      const parsedRange = parseByteRange(rangeHeader, totalSize);
      if (parsedRange === "invalid") {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: {
            "Content-Range": `bytes */${totalSize}`,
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
        if (isHead) return new Response(null, { status: 206, headers });

        const nodeStream = createReadStream(fullPath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
        return new Response(webStream, { status: 206, headers });
      }
    }

    const headers = {
      ...commonHeaders,
      "Content-Length": String(totalSize),
    };
    if (isHead) return new Response(null, { status: 200, headers });

    const nodeStream = createReadStream(fullPath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, { status: 200, headers });
  }

  // Fallback: proxy from S3/R2 with full HTTP Range support
  try {
    const buffer = await readMediaBuffer(resolvedKey);
    const totalSize = buffer.byteLength;
    const rangeHeader = request.headers.get("range");

    if (rangeHeader) {
      const parsedRange = parseByteRange(rangeHeader, totalSize);
      if (parsedRange === "invalid") {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: {
            "Content-Range": `bytes */${totalSize}`,
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      if (parsedRange) {
        const { start, end } = parsedRange;
        const slice = buffer.subarray(start, end + 1);
        const headers = {
          ...commonHeaders,
          "Content-Range": `bytes ${start}-${end}/${totalSize}`,
          "Content-Length": String(slice.byteLength),
        };
        return new Response(isHead ? null : Buffer.from(slice), { status: 206, headers });
      }
    }

    const headers = {
      ...commonHeaders,
      "Content-Length": String(totalSize),
    };
    return new Response(isHead ? null : Buffer.from(buffer), { status: 200, headers });
  } catch {
    return new Response("Not Found", { status: 404 });
  }
}

export const Route = createFileRoute("/api/socials/media/$")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handleSocialMediaGet(request, params._splat || ""),
      HEAD: async ({ request, params }) => handleSocialMediaGet(request, params._splat || ""),
    },
  },
});
