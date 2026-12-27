import posthog from "posthog-js";

const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export interface WebEventMap {
  web_audio_play: {
    track_id: string;
    track_title: string;
    artist?: string;
    source: "player" | "smart_link";
  };
  web_streaming_link_click: {
    provider: string;
    track_slug?: string;
    track_title?: string;
    placement: "header" | "hero" | "home_music" | "smart_link";
  };
  web_smart_link_copied: {
    track_slug: string;
  };
  web_presave_click: {
    track_slug: string;
    track_title: string;
  };
  web_contact_click: {
    channel: "email" | "social";
    label: string;
  };
  web_error: {
    source: string;
    action?: string;
    error_name: string;
    error_message: string;
    route?: string;
    extra?: Record<string, unknown>;
  };
}

let initialized = false;
let globalErrorHooksInstalled = false;

export function isWebPostHogEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.MODE === "test") return false;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  return Boolean(key);
}

export function initWebPostHog(): boolean {
  if (typeof window === "undefined") return false;
  if (initialized) return true;
  if (!isWebPostHogEnabled()) return false;

  const key = import.meta.env.VITE_POSTHOG_KEY!.trim();
  const host = import.meta.env.VITE_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;

  try {
    posthog.init(key, {
      api_host: host,
      person_profiles: "identified_only",
      capture_pageview: false,
      capture_pageleave: true,
      autocapture: true,
      capture_exceptions: true,
      defaults: "2025-11-30",
    });

    posthog.register({
      app: "web",
    });

    initialized = true;
    installGlobalWebErrorCapture();
    return true;
  } catch {
    return false;
  }
}

function installGlobalWebErrorCapture(): void {
  if (globalErrorHooksInstalled || typeof window === "undefined") return;
  globalErrorHooksInstalled = true;

  window.addEventListener("error", (event) => {
    const err =
      event.error instanceof Error ? event.error : new Error(event.message || "Window error");
    captureWebError(err, {
      source: "window_error",
      extra: {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      },
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const err =
      reason instanceof Error
        ? reason
        : new Error(typeof reason === "string" ? reason : "Unhandled promise rejection");
    captureWebError(err, {
      source: "unhandled_rejection",
    });
  });
}

function isLoaded(): boolean {
  return initialized || Boolean((posthog as unknown as { __loaded?: boolean }).__loaded);
}

export function trackWebEvent<K extends keyof WebEventMap>(
  event: K,
  properties: WebEventMap[K],
): void {
  if (typeof window === "undefined" || !isLoaded()) return;
  try {
    posthog.capture(event, {
      ...properties,
      app: "web",
      route: window.location.pathname,
    });
  } catch {
    // Analytics must never interrupt user flows
  }
}

export function trackWebPageview(pathname: string, searchStr = ""): void {
  if (typeof window === "undefined" || !isLoaded()) return;
  try {
    posthog.capture("$pageview", {
      $current_url: window.location.href,
      app: "web",
      route_path: pathname,
      route_search: searchStr || undefined,
    });
  } catch {
    // Ignore analytics errors
  }
}

export function captureWebError(
  error: unknown,
  context: {
    source: string;
    action?: string;
    extra?: Record<string, unknown>;
  },
): void {
  if (typeof window === "undefined" || !isLoaded()) return;
  const errObj =
    error instanceof Error
      ? error
      : new Error(typeof error === "string" ? error : "Unknown Web error");
  const route = window.location.pathname;

  try {
    const ph = posthog as unknown as {
      captureException?: (e: unknown, props?: Record<string, unknown>) => void;
    };
    if (typeof ph.captureException === "function") {
      ph.captureException(errObj, {
        app: "web",
        source: context.source,
        ...(context.action ? { action: context.action } : {}),
        route,
        ...context.extra,
      });
    }

    posthog.capture("web_error", {
      app: "web",
      source: context.source,
      ...(context.action ? { action: context.action } : {}),
      error_name: errObj.name || "Error",
      error_message: errObj.message.slice(0, 500),
      route,
      ...(context.extra ? { extra: context.extra } : {}),
    });
  } catch {
    // Never throw from error tracking
  }
}

export { posthog };
