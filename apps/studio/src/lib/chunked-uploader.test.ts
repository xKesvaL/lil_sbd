// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  computeNextChunkSize,
  primeUploadStrategyHint,
  resetUploadStrategyCacheForTests,
  uploadMediaWithOptimization,
} from "./chunked-uploader";
import {
  type BatchUploadController,
  type BatchUploadItemState,
  type BatchUploadSnapshot,
  computeMonotonicItemPct,
  runPipelinedBatchUpload,
} from "./batch-upload-pipeline";
import {
  computeMinEncodeSpeedRatio,
  recordObservedEncodeSpeedRatio,
  resetClientSpeedModelForTests,
  shouldOptimizeVideoInBrowser,
} from "./client-video-optimizer";

interface MockXhrInstance {
  method: string;
  url: string;
  headers: Record<string, string>;
  timeout: number;
  status: number;
  responseText: string;
  aborted: boolean;
  body: Blob | null;
  upload: {
    onprogress: ((ev: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
    onload: (() => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
  open: (method: string, url: string) => void;
  setRequestHeader: (name: string, value: string) => void;
  send: (body: Blob) => void;
  abort: () => void;
}

describe("chunked uploader resilience", () => {
  const originalXhr = globalThis.XMLHttpRequest;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetUploadStrategyCacheForTests();
    resetClientSpeedModelForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.XMLHttpRequest = originalXhr;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("adapts chunk sizes down on failures or slow links and up on fast links", () => {
    const bounds = { min: 256 * 1024, max: 8 * 1024 * 1024 };

    // Fast full chunk doubles up to max
    expect(
      computeNextChunkSize(2 * 1024 * 1024, { ok: true, elapsedMs: 500, wasFullChunk: true }, bounds),
    ).toBe(4 * 1024 * 1024);
    expect(
      computeNextChunkSize(8 * 1024 * 1024, { ok: true, elapsedMs: 400, wasFullChunk: true }, bounds),
    ).toBe(8 * 1024 * 1024);

    // Partial trailing chunk does not falsely scale up
    expect(
      computeNextChunkSize(2 * 1024 * 1024, { ok: true, elapsedMs: 100, wasFullChunk: false }, bounds),
    ).toBe(2 * 1024 * 1024);

    // Slow chunk (>12s) halves toward min
    expect(
      computeNextChunkSize(2 * 1024 * 1024, { ok: true, elapsedMs: 18_000, wasFullChunk: true }, bounds),
    ).toBe(1024 * 1024);

    // Failed chunk immediately halves down to min floor
    expect(computeNextChunkSize(1024 * 1024, { ok: false }, bounds)).toBe(512 * 1024);
    expect(computeNextChunkSize(256 * 1024, { ok: false }, bounds)).toBe(256 * 1024);
  });

  it("halves chunk size on network timeouts, reconciles server offset, and retries finalize", async () => {
    const chunkSizesSent: number[] = [];
    const offsetsSent: number[] = [];
    let serverReceivedBytes = 0;
    let putCall = 0;
    let finalizeCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/socials/uploads/init" && method === "POST") {
        return new Response(
          JSON.stringify({
            uploadId: "00c48e2e-f6f0-44bb-85e5-cc20e13d821b",
            chunkSize: 1024 * 1024,
            minChunkSize: 256 * 1024,
            maxChunkSize: 8 * 1024 * 1024,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.startsWith("/api/socials/uploads/") && method === "GET") {
        return new Response(
          JSON.stringify({
            uploadId: "00c48e2e-f6f0-44bb-85e5-cc20e13d821b",
            status: "uploading",
            receivedBytes: serverReceivedBytes,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.startsWith("/api/socials/uploads/") && method === "POST") {
        finalizeCalls++;
        if (finalizeCalls === 1) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(
          JSON.stringify({
            status: "ready",
            result: { masterAudioPath: "masters/test.wav", sizeBytes: serverReceivedBytes },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    class FakeXHR implements MockXhrInstance {
      method = "";
      url = "";
      headers: Record<string, string> = {};
      timeout = 0;
      status = 0;
      responseText = "";
      aborted = false;
      body: Blob | null = null;
      upload: MockXhrInstance["upload"] = { onprogress: null, onload: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }

      setRequestHeader(name: string, value: string) {
        this.headers[name.toLowerCase()] = value;
      }

      abort() {
        this.aborted = true;
        this.onabort?.();
      }

      send(body: Blob) {
        this.body = body;
        const offset = Number(this.headers["x-chunk-offset"]);
        offsetsSent.push(offset);
        chunkSizesSent.push(body.size);
        putCall++;

        setTimeout(() => {
          if (this.aborted) return;

          // Call 1: Simulate connection drop before server persisted anything
          if (putCall === 1) {
            this.onerror?.();
            return;
          }

          // Call 2: Simulate server saving the chunk, then the response dropping
          if (putCall === 2) {
            serverReceivedBytes = Math.max(serverReceivedBytes, offset + body.size);
            this.onerror?.();
            return;
          }

          // Subsequent calls succeed
          serverReceivedBytes = Math.max(serverReceivedBytes, offset + body.size);
          this.status = 200;
          this.responseText = JSON.stringify({
            receivedBytes: serverReceivedBytes,
            complete: false,
          });
          this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
          this.onload?.();
        }, 50);
      }
    }

    globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

    const totalSize = 1536 * 1024; // 1.5 MB
    const file = new File([new Uint8Array(totalSize)], "master.wav", { type: "audio/wav" });

    const uploadPromise = uploadMediaWithOptimization<{ masterAudioPath: string; sizeBytes: number }>({
      file,
      purpose: "master",
    });

    await vi.runAllTimersAsync();
    const result = await uploadPromise;

    expect(result.masterAudioPath).toBe("masters/test.wav");
    expect(serverReceivedBytes).toBe(totalSize);
    // Call 1 tried 1 MB (failed -> halved to 512 KB).
    // Call 2 sent 512 KB (response dropped, but GET reconciled serverReceivedBytes=512 KB -> halved to 256 KB).
    // Remaining 1024 KB uploaded without re-sending the first 512 KB!
    expect(chunkSizesSent[0]).toBe(1024 * 1024);
    expect(chunkSizesSent[1]).toBe(512 * 1024);
    expect(offsetsSent[2]).toBe(512 * 1024);
    expect(finalizeCalls).toBe(2);
  });

  it("never times out a slow upload as long as bytes keep advancing, but recovers when stalled", async () => {
    let putCall = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/socials/uploads/init") {
        return new Response(
          JSON.stringify({
            uploadId: "11c48e2e-f6f0-44bb-85e5-cc20e13d821b",
            chunkSize: 512 * 1024,
            minChunkSize: 256 * 1024,
            maxChunkSize: 8 * 1024 * 1024,
          }),
          { status: 201 },
        );
      }
      if (method === "GET") {
        return new Response(JSON.stringify({ receivedBytes: 0, status: "uploading" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ status: "ready", result: { masterAudioPath: "masters/slow.wav" } }),
        { status: 200 },
      );
    }) as typeof fetch;

    class SlowThenStallXHR implements MockXhrInstance {
      method = "";
      url = "";
      headers: Record<string, string> = {};
      timeout = 0;
      status = 0;
      responseText = "";
      aborted = false;
      body: Blob | null = null;
      upload: MockXhrInstance["upload"] = { onprogress: null, onload: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }

      setRequestHeader(name: string, value: string) {
        this.headers[name.toLowerCase()] = value;
      }

      abort() {
        this.aborted = true;
        this.onabort?.();
      }

      send(body: Blob) {
        this.body = body;
        putCall++;

        if (putCall === 1) {
          // Stall completely (never emit progress) -> stall watchdog should abort after 60s and retry
          return;
        }

        // Call 2: Very slow steady trickle lasting 150 seconds total (10 steps x 15s) — must NOT time out!
        let step = 0;
        const steps = 10;
        const tick = () => {
          if (this.aborted) return;
          step++;
          const loaded = Math.min(body.size, Math.round((body.size * step) / steps));
          this.upload.onprogress?.({ lengthComputable: true, loaded, total: body.size });
          if (step < steps) {
            setTimeout(tick, 15_000);
          } else {
            this.status = 200;
            this.responseText = JSON.stringify({
              receivedBytes: Number(this.headers["x-chunk-offset"]) + body.size,
              complete: true,
            });
            this.onload?.();
          }
        };
        setTimeout(tick, 15_000);
      }
    }

    globalThis.XMLHttpRequest = SlowThenStallXHR as unknown as typeof XMLHttpRequest;

    const file = new File([new Uint8Array(256 * 1024)], "slow.wav", { type: "audio/wav" });
    const uploadPromise = uploadMediaWithOptimization<{ masterAudioPath: string }>({
      file,
      purpose: "master",
    });

    await vi.runAllTimersAsync();
    const res = await uploadPromise;
    expect(res.masterAudioPath).toBe("masters/slow.wav");
    expect(putCall).toBe(2);
  });

  it("pauses cleanly without 'Connection unstable' when the tab is backgrounded and resumes on return", async () => {
    let putCalls = 0;
    let visibilityState: DocumentVisibilityState = "visible";
    const labels: string[] = [];

    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });

    try {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/socials/uploads/init" && method === "POST") {
          return new Response(
            JSON.stringify({
              uploadId: "22c48e2e-f6f0-44bb-85e5-cc20e13d821b",
              chunkSize: 256 * 1024,
              minChunkSize: 256 * 1024,
              maxChunkSize: 8 * 1024 * 1024,
            }),
            { status: 201 },
          );
        }
        if (url.startsWith("/api/socials/uploads/") && method === "GET") {
          return new Response(JSON.stringify({ status: "uploading", receivedBytes: 0 }), {
            status: 200,
          });
        }
        if (url.startsWith("/api/socials/uploads/") && method === "POST") {
          return new Response(
            JSON.stringify({ status: "ready", result: { masterAudioPath: "masters/bg.wav" } }),
            { status: 200 },
          );
        }
        return new Response("Not found", { status: 404 });
      }) as typeof fetch;

      class BackgroundInterruptedXHR implements MockXhrInstance {
        method = "";
        url = "";
        headers: Record<string, string> = {};
        timeout = 0;
        status = 0;
        responseText = "";
        aborted = false;
        body: Blob | null = null;
        upload: MockXhrInstance["upload"] = { onprogress: null, onload: null };
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        ontimeout: (() => void) | null = null;
        onabort: (() => void) | null = null;

        open(method: string, url: string) {
          this.method = method;
          this.url = url;
        }
        setRequestHeader(name: string, value: string) {
          this.headers[name.toLowerCase()] = value;
        }
        abort() {
          this.aborted = true;
          this.onabort?.();
        }
        send(body: Blob) {
          this.body = body;
          putCalls++;
          if (putCalls === 1) {
            // Simulate user switching apps on their phone, causing OS to drop socket
            setTimeout(() => {
              visibilityState = "hidden";
              document.dispatchEvent(new Event("visibilitychange"));
              this.onerror?.();
              // User returns to the Studio app 1 minute later
              setTimeout(() => {
                visibilityState = "visible";
                document.dispatchEvent(new Event("visibilitychange"));
              }, 60_000);
            }, 50);
            return;
          }
          setTimeout(() => {
            this.status = 200;
            this.responseText = JSON.stringify({
              receivedBytes: body.size,
              complete: true,
            });
            this.onload?.();
          }, 50);
        }
      }

      globalThis.XMLHttpRequest = BackgroundInterruptedXHR as unknown as typeof XMLHttpRequest;

      const file = new File([new Uint8Array(256 * 1024)], "bg.wav", { type: "audio/wav" });
      const uploadPromise = uploadMediaWithOptimization<{ masterAudioPath: string }>({
        file,
        purpose: "master",
        onProgress: (ev) => labels.push(ev.label),
      });

      await vi.runAllTimersAsync();
      const res = await uploadPromise;
      expect(res.masterAudioPath).toBe("masters/bg.wav");
      expect(putCalls).toBe(2);
      expect(labels.some((l) => l.includes("Paused in background"))).toBe(true);
      expect(labels.some((l) => l.includes("Connection unstable"))).toBe(false);
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, "visibilityState", visibilityDescriptor);
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState;
      }
    }
  });

  it("fails immediately with a clear error when a mobile file handle expires instead of retrying as unstable connection", async () => {
    let putCalls = 0;
    const labels: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/socials/uploads/init" && method === "POST") {
        return new Response(
          JSON.stringify({
            uploadId: "33c48e2e-f6f0-44bb-85e5-cc20e13d821b",
            chunkSize: 256 * 1024,
            minChunkSize: 256 * 1024,
            maxChunkSize: 8 * 1024 * 1024,
          }),
          { status: 201 },
        );
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    class NeverReachedXHR implements MockXhrInstance {
      method = "";
      url = "";
      headers: Record<string, string> = {};
      timeout = 0;
      status = 0;
      responseText = "";
      aborted = false;
      body: Blob | null = null;
      upload: MockXhrInstance["upload"] = { onprogress: null, onload: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        putCalls++;
      }
    }

    globalThis.XMLHttpRequest = NeverReachedXHR as unknown as typeof XMLHttpRequest;

    const expiredFile = new File([new Uint8Array(64 * 1024)], "clip-2.wav", { type: "audio/wav" });
    vi.spyOn(expiredFile, "slice").mockImplementation(
      () =>
        ({
          size: 64 * 1024,
          arrayBuffer: () =>
            Promise.reject(new DOMException("The requested file could not be read", "NotReadableError")),
        }) as unknown as Blob,
    );

    await expect(
      uploadMediaWithOptimization({
        file: expiredFile,
        purpose: "master",
        onProgress: (ev) => labels.push(ev.label),
      }),
    ).rejects.toThrowError(/closed access to this video/i);

    expect(putCalls).toBe(0);
    expect(labels.some((l) => l.includes("Connection unstable") || l.includes("retrying"))).toBe(false);
  });

  it("uses single-shot fast path for <= 12 MB files and caches proxy strategy to skip repeat presign-init", async () => {
    let presignInitCalls = 0;
    let oneShotCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/socials/uploads/presign-init" && method === "POST") {
        presignInitCalls++;
        return new Response(JSON.stringify({ strategy: "proxy_chunked" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url === "/api/socials/upload-oneshot" && method === "POST") {
        oneShotCalls++;
        return new Response(
          JSON.stringify({
            oneShot: true,
            status: "ready",
            result: { masterAudioPath: `masters/fast-${oneShotCalls}.wav` },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const file1 = new File([new Uint8Array(512 * 1024)], "track-1.wav", { type: "audio/wav" });
    const file2 = new File([new Uint8Array(512 * 1024)], "track-2.wav", { type: "audio/wav" });

    const r1 = await uploadMediaWithOptimization<{ masterAudioPath: string }>({
      file: file1,
      purpose: "master",
    });
    const r2 = await uploadMediaWithOptimization<{ masterAudioPath: string }>({
      file: file2,
      purpose: "master",
    });

    expect(r1.masterAudioPath).toBe("masters/fast-1.wav");
    expect(r2.masterAudioPath).toBe("masters/fast-2.wav");
    expect(oneShotCalls).toBe(2);
    // presign-init called ONCE and cached for subsequent files!
    expect(presignInitCalls).toBe(1);
  });

  it("uploads multi-chunk proxy sessions in parallel (concurrency=4) when uploadToken is issued", async () => {
    let maxInFlight = 0;
    let currentInFlight = 0;
    const seenModes: string[] = [];
    const seenTokens: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/socials/uploads/presign-init") {
        return new Response(JSON.stringify({ strategy: "proxy_chunked" }), { status: 200 });
      }
      if (url === "/api/socials/upload-oneshot") {
        return new Response("Too large", { status: 413 });
      }
      if (url === "/api/socials/uploads/init" && method === "POST") {
        return new Response(
          JSON.stringify({
            uploadId: "44c48e2e-f6f0-44bb-85e5-cc20e13d821b",
            uploadToken: "signed-hmac-token",
            chunkSize: 512 * 1024,
            minChunkSize: 256 * 1024,
            maxChunkSize: 8 * 1024 * 1024,
          }),
          { status: 201 },
        );
      }
      if (url.startsWith("/api/socials/uploads/") && method === "POST") {
        return new Response(
          JSON.stringify({
            status: "ready",
            result: { masterAudioPath: "masters/parallel.wav" },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    class ParallelMockXHR implements MockXhrInstance {
      method = "";
      url = "";
      headers: Record<string, string> = {};
      timeout = 0;
      status = 0;
      responseText = "";
      aborted = false;
      body: Blob | null = null;
      upload: MockXhrInstance["upload"] = { onprogress: null, onload: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(name: string, value: string) {
        this.headers[name.toLowerCase()] = value;
      }
      abort() {
        this.aborted = true;
      }
      send(body: Blob) {
        this.body = body;
        seenModes.push(this.headers["x-chunk-mode"] || "");
        seenTokens.push(this.headers["x-upload-token"] || "");
        currentInFlight++;
        maxInFlight = Math.max(maxInFlight, currentInFlight);
        setTimeout(() => {
          currentInFlight--;
          this.status = 200;
          this.responseText = JSON.stringify({ receivedBytes: body.size, complete: false });
          this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
          this.onload?.();
        }, 40);
      }
    }

    globalThis.XMLHttpRequest = ParallelMockXHR as unknown as typeof XMLHttpRequest;

    // 2 MB file / 512 KB chunks = 4 parallel chunks
    const file = new File([new Uint8Array(2 * 1024 * 1024)], "parallel-master.wav", {
      type: "audio/wav",
    });

    const uploadPromise = uploadMediaWithOptimization<{ masterAudioPath: string }>({
      file,
      purpose: "master",
    });
    await vi.runAllTimersAsync();
    const res = await uploadPromise;

    expect(res.masterAudioPath).toBe("masters/parallel.wav");
    expect(maxInFlight).toBe(4);
    expect(seenModes.every((m) => m === "parallel")).toBe(true);
    expect(seenTokens.every((t) => t === "signed-hmac-token")).toBe(true);
  });

  it("pipelines multi-file batches concurrently via runPipelinedBatchUpload", async () => {
    let activeUploads = 0;
    let maxConcurrentUploads = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/socials/uploads/presign-init") {
        return new Response(JSON.stringify({ strategy: "proxy_chunked" }), { status: 200 });
      }
      if (url === "/api/socials/upload-oneshot") {
        activeUploads++;
        maxConcurrentUploads = Math.max(maxConcurrentUploads, activeUploads);
        await new Promise((r) => setTimeout(r, 50));
        activeUploads--;
        return new Response(
          JSON.stringify({
            oneShot: true,
            status: "ready",
            result: { ok: true },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const files = [1, 2, 3].map(
      (n) => new File([new Uint8Array(64 * 1024)], `batch-${n}.wav`, { type: "audio/wav" }),
    );
    const completedNames: string[] = [];

    const batchPromise = runPipelinedBatchUpload<{ ok: boolean }>({
      files,
      purpose: "master",
      uploadConcurrency: 3,
      onItemComplete: (_idx, name) => completedNames.push(name),
    });

    await vi.runAllTimersAsync();
    const batch = await batchPromise;

    expect(batch.cancelled).toBe(false);
    expect(batch.outcomes).toHaveLength(3);
    expect(batch.outcomes.every((o) => o.ok)).toBe(true);
    expect(completedNames).toHaveLength(3);
    expect(maxConcurrentUploads).toBeGreaterThanOrEqual(2);
  });

  it("skips client WebCodecs on fast broadband when raw upload is faster, but optimizes on slow mobile", () => {
    const meta = { width: 2160, height: 3840, fps: 60, durationSec: 30, codec: "h264" };
    const sizeBytes = 50 * 1024 * 1024; // 50 MB 4K60 clip

    // Fast studio fiber (100 Mbps uplink -> raw upload takes 4.0s vs ~17s client encode) -> SKIP client encode!
    expect(shouldOptimizeVideoInBrowser(meta, sizeBytes, "raw", 100_000_000, 1.8)).toBe(false);

    // Slow mobile 4G (8 Mbps uplink -> raw upload takes 50s vs ~18s streaming encode) -> OPTIMIZE!
    expect(shouldOptimizeVideoInBrowser(meta, sizeBytes, "raw", 8_000_000, 1.8)).toBe(true);

    // Very large >250 MB file always optimizes even on fast uplink
    expect(shouldOptimizeVideoInBrowser(meta, 280 * 1024 * 1024, "raw", 100_000_000, 1.8)).toBe(
      true,
    );
  });

  it("releases batch upload slots immediately on onBytesUploaded before server finalize completes and supports per-item retry", async () => {
    const snapshots: BatchUploadSnapshot[] = [];
    let controller: BatchUploadController | null = null;
    let firstFileAttempt = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/socials/uploads/presign-init") {
        return new Response(JSON.stringify({ strategy: "proxy_chunked" }), { status: 200 });
      }
      if (url === "/api/socials/upload-oneshot") {
        const metaHeader = (init?.headers as Record<string, string>)?.["x-upload-meta"] || "";
        const decoded = JSON.parse(atob(metaHeader)) as { fileName?: string };
        if (decoded.fileName === "retry-1.wav") {
          firstFileAttempt++;
          if (firstFileAttempt === 1) {
            return new Response(JSON.stringify({ error: "Transient clip error" }), { status: 400 });
          }
        }
        await new Promise((r) => setTimeout(r, 20));
        return new Response(
          JSON.stringify({
            oneShot: true,
            status: "ready",
            result: { masterAudioPath: `masters/${decoded.fileName}` },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const files = [
      new File([new Uint8Array(64 * 1024)], "retry-1.wav", { type: "audio/wav" }),
      new File([new Uint8Array(64 * 1024)], "ok-2.wav", { type: "audio/wav" }),
    ];

    const batchPromise = runPipelinedBatchUpload<{ masterAudioPath: string }>({
      files,
      purpose: "master",
      onController: (ctrl) => {
        controller = ctrl;
      },
      onSnapshot: (snap) => snapshots.push(snap),
    });

    await vi.runAllTimersAsync();
    const batch = await batchPromise;

    expect(batch.outcomes).toHaveLength(2);
    expect(batch.outcomes[0]?.ok).toBe(false);
    expect(batch.outcomes[1]?.ok).toBe(true);

    const lastBeforeRetry = snapshots[snapshots.length - 1]!;
    expect(lastBeforeRetry.items).toHaveLength(2);
    expect(lastBeforeRetry.items[0]?.stage).toBe("error");
    expect(lastBeforeRetry.items[1]?.stage).toBe("ready");

    // Retry ONLY the failed clip via controller.retryItem
    const retryPromise = controller!.retryItem(lastBeforeRetry.items[0]!.id);
    await vi.runAllTimersAsync();
    await retryPromise;

    const finalSnap = snapshots[snapshots.length - 1]!;
    expect(finalSnap.items[0]?.stage).toBe("ready");
    expect(finalSnap.items[1]?.stage).toBe("ready");
    expect(finalSnap.completedCount).toBe(2);
    expect(finalSnap.failedCount).toBe(0);
  });

  it("keeps per-clip progress strictly monotonic across compression -> upload -> sync (never resets 100% -> 1%)", () => {
    const dummyFile = new File([new Uint8Array(1024)], "phone-clip.mov", {
      type: "video/quicktime",
    });
    const baseItem: BatchUploadItemState = {
      id: "mono-1",
      index: 0,
      file: dummyFile,
      fileName: "phone-clip.mov",
      originalSizeBytes: 360 * 1024 * 1024,
      uploadSizeBytes: 360 * 1024 * 1024,
      uploadedBytes: 0,
      stage: "queued",
      stagePct: 0,
      willOptimizeOnDevice: true,
      hasAudioSync: true,
      speedBps: 0,
      canSkip: false,
      normalizingInBackground: false,
      syncSummary: null,
      error: null,
    };

    const transitions: Array<Partial<BatchUploadItemState>> = [
      { stage: "queued", stagePct: 0 },
      { stage: "probing", stagePct: 0 },
      { stage: "optimizing_device", stagePct: 25 },
      { stage: "optimizing_device", stagePct: 100 },
      { stage: "uploading", stagePct: 0, uploadSizeBytes: 75 * 1024 * 1024 },
      { stage: "uploading", stagePct: 1, uploadSizeBytes: 75 * 1024 * 1024 },
      { stage: "uploading", stagePct: 50, uploadSizeBytes: 75 * 1024 * 1024 },
      { stage: "uploading", stagePct: 99, uploadSizeBytes: 75 * 1024 * 1024 },
      { stage: "finalizing", stagePct: 100 },
      { stage: "ready", stagePct: 100 },
    ];

    let prevPct = -1;
    for (const step of transitions) {
      const pct = computeMonotonicItemPct({ ...baseItem, ...step });
      expect(pct).toBeGreaterThanOrEqual(prevPct);
      prevPct = pct;
    }
    expect(prevPct).toBe(100);
  });

  it("skips client compression immediately after a slow GPU watchdog reading and skips presign-init when primed for local NVMe", async () => {
    const phoneClipMeta = { width: 1080, height: 1920, fps: 30, durationSec: 120, codec: "h264" };
    const size360Mb = 360 * 1024 * 1024;

    // Fast GPU compresses 360 MB phone clip -> ~75 MB on 25 Mbps uplink
    expect(shouldOptimizeVideoInBrowser(phoneClipMeta, size360Mb, "raw", 25_000_000, 3.0)).toBe(
      true,
    );
    expect(computeMinEncodeSpeedRatio(size360Mb, 120, "raw", 25_000_000)).toBeGreaterThanOrEqual(
      1.1,
    );

    // After 3s watchdog records a slow/software encode (0.35x realtime), subsequent clips skip in 0ms!
    recordObservedEncodeSpeedRatio(0.35);
    expect(shouldOptimizeVideoInBrowser(phoneClipMeta, size360Mb, "raw", 25_000_000)).toBe(false);

    // Priming local NVMe strategy eliminates the wasted presign-init round-trip completely
    let presignCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/socials/uploads/presign-init") {
        presignCalls++;
        return new Response(JSON.stringify({ strategy: "proxy_chunked" }), { status: 200 });
      }
      if (url === "/api/socials/upload-oneshot") {
        return new Response(
          JSON.stringify({
            oneShot: true,
            status: "ready",
            result: { masterAudioPath: "masters/primed.wav" },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    primeUploadStrategyHint("proxy_chunked");
    const file = new File([new Uint8Array(64 * 1024)], "primed.wav", { type: "audio/wav" });
    const res = await uploadMediaWithOptimization<{ masterAudioPath: string }>({
      file,
      purpose: "master",
    });

    expect(res.masterAudioPath).toBe("masters/primed.wav");
    expect(presignCalls).toBe(0);
  });
});
