import { randomUUID } from "node:crypto";
import { captureServerPostHogError } from "./posthog.server";

export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: "studio";
  event: string;
  correlationId?: string;
  workspaceId?: string | null;
  userId?: string | null;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

const globalForObs = globalThis as unknown as {
  __lilSbdMetrics?: {
    httpRequestsTotal: Map<string, number>;
    jobCompletedTotal: Map<string, number>;
    webhookDeliveriesTotal: Map<string, number>;
    startedAtMs: number;
  };
  __lilSbdRateLimitBuckets?: Map<string, number[]>;
};

function getMetricsStore() {
  if (!globalForObs.__lilSbdMetrics) {
    globalForObs.__lilSbdMetrics = {
      httpRequestsTotal: new Map(),
      jobCompletedTotal: new Map(),
      webhookDeliveriesTotal: new Map(),
      startedAtMs: Date.now(),
    };
  }
  return globalForObs.__lilSbdMetrics;
}

function getRateLimitStore() {
  if (!globalForObs.__lilSbdRateLimitBuckets) {
    globalForObs.__lilSbdRateLimitBuckets = new Map();
  }
  return globalForObs.__lilSbdRateLimitBuckets;
}

export function createCorrelationId(request?: Request): string {
  const incoming =
    request?.headers.get("x-request-id")?.trim() ||
    request?.headers.get("x-correlation-id")?.trim();
  if (incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return randomUUID();
}

export function logStructuredEvent(
  level: LogLevel,
  event: string,
  details?: {
    correlationId?: string;
    workspaceId?: string | null;
    userId?: string | null;
    durationMs?: number;
    meta?: Record<string, unknown>;
  },
): StructuredLogEntry {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: "studio",
    event,
    ...(details?.correlationId ? { correlationId: details.correlationId } : {}),
    ...(details?.workspaceId ? { workspaceId: details.workspaceId } : {}),
    ...(details?.userId ? { userId: details.userId } : {}),
    ...(typeof details?.durationMs === "number" ? { durationMs: details.durationMs } : {}),
    ...(details?.meta ? { meta: details.meta } : {}),
  };

  if (process.env.VITEST) {
    return entry;
  }

  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
    captureServerPostHogError({
      distinctId: details?.userId,
      workspaceId: details?.workspaceId,
      source: event,
      error:
        typeof details?.meta?.error === "string"
          ? details.meta.error
          : `Server error event: ${event}`,
      properties: {
        correlation_id: details?.correlationId,
        duration_ms: details?.durationMs,
        ...(details?.meta ?? {}),
      },
    });
  } else if (level === "warn") console.warn(line);
  else console.log(line);
  return entry;
}

export function recordHttpMetric(route: string, method: string, status: number): void {
  const store = getMetricsStore();
  const key = `${method.toUpperCase()}|${route}|${status}`;
  store.httpRequestsTotal.set(key, (store.httpRequestsTotal.get(key) ?? 0) + 1);
}

export function recordJobMetric(jobType: string, outcome: "succeeded" | "failed"): void {
  const store = getMetricsStore();
  const key = `${jobType}|${outcome}`;
  store.jobCompletedTotal.set(key, (store.jobCompletedTotal.get(key) ?? 0) + 1);
}

export function recordWebhookDeliveryMetric(eventType: string, success: boolean): void {
  const store = getMetricsStore();
  const key = `${eventType}|${success ? "ok" : "error"}`;
  store.webhookDeliveriesTotal.set(key, (store.webhookDeliveriesTotal.get(key) ?? 0) + 1);
}

function escapePromLabel(val: string): string {
  return val.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");
}

/**
 * Renders Prometheus text exposition format (version 0.0.4) for Grafana/Alertmanager scraping.
 */
export function renderPrometheusMetrics(extra?: {
  queuedJobs?: number;
  runningJobs?: number;
}): string {
  const store = getMetricsStore();
  const uptimeSec = Math.max(0, Math.round((Date.now() - store.startedAtMs) / 1000));
  const mem = process.memoryUsage();

  const lines: string[] = [
    "# HELP studio_process_uptime_seconds Process uptime in seconds.",
    "# TYPE studio_process_uptime_seconds gauge",
    `studio_process_uptime_seconds ${uptimeSec}`,
    "# HELP studio_process_resident_memory_bytes Resident set size memory in bytes.",
    "# TYPE studio_process_resident_memory_bytes gauge",
    `studio_process_resident_memory_bytes ${mem.rss}`,
    "# HELP studio_process_heap_used_bytes V8/JSC heap used in bytes.",
    "# TYPE studio_process_heap_used_bytes gauge",
    `studio_process_heap_used_bytes ${mem.heapUsed}`,
  ];

  if (typeof extra?.queuedJobs === "number") {
    lines.push(
      "# HELP studio_jobs_queued_total Current queued background jobs.",
      "# TYPE studio_jobs_queued_total gauge",
      `studio_jobs_queued_total ${extra.queuedJobs}`,
    );
  }
  if (typeof extra?.runningJobs === "number") {
    lines.push(
      "# HELP studio_jobs_running_total Current running background jobs.",
      "# TYPE studio_jobs_running_total gauge",
      `studio_jobs_running_total ${extra.runningJobs}`,
    );
  }

  lines.push(
    "# HELP studio_http_requests_total Total API requests handled.",
    "# TYPE studio_http_requests_total counter",
  );
  for (const [key, count] of store.httpRequestsTotal.entries()) {
    const [method, route, status] = key.split("|");
    lines.push(
      `studio_http_requests_total{method="${escapePromLabel(method ?? "")}",route="${escapePromLabel(route ?? "")}",status="${escapePromLabel(status ?? "")}"} ${count}`,
    );
  }

  lines.push(
    "# HELP studio_jobs_processed_total Total background jobs completed.",
    "# TYPE studio_jobs_processed_total counter",
  );
  for (const [key, count] of store.jobCompletedTotal.entries()) {
    const [jobType, outcome] = key.split("|");
    lines.push(
      `studio_jobs_processed_total{job_type="${escapePromLabel(jobType ?? "")}",outcome="${escapePromLabel(outcome ?? "")}"} ${count}`,
    );
  }

  lines.push(
    "# HELP studio_outbound_webhooks_total Total outbound webhook deliveries attempted.",
    "# TYPE studio_outbound_webhooks_total counter",
  );
  for (const [key, count] of store.webhookDeliveriesTotal.entries()) {
    const [eventType, status] = key.split("|");
    lines.push(
      `studio_outbound_webhooks_total{event_type="${escapePromLabel(eventType ?? "")}",status="${escapePromLabel(status ?? "")}"} ${count}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtSec: number;
}

/**
 * Sliding-window in-memory rate limiter (upgradeable to Redis ZSET without changing callers).
 */
export function checkRateLimit(
  bucketKey: string,
  options: { maxRequests: number; windowMs: number; nowMs?: number },
): RateLimitResult {
  const store = getRateLimitStore();
  const now = options.nowMs ?? Date.now();
  const windowStart = now - options.windowMs;
  const existing = store.get(bucketKey) ?? [];
  const active = existing.filter((ts) => ts > windowStart);

  const resetAtSec = Math.ceil((now + options.windowMs) / 1000);
  if (active.length >= options.maxRequests) {
    store.set(bucketKey, active);
    return {
      allowed: false,
      limit: options.maxRequests,
      remaining: 0,
      resetAtSec,
    };
  }

  active.push(now);
  store.set(bucketKey, active);
  if (store.size > 10_000) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }

  return {
    allowed: true,
    limit: options.maxRequests,
    remaining: Math.max(0, options.maxRequests - active.length),
    resetAtSec,
  };
}

export function resetRateLimitBuckets(): void {
  getRateLimitStore().clear();
}
