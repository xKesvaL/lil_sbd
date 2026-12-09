import { afterEach, describe, expect, it } from "vite-plus/test";
import { handleSocialMediaGet } from "#/routes/api/socials/media.$";
import {
  buildStorageKey,
  deleteMediaObject,
  normalizeStorageKey,
  putMediaObject,
} from "./media-storage.server";

describe("HTTP API Routes & Media Security", () => {
  const createdKeys: string[] = [];

  afterEach(async () => {
    while (createdKeys.length > 0) {
      const k = createdKeys.pop()!;
      await deleteMediaObject(k).catch(() => {});
    }
  });

  it("blocks path traversal and invalid namespaces on storage keys & /api/socials/media/$", async () => {
    const maliciousPaths = [
      "../.env",
      "vault/../../package.json",
      "unknown_ns/file.mp4",
      "raw/sub/nested.mp4",
      "raw/bad\0null.mp4",
    ];

    for (const bad of maliciousPaths) {
      expect(() => normalizeStorageKey(bad)).toThrow();
      const res = await handleSocialMediaGet(
        new Request(`http://localhost:3000/api/socials/media/${encodeURIComponent(bad)}`),
        bad,
      );
      expect(res.status).toBe(400);
    }

    const emptyRes = await handleSocialMediaGet(
      new Request("http://localhost:3000/api/socials/media/"),
      "",
    );
    expect(emptyRes.status).toBe(404);
  });

  it("serves stored media with accurate Content-Type, supports HTTP 206 byte-range scrubbing, and returns 416 on invalid range", async () => {
    const payload = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const key = buildStorageKey("stories", "range-test.png");
    const stored = await putMediaObject(key, payload, "image/png");
    createdKeys.push(stored.key);

    // 1. Full 200 response
    const fullRes = await handleSocialMediaGet(
      new Request(`http://localhost:3000/api/socials/media/${stored.key}`),
      stored.key,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("Content-Type")).toBe("image/png");
    expect(fullRes.headers.get("Accept-Ranges")).toBe("bytes");
    expect(await fullRes.text()).toBe("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");

    // 2. Partial 206 byte-range response (needed for <video> scrubbing on iOS Safari & Chrome)
    const partialRes = await handleSocialMediaGet(
      new Request(`http://localhost:3000/api/socials/media/${stored.key}`, {
        headers: { Range: "bytes=10-15" },
      }),
      stored.key,
    );
    expect(partialRes.status).toBe(206);
    expect(partialRes.headers.get("Content-Range")).toBe(`bytes 10-15/${payload.byteLength}`);
    expect(partialRes.headers.get("Content-Length")).toBe("6");
    expect(await partialRes.text()).toBe("ABCDEF");

    // 3. Out-of-bounds range -> 416 Range Not Satisfiable
    const oobRes = await handleSocialMediaGet(
      new Request(`http://localhost:3000/api/socials/media/${stored.key}`, {
        headers: { Range: "bytes=999-1200" },
      }),
      stored.key,
    );
    expect(oobRes.status).toBe(416);

    // 4. Non-existent valid key -> 404
    const missingRes = await handleSocialMediaGet(
      new Request("http://localhost:3000/api/socials/media/thumbs/does-not-exist-999.jpg"),
      "thumbs/does-not-exist-999.jpg",
    );
    expect(missingRes.status).toBe(404);
  });
});
