import { createFileRoute } from "@tanstack/react-router";
import { getStudioBuildId, STUDIO_BUILD_HEADER } from "#/lib/studio-version";
import { resolveWorkerMode } from "#/server/jobs.server";

const STARTED_AT_MS = Date.now();

export function handleHealthzGet(): Response {
  const buildId = getStudioBuildId();
  return Response.json(
    {
      ok: true,
      service: "studio",
      buildId,
      workerMode: resolveWorkerMode(),
      uptimeSec: Math.round((Date.now() - STARTED_AT_MS) / 1000),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        [STUDIO_BUILD_HEADER]: buildId,
      },
    },
  );
}

export const Route = createFileRoute("/api/healthz")({
  server: {
    handlers: {
      GET: async () => handleHealthzGet(),
    },
  },
});
