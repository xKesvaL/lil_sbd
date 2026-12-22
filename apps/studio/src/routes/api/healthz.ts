import { createFileRoute } from "@tanstack/react-router";
import { resolveWorkerMode } from "#/server/jobs.server";

const STARTED_AT_MS = Date.now();

export function handleHealthzGet(): Response {
  return Response.json(
    {
      ok: true,
      service: "studio",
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
