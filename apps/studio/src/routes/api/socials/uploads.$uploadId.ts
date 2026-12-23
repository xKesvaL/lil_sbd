import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { MAX_UPLOAD_CHUNK_BYTES } from "#/lib/upload-policy";
import {
  abortUploadSession,
  appendUploadChunk,
  finalizeUploadSession,
  getUploadSessionStatus,
  uploadErrorToResponse,
} from "#/server/media-upload.server";
import { readStreamWithLimit } from "#/server/security.server";

async function requireUserId(request: Request): Promise<string | null> {
  await ensureSchemaInitialized();
  const session = await auth.api.getSession({ headers: request.headers });
  return session?.user?.id ?? null;
}

const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });

/**
 * Chunked upload session endpoint.
 * - GET     status + server-side optimization progress
 * - PUT     append one raw binary chunk (`x-chunk-offset` header)
 * - POST    finalize (200 ready, or 202 while FFmpeg optimizes on the server)
 * - DELETE  abort and remove staged data
 */
export const Route = createFileRoute("/api/socials/uploads/$uploadId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const userId = await requireUserId(request);
        if (!userId) return unauthorized();
        try {
          return Response.json(getUploadSessionStatus(userId, params.uploadId));
        } catch (err) {
          return uploadErrorToResponse(err, "Could not read upload status");
        }
      },

      PUT: async ({ request, params }) => {
        const userId = await requireUserId(request);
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
            chunk = await readStreamWithLimit(request.body, MAX_UPLOAD_CHUNK_BYTES);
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

      POST: async ({ request, params }) => {
        const userId = await requireUserId(request);
        if (!userId) return unauthorized();
        try {
          const res = await finalizeUploadSession(userId, params.uploadId);
          return Response.json(res, { status: res.status === "processing" ? 202 : 200 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not finish upload");
        }
      },

      DELETE: async ({ request, params }) => {
        const userId = await requireUserId(request);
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
