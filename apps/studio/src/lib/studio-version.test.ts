// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { buildServerFnSkewResponse, handleClientServerFnSkewError } from "#/start";
import {
  __resetStudioUpdateSignalForTest,
  AUTO_UPDATE_RELOAD_COOLDOWN_MS,
  canAttemptAutoUpdateReload,
  getStudioUpdateSignal,
  isLikelyVersionSkewError,
  isStudioVersionMismatchError,
  markAutoUpdateReloadAttempted,
  STUDIO_BUILD_HEADER,
  STUDIO_VERSION_MISMATCH_MESSAGE,
} from "./studio-version";

describe("Studio Version-Skew Protection", () => {
  afterEach(() => {
    vi.clearAllMocks();
    __resetStudioUpdateSignalForTest();
  });

  it("identifies TanStack Start production Invariant failed and stale serverFn errors", () => {
    expect(isLikelyVersionSkewError(new Error("Invariant failed"))).toBe(true);
    expect(
      isLikelyVersionSkewError(new Error("Invariant failed: expected content-type header to be set")),
    ).toBe(true);
    expect(
      isLikelyVersionSkewError(new Error("Server function info not found for abc123")),
    ).toBe(true);
    expect(
      isLikelyVersionSkewError(new Error("Failed to fetch dynamically imported module /assets/x.js")),
    ).toBe(true);
    expect(isLikelyVersionSkewError(new Error("Post not found"))).toBe(false);
  });

  it("returns a 409 text/plain skew response when serverFn build headers mismatch", async () => {
    const matchingReq = new Request("https://studio.lilsbd.com/_serverFn/abc", {
      method: "POST",
      headers: { [STUDIO_BUILD_HEADER]: "build-v2" },
    });
    expect(buildServerFnSkewResponse(matchingReq, "build-v2")).toBeNull();

    const devReq = new Request("https://studio.lilsbd.com/_serverFn/abc", {
      method: "POST",
      headers: { [STUDIO_BUILD_HEADER]: "build-v1" },
    });
    expect(buildServerFnSkewResponse(devReq, "dev")).toBeNull();

    const staleReq = new Request("https://studio.lilsbd.com/_serverFn/abc", {
      method: "POST",
      headers: { [STUDIO_BUILD_HEADER]: "build-v1" },
    });
    const res = buildServerFnSkewResponse(staleReq, "build-v2");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(409);
    expect(res!.headers.get("content-type")).toContain("text/plain");
    expect(res!.headers.get(STUDIO_BUILD_HEADER)).toBe("build-v2");
    expect(await res!.text()).toBe(STUDIO_VERSION_MISMATCH_MESSAGE);
  });

  it("converts production Invariant failed into a clear version mismatch error when /api/healthz shows a newer build", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, buildId: "build-v2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const resultErr = await handleClientServerFnSkewError(new Error("Invariant failed"), {
      clientBuildId: "build-v1",
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(isStudioVersionMismatchError(resultErr)).toBe(true);
    expect((resultErr as Error).message).toBe(STUDIO_VERSION_MISMATCH_MESSAGE);
    expect(getStudioUpdateSignal()?.source).toBe("server_fn");
    expect(getStudioUpdateSignal()?.serverBuildId).toBe("build-v2");
  });

  it("preserves original error when /api/healthz confirms the client is on the same build", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, buildId: "build-v1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const original = new Error("Invariant failed");
    const resultErr = await handleClientServerFnSkewError(original, {
      clientBuildId: "build-v1",
      fetchImpl,
    });

    expect(resultErr).toBe(original);
    expect(getStudioUpdateSignal()).toBeNull();
  });

  it("immediately broadcasts server_fn update signal on 409 mismatch message without extra fetch", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;

    const resultErr = await handleClientServerFnSkewError(
      new Error(STUDIO_VERSION_MISMATCH_MESSAGE),
      {
        clientBuildId: "build-v1",
        fetchImpl,
      },
    );

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(isStudioVersionMismatchError(resultErr)).toBe(true);
    expect(getStudioUpdateSignal()?.source).toBe("server_fn");
  });

  it("enforces the auto-reload cooldown window cleanly", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    expect(canAttemptAutoUpdateReload(100_000, storage)).toBe(true);
    markAutoUpdateReloadAttempted(100_000, storage);
    expect(canAttemptAutoUpdateReload(100_000 + AUTO_UPDATE_RELOAD_COOLDOWN_MS - 1, storage)).toBe(
      false,
    );
    expect(canAttemptAutoUpdateReload(100_000 + AUTO_UPDATE_RELOAD_COOLDOWN_MS, storage)).toBe(
      true,
    );
  });
});
