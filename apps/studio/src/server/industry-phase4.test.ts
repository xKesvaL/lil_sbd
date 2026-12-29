import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { artistCatalogItems, socialPosts, user } from "@lilsbd/db/schema";
import {
  createPromoKit,
  getPublicPromoKitByToken,
  listWorkspacePromoKits,
  revokePromoKit,
  submitPromoKitFeedback,
} from "./promo-kits.server";
import {
  detectDspPlatform,
  parseArtistAndTitle,
  resolveTrackMetadataFromUrl,
} from "./track-import.server";
import { ensureWorkspaceContext } from "./workspaces.server";

describe("Phase 4 — Zero-API Track URL Importer & DJ/Curator Promo Kits", () => {
  beforeAll(async () => {
    await ensureSchemaInitialized();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces strict HTTPS & allowlisted DSP hosts in detectDspPlatform (SSRF protection)", () => {
    expect(() => detectDspPlatform("http://open.spotify.com/track/123")).toThrow(/https/i);
    expect(() => detectDspPlatform("https://127.0.0.1/admin")).toThrow(/supported urls/i);
    expect(() => detectDspPlatform("https://localhost:3000/api")).toThrow(/supported urls/i);
    expect(() => detectDspPlatform("https://evil.example.com/track/1")).toThrow(/supported urls/i);
    expect(() => detectDspPlatform("not-a-url")).toThrow(/valid/i);

    const sp = detectDspPlatform("https://open.spotify.com/track/abc123?si=trackingtoken");
    expect(sp.platform).toBe("spotify");
    expect(sp.normalizedUrl).toBe("https://open.spotify.com/track/abc123");

    const yt = detectDspPlatform("https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=noise");
    expect(yt.platform).toBe("youtubeMusic");
    expect(yt.normalizedUrl).toBe("https://music.youtube.com/watch?v=dQw4w9WgXcQ");

    const sc = detectDspPlatform("https://soundcloud.com/lilsbd/phonkyzaag?utm_source=ig");
    expect(sc.platform).toBe("soundcloud");
    expect(sc.normalizedUrl).toBe("https://soundcloud.com/lilsbd/phonkyzaag");

    const am = detectDspPlatform("https://music.apple.com/us/album/phonkyzaag/123456?i=789");
    expect(am.platform).toBe("appleMusic");
    expect(am.normalizedUrl).toBe("https://music.apple.com/us/album/phonkyzaag/123456");
  });

  it("parses artist & title cleanly and imports metadata via public oEmbed / OpenGraph without API keys", async () => {
    expect(parseArtistAndTitle("Lil SBD & Artist B - PHONKYZAAG (Official Audio)")).toEqual({
      title: "PHONKYZAAG",
      artists: ["Lil SBD", "Artist B"],
    });
    expect(parseArtistAndTitle("NO SLEEP by Lil SBD")).toEqual({
      title: "NO SLEEP",
      artists: ["Lil SBD"],
    });

    const fetchMock = vi.spyOn(globalThis, "fetch");

    // 1. Spotify oEmbed
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "PHONKYZAAG",
          author_name: "Lil SBD",
          thumbnail_url: "https://i.scdn.co/image/cover123",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const spMeta = await resolveTrackMetadataFromUrl("https://open.spotify.com/track/xyz?si=1");
    expect(spMeta.platform).toBe("spotify");
    expect(spMeta.title).toBe("PHONKYZAAG");
    expect(spMeta.artists).toEqual(["Lil SBD"]);
    expect(spMeta.artworkUrl).toBe("https://i.scdn.co/image/cover123");
    expect(spMeta.streamingLinks.spotify).toBe("https://open.spotify.com/track/xyz");

    // 2. Apple Music OpenGraph
    fetchMock.mockResolvedValueOnce(
      new Response(
        `<html><head>
          <meta property="og:title" content="OVERDRIVE by Lil SBD" />
          <meta property="og:image" content="https://is1-ssl.mzstatic.com/art.jpg" />
        </head><body></body></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      ),
    );
    const amMeta = await resolveTrackMetadataFromUrl(
      "https://music.apple.com/us/album/overdrive/999",
    );
    expect(amMeta.platform).toBe("appleMusic");
    expect(amMeta.title).toBe("OVERDRIVE");
    expect(amMeta.artists).toEqual(["Lil SBD"]);
    expect(amMeta.artworkUrl).toBe("https://is1-ssl.mzstatic.com/art.jpg");
    expect(amMeta.streamingLinks.appleMusic).toBe("https://music.apple.com/us/album/overdrive/999");
  });

  it("runs the full DJ Promo Kit lifecycle: create, feedback-gate, unlock signed downloads, track stats, and revoke", async () => {
    const uid = `promo-user-${randomUUID()}`;
    await db.insert(user).values({
      id: uid,
      name: "Promo Artist",
      email: `${uid}@example.com`,
      emailVerified: true,
    });
    const ctx = await ensureWorkspaceContext(uid, { name: "Promo Artist" });

    const trackId = `track-${randomUUID()}`;
    await db.insert(artistCatalogItems).values({
      id: trackId,
      userId: uid,
      workspaceId: ctx.workspace.id,
      type: "track",
      title: "ZAAG ANTHEM",
      slug: `zaag-anthem-${trackId.slice(-6)}`,
      releaseDate: new Date("2027-02-01T00:00:00.000Z"),
      bpm: 200,
      keySignature: "F Minor",
      genreTag: "Uptempo Hardcore",
      artworkUrl: "/api/socials/media/thumbs/cover.jpg",
      audioPreviewUrl: "/api/socials/media/masters/zaag-preview.mp3",
      masterAudioPath: "/api/socials/media/masters/zaag-master.wav",
      artists: ["Promo Artist"],
      audioAnalysis: {
        version: 3,
        durationSec: 180,
        sampleRate: 22050,
        bpm: 200,
        beatConfidence: 0.94,
        firstBeatSec: 0,
        beatsSec: [],
        barsSec: [],
        drops: [
          {
            id: "d1",
            kind: "drop",
            label: "1st Drop",
            startSec: 28,
            endSec: 56,
            dropImpactSec: 32,
            peakEnergy: 1.0,
          },
        ],
        energyEnvelope: [0.3, 1.0],
        envelopeStepSec: 1,
        analyzedAt: new Date().toISOString(),
      },
    });

    await db.insert(socialPosts).values({
      id: `post-${randomUUID()}`,
      userId: uid,
      workspaceId: ctx.workspace.id,
      catalogItemId: trackId,
      title: "ZAAG ANTHEM — Teaser 1",
      status: "ready",
      reviewStatus: "approved",
      platforms: ["instagram_reels"],
      pillar: "drop_showcase",
      videoUrl: "/api/socials/media/rendered/teaser-1.mp4",
      thumbnailUrl: "/api/socials/media/thumbs/teaser-1.jpg",
    });

    // 1. Create gated Promo Kit
    const kit = await createPromoKit({
      userId: uid,
      workspaceId: ctx.workspace.id,
      catalogItemId: trackId,
      title: "ZAAG ANTHEM — Promo Pool",
      pressNote: "200 BPM uptempo weapon. Support appreciated.",
      requireFeedbackForDownload: true,
      allowMasterDownload: true,
      includeTeaserClips: true,
      expiresInDays: 14,
    });
    expect(kit.token.length).toBeGreaterThan(10);

    // 2. Public fetch before feedback: downloads must be null (gated), Audio Brain drops exposed, stream URL signed
    const pubBefore = await getPublicPromoKitByToken(kit.token);
    expect(pubBefore).not.toBeNull();
    expect(pubBefore?.downloads).toBeNull();
    expect(pubBefore?.track.drops).toHaveLength(1);
    expect(pubBefore?.track.drops[0]?.label).toBe("1st Drop");
    expect(pubBefore?.track.streamAudioUrl).toContain("sig=");

    // 3. Submit 15-sec DJ feedback -> unlocks signed download bundle
    const unlocked = await submitPromoKitFeedback({
      token: kit.token,
      recipientName: "DJ Test",
      recipientEmail: "dj@festival.fm",
      affiliation: "Hardcore Radio",
      rating: 5,
      willSupport: true,
      favoriteDropLabel: "1st Drop",
      comment: "Playing this at closing set Saturday!",
    });
    expect(unlocked.feedback.rating).toBe(5);
    expect(unlocked.feedback.willSupport).toBe(true);
    expect(unlocked.downloads.masterAudioUrl).toContain("sig=");
    expect(unlocked.downloads.artworkUrl).toContain("sig=");
    expect(unlocked.downloads.teaserVideos).toHaveLength(1);
    expect(unlocked.downloads.teaserVideos[0]?.videoUrl).toContain("sig=");

    // 4. Workspace list reflects views, downloads, rating & support count
    const kits = await listWorkspacePromoKits(uid, ctx.workspace.id);
    const listed = kits.find((k) => k.id === kit.id);
    expect(listed).toBeTruthy();
    expect(listed?.viewsCount).toBe(1);
    expect(listed?.downloadsCount).toBe(1);
    expect(listed?.avgRating).toBe(5);
    expect(listed?.supportCount).toBe(1);
    expect(listed?.feedback).toHaveLength(1);

    // 5. Revoke link -> public loader returns null
    await revokePromoKit(uid, kit.id);
    const pubAfterRevoke = await getPublicPromoKitByToken(kit.token);
    expect(pubAfterRevoke).toBeNull();
  });
});
