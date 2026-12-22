import { timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { eq, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { backgroundJobs } from "@lilsbd/db/schema";
import { renderPrometheusMetrics } from "#/server/observability.server";

function isAuthorizedMetricsRequest(request: Request): boolean {
  const token = process.env.METRICS_TOKEN?.trim() || process.env.CRON_SECRET?.trim() || "";
  if (!token) {
    return process.env.NODE_ENV !== "production";
  }
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ")
    ? header.slice(7).trim()
    : request.headers.get("x-metrics-token")?.trim() ?? "";
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(token, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleMetricsGet(request: Request): Promise<Response> {
  if (!isAuthorizedMetricsRequest(request)) {
    return new Response("Unauthorized\n", { status: 401 });
  }

  let queuedJobs = 0;
  let runningJobs = 0;
  try {
    await ensureSchemaInitialized();
    const [qRow, rRow] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)` })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, "queued")),
      db
        .select({ count: sql<number>`count(*)` })
        .from(backgroundJobs)
        .where(eq(backgroundJobs.status, "running")),
    ]);
    queuedJobs = Number(qRow[0]?.count ?? 0) || 0;
    runningJobs = Number(rRow[0]?.count ?? 0) || 0;
  } catch {
    // Still emit process & HTTP metrics even if DB is temporarily degraded
  }

  const body = renderPrometheusMetrics({ queuedJobs, runningJobs });
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export const Route = createFileRoute("/api/metrics")({
  server: {
    handlers: {
      GET: async ({ request }) => handleMetricsGet(request),
    },
  },
});
