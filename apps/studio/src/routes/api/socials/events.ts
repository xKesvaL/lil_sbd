import { createFileRoute } from "@tanstack/react-router";
import { auth } from "@lilsbd/auth";
import { createWorkspaceEventStreamResponse } from "#/server/realtime.server";
import { ensureWorkspaceContext, readActiveWorkspaceCookie } from "#/server/workspaces.server";

export async function handleStudioEventsGet(request: Request): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const requestedWorkspaceId = readActiveWorkspaceCookie(request.headers);
  const ctx = await ensureWorkspaceContext(
    session.user.id,
    { name: session.user.name, email: session.user.email },
    requestedWorkspaceId,
  );

  return createWorkspaceEventStreamResponse({
    userId: session.user.id,
    workspaceId: ctx.workspace.id,
    signal: request.signal,
  });
}

export const Route = createFileRoute("/api/socials/events")({
  server: {
    handlers: {
      GET: async ({ request }) => handleStudioEventsGet(request),
    },
  },
});
