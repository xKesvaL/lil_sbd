import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { isUploadPurpose } from "#/lib/upload-policy";
import { completeDirectMultipartUpload } from "#/server/direct-upload.server";
import { uploadErrorToResponse } from "#/server/media-upload.server";
import { ensureWorkspaceContext, readActiveWorkspaceCookie } from "#/server/workspaces.server";

export const Route = createFileRoute("/api/socials/uploads/presign-complete")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSchemaInitialized();
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session?.user) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        try {
          const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
          if (!body || typeof body.objectId !== "string" || !isUploadPurpose(body.purpose)) {
            return Response.json({ error: "Invalid completion payload" }, { status: 400 });
          }
          const rawParts = Array.isArray(body.parts) ? body.parts : [];
          const parts = rawParts
            .filter(
              (p): p is { partNumber: number; etag: string } =>
                Boolean(p) &&
                typeof p === "object" &&
                typeof (p as { partNumber?: unknown }).partNumber === "number" &&
                typeof (p as { etag?: unknown }).etag === "string",
            )
            .map((p) => ({ partNumber: p.partNumber, etag: p.etag }));

          const isSinglePut = body.singlePut === true;
          if (!isSinglePut && parts.length === 0) {
            return Response.json({ error: "At least one uploaded part is required" }, { status: 400 });
          }

          const wsCtx = await ensureWorkspaceContext(
            session.user.id,
            session.user,
            readActiveWorkspaceCookie(request.headers),
          );

          const result = await completeDirectMultipartUpload({
            userId: session.user.id,
            organizationId: wsCtx.organization.id,
            workspaceId: wsCtx.workspace.id,
            objectId: body.objectId,
            purpose: body.purpose,
            parts,
            clientDurationSec:
              typeof body.clientDurationSec === "number" ? body.clientDurationSec : null,
            width: typeof body.width === "number" ? body.width : null,
            height: typeof body.height === "number" ? body.height : null,
            sha256: typeof body.sha256 === "string" ? body.sha256 : null,
            vault:
              body.vault && typeof body.vault === "object"
                ? (body.vault as Record<string, unknown>)
                : null,
          });

          return Response.json({ status: "ready", result }, { status: 200 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not complete direct upload");
        }
      },
    },
  },
});
