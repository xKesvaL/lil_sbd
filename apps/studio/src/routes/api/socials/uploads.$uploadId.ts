import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { MAX_UPLOAD_CHUNK_BYTES } from "#/lib/upload-policy";
import {
  abortUploadSession,
  appendUploadChunk,
  declareUploadSize,
  finalizeUploadSession,
  getUploadSessionStatus,
  uploadErrorToResponse,
  verifyUploadSessionToken,
} from "#/server/media-upload.server";
import { readStreamWithLimit } from "#/server/security.server";

async function requireUserId(request: Request, uploadId?: string): Promise<string | null> {
  // Fast path: zero-DB HMAC session token issued at /api/socials/uploads/init
  if (uploadId) {
    const token = request.headers.get("x-upload-token");
    const verified = verifyUploadSessionToken(token, uploadId);
    if (verified) return verified.userId;
  }
  await ensureSchemaInitialized();
  const session = await auth.api.getSession({ headers: request.headers });
  return session?.user?.id ?? null;
}

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });

/**
 * Fast request body reader with pre-allocated buffer when Content-Length is known
 * (avoids chunk-array accumulation and double-copying on every 4-16 MB chunk).
 */
async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declaredRaw = request.headers.get("content-length");
  const declaredLength = declaredRaw ? Number(declaredRaw) : 0;
  if (declaredLength > maxBytes) {
    throw new Error(`Payload exceeds maximum allowed size of ${maxBytes} bytes`);
  }
  if (declaredLength > 0 && Number.isFinite(declaredLength) && request.body) {
    const buf = new Uint8Array(declaredLength);
    const reader = request.body.getReader();
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (offset + value.byteLength > maxBytes) {
          await reader.cancel("Payload size limit exceeded").catch(() => {});
          throw new Error(`Payload exceeds maximum allowed size of ${maxBytes} bytes`);
        }
        if (offset + value.byteLength <= buf.byteLength) {
          buf.set(value, offset);
          offset += value.byteLength;
        } else {
          // Content-Length under-reported; fall back gracefully
          const grown = new Uint8Array(offset + value.byteLength);
          grown.set(buf.subarray(0, offset), 0);
          grown.set(value, offset);
          return grown;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return offset === buf.byteLength ? buf : buf.subarray(0, offset);
  }
  return readStreamWithLimit(request.body, maxBytes);
}

/**
 * Chunked upload session endpoint.
 * - GET     status + server-side optimization progress
 * - PUT     append one raw binary chunk (`x-chunk-offset`, optional `x-chunk-mode: parallel`, `x-upload-token`)
 * - PATCH   declare `{ totalSize }` for a session opened while the file was still being compressed
 * - POST    finalize (200 ready, or 202 while FFmpeg optimizes on the server; accepts optional `{ finalTotalSize }`)
 * - DELETE  abort and remove staged data
 */
export const Route = createFileRoute("/api/socials/uploads/$uploadId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const userId = await requireUserId(request, params.uploadId);
        if (!userId) return unauthorized();
        try {
          return Response.json(getUploadSessionStatus(userId, params.uploadId));
        } catch (err) {
          return uploadErrorToResponse(err, "Could not read upload status");
        }
      },

      PUT: async ({ request, params }) => {
        const userId = await requireUserId(request, params.uploadId);
        if (!userId) return unauthorized();
        try {
          const declaredLength = Number(request.headers.get("content-length") ?? "0");
          if (declaredLength > MAX_UPLOAD_CHUNK_BYTES) {
            return Response.json({ error: "Chunk too large" }, { status: 413 });
          }
          const offset = Number(request.headers.get("x-chunk-offset"));
          const allowOutOfOrder =
            request.headers.get("x-chunk-mode")?.trim().toLowerCase() === "parallel";
          let chunk: Uint8Array;
          try {
            chunk = await readBoundedBody(request, MAX_UPLOAD_CHUNK_BYTES);
          } catch (readErr) {
            const msg = readErr instanceof Error ? readErr.message : "";
            if (msg.includes("exceeds maximum allowed size")) {
              return Response.json({ error: "Chunk too large" }, { status: 413 });
            }
            return Response.json(
              { error: "Upload stream interrupted before chunk finished" },
              { status: 408 },
            );
          }
          const res = await appendUploadChunk(userId, params.uploadId, offset, chunk, {
            allowOutOfOrder,
          });
          return Response.json(res);
        } catch (err) {
          return uploadErrorToResponse(err, "Chunk upload failed");
        }
      },

      PATCH: async ({ request, params }) => {
        const userId = await requireUserId(request, params.uploadId);
        if (!userId) return unauthorized();
        try {
          const body = (await request.json().catch(() => null)) as { totalSize?: unknown } | null;
          return Response.json(
            declareUploadSize(userId, params.uploadId, Number(body?.totalSize)),
          );
        } catch (err) {
          return uploadErrorToResponse(err, "Could not set the file size");
        }
      },

      POST: async ({ request, params }) => {
        const userId = await requireUserId(request, params.uploadId);
        if (!userId) return unauthorized();
        try {
          let finalTotalSize: number | null = null;
          let waitForNormalization = false;
          const ct = request.headers.get("content-type") ?? "";
          if (ct.includes("application/json")) {
            const body = (await request.json().catch(() => null)) as {
              finalTotalSize?: unknown;
              waitForNormalization?: unknown;
            } | null;
            if (body && typeof body.finalTotalSize === "number") {
              finalTotalSize = body.finalTotalSize;
            }
            if (body && body.waitForNormalization === true) {
              waitForNormalization = true;
            }
          }
          const res = await finalizeUploadSession(userId, params.uploadId, {
            finalTotalSize,
            waitForNormalization,
          });
          return Response.json(res, { status: res.status === "processing" ? 202 : 200 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not finish upload");
        }
      },

      DELETE: async ({ request, params }) => {
        const userId = await requireUserId(request, params.uploadId);
        if (!userId) return unauthorized();
        try {
          await abortUploadSession(userId, params.uploadId);
          return new Response(null, { status: 204 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not cancel upload");
        }
      },
    },
  },
});
