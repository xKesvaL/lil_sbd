// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const posthogMock = vi.hoisted(() => ({
  __loaded: false,
  init: vi.fn(),
  capture: vi.fn(),
  captureException: vi.fn(),
  identify: vi.fn(),
  group: vi.fn(),
  register: vi.fn(),
  reset: vi.fn(),
}));

vi.mock("posthog-js", () => ({
  default: posthogMock,
}));

import {
  __resetStudioPostHogForTest,
  captureStudioError,
  identifyStudioUser,
  initStudioPostHog,
  resetStudioPostHogUser,
  resolveStudioSection,
  trackStudioEvent,
  trackStudioPageview,
} from "./posthog";

describe("Studio client PostHog module", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetStudioPostHogForTest();
    posthogMock.__loaded = false;
    window.history.replaceState({}, "", "/socials");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stays disabled and no-ops safely in test mode or without a key", () => {
    expect(initStudioPostHog()).toBe(false);
    expect(posthogMock.init).not.toHaveBeenCalled();

    trackStudioEvent("studio_auth_signout", {});
    trackStudioPageview("/socials");
    captureStudioError(new Error("boom"), { source: "test" });

    expect(posthogMock.capture).not.toHaveBeenCalled();
    expect(posthogMock.captureException).not.toHaveBeenCalled();
  });

  it("initializes with EU default host, registers studio super-properties, and tracks events", () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test_key_123");
    vi.stubEnv("VITE_POSTHOG_HOST", "");

    expect(initStudioPostHog()).toBe(true);
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.init).toHaveBeenCalledWith(
      "phc_test_key_123",
      expect.objectContaining({
        api_host: "https://eu.i.posthog.com",
        capture_pageview: false,
        capture_pageleave: true,
        autocapture: true,
        capture_exceptions: true,
      }),
    );
    expect(posthogMock.register).toHaveBeenCalledWith(
      expect.objectContaining({
        app: "studio",
      }),
    );

    // Second call is idempotent
    expect(initStudioPostHog()).toBe(true);
    expect(posthogMock.init).toHaveBeenCalledTimes(1);

    trackStudioPageview("/socials/vault", "?vibe=raw");
    expect(posthogMock.capture).toHaveBeenCalledWith(
      "$pageview",
      expect.objectContaining({
        app: "studio",
        route_path: "/socials/vault",
        route_search: "?vibe=raw",
        studio_section: "vault",
      }),
    );

    trackStudioEvent("studio_content_pack_queued", {
      clip_count: 3,
      requested_pack_count: "auto",
      created_count: 4,
      preset: "punchy",
      platforms: ["instagram_reels", "tiktok"],
      full_autopilot: false,
      has_negative_offset: true,
      source: "upload",
    });
    expect(posthogMock.capture).toHaveBeenCalledWith(
      "studio_content_pack_queued",
      expect.objectContaining({
        app: "studio",
        route: "/socials",
        clip_count: 3,
        created_count: 4,
        has_negative_offset: true,
      }),
    );
  });

  it("identifies users, binds workspace groups, resets cleanly, and captures structured errors", () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test_key_456");

    expect(initStudioPostHog()).toBe(true);

    identifyStudioUser({
      userId: "user_1",
      email: "artist@lilsbd.com",
      name: "Lil SBD",
      workspaceId: "ws_1",
      workspaceName: "Lil SBD",
      workspaceKind: "artist",
      planTier: "pro",
    });
    expect(posthogMock.identify).toHaveBeenCalledWith(
      "user_1",
      expect.objectContaining({ email: "artist@lilsbd.com", plan_tier: "pro" }),
    );
    expect(posthogMock.group).toHaveBeenCalledWith(
      "workspace",
      "ws_1",
      expect.objectContaining({ name: "Lil SBD", kind: "artist" }),
    );

    captureStudioError(new Error("Render failed"), {
      source: "review_card",
      action: "rerender",
      extra: { post_id: "post_99" },
    });
    expect(posthogMock.captureException).toHaveBeenCalledTimes(1);
    expect(posthogMock.capture).toHaveBeenCalledWith(
      "studio_error",
      expect.objectContaining({
        app: "studio",
        source: "review_card",
        action: "rerender",
        error_message: "Render failed",
        extra: { post_id: "post_99" },
      }),
    );

    resetStudioPostHogUser();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
  });

  it("maps Studio routes to clean section labels", () => {
    expect(resolveStudioSection("/socials")).toBe("create_review");
    expect(resolveStudioSection("/socials/queue")).toBe("queue");
    expect(resolveStudioSection("/socials/vault")).toBe("vault");
    expect(resolveStudioSection("/socials/releases")).toBe("releases");
    expect(resolveStudioSection("/socials/analytics")).toBe("analytics");
    expect(resolveStudioSection("/socials/settings")).toBe("settings");
    expect(resolveStudioSection("/login")).toBe("login");
    expect(resolveStudioSection("/review/abc")).toBe("public_review");
  });
});
