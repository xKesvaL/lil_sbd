import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSmartLinkTrackBySlug } from "#/server/smart-link.server";
import { songs } from "./songs";

const PUBLIC_DIR = resolve(process.cwd(), "public");

describe("Public Catalog, Asset Files & PWA Manifest Integrity", () => {
  it("verifies every song in songs.ts has unique slug, valid metadata, existing artwork/audio files, and live /listen/$slug resolution", async () => {
    expect(songs.length).toBeGreaterThan(0);

    const seenSlugs = new Set<string>();
    for (const song of songs) {
      expect(song.slug.trim()).toBeTruthy();
      expect(seenSlugs.has(song.slug)).toBe(false);
      seenSlugs.add(song.slug);

      expect(song.title.trim()).toBeTruthy();
      expect(song.artists.length).toBeGreaterThan(0);
      expect(Number.isNaN(song.releaseDate.getTime())).toBe(false);

      if (song.artworkUrl?.startsWith("/")) {
        const artPath = resolve(PUBLIC_DIR, song.artworkUrl.replace(/^\/+/, ""));
        expect(existsSync(artPath), `Missing cover artwork on disk: ${song.artworkUrl}`).toBe(true);
      }

      if (song.urlMP3.startsWith("/")) {
        const mp3Path = resolve(PUBLIC_DIR, song.urlMP3.replace(/^\/+/, ""));
        expect(existsSync(mp3Path), `Missing MP3 audio on disk: ${song.urlMP3}`).toBe(true);
      }

      if (song.urlWAV.startsWith("/")) {
        const wavPath = resolve(PUBLIC_DIR, song.urlWAV.replace(/^\/+/, ""));
        expect(existsSync(wavPath), `Missing WAV audio on disk: ${song.urlWAV}`).toBe(true);
      }

      for (const [provider, href] of Object.entries(song.links)) {
        if (href) {
          expect(href.startsWith("https://"), `Invalid ${provider} link on ${song.slug}`).toBe(true);
        }
      }

      const resolved = await resolveSmartLinkTrackBySlug(song.slug);
      expect(resolved, `/listen/${song.slug} failed to resolve`).not.toBeNull();
      expect(resolved?.title).toBe(song.title);
    }
  });

  it("verifies public/manifest.json and public/studio-manifest.json are valid JSON with existing icons", () => {
    for (const manifestFile of ["manifest.json", "studio-manifest.json"]) {
      const fullPath = resolve(PUBLIC_DIR, manifestFile);
      expect(existsSync(fullPath), `Missing ${manifestFile}`).toBe(true);

      const parsed = JSON.parse(readFileSync(fullPath, "utf8")) as {
        name: string;
        start_url: string;
        display: string;
        icons: Array<{ src: string; sizes: string }>;
      };
      expect(parsed.name).toBeTruthy();
      expect(parsed.start_url).toBeTruthy();
      expect(parsed.display).toBe("standalone");
      expect(parsed.icons.length).toBeGreaterThan(0);

      for (const icon of parsed.icons) {
        const iconPath = resolve(PUBLIC_DIR, icon.src.replace(/^\/+/, ""));
        expect(existsSync(iconPath), `Missing icon ${icon.src} referenced by ${manifestFile}`).toBe(
          true,
        );
      }
    }
  });
});
