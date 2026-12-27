// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  type BatchUploadSnapshot,
  runPipelinedBatchUpload,
} from "./batch-upload-pipeline";
import {
  primeUploadStrategyHint,
  resetUploadStrategyCacheForTests,
  type UploadController,
  type UploadProgressEvent,
  uploadMediaWithOptimization,
} from "./chunked-uploader";
import {
  type ClientOptimizationOutcome,
  resetClientSpeedModelForTests,
} from "./client-video-optimizer";

interface FakeEncodeOptions {
  signal?: AbortSignal;
  uplinkBps?: number | null;
  backlogBytesAhead?: number;
  plans?: Array<{ tier: string; codec: string; label: string }>;
  onProgress?: (pct: number, info?: { codec?: string; tier?: string; planLabel?: string }) => void;
  sink?: { write(position: number, data: Uint8Array): void };
}

const encoder = vi.hoisted(() => ({
  run: null as null | ((file: File, options: FakeEncodeOptions) => Promise<unknown>),
}));

vi.mock("./client-video-optimizer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client-video-optimizer")>()),
  isWebCodecsSupported: () => true,
  probeVideoMetadataFast: async () => ({ durationSec: 60, width: 2160, height: 3840 }),
  shouldOptimizeVideoInBrowser: () => true,
  optimizeVideoInBrowser: (file: File, _purpose: string, options: FakeEncodeOptions) =>
    encoder.run!(file, options),
}));

const MB = 1024 * 1024;

function makeBytes(length: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed + (i >> 12)) & 0xff;
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Mirrors the muxer: output arrives in pieces and the `mdat` header is patched last. */
function fakeEncoder(options: {
  output: Uint8Array<ArrayBuffer>;
  result?: "optimized" | "too_slow";
  steps?: number;
  onStep?: (step: number) => void;
}) {
  const { output, result = "optimized", steps = 16 } = options;
  return async (file: File, encode: FakeEncodeOptions): Promise<ClientOptimizationOutcome> => {
    const unchanged = {
      file,
      optimized: false,
      originalSizeBytes: file.size,
      finalSizeBytes: file.size,
      durationSec: 60,
    };
    const stepBytes = Math.ceil(output.length / steps);
    for (let step = 0; step < steps; step++) {
      await sleep(15);
      if (encode.signal?.aborted) return { ...unchanged, reason: "skipped" };
      const start = step * stepBytes;
      const piece = output.slice(start, Math.min(output.length, start + stepBytes));
      if (step === 0) piece.fill(0, 32, 40);
      encode.sink?.write(start, piece);
      encode.onProgress?.(Math.round(((step + 1) / steps) * 99));
      options.onStep?.(step);
    }
    encode.sink?.write(32, output.slice(32, 40));
    if (result === "too_slow") return { ...unchanged, reason: "too_slow" };
    const compressed = new File([output], file.name.replace(/\.[^.]+$/, ".mp4"), {
      type: "video/mp4",
    });
    return {
      file: compressed,
      optimized: true,
      originalSizeBytes: file.size,
      finalSizeBytes: compressed.size,
      durationSec: 60,
      reason: "optimized",
    };
  };
}

interface FakeSession {
  id: string;
  fileName: string;
  optimizedOnDevice: boolean;
  totalSize: number | null;
  data: Uint8Array;
  ranges: Array<[number, number]>;
  deleted: boolean;
  finalized: Uint8Array | null;
}

function createFakeServer(
  options: { rejectOnce?: "chunk" | "size"; slowClipOne?: boolean } = {},
) {
  const sessions: FakeSession[] = [];
  const log: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  let pendingRejection = options.rejectOnce;
  const takeRejection = (kind: "chunk" | "size") => {
    if (pendingRejection !== kind) return false;
    pendingRejection = undefined;
    return true;
  };

  const addSession = (input: {
    fileName: string;
    optimizedOnDevice: boolean;
    totalSize: number | null;
  }) => {
    const session: FakeSession = {
      id: `session-${sessions.length + 1}`,
      ...input,
      data: new Uint8Array(0),
      ranges: [],
      deleted: false,
      finalized: null,
    };
    sessions.push(session);
    return session;
  };

  const store = (session: FakeSession, offset: number, bytes: Uint8Array) => {
    const end = offset + bytes.length;
    if (session.ranges.some(([s, e]) => s <= offset && e >= end)) return;
    if (end > session.data.length) {
      const grown = new Uint8Array(end);
      grown.set(session.data);
      session.data = grown;
    }
    session.data.set(bytes, offset);
    const merged: Array<[number, number]> = [];
    for (const [s, e] of [...session.ranges, [offset, end] as [number, number]].sort(
      (a, b) => a[0] - b[0],
    )) {
      const prev = merged.at(-1);
      if (!prev || s > prev[1]) merged.push([s, e]);
      else prev[1] = Math.max(prev[1], e);
    }
    session.ranges = merged;
  };

  const find = (url: string) =>
    sessions.find((s) => s.id === url.split("/").at(-1) && !s.deleted);

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    if (url.endsWith("/presign-init")) return json({ strategy: "proxy_chunked" });
    if (url.endsWith("/upload-oneshot")) {
      const headers = init?.headers as Record<string, string>;
      const meta = JSON.parse(atob(headers["x-upload-meta"]!)) as {
        fileName: string;
        optimizedOnDevice: boolean;
      };
      const bytes = await readBlob(init?.body as Blob);
      const session = addSession({ ...meta, totalSize: bytes.length });
      store(session, 0, bytes);
      session.finalized = session.data;
      log.push(`finalize:${session.fileName}`);
      return json({ oneShot: true, status: "ready", result: { name: session.fileName } });
    }
    if (url.endsWith("/uploads/init")) {
      const body = JSON.parse(init?.body as string) as {
        fileName: string;
        optimizedOnDevice: boolean;
        totalSize: number | null;
      };
      const session = addSession(body);
      log.push(`init:${session.fileName}:${session.totalSize === null ? "stream" : "sized"}`);
      return json(
        {
          uploadId: session.id,
          uploadToken: "token",
          chunkSize: MB,
          minChunkSize: 256 * 1024,
          maxChunkSize: 8 * MB,
        },
        201,
      );
    }
    const session = find(url);
    if (!session) return json({ error: "Upload not found" }, 404);
    if (method === "DELETE") {
      session.deleted = true;
      log.push(`delete:${session.fileName}`);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      if (takeRejection("size")) return json({ error: "Nope" }, 400);
      session.totalSize = (JSON.parse(init?.body as string) as { totalSize: number }).totalSize;
      return json({ totalSize: session.totalSize });
    }
    if (method === "POST") {
      const [range, ...rest] = session.ranges;
      if (!range || rest.length > 0 || range[0] !== 0 || range[1] !== session.totalSize) {
        return json({ error: "Upload incomplete" }, 409);
      }
      session.finalized = session.data;
      log.push(`finalize:${session.fileName}`);
      return json({ status: "ready", result: { name: session.fileName } });
    }
    return json({ status: "uploading", receivedRanges: session.ranges });
  }) as typeof fetch;

  class FakeXHR {
    headers: Record<string, string> = {};
    url = "";
    status = 0;
    responseText = "";
    aborted = false;
    upload: {
      onprogress: ((ev: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
      onload: (() => void) | null;
    } = { onprogress: null, onload: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    open(_method: string, url: string) {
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
      void (async () => {
        if (options.slowClipOne && this.url.endsWith("/session-1")) {
          // Tick progress twice (>150ms apart) so 6 parallel chunks measure ~270 KB/s (~2.2 Mbps)
          this.upload.onprogress?.({
            lengthComputable: true,
            loaded: Math.floor(body.size * 0.005),
            total: body.size,
          });
          await sleep(220);
          if (this.aborted) return;
          this.upload.onprogress?.({
            lengthComputable: true,
            loaded: Math.floor(body.size * 0.015),
            total: body.size,
          });
          await sleep(220);
          if (this.aborted) return;
        }
        await sleep(2);
        const bytes = await readBlob(body);
        if (this.aborted) return;
        const session = find(this.url);
        if (!session) {
          this.status = 404;
          this.responseText = JSON.stringify({ error: "Upload not found" });
        } else if (takeRejection("chunk")) {
          this.status = 400;
          this.responseText = JSON.stringify({ error: "Nope" });
        } else {
          store(session, Number(this.headers["x-chunk-offset"]), bytes);
          log.push(`chunk:${session.fileName}`);
          this.status = 200;
          this.responseText = JSON.stringify({ receivedBytes: session.ranges.at(-1)![1] });
          this.upload.onprogress?.({
            lengthComputable: true,
            loaded: bytes.length,
            total: bytes.length,
          });
        }
        this.onload?.();
      })();
    }
  }
  globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

  return {
    sessions,
    log,
    stored: () => sessions.filter((s) => s.finalized !== null && !s.deleted),
  };
}

describe("compress then upload", () => {
  const originalXhr = globalThis.XMLHttpRequest;
  const originalFetch = globalThis.fetch;
  const original = makeBytes(8 * MB, 1);
  const compressed = makeBytes(5 * MB, 2);
  const clip = (name = "clip.mov") => new File([original], name, { type: "video/quicktime" });

  beforeEach(() => {
    resetUploadStrategyCacheForTests();
    resetClientSpeedModelForTests();
    primeUploadStrategyHint("proxy_chunked");
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = originalXhr;
    globalThis.fetch = originalFetch;
    encoder.run = null;
  });

  const upload = (
    extra: {
      onProgress?: (ev: UploadProgressEvent) => void;
      onController?: (ctrl: UploadController) => void;
    } = {},
  ) => uploadMediaWithOptimization<{ name: string }>({ file: clip(), purpose: "raw", ...extra });

  it("sends finished parts while the clip is still compressing", async () => {
    const server = createFakeServer();
    let sentBeforeEncodeEnded: string[] = [];
    encoder.run = fakeEncoder({
      output: compressed,
      onStep: (step) => {
        if (step === 15) sentBeforeEncodeEnded = [...server.log];
      },
    });
    const events: UploadProgressEvent[] = [];

    await upload({ onProgress: (ev) => events.push(ev) });

    expect(sentBeforeEncodeEnded).toContain("init:clip.mp4:stream");
    expect(sentBeforeEncodeEnded).toContain("chunk:clip.mp4");
    expect(server.sessions).toHaveLength(1);
    expect(sameBytes(server.stored()[0]!.finalized!, compressed)).toBe(true);
    expect(events.some((ev) => ev.stage === "streaming_live" && ev.uploadedBytes > 0)).toBe(true);
  });

  it.each(["chunk", "size"] as const)(
    "uploads the compressed file again when a streamed %s is rejected",
    async (rejectOnce) => {
      const server = createFakeServer({ rejectOnce });
      encoder.run = fakeEncoder({ output: compressed });

      await upload();

      const [stored, ...others] = server.stored();
      expect(others).toHaveLength(0);
      expect(sameBytes(stored!.finalized!, compressed)).toBe(true);
      expect(server.sessions).toHaveLength(2);
      expect(server.sessions[0]!.deleted).toBe(true);
    },
  );

  it("waits for the whole file when storage is not known to be local", async () => {
    resetUploadStrategyCacheForTests();
    const server = createFakeServer();
    encoder.run = fakeEncoder({ output: compressed });

    await upload();

    expect(server.log).not.toContain("init:clip.mp4:stream");
    expect(sameBytes(server.stored()[0]!.finalized!, compressed)).toBe(true);
  });

  it("stores exactly the compressed file", async () => {
    const server = createFakeServer();
    encoder.run = fakeEncoder({ output: compressed });
    const events: UploadProgressEvent[] = [];

    await expect(upload({ onProgress: (ev) => events.push(ev) })).resolves.toEqual({
      name: "clip.mp4",
    });

    const [stored, ...others] = server.stored();
    expect(others).toHaveLength(0);
    expect(stored!.optimizedOnDevice).toBe(true);
    expect(sameBytes(stored!.finalized!, compressed)).toBe(true);
    expect(events.some((ev) => ev.stage === "optimizing_device")).toBe(true);
    expect(events.some((ev) => ev.stage === "uploading")).toBe(true);
  });

  it("uploads the original when compression is too slow", async () => {
    const server = createFakeServer();
    encoder.run = fakeEncoder({ output: compressed, result: "too_slow" });
    const events: UploadProgressEvent[] = [];

    await expect(upload({ onProgress: (ev) => events.push(ev) })).resolves.toEqual({
      name: "clip.mov",
    });

    const [stored, ...others] = server.stored();
    expect(others).toHaveLength(0);
    expect(stored!.optimizedOnDevice).toBe(false);
    expect(sameBytes(stored!.finalized!, original)).toBe(true);
    expect(events.some((ev) => ev.phaseDetail?.includes("skipped slow compression"))).toBe(true);
  });

  it("uploads the original when compression is skipped part-way", async () => {
    const server = createFakeServer();
    let controller: UploadController | null = null;
    encoder.run = fakeEncoder({
      output: compressed,
      onStep: (step) => {
        if (step === 11) controller!.skipDeviceOptimization();
      },
    });

    await upload({ onController: (ctrl) => (controller = ctrl) });

    const [stored, ...others] = server.stored();
    expect(others).toHaveLength(0);
    expect(sameBytes(stored!.finalized!, original)).toBe(true);
    expect(server.sessions.filter((s) => s !== stored).every((s) => s.deleted)).toBe(true);
  });

  it("stores nothing when cancelled during compression", async () => {
    const server = createFakeServer();
    let controller: UploadController | null = null;
    encoder.run = fakeEncoder({
      output: compressed,
      onStep: (step) => {
        if (step === 11) controller!.cancel();
      },
    });

    await expect(upload({ onController: (ctrl) => (controller = ctrl) })).rejects.toThrow(
      /abort|cancel/i,
    );
    await sleep(50);

    expect(server.stored()).toHaveLength(0);
    expect(server.sessions.every((s) => s.deleted)).toBe(true);
  });

  it("compresses a batch one clip at a time and never moves progress backwards", async () => {
    const server = createFakeServer();
    const encode = fakeEncoder({ output: compressed });
    let active = 0;
    let maxActive = 0;
    encoder.run = async (file, options) => {
      maxActive = Math.max(maxActive, ++active);
      try {
        return await encode(file, options);
      } finally {
        active--;
      }
    };
    const snapshots: BatchUploadSnapshot[] = [];

    const { outcomes } = await runPipelinedBatchUpload<{ name: string }>({
      files: [clip("one.mov"), clip("two.mov")],
      purpose: "raw",
      onSnapshot: (snap) => snapshots.push(snap),
    });

    expect(outcomes.map((o) => o.ok)).toEqual([true, true]);
    expect(maxActive).toBe(1);
    expect(server.stored().map((s) => s.fileName).sort()).toEqual(["one.mp4", "two.mp4"]);
    for (const stored of server.stored()) {
      expect(sameBytes(stored.finalized!, compressed)).toBe(true);
    }
    for (const index of [0, 1]) {
      const pcts = snapshots.map((snap) => snap.items[index]!.monotonicPct ?? 0);
      expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
      expect(pcts.at(-1)).toBe(100);
    }
  });

  it("paces 3-clip batches to 1 clip ahead and selects adaptive plans for Clips #2+ on slow uplinks", async () => {
    const server = createFakeServer({ slowClipOne: true });
    // Enough payload (16 MB compressed) that Clip #1 has >20s upload backlog at ~2.2 Mbps while Clip #2 encodes.
    const bigCompressed = makeBytes(16 * MB, 9);
    let oneBytesComplete = false;

    const encodeStarts: Array<{
      name: string;
      plans: Array<{ tier: string; codec: string }> | undefined;
      backlogBytesAhead: number | undefined;
      oneDoneWhenStarted: boolean;
    }> = [];

    const encode = fakeEncoder({ output: bigCompressed, steps: 4 });
    encoder.run = async (file, options) => {
      encodeStarts.push({
        name: file.name,
        plans: options.plans?.map((p) => ({ tier: p.tier, codec: p.codec })),
        backlogBytesAhead: options.backlogBytesAhead,
        oneDoneWhenStarted: oneBytesComplete,
      });
      const res = (await encode(file, options)) as ClientOptimizationOutcome;
      const firstPlan = options.plans?.[0];
      return firstPlan
        ? {
            ...res,
            codec: firstPlan.codec as ClientOptimizationOutcome["codec"],
            tier: firstPlan.tier as ClientOptimizationOutcome["tier"],
            planLabel: firstPlan.label,
          }
        : res;
    };

    const { outcomes } = await runPipelinedBatchUpload<{ name: string }>({
      files: [clip("one.mov"), clip("two.mov"), clip("three.mov")],
      purpose: "raw",
      onSnapshot: (snap) => {
        const first = snap.items[0];
        if (first && (first.stage === "finalizing" || first.stage === "ready")) {
          oneBytesComplete = true;
        }
      },
    });

    expect(outcomes.map((o) => o.ok)).toEqual([true, true, true]);
    expect(server.stored().map((s) => s.fileName).sort()).toEqual([
      "one.mp4",
      "three.mp4",
      "two.mp4",
    ]);
    expect(encodeStarts.map((e) => e.name)).toEqual(["one.mov", "two.mov", "three.mov"]);
    // Clip #1 stays on fast_hw (no adaptive plan list)
    expect(encodeStarts[0]!.plans).toBeUndefined();
    // Clip #2 starts encoding while Clip #1 is still uploading and picks adaptive plans
    expect(encodeStarts[1]!.oneDoneWhenStarted).toBe(false);
    expect(encodeStarts[1]!.backlogBytesAhead).toBeGreaterThan(0);
    expect(encodeStarts[1]!.plans?.some((p) => p.codec === "hevc")).toBe(true);
    // Clip #3 does NOT start encoding until Clip #1 finishes uploading (1-clip-ahead pacing)
    expect(encodeStarts[2]!.oneDoneWhenStarted).toBe(true);
  });
});
