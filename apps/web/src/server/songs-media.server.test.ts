import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  handleSongAssetRequest,
  resolveSongsDirectory,
  sanitizeSongFileName,
} from "#/server/songs-media.server";

describe("songs media streaming handler (/songs/*)", () => {
  const songsDir = resolveSongsDirectory();

  it("sanitizes valid audio filenames and rejects traversal or non-audio paths", () => {
    expect(sanitizeSongFileName("induzaag.mp3")).toBe("induzaag.mp3");
    expect(sanitizeSongFileName("induzaag.wav")).toBe("induzaag.wav");
    expect(sanitizeSongFileName("../package.json")).toBeNull();
    expect(sanitizeSongFileName("%2e%2e%2fpackage.json")).toBeNull();
    expect(sanitizeSongFileName("nested/induzaag.mp3")).toBeNull();
    expect(sanitizeSongFileName(".env")).toBeNull();
    expect(sanitizeSongFileName("readme.txt")).toBeNull();
    expect(sanitizeSongFileName("")).toBeNull();
  });

  it("serves HEAD requests with accurate audio headers and empty body", async () => {
    const fileStat = statSync(join(songsDir, "induzaag.wav"));
    const req = new Request("http://localhost:3000/songs/induzaag.wav", { method: "HEAD" });
    const res = await handleSongAssetRequest(req, "induzaag.wav", songsDir);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe(String(fileStat.size));
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("etag")).toBeTruthy();
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it("supports HTTP 206 Partial Content byte-range streaming and 416 on invalid ranges", async () => {
    const fileStat = statSync(join(songsDir, "induzaag.mp3"));
    const rangeReq = new Request("http://localhost:3000/songs/induzaag.mp3", {
      method: "GET",
      headers: { Range: "bytes=0-1023" },
    });
    const rangeRes = await handleSongAssetRequest(rangeReq, "induzaag.mp3", songsDir);

    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("audio/mpeg");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-1023/${fileStat.size}`);
    expect(rangeRes.headers.get("content-length")).toBe("1024");
    expect((await rangeRes.arrayBuffer()).byteLength).toBe(1024);

    const invalidRangeReq = new Request("http://localhost:3000/songs/induzaag.mp3", {
      method: "GET",
      headers: { Range: `bytes=${fileStat.size + 100}-${fileStat.size + 200}` },
    });
    const invalidRes = await handleSongAssetRequest(invalidRangeReq, "induzaag.mp3", songsDir);
    expect(invalidRes.status).toBe(416);
    expect(invalidRes.headers.get("content-range")).toBe(`bytes */${fileStat.size}`);
  });

  it("returns 304 Not Modified when If-None-Match matches ETag", async () => {
    const firstRes = await handleSongAssetRequest(
      new Request("http://localhost:3000/songs/induzaag.mp3", { method: "HEAD" }),
      "induzaag.mp3",
      songsDir,
    );
    const etag = firstRes.headers.get("etag")!;
    expect(etag).toBeTruthy();

    const cachedRes = await handleSongAssetRequest(
      new Request("http://localhost:3000/songs/induzaag.mp3", {
        method: "GET",
        headers: { "If-None-Match": etag },
      }),
      "induzaag.mp3",
      songsDir,
    );
    expect(cachedRes.status).toBe(304);
  });

  it("returns 404 for missing or traversal files", async () => {
    const missing = await handleSongAssetRequest(
      new Request("http://localhost:3000/songs/nonexistent-track.mp3"),
      "nonexistent-track.mp3",
      songsDir,
    );
    expect(missing.status).toBe(404);

    const traversal = await handleSongAssetRequest(
      new Request("http://localhost:3000/songs/..%2Fpackage.json"),
      "../package.json",
      songsDir,
    );
    expect(traversal.status).toBe(404);
  });
});
