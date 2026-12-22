import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { initDirectMultipartUpload } from "#/server/direct-upload.server";
import { uploadErrorToResponse } from "#/server/media-upload.server";
import { ensureWorkspaceContext, readActiveWorkspaceCookie } from "#/server/workspaces.server";

export const Route = createFileRoute("/api/socials/uploads/presign-init")({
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
          if (!body || typeof body !== "object") {
            return Response.json({ error: "Invalid request body" }, { status: 400 });
          }
          const wsCtx = await ensureWorkspaceContext(
            session.user.id,
            session.user,
            readActiveWorkspaceCookie(request.headers),
          );
          const result = await initDirectMultipartUpload({
            userId: session.user.id,
            workspaceId: wsCtx.workspace.id,
            purpose: body.purpose,
            fileName: body.fileName,
            totalSize: body.totalSize,
            mimeType: body.mimeType,
            clientDurationSec: body.clientDurationSec,
          });
          return Response.json(result, { status: 200 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not initialize direct upload");
        }
      },
    },
  },
});
