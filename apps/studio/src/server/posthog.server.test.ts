import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  captureServerPostHogError,
  captureServerPostHogEvent,
  getServerPostHogConfig,
} from "./posthog.server";

describe("Studio server PostHog HTTP capture", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  it("auto-disables inside Vitest so unit/integration tests never leak HTTP traffic", () => {
    process.env.POSTHOG_API_KEY = "phc_live_should_not_fire";
    expect(getServerPostHogConfig()).toBeNull();

    const mockFetch = vi.fn();
    captureServerPostHogEvent(
      { distinctId: "user_1", event: "studio_server_job_completed" },
      mockFetch as unknown as typeof fetch,
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("posts structured capture payloads with workspace groups and swallows network errors", async () => {
    delete process.env.VITEST;
    process.env.NODE_ENV = "production";
    process.env.VITE_POSTHOG_KEY = "phc_server_key";
    process.env.VITE_POSTHOG_HOST = "https://eu.i.posthog.com/";

    const cfg = getServerPostHogConfig();
    expect(cfg).toEqual({
      apiKey: "phc_server_key",
      host: "https://eu.i.posthog.com",
    });

    const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    captureServerPostHogEvent(
      {
        distinctId: "ws_42",
        workspaceId: "ws_42",
        event: "studio_server_upload_finalized",
        properties: { file_size_bytes: 12345, normalizing_in_background: true },
      },
      mockFetch as unknown as typeof fetch,
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://eu.i.posthog.com/capture/");
    expect(init.method).toBe("POST");

    const parsed = JSON.parse(typeof init.body === "string" ? init.body : "") as {
      api_key: string;
      event: string;
      distinct_id: string;
      properties: Record<string, unknown>;
    };
    expect(parsed.api_key).toBe("phc_server_key");
    expect(parsed.event).toBe("studio_server_upload_finalized");
    expect(parsed.distinct_id).toBe("ws_42");
    expect(parsed.properties.app).toBe("studio");
    expect(parsed.properties.runtime).toBe("server");
    expect(parsed.properties.workspace_id).toBe("ws_42");
    expect(parsed.properties.$groups).toEqual({ workspace: "ws_42" });
    expect(parsed.properties.normalizing_in_background).toBe(true);

    // Verify error helper sends studio_server_error and never throws even if fetch rejects
    const failingFetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    vi.stubGlobal("fetch", failingFetch);
    expect(() =>
      captureServerPostHogError({
        workspaceId: "ws_42",
        source: "background_normalization",
        error: new Error("FFmpeg exited with code 1"),
        properties: { raw_clip_id: "clip_7" },
      }),
    ).not.toThrow();

    expect(failingFetch).toHaveBeenCalledTimes(1);
    const rawErrBody = (failingFetch.mock.calls[0]![1] as RequestInit).body;
    const errBody = JSON.parse(typeof rawErrBody === "string" ? rawErrBody : "") as {
      event: string;
      properties: Record<string, unknown>;
    };
    expect(errBody.event).toBe("studio_server_error");
    expect(errBody.properties.source).toBe("background_normalization");
    expect(errBody.properties.error_message).toBe("FFmpeg exited with code 1");
    expect(errBody.properties.raw_clip_id).toBe("clip_7");
    vi.unstubAllGlobals();
  });
});
