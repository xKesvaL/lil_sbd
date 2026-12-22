import { createFileRoute } from "@tanstack/react-router";
import { eq, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { backgroundJobs } from "@lilsbd/db/schema";
import { resolveWorkerMode } from "#/server/jobs.server";
import { getStorageMode, isDirectS3MultipartSupported } from "#/server/media-storage.server";

export async function handleReadyzGet(): Promise<Response> {
  const started = Date.now();
  try {
    await ensureSchemaInitialized();
    await db.execute(sql`SELECT 1`);

    const [queuedRow, runningRow] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)` })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, "queued")),
      db
        .select({ count: sql<number>`count(*)` })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, "running")),
    ]);

    return Response.json(
      {
        ok: true,
        dbLatencyMs: Date.now() - started,
        storageMode: getStorageMode(),
        directS3Multipart: isDirectS3MultipartSupported(),
        workerMode: resolveWorkerMode(),
        queue: {
          queued: Number(queuedRow[0]?.count ?? 0) || 0,
          running: Number(runningRow[0]?.count ?? 0) || 0,
        },
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Database readiness check failed",
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}

export const Route = createFileRoute("/api/readyz")({
  server: {
    handlers: {
      GET: async () => handleReadyzGet(),
    },
  },
});
