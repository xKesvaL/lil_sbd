/**
 * Lightweight zero-dependency server-side PostHog event & error capture for Studio.
 *
 * Uses PostHog's HTTP `/capture/` endpoint with a short timeout and fire-and-forget semantics so
 * server analytics NEVER slow down or fail HTTP requests, uploads, FFmpeg renders, or publishes.
 * Automatically disabled in Vitest or when neither `POSTHOG_API_KEY` nor `VITE_POSTHOG_KEY` is set.
 */

const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";
const CAPTURE_TIMEOUT_MS = 4_000;

export function getServerPostHogConfig(): { apiKey: string; host: string } | null {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return null;
  }
  const apiKey =
    process.env.POSTHOG_API_KEY?.trim() || process.env.VITE_POSTHOG_KEY?.trim() || "";
  if (!apiKey) return null;

  const rawHost =
    process.env.POSTHOG_HOST?.trim() ||
    process.env.VITE_POSTHOG_HOST?.trim() ||
    DEFAULT_POSTHOG_HOST;
  const host = rawHost.replace(/\/+$/, "");
  return { apiKey, host };
}

export interface ServerPostHogEventParams {
  distinctId: string;
  event: string;
  workspaceId?: string | null;
  properties?: Record<string, unknown>;
}

/**
 * Sends a single server-side event to PostHog without blocking callers.
 */
export function captureServerPostHogEvent(
  params: ServerPostHogEventParams,
  fetchImpl: typeof fetch = fetch,
): void {
  const cfg = getServerPostHogConfig();
  if (!cfg) return;

  const distinctId = params.distinctId?.trim() || "studio-server";
  const body = JSON.stringify({
    api_key: cfg.apiKey,
    event: params.event,
    distinct_id: distinctId,
    properties: {
      ...params.properties,
      app: "studio",
      runtime: "server",
      $lib: "studio-server-http",
      ...(params.workspaceId
        ? {
            workspace_id: params.workspaceId,
            $groups: { workspace: params.workspaceId },
          }
        : {}),
    },
    timestamp: new Date().toISOString(),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CAPTURE_TIMEOUT_MS);
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  void fetchImpl(`${cfg.host}/capture/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: controller.signal,
  })
    .catch(() => {
      // Never propagate analytics network failures into application flows
    })
    .finally(() => {
      clearTimeout(timer);
    });
}

export function captureServerPostHogError(params: {
  distinctId?: string | null;
  workspaceId?: string | null;
  source: string;
  error: unknown;
  properties?: Record<string, unknown>;
}): void {
  const errObj =
    params.error instanceof Error
      ? params.error
      : new Error(typeof params.error === "string" ? params.error : "Unknown server error");

  captureServerPostHogEvent({
    distinctId: params.distinctId || "studio-server",
    workspaceId: params.workspaceId,
    event: "studio_server_error",
    properties: {
      source: params.source,
      error_name: errObj.name || "Error",
      error_message: errObj.message.slice(0, 500),
      ...params.properties,
    },
  });
}
