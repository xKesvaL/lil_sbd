import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { songs } from "@lilsbd/catalog/songs";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { artistCatalogItems, user } from "@lilsbd/db/schema";
import { resolveSmartLinkTrackBySlug } from "#/server/smart-link.server";

const PUBLIC_DIR = resolve(process.cwd(), "public");
const MEDIA_DIR = resolve(process.cwd(), "media");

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
        const mp3Path = resolve(MEDIA_DIR, song.urlMP3.replace(/^\/+/, ""));
        expect(existsSync(mp3Path), `Missing MP3 audio on disk: ${song.urlMP3}`).toBe(true);
      }

      if (song.urlWAV.startsWith("/")) {
        const wavPath = resolve(MEDIA_DIR, song.urlWAV.replace(/^\/+/, ""));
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

  it("verifies public/manifest.json is valid JSON with existing icons", () => {
    for (const manifestFile of ["manifest.json"]) {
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

  it("resolves /listen/$slug from both static songs.ts and DB-only upcoming tracks", async () => {
    await ensureSchemaInitialized();

    const staticTrack = await resolveSmartLinkTrackBySlug("phonkyzaag");
    expect(staticTrack).not.toBeNull();
    expect(staticTrack?.title).toBe("PHONKYZAAG");
    expect(staticTrack?.links.spotify).toContain("spotify.com");

    const bootlegTrack = await resolveSmartLinkTrackBySlug("party-started");
    expect(bootlegTrack).not.toBeNull();
    expect(bootlegTrack?.isFreeDownload).toBe(true);
    expect(bootlegTrack?.artists).toContain("Infliction");

    // Insert a brand-new unreleased DB-only catalog track
    const userId = `u-p3-${Date.now()}`;
    await db.insert(user).values({
      id: userId,
      name: "LIL SBD",
      email: `${userId}@example.com`,
      emailVerified: true,
    });
    await db.insert(artistCatalogItems).values({
      id: `cat-p3-${Date.now()}`,
      userId,
      type: "track",
      slug: "upcoming-zaag-id",
      title: "UPCOMING ZAAG ID",
      releaseDate: new Date("2028-01-15T00:00:00.000Z"),
      bpm: 205,
      artists: ["LIL SBD", "Nitram"],
      collaboratorHandles: ["@nitramkrach"],
      isFreeDownload: false,
      streamingLinks: { preSaveUrl: "https://presave.example.com/upcoming-zaag-id" },
    });

    const dbOnlyTrack = await resolveSmartLinkTrackBySlug("upcoming-zaag-id");
    expect(dbOnlyTrack).not.toBeNull();
    expect(dbOnlyTrack?.title).toBe("UPCOMING ZAAG ID");
    expect(dbOnlyTrack?.artists).toEqual(["LIL SBD", "Nitram"]);
    expect(dbOnlyTrack?.links.preSaveUrl).toBe("https://presave.example.com/upcoming-zaag-id");
  });
});
