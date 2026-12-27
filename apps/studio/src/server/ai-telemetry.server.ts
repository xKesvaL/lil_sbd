import { OpenTelemetry } from "@ai-sdk/otel";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { PostHogSpanProcessor } from "@posthog/ai/otel";
import { registerTelemetry } from "ai";
import { getServerPostHogConfig } from "./posthog.server";

export interface StudioAiCallContext {
  userId?: string | null;
  workspaceId?: string | null;
  postId?: string | null;
  sessionId?: string | null;
}

export interface StudioAiRuntimeContext extends Record<string, unknown> {
  distinctId: string;
  sessionId?: string;
  traceName: string;
  groups?: Record<string, string>;
  properties: Record<string, string | number | boolean>;
}

const RESERVED_SPAN_PROPERTIES = new Set([
  "posthog.distinct_id",
  "$ai_session_id",
  "$ai_trace_name",
  "$groups",
]);

let telemetryState: {
  sdk: NodeSDK;
  processor: PostHogSpanProcessor;
} | null = null;
let telemetryInitialized = false;

/**
 * Maps Vercel AI SDK `runtimeContext` fields into PostHog OpenTelemetry span attributes.
 * PostHog converts `gen_ai.*` spans with these attributes into `$ai_generation` events
 * attributed to the right user (`posthog.distinct_id`) and workspace (`$groups`).
 */
export function buildStudioSpanAttributes(options: {
  runtimeContext: Record<string, unknown> | undefined;
}): Record<string, string | number | boolean> {
  const ctx = options.runtimeContext;
  const attrs: Record<string, string | number | boolean> = {
    app: "studio",
  };

  if (!ctx || typeof ctx !== "object") {
    return attrs;
  }

  if (typeof ctx.distinctId === "string" && ctx.distinctId.trim()) {
    attrs["posthog.distinct_id"] = ctx.distinctId.trim();
  }

  if (typeof ctx.sessionId === "string" && ctx.sessionId.trim()) {
    attrs["$ai_session_id"] = ctx.sessionId.trim();
  }

  if (typeof ctx.traceName === "string" && ctx.traceName.trim()) {
    attrs["$ai_trace_name"] = ctx.traceName.trim();
  }

  if (ctx.groups && typeof ctx.groups === "object" && !Array.isArray(ctx.groups)) {
    const cleanGroups: Record<string, string> = {};
    for (const [k, v] of Object.entries(ctx.groups as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        cleanGroups[k] = v.trim();
      }
    }
    if (Object.keys(cleanGroups).length > 0) {
      attrs["$groups"] = JSON.stringify(cleanGroups);
    }
  }

  if (ctx.properties && typeof ctx.properties === "object" && !Array.isArray(ctx.properties)) {
    for (const [key, value] of Object.entries(ctx.properties as Record<string, unknown>)) {
      if (RESERVED_SPAN_PROPERTIES.has(key)) continue;
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        attrs[key] = value;
      }
    }
  }

  return attrs;
}

/**
 * Lazily starts OpenTelemetry + PostHogSpanProcessor and registers Vercel AI SDK v7 telemetry.
 * Safe to call repeatedly; automatically disabled in tests or when no PostHog key is configured.
 */
export function ensureAiTelemetryInitialized(): boolean {
  if (telemetryInitialized) {
    return telemetryState !== null;
  }

  const cfg = getServerPostHogConfig();
  if (!cfg) {
    return false;
  }

  telemetryInitialized = true;
  try {
    const processor = new PostHogSpanProcessor({
      projectToken: cfg.apiKey,
      host: cfg.host,
    });

    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        "service.name": "lilsbd-studio",
      }),
      spanProcessors: [processor],
    });

    sdk.start();

    registerTelemetry(
      new OpenTelemetry({
        agentSpanName: "functionId",
        enrichSpan: ({ runtimeContext }) => buildStudioSpanAttributes({ runtimeContext }),
      }),
    );

    telemetryState = { sdk, processor };
    return true;
  } catch (err) {
    console.warn(
      "[PostHog AI Telemetry] Failed to initialize OpenTelemetry exporter:",
      err instanceof Error ? err.message : String(err),
    );
    telemetryState = null;
    return false;
  }
}

/**
 * Builds the `runtimeContext` and `telemetry` options for a Vercel AI SDK `generateText` call.
 */
export function buildStudioAiTelemetryOptions(params: {
  functionId: string;
  context?: StudioAiCallContext;
  properties?: Record<string, string | number | boolean | null | undefined>;
}) {
  const isEnabled = ensureAiTelemetryInitialized();
  const userId = params.context?.userId?.trim() || undefined;
  const workspaceId = params.context?.workspaceId?.trim() || undefined;
  const postId = params.context?.postId?.trim() || undefined;
  const sessionId = params.context?.sessionId?.trim() || postId || undefined;

  const cleanProps: Record<string, string | number | boolean> = {
    environment: process.env.NODE_ENV || "development",
  };
  if (workspaceId) cleanProps.workspace_id = workspaceId;
  if (postId) cleanProps.post_id = postId;

  if (params.properties) {
    for (const [key, value] of Object.entries(params.properties)) {
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        cleanProps[key] = value;
      }
    }
  }

  const runtimeContext: StudioAiRuntimeContext = {
    distinctId: userId || workspaceId || "studio-server",
    ...(sessionId ? { sessionId } : {}),
    traceName: params.functionId,
    ...(workspaceId ? { groups: { workspace: workspaceId } } : {}),
    properties: cleanProps,
  };

  return {
    runtimeContext,
    telemetry: {
      isEnabled,
      functionId: params.functionId,
      includeRuntimeContext: {
        distinctId: true,
        sessionId: true,
        traceName: true,
        groups: true,
        properties: true,
      },
    },
  };
}

/**
 * Flushes queued AI observability spans to PostHog without throwing.
 * Logs export failures so misconfigured tokens or hosts are visible in server logs.
 */
export async function flushAiTelemetry(): Promise<void> {
  if (!telemetryState) return;
  try {
    await telemetryState.processor.forceFlush();
  } catch (err) {
    if (!process.env.VITEST) {
      console.warn(
        "[PostHog AI Telemetry] Failed to flush spans:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/**
 * Flushes and shuts down the OpenTelemetry SDK cleanly during graceful worker shutdown.
 */
export async function shutdownAiTelemetry(): Promise<void> {
  const current = telemetryState;
  telemetryState = null;
  if (!current) return;
  try {
    await current.processor.forceFlush();
    await current.sdk.shutdown();
  } catch (err) {
    if (!process.env.VITEST) {
      console.warn(
        "[PostHog AI Telemetry] Failed to shut down cleanly:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

/** Test-only helper to inspect whether telemetry is currently active. */
export function isAiTelemetryActive(): boolean {
  return telemetryState !== null;
}
