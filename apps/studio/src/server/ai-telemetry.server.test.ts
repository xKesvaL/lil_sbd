// @vitest-environment node
import { describe, expect, it } from "vite-plus/test";
import {
  buildStudioAiTelemetryOptions,
  buildStudioSpanAttributes,
  ensureAiTelemetryInitialized,
  flushAiTelemetry,
  isAiTelemetryActive,
} from "./ai-telemetry.server";

describe("Studio PostHog AI Observability (Vercel AI SDK + OpenTelemetry)", () => {
  it("auto-disables OpenTelemetry exporter inside Vitest so tests never emit live spans", async () => {
    expect(ensureAiTelemetryInitialized()).toBe(false);
    expect(isAiTelemetryActive()).toBe(false);
    await expect(flushAiTelemetry()).resolves.toBeUndefined();
  });

  it("maps Vercel AI SDK runtimeContext into PostHog distinct_id, workspace $groups, and scalar properties", () => {
    const attrs = buildStudioSpanAttributes({
      runtimeContext: {
        distinctId: "user_42",
        sessionId: "job_99",
        traceName: "studio.direct_clip",
        groups: { workspace: "ws_lilsbd", empty: "   " },
        properties: {
          environment: "production",
          workspace_id: "ws_lilsbd",
          post_id: "post_123",
          take_count: 3,
          has_variation_seed: true,
          nestedIgnored: { a: 1 },
          "posthog.distinct_id": "should_not_override",
        },
      },
    });

    expect(attrs).toEqual({
      app: "studio",
      "posthog.distinct_id": "user_42",
      $ai_session_id: "job_99",
      $ai_trace_name: "studio.direct_clip",
      $groups: JSON.stringify({ workspace: "ws_lilsbd" }),
      environment: "production",
      workspace_id: "ws_lilsbd",
      post_id: "post_123",
      take_count: 3,
      has_variation_seed: true,
    });
  });

  it("builds runtimeContext and telemetry options with sensible defaults and attribution", () => {
    const withCtx = buildStudioAiTelemetryOptions({
      functionId: "studio.reroll_copy",
      context: {
        userId: "user_7",
        workspaceId: "ws_7",
        postId: "post_7",
      },
      properties: {
        track_title: "INDUZAAG",
        omitted: null,
      },
    });

    expect(withCtx.telemetry).toEqual({
      isEnabled: false,
      functionId: "studio.reroll_copy",
      includeRuntimeContext: {
        distinctId: true,
        sessionId: true,
        traceName: true,
        groups: true,
        properties: true,
      },
    });
    expect(withCtx.runtimeContext).toEqual({
      distinctId: "user_7",
      sessionId: "post_7",
      traceName: "studio.reroll_copy",
      groups: { workspace: "ws_7" },
      properties: {
        environment: process.env.NODE_ENV || "development",
        workspace_id: "ws_7",
        post_id: "post_7",
        track_title: "INDUZAAG",
      },
    });

    const fallback = buildStudioAiTelemetryOptions({
      functionId: "studio.creator_brand_copy",
    });
    expect(fallback.runtimeContext.distinctId).toBe("studio-server");
    expect(fallback.runtimeContext.groups).toBeUndefined();
    expect(fallback.runtimeContext.sessionId).toBeUndefined();
  });
});
