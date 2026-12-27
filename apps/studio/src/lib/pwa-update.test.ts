// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  isNewerServerBuild,
  STUDIO_SW_SKIP_WAITING_MESSAGE,
  usePwaUpdate,
} from "./pwa-update";
import {
  __resetStudioUpdateSignalForTest,
  AUTO_UPDATE_RELOAD_STORAGE_KEY,
  notifyStudioUpdateAvailable,
} from "./studio-version";

const mockRegisterSw = vi.fn();

vi.mock("./background-upload", () => ({
  registerStudioServiceWorker: () => mockRegisterSw(),
}));

describe("Studio PWA Update Detection & Activation (usePwaUpdate)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
    __resetStudioUpdateSignalForTest();
    window.sessionStorage.removeItem(AUTO_UPDATE_RELOAD_STORAGE_KEY);
  });

  it("ignores dev builds and detects mismatched production build IDs", () => {
    expect(isNewerServerBuild("dev", "build-abc123")).toBe(false);
    expect(isNewerServerBuild("build-abc123", "dev")).toBe(false);
    expect(isNewerServerBuild("build-abc123", "build-abc123")).toBe(false);
    expect(isNewerServerBuild("build-abc123", null)).toBe(false);
    expect(isNewerServerBuild("build-abc123", "build-def456")).toBe(true);
  });

  it("detects a newer server build via /api/healthz and reloads when applyUpdate is called", async () => {
    mockRegisterSw.mockResolvedValue(null);
    const reloadFn = vi.fn();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, buildId: "prod-v2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      usePwaUpdate({
        clientBuildId: "prod-v1",
        fetchImpl,
        reloadFn,
      }),
    );

    expect(result.current.updateAvailable).toBe(false);

    await act(async () => {
      const found = await result.current.checkForUpdates();
      expect(found).toBe(true);
    });

    expect(result.current.updateAvailable).toBe(true);
    expect(result.current.updateSource).toBe("app_build");

    await act(async () => {
      await result.current.applyUpdate();
    });

    expect(reloadFn).toHaveBeenCalledTimes(1);
  });

  it("detects a waiting Service Worker, posts STUDIO_SW_SKIP_WAITING, and reloads on controllerchange", async () => {
    const postMessage = vi.fn();
    const swListeners = new Map<string, Set<EventListener>>();

    const fakeReg = {
      waiting: { postMessage },
      installing: null,
      update: vi.fn(async () => {}),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;

    mockRegisterSw.mockResolvedValue(fakeReg);

    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: {},
        addEventListener: (type: string, fn: EventListener) => {
          const set = swListeners.get(type) ?? new Set();
          set.add(fn);
          swListeners.set(type, set);
        },
        removeEventListener: (type: string, fn: EventListener) => {
          swListeners.get(type)?.delete(fn);
        },
      },
    });

    const reloadFn = vi.fn();
    const { result } = renderHook(() =>
      usePwaUpdate({
        clientBuildId: "dev",
        reloadFn,
      }),
    );

    await waitFor(() => {
      expect(result.current.updateAvailable).toBe(true);
    });
    expect(result.current.updateSource).toBe("service_worker");

    await act(async () => {
      await result.current.applyUpdate();
    });

    expect(postMessage).toHaveBeenCalledWith({ type: STUDIO_SW_SKIP_WAITING_MESSAGE });
    expect(result.current.isApplyingUpdate).toBe(true);

    // Simulate the new SW claiming control -> triggers clean reload
    act(() => {
      for (const listener of swListeners.get("controllerchange") ?? []) {
        listener(new Event("controllerchange"));
      }
    });

    expect(reloadFn).toHaveBeenCalledTimes(1);
  });

  it("reacts immediately to SSE and server_fn update signals and enforces auto-reload cooldown", async () => {
    mockRegisterSw.mockResolvedValue(null);
    const reloadFn = vi.fn();

    const { result } = renderHook(() =>
      usePwaUpdate({
        clientBuildId: "prod-v1",
        reloadFn,
      }),
    );

    expect(result.current.updateAvailable).toBe(false);

    act(() => {
      notifyStudioUpdateAvailable("sse", "prod-v2");
    });

    expect(result.current.updateAvailable).toBe(true);
    expect(result.current.updateSource).toBe("sse");

    // Escalate urgency if a server function hits skew after passive SSE detection
    act(() => {
      notifyStudioUpdateAvailable("server_fn", "prod-v2");
    });
    expect(result.current.updateSource).toBe("server_fn");

    // First automatic reload succeeds and records cooldown timestamp
    let started = false;
    await act(async () => {
      started = await result.current.applyUpdate({ automatic: true });
    });
    expect(started).toBe(true);
    expect(reloadFn).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(AUTO_UPDATE_RELOAD_STORAGE_KEY)).toBeTruthy();

    // Fresh hook instance within the 30s cooldown skips automatic reload to prevent loops
    const reloadFn2 = vi.fn();
    const { result: result2 } = renderHook(() =>
      usePwaUpdate({
        clientBuildId: "prod-v1",
        reloadFn: reloadFn2,
      }),
    );

    let secondAutoStarted = true;
    await act(async () => {
      secondAutoStarted = await result2.current.applyUpdate({ automatic: true });
    });
    expect(secondAutoStarted).toBe(false);
    expect(reloadFn2).not.toHaveBeenCalled();

    // Manual update click always bypasses the cooldown
    await act(async () => {
      await result2.current.applyUpdate();
    });
    expect(reloadFn2).toHaveBeenCalledTimes(1);
  });
});
