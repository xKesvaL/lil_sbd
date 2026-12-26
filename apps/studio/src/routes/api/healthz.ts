import { createFileRoute } from "@tanstack/react-router";
import { resolveWorkerMode } from "#/server/jobs.server";

declare const __STUDIO_BUILD_ID__: string | undefined;

const STARTED_AT_MS = Date.now();
const STUDIO_BUILD_ID = typeof __STUDIO_BUILD_ID__ === "string" ? __STUDIO_BUILD_ID__ : "dev";

export function handleHealthzGet(): Response {
  return Response.json(
    {
      ok: true,
      service: "studio",
      buildId: STUDIO_BUILD_ID,
      workerMode: resolveWorkerMode(),
      uptimeSec: Math.round((Date.now() - STARTED_AT_MS) / 1000),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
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
