import { createFileRoute } from "@tanstack/react-router";
import { ensureSchemaInitialized } from "@lilsbd/db";
import { auth } from "@lilsbd/auth";
import { abortDirectMultipartUpload } from "#/server/direct-upload.server";
import { uploadErrorToResponse } from "#/server/media-upload.server";

export const Route = createFileRoute("/api/socials/uploads/presign-abort")({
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
          if (!body || typeof body.objectId !== "string") {
            return Response.json({ error: "Missing objectId" }, { status: 400 });
          }
          const result = await abortDirectMultipartUpload({
            userId: session.user.id,
            objectId: body.objectId,
          });
          return Response.json(result, { status: 200 });
        } catch (err) {
          return uploadErrorToResponse(err, "Could not abort direct upload");
        }
      },
    },
  },
});
