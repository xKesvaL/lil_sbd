import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { ONESHOT_UPLOAD_MAX_BYTES } from "#/lib/upload-policy";
import { ingestOneShotUpload, uploadErrorToResponse } from "#/server/media-upload.server";
import { readStreamWithLimit } from "#/server/security.server";
import { ensureWorkspaceContext, readActiveWorkspaceCookie } from "#/server/workspaces.server";

function decodeUploadMetaHeader(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const jsonStr = Buffer.from(raw.trim(), "base64").toString("utf8");
    const parsed = JSON.parse(jsonStr) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Single-request atomic upload + finalize endpoint for files <= 12 MB.
 * Eliminates init + multi-chunk PUTs + finalize HTTP round-trips.
 */
export const Route = createFileRoute("/api/socials/upload-oneshot")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSchemaInitialized();
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session?.user) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        try {
          const declaredLength = Number(request.headers.get("content-length") ?? "0");
          if (declaredLength > ONESHOT_UPLOAD_MAX_BYTES) {
            return Response.json({ error: "File exceeds single-shot limit" }, { status: 413 });
          }

          const meta = decodeUploadMetaHeader(request.headers.get("x-upload-meta"));
          if (!meta) {
            return Response.json(
              { error: "Missing or invalid x-upload-meta header" },
              { status: 400 },
            );
          }

          const [wsCtx, bytes] = await Promise.all([
            ensureWorkspaceContext(
              session.user.id,
              session.user,
              readActiveWorkspaceCookie(request.headers),
            ),
            readStreamWithLimit(request.body, ONESHOT_UPLOAD_MAX_BYTES),
          ]);

          const vault =
            meta.vault && typeof meta.vault === "object"
              ? (meta.vault as Record<string, unknown>)
              : null;

          const result = await ingestOneShotUpload(session.user.id, {
            workspaceId: wsCtx.workspace.id,
            purpose: meta.purpose,
            fileName: meta.fileName,
            mimeType: meta.mimeType,
            clientDurationSec: meta.clientDurationSec,
            optimizedOnDevice: meta.optimizedOnDevice,
            syncTrackId: meta.syncTrackId,
            vault,
            bytes,
          });

          return Response.json(
            { ...result, oneShot: true },
            { status: result.status === "processing" ? 202 : 200 },
          );
        } catch (err) {
          return uploadErrorToResponse(err, "Single-shot upload failed");
        }
      },
    },
  },
});
