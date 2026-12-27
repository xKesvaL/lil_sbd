import { useCallback, useEffect, useRef, useState } from "react";
import { registerStudioServiceWorker } from "./background-upload";
import {
  canAttemptAutoUpdateReload,
  fetchServerStudioBuildId,
  getStudioBuildId,
  getStudioUpdateSignal,
  isVersionSkewBuild,
  markAutoUpdateReloadAttempted,
  type StudioUpdateSource,
  subscribeStudioUpdateSignal,
} from "./studio-version";

export const STUDIO_SW_SKIP_WAITING_MESSAGE = "STUDIO_SW_SKIP_WAITING";
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const MIN_CHECK_GAP_MS = 30 * 1000;
const RELOAD_FALLBACK_TIMEOUT_MS = 1500;

export type PwaUpdateSource = StudioUpdateSource | null;

export interface ApplyUpdateOptions {
  /** When true, enforces a 30s sessionStorage cooldown to prevent reload loops. */
  automatic?: boolean;
}

export interface PwaUpdateState {
  updateAvailable: boolean;
  isApplyingUpdate: boolean;
  updateSource: PwaUpdateSource;
  applyUpdate: (options?: ApplyUpdateOptions) => Promise<boolean>;
  checkForUpdates: () => Promise<boolean>;
}

export function getClientStudioBuildId(): string {
  return getStudioBuildId();
}

export { fetchServerStudioBuildId };

export function isNewerServerBuild(clientBuildId: string, serverBuildId: string | null): boolean {
  return isVersionSkewBuild(clientBuildId, serverBuildId);
}

export interface UsePwaUpdateOptions {
  /** Override current client build ID (primarily for unit tests). */
  clientBuildId?: string;
  /** Override fetch implementation (primarily for unit tests). */
  fetchImpl?: typeof fetch;
  /** Override reload function (primarily for unit tests). */
  reloadFn?: () => void;
  /** Override periodic check interval in ms. */
  pollIntervalMs?: number;
}

/**
 * Detects Studio PWA updates from BOTH:
 * 1. A waiting Service Worker (`public/sw.js` update)
 * 2. A newer server build ID from `/api/healthz` (app deploys where `sw.js` didn't change)
 *
 * Returns `updateAvailable` and an `applyUpdate()` action that activates any waiting SW
 * and reloads cleanly into the latest version.
 */
export function usePwaUpdate(options?: UsePwaUpdateOptions): PwaUpdateState {
  const clientBuildId = options?.clientBuildId ?? getClientStudioBuildId();
  const fetchImpl = options?.fetchImpl ?? (typeof fetch !== "undefined" ? fetch : undefined);
  const reloadFn =
    options?.reloadFn ??
    (() => {
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    });
  const pollIntervalMs = options?.pollIntervalMs ?? UPDATE_CHECK_INTERVAL_MS;

  const initialSignal = getStudioUpdateSignal();
  const [updateAvailable, setUpdateAvailable] = useState(Boolean(initialSignal));
  const [isApplyingUpdate, setIsApplyingUpdate] = useState(false);
  const [updateSource, setUpdateSource] = useState<PwaUpdateSource>(
    initialSignal?.source ?? null,
  );

  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadingRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const reloadFnRef = useRef(reloadFn);
  reloadFnRef.current = reloadFn;

  const markUpdateAvailable = useCallback((source: Exclude<PwaUpdateSource, null>) => {
    setUpdateAvailable(true);
    setUpdateSource((prev) => (source === "server_fn" ? "server_fn" : (prev ?? source)));
  }, []);

  useEffect(() => {
    const existing = getStudioUpdateSignal();
    if (existing) {
      markUpdateAvailable(existing.source);
    }
    return subscribeStudioUpdateSignal((signal) => {
      markUpdateAvailable(signal.source);
    });
  }, [markUpdateAvailable]);

  const checkForUpdates = useCallback(async (): Promise<boolean> => {
    if (typeof window === "undefined") return false;
    lastCheckAtRef.current = Date.now();
    let found = false;

    const reg = registrationRef.current;
    if (reg) {
      if (reg.waiting) {
        markUpdateAvailable("service_worker");
        found = true;
      } else if (typeof reg.update === "function") {
        try {
          await reg.update();
          if (reg.waiting) {
            markUpdateAvailable("service_worker");
            found = true;
          }
        } catch {
          // Ignore transient offline errors during SW update checks
        }
      }
    }

    if (fetchImpl && clientBuildId !== "dev") {
      const serverBuildId = await fetchServerStudioBuildId(fetchImpl);
      if (isNewerServerBuild(clientBuildId, serverBuildId)) {
        markUpdateAvailable("app_build");
        found = true;
      }
    }

    return found;
  }, [clientBuildId, fetchImpl, markUpdateAvailable]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    let attachedReg: ServiceWorkerRegistration | null = null;

    const handleUpdateFound = () => {
      const reg = attachedReg;
      const installing = reg?.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (
          installing.state === "installed" &&
          typeof navigator !== "undefined" &&
          navigator.serviceWorker?.controller
        ) {
          markUpdateAvailable("service_worker");
        }
      });
    };

    const handleControllerChange = () => {
      if (!reloadingRef.current) return;
      reloadFnRef.current();
    };

    const hasSw = typeof navigator !== "undefined" && "serviceWorker" in navigator;
    if (hasSw) {
      navigator.serviceWorker.addEventListener("controllerchange", handleControllerChange);
      void registerStudioServiceWorker().then((reg) => {
        if (cancelled || !reg) return;
        attachedReg = reg;
        registrationRef.current = reg;
        if (reg.waiting) {
          markUpdateAvailable("service_worker");
        }
        reg.addEventListener("updatefound", handleUpdateFound);
      });
    }

    const throttledCheck = () => {
      if (Date.now() - lastCheckAtRef.current < MIN_CHECK_GAP_MS) return;
      void checkForUpdates();
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        throttledCheck();
      }
    };

    // Initial check shortly after mount (avoids competing with initial route hydration)
    const initialTimer = window.setTimeout(() => {
      if (!cancelled) void checkForUpdates();
    }, 4000);
    const intervalId = window.setInterval(() => {
      if (!cancelled && document.visibilityState === "visible") {
        void checkForUpdates();
      }
    }, pollIntervalMs);

    window.addEventListener("focus", throttledCheck);
    window.addEventListener("online", throttledCheck);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      window.removeEventListener("focus", throttledCheck);
      window.removeEventListener("online", throttledCheck);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (hasSw) {
        navigator.serviceWorker.removeEventListener("controllerchange", handleControllerChange);
      }
      if (attachedReg) {
        attachedReg.removeEventListener("updatefound", handleUpdateFound);
      }
    };
  }, [checkForUpdates, markUpdateAvailable, pollIntervalMs]);

  const applyUpdate = useCallback(async (applyOpts?: ApplyUpdateOptions): Promise<boolean> => {
    if (reloadingRef.current) return false;
    if (applyOpts?.automatic) {
      if (!canAttemptAutoUpdateReload()) {
        return false;
      }
      markAutoUpdateReloadAttempted();
    }

    setIsApplyingUpdate(true);
    reloadingRef.current = true;

    const waiting = registrationRef.current?.waiting;
    if (waiting && typeof waiting.postMessage === "function") {
      try {
        waiting.postMessage({ type: STUDIO_SW_SKIP_WAITING_MESSAGE });
      } catch {
        reloadFnRef.current();
        return true;
      }
      // Fallback reload in case controllerchange doesn't fire within 1.5s
      window.setTimeout(() => {
        reloadFnRef.current();
      }, RELOAD_FALLBACK_TIMEOUT_MS);
      return true;
    }

    reloadFnRef.current();
    return true;
  }, []);

  return {
    updateAvailable,
    isApplyingUpdate,
    updateSource,
    applyUpdate,
    checkForUpdates,
  };
}
