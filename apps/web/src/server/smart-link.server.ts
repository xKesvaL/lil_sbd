import { desc, eq } from "drizzle-orm";
import { isDownloadable, songs } from "@lilsbd/catalog/songs";
import { isFreeDownloadBootleg } from "@lilsbd/catalog/urls";
import { db, ensureSchemaInitialized, hasRemoteDatabaseUrl } from "@lilsbd/db";
import { artistCatalogItems } from "@lilsbd/db/schema";

export interface SmartLinkTrackData {
  slug: string;
  title: string;
  artists: string[];
  releaseDateIso: string;
  artworkUrl: string;
  audioPreviewUrl: string | null;
  bpm: number | null;
  album: string | null;
  isFreeDownload: boolean;
  downloadable: boolean;
  links: {
    spotify?: string;
    soundcloud?: string;
    youtubeMusic?: string;
    appleMusic?: string;
    youtube?: string;
    preSaveUrl?: string;
    customUrl?: string;
  };
}

/**
 * Resolves a public `/listen/$slug` track from both the static catalog (`songs.ts`)
 * and the database (`artist_catalog_items`) so both released songs and upcoming
 * unreleased tracks managed in Admin Studio immediately have live Smart Links.
 */
export async function resolveSmartLinkTrackBySlug(
  rawSlug: string,
): Promise<SmartLinkTrackData | null> {
  const slug = rawSlug.trim().toLowerCase();
  if (!slug) return null;

  const staticSong = songs.find((s) => s.slug.toLowerCase() === slug) ?? null;

  let dbItem: typeof artistCatalogItems.$inferSelect | null = null;
  if (hasRemoteDatabaseUrl() || Boolean(process.env.VITEST)) {
    try {
      await ensureSchemaInitialized();
      const rows = await db
        .select()
        .from(artistCatalogItems)
        .where(eq(artistCatalogItems.slug, slug))
        .orderBy(desc(artistCatalogItems.updatedAt))
        .limit(1);
      dbItem = rows[0] ?? null;
    } catch {
      // Allow static songs.ts smart links to keep working even if DB is unavailable
      dbItem = null;
    }
  }

  if (!staticSong && !dbItem) {
    return null;
  }

  if (staticSong) {
    const staticLinks = {
      spotify: "spotify" in staticSong.links ? staticSong.links.spotify : undefined,
      soundcloud: staticSong.links.soundcloud,
      youtubeMusic: "youtubeMusic" in staticSong.links ? staticSong.links.youtubeMusic : undefined,
      appleMusic: "appleMusic" in staticSong.links ? staticSong.links.appleMusic : undefined,
      youtube: staticSong.links.youtube,
    };

    const mergedLinks = {
      spotify: dbItem?.streamingLinks?.spotify || staticLinks.spotify,
      soundcloud: dbItem?.streamingLinks?.soundcloud || staticLinks.soundcloud,
      youtubeMusic: dbItem?.streamingLinks?.youtubeMusic || staticLinks.youtubeMusic,
      appleMusic: dbItem?.streamingLinks?.appleMusic || staticLinks.appleMusic,
      youtube: dbItem?.streamingLinks?.youtube || staticLinks.youtube,
      preSaveUrl: dbItem?.streamingLinks?.preSaveUrl || undefined,
      customUrl: dbItem?.streamingLinks?.customUrl || undefined,
    };

    const freeBootleg =
      dbItem?.isFreeDownload ||
      (!mergedLinks.spotify && !mergedLinks.appleMusic && isDownloadable(staticSong));

    return {
      slug: staticSong.slug,
      title: staticSong.title,
      artists:
        dbItem?.artists && dbItem.artists.length > 0 ? dbItem.artists : staticSong.artists,
      releaseDateIso: (dbItem?.releaseDate ?? staticSong.releaseDate).toISOString(),
      artworkUrl: dbItem?.artworkUrl || staticSong.artworkUrl || "/covers/DEAD-OPS.png",
      audioPreviewUrl: staticSong.urlMP3 || dbItem?.audioPreviewUrl || null,
      bpm: dbItem?.bpm ?? null,
      album: staticSong.album ?? (dbItem?.albumOrChapter !== "Single" ? dbItem?.albumOrChapter ?? null : null),
      isFreeDownload: freeBootleg,
      downloadable: isDownloadable(staticSong),
      links: mergedLinks,
    };
  }

  // DB-only catalog item (e.g. upcoming unreleased single/EP created in Admin Studio)
  const item = dbItem!;
  const links = {
    spotify: item.streamingLinks?.spotify || undefined,
    soundcloud: item.streamingLinks?.soundcloud || undefined,
    youtubeMusic: item.streamingLinks?.youtubeMusic || undefined,
    appleMusic: item.streamingLinks?.appleMusic || undefined,
    youtube: item.streamingLinks?.youtube || undefined,
    preSaveUrl: item.streamingLinks?.preSaveUrl || undefined,
    customUrl: item.streamingLinks?.customUrl || undefined,
  };

  return {
    slug: item.slug,
    title: item.title,
    artists: item.artists && item.artists.length > 0 ? item.artists : ["LIL SBD"],
    releaseDateIso: new Date(item.releaseDate).toISOString(),
    artworkUrl: item.artworkUrl || "/covers/DEAD-OPS.png",
    audioPreviewUrl: item.audioPreviewUrl || null,
    bpm: item.bpm ?? null,
    album: item.albumOrChapter && item.albumOrChapter !== "Single" ? item.albumOrChapter : null,
    isFreeDownload: isFreeDownloadBootleg(item),
    downloadable: Boolean(item.isFreeDownload),
    links,
  };
}
