import posthog from "posthog-js";
import { getClientStudioBuildId } from "./pwa-update";

const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export interface StudioEventMap {
  // Auth & session
  studio_auth_signin: { method: "email" | "oauth"; provider?: string };
  studio_auth_signup: { method: "email" };
  studio_auth_oauth_started: { provider: "google" | "github" | "discord" };
  studio_auth_failed: { mode: "signin" | "signup" | "oauth"; provider?: string; error: string };
  studio_auth_signout: Record<string, never>;

  // Workspace & navigation / shell
  studio_workspace_switched: { workspace_id: string };
  studio_workspace_created: { kind: string; default_mode: string };
  studio_pwa_installed: { outcome: string };
  studio_pwa_update_available: {
    source: "service_worker" | "app_build" | "sse" | "server_fn";
  };
  studio_pwa_update_applied: {
    source: "service_worker" | "app_build" | "sse" | "server_fn" | null;
    automatic?: boolean;
  };
  studio_command_palette_opened: { source: "keyboard" | "button" };
  studio_walkthrough_action: { action: "opened" | "completed" | "skipped"; step?: number };

  // Upload & Sync pipeline
  studio_upload_batch_started: {
    ingest_mode: "auto_edit" | "direct_upload" | "record";
    output_behavior: "pack" | "mashup" | "separate" | "direct";
    file_count: number;
    total_bytes: number;
    track_id?: string | null;
    verify_sync_first?: boolean;
  };
  studio_upload_batch_completed: {
    ingest_mode: "auto_edit" | "direct_upload" | "record";
    output_behavior: "pack" | "mashup" | "separate" | "direct";
    file_count: number;
    total_bytes: number;
    duration_ms: number;
    bg_norm_count: number;
    inline_sync_count: number;
    manual_sync_needed_count: number;
    has_negative_offset: boolean;
  };
  studio_upload_batch_cancelled: {
    ingest_mode: string;
    file_count: number;
    elapsed_ms: number;
  };
  studio_upload_batch_failed: {
    ingest_mode: string;
    output_behavior: string;
    file_count: number;
    elapsed_ms: number;
    error: string;
  };

  // Pre-edit Sync Studio
  studio_pre_edit_sync_opened: {
    clip_count: number;
    behavior: string;
    unresolved_count: number;
    has_negative_offset: boolean;
  };
  studio_pre_edit_sync_confirmed: {
    clip_count: number;
    behavior: string;
    manual_adjusted_count: number;
    has_negative_offset: boolean;
  };
  studio_pre_edit_sync_cancelled: { clip_count: number; behavior: string };

  // Edit / Pack / Direct / Camera submission
  studio_content_pack_queued: {
    clip_count: number;
    requested_pack_count: "auto" | number;
    created_count: number;
    preset: string;
    platforms: string[];
    full_autopilot: boolean;
    has_negative_offset: boolean;
    source: "upload" | "camera";
  };
  studio_auto_edit_queued: {
    mode: "mashup" | "single_take" | "attach_upload" | "attach_vault";
    clip_count: number;
    preset: string;
    platforms?: string[];
    full_autopilot: boolean;
    has_negative_offset: boolean;
    source: "upload" | "camera" | "vault";
  };
  studio_direct_upload_created: {
    content_mode: string;
    file_count: number;
    use_ai_copy: boolean;
  };

  // Review Inbox, Tweaks & Publishing
  studio_post_approved: { post_id: string; platforms: string[]; custom_slot: boolean };
  studio_posts_approved_all: { approved_count: number };
  studio_post_publish_now: {
    post_id: string;
    platforms: string[];
    outcome: "all_succeeded" | "partial" | "failed";
  };
  studio_post_rerender: {
    post_id: string;
    preset: string;
    color_grade: string;
    clip_count: number;
    has_offset_override: boolean;
    has_negative_offset: boolean;
    burn_hook_overlay: boolean;
  };
  studio_post_reroll_copy: { post_id: string; source: string };
  studio_post_reroll_edit: { post_id: string };
  studio_post_shuffle_cuts: { post_id: string };
  studio_post_saved_to_vault: { post_id: string; already_existed: boolean };
  studio_post_discarded: { post_id: string; status: string };

  // Queue, Vault, Releases, Storage & Settings
  studio_queue_rebalanced: { rebalanced_count: number };
  studio_queue_bulk_shifted: { shift_days: number; shifted_count?: number };
  studio_vault_upload_completed: { file_count: number };
  studio_vault_fill_batch_queued: { count: number; clip_style?: string };
  studio_vault_recycle_queued: { catalog_item_id: string };
  studio_catalog_synced: { synced_count: number };
  studio_track_analyzed: { catalog_item_id?: string; queued_count?: number };
  studio_release_campaign_created: { campaign_type: string; post_count?: number };
  studio_promo_story_generated: { catalog_item_id: string; theme?: string };
  studio_promo_story_published: { catalog_item_id: string };
  studio_storage_files_deleted: { deleted_count: number; bytes_freed: number };
  studio_channel_connected: { platform: string };
  studio_channel_disconnected: { platform: string };
  studio_readiness_probes_run: { overall_ok?: boolean };

  // Explicit structured errors
  studio_error: {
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

export function isStudioPostHogEnabled(): boolean {
  if (typeof window === "undefined") return false;
  if (import.meta.env.MODE === "test") return false;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  return Boolean(key);
}

export function initStudioPostHog(): boolean {
  if (typeof window === "undefined") return false;
  if (initialized) return true;
  if (!isStudioPostHogEnabled()) return false;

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
      session_recording: {
        maskAllInputs: false,
        maskInputOptions: {
          password: true,
        },
      },
    });

    const isStandalone =
      typeof window.matchMedia === "function" &&
      (window.matchMedia("(display-mode: standalone)").matches ||
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true);

    posthog.register({
      app: "studio",
      build_id: getClientStudioBuildId(),
      is_pwa: isStandalone,
    });

    initialized = true;
    installGlobalStudioErrorCapture();
    return true;
  } catch {
    return false;
  }
}

function installGlobalStudioErrorCapture(): void {
  if (globalErrorHooksInstalled || typeof window === "undefined") return;
  globalErrorHooksInstalled = true;

  window.addEventListener("error", (event) => {
    const err = event.error instanceof Error ? event.error : new Error(event.message || "Window error");
    captureStudioError(err, {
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
    captureStudioError(err, {
      source: "unhandled_rejection",
    });
  });
}

function isLoaded(): boolean {
  return initialized || Boolean((posthog as unknown as { __loaded?: boolean }).__loaded);
}

export function trackStudioEvent<K extends keyof StudioEventMap>(
  event: K,
  properties: StudioEventMap[K],
): void {
  if (typeof window === "undefined") return;
  if (!isLoaded()) return;
  try {
    posthog.capture(event, {
      ...properties,
      app: "studio",
      route: window.location.pathname,
    });
  } catch {
    // Analytics must never break app flows
  }
}

export function trackStudioPageview(pathname: string, searchStr = ""): void {
  if (typeof window === "undefined") return;
  if (!isLoaded()) return;
  try {
    const section = resolveStudioSection(pathname);
    posthog.capture("$pageview", {
      $current_url: window.location.href,
      app: "studio",
      route_path: pathname,
      route_search: searchStr || undefined,
      studio_section: section,
    });
  } catch {
    // Ignore analytics errors
  }
}

export function resolveStudioSection(pathname: string): string {
  if (pathname.startsWith("/login")) return "login";
  if (pathname.startsWith("/review/")) return "public_review";
  if (pathname.startsWith("/socials/queue")) return "queue";
  if (pathname.startsWith("/socials/vault")) return "vault";
  if (pathname.startsWith("/socials/releases")) return "releases";
  if (pathname.startsWith("/socials/analytics")) return "analytics";
  if (pathname.startsWith("/socials/settings")) return "settings";
  if (pathname.startsWith("/socials")) return "create_review";
  return "other";
}

export function identifyStudioUser(params: {
  userId: string;
  email?: string | null;
  name?: string | null;
  workspaceId?: string | null;
  workspaceName?: string | null;
  workspaceKind?: string | null;
  planTier?: string | null;
}): void {
  if (typeof window === "undefined" || !isLoaded()) return;
  try {
    posthog.identify(params.userId, {
      ...(params.email ? { email: params.email } : {}),
      ...(params.name ? { name: params.name } : {}),
      ...(params.planTier ? { plan_tier: params.planTier } : {}),
    });

    if (params.workspaceId) {
      posthog.group("workspace", params.workspaceId, {
        ...(params.workspaceName ? { name: params.workspaceName } : {}),
        ...(params.workspaceKind ? { kind: params.workspaceKind } : {}),
        ...(params.planTier ? { plan_tier: params.planTier } : {}),
      });
      posthog.register({
        workspace_id: params.workspaceId,
        ...(params.planTier ? { plan_tier: params.planTier } : {}),
      });
    }
  } catch {
    // Ignore analytics errors
  }
}

export function resetStudioPostHogUser(): void {
  if (typeof window === "undefined" || !isLoaded()) return;
  try {
    posthog.reset();
    posthog.register({
      app: "studio",
      build_id: getClientStudioBuildId(),
    });
  } catch {
    // Ignore analytics errors
  }
}

export function captureStudioError(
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
      : new Error(typeof error === "string" ? error : "Unknown Studio error");
  const route = window.location.pathname;

  try {
    const ph = posthog as unknown as {
      captureException?: (e: unknown, props?: Record<string, unknown>) => void;
    };
    if (typeof ph.captureException === "function") {
      ph.captureException(errObj, {
        app: "studio",
        source: context.source,
        ...(context.action ? { action: context.action } : {}),
        route,
        ...context.extra,
      });
    }

    posthog.capture("studio_error", {
      app: "studio",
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

/** Test-only helper to reset singleton state between unit tests. */
export function __resetStudioPostHogForTest(): void {
  initialized = false;
}
