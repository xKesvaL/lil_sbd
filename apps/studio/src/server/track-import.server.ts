import type { StreamingLinks } from "@lilsbd/db/schema";

export type ImportedDspPlatform =
  | "spotify"
  | "soundcloud"
  | "youtube"
  | "youtubeMusic"
  | "appleMusic";

export interface ImportedTrackMetadata {
  platform: ImportedDspPlatform;
  canonicalUrl: string;
  title: string;
  artists: string[];
  artworkUrl: string | null;
  streamingLinks: Partial<StreamingLinks>;
}

const HOST_TO_PLATFORM: Record<string, ImportedDspPlatform> = {
  "open.spotify.com": "spotify",
  "spotify.com": "spotify",
  "soundcloud.com": "soundcloud",
  "www.soundcloud.com": "soundcloud",
  "m.soundcloud.com": "soundcloud",
  "youtube.com": "youtube",
  "www.youtube.com": "youtube",
  "m.youtube.com": "youtube",
  "youtu.be": "youtube",
  "music.youtube.com": "youtubeMusic",
  "music.apple.com": "appleMusic",
};

/**
 * Validates that a pasted URL is HTTPS on an allowlisted music DSP domain
 * (strict SSRF protection — rejects private IPs, localhost, and arbitrary hosts).
 */
export function detectDspPlatform(rawUrl: string): {
  platform: ImportedDspPlatform;
  normalizedUrl: string;
} {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Paste a valid Spotify, SoundCloud, YouTube, or Apple Music URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Track URL must use https://");
  }

  const host = parsed.hostname.toLowerCase();
  const platform = HOST_TO_PLATFORM[host];
  if (!platform) {
    throw new Error(
      "Supported URLs: open.spotify.com, soundcloud.com, youtube.com, music.youtube.com, and music.apple.com.",
    );
  }

  // Strip noisy tracking params while preserving YouTube video ID (`v`)
  const cleanUrl = new URL(parsed.origin + parsed.pathname);
  const vParam = parsed.searchParams.get("v");
  if (vParam && (platform === "youtube" || platform === "youtubeMusic")) {
    cleanUrl.searchParams.set("v", vParam);
  }

  return {
    platform,
    normalizedUrl: cleanUrl.toString(),
  };
}

/**
 * Extracts clean track title and artist list from DSP oEmbed / OpenGraph titles
 * (handles "Artist - Track", "Track by Artist", and strips "(Official Audio)" noise).
 */
export function parseArtistAndTitle(
  rawTitle: string,
  authorName?: string | null,
): { title: string; artists: string[] } {
  const cleaned = rawTitle
    .replace(/\s*\((?:official\s*(?:audio|video|music\s*video|visualizer)|lyric\s*video)\)\s*/gi, " ")
    .replace(/\s*\[(?:official\s*(?:audio|video|music\s*video)|free\s*download)\]\s*/gi, " ")
    .replace(/\s*\|\s*(?:spotify|soundcloud|apple\s*music|youtube).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

  const splitArtists = (s: string) =>
    Array.from(
      new Set(
        s
          .split(/\s*(?:,|&| x | feat\.? | ft\.? )\s*/i)
          .map((a) => a.trim())
          .filter(Boolean),
      ),
    );

  // Pattern 1: "Artist - Track Title"
  const dashMatch = /^(.+?)\s+[-–—]\s+(.+)$/.exec(cleaned);
  if (dashMatch) {
    const left = dashMatch[1]!.trim();
    const right = dashMatch[2]!.trim();
    if (left.length <= 60 && right.length >= 1) {
      return {
        title: right.slice(0, 120),
        artists: splitArtists(left),
      };
    }
  }

  // Pattern 2: "Track Title by Artist" (SoundCloud / Apple Music)
  const byMatch = /^(.+?)\s+by\s+(.+)$/i.exec(cleaned);
  if (byMatch) {
    const trackPart = byMatch[1]!.trim();
    const artistPart = byMatch[2]!.trim();
    if (trackPart.length >= 1 && artistPart.length <= 60) {
      return {
        title: trackPart.slice(0, 120),
        artists: splitArtists(artistPart),
      };
    }
  }

  const cleanAuthor = (authorName ?? "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/\s*Official$/i, "")
    .trim();

  return {
    title: cleaned.slice(0, 120) || "Untitled Track",
    artists: cleanAuthor ? splitArtists(cleanAuthor) : [],
  };
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:39|039|x27);/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function extractMetaTag(htmlHead: string, property: string): string | null {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i"),
  ];
  for (const re of patterns) {
    const m = re.exec(htmlHead);
    if (m?.[1]) {
      return decodeHtmlEntities(m[1]);
    }
  }
  return null;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let bytesRead = 0;
  let out = "";
  try {
    while (bytesRead < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - bytesRead;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      bytesRead += chunk.byteLength;
      out += decoder.decode(chunk, { stream: true });
      if (bytesRead >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    out += decoder.decode();
    return out;
  } finally {
    reader.releaseLock();
  }
}

async function fetchWithTimeout(url: string, timeoutMs = 8_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "SocialAutopilotStudio/1.0 (+https://studio.lilsbd.com)",
        Accept: "application/json, text/html;q=0.9",
      },
    });
    if (res.url) {
      const finalUrl = new URL(res.url);
      if (finalUrl.protocol !== "https:") {
        throw new Error("Redirected track URL must use https://");
      }
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zero-API, self-contained track URL importer using official public oEmbed endpoints
 * (Spotify, SoundCloud, YouTube) and OpenGraph metadata (Apple Music) — no API keys required.
 */
export async function resolveTrackMetadataFromUrl(rawUrl: string): Promise<ImportedTrackMetadata> {
  const { platform, normalizedUrl } = detectDspPlatform(rawUrl);
  const streamingLinks: Partial<StreamingLinks> = {
    [platform]: normalizedUrl,
  };

  let rawTitle = "";
  let authorName: string | null = null;
  let artworkUrl: string | null = null;

  if (platform === "spotify" || platform === "soundcloud" || platform === "youtube" || platform === "youtubeMusic") {
    const oembedEndpoint =
      platform === "spotify"
        ? `https://open.spotify.com/oembed?url=${encodeURIComponent(normalizedUrl)}`
        : platform === "soundcloud"
          ? `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(normalizedUrl)}`
          : `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(normalizedUrl)}`;

    const res = await fetchWithTimeout(oembedEndpoint);
    if (!res.ok) {
      throw new Error(`Could not read track metadata from ${platform} (HTTP ${res.status}).`);
    }
    const json = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    rawTitle = (json.title ?? "").trim();
    authorName = json.author_name?.trim() ?? null;
    artworkUrl = json.thumbnail_url?.trim() ?? null;
  } else {
    // Apple Music: stream-bounded OpenGraph <head> parse (never buffers >250 KB)
    const res = await fetchWithTimeout(normalizedUrl);
    if (!res.ok) {
      throw new Error(`Could not read Apple Music page (HTTP ${res.status}).`);
    }
    const html = await readBoundedText(res, 250_000);
    const headEnd = html.search(/<\/head>/i);
    const headSlice = headEnd > 0 ? html.slice(0, headEnd) : html;
    rawTitle =
      extractMetaTag(headSlice, "og:title") ??
      extractMetaTag(headSlice, "twitter:title") ??
      "";
    artworkUrl =
      extractMetaTag(headSlice, "og:image") ??
      extractMetaTag(headSlice, "twitter:image") ??
      null;
  }

  if (!rawTitle) {
    throw new Error("Could not extract track title from that URL. Verify the link is public.");
  }

  const parsed = parseArtistAndTitle(rawTitle, authorName);

  return {
    platform,
    canonicalUrl: normalizedUrl,
    title: parsed.title,
    artists: parsed.artists,
    artworkUrl,
    streamingLinks,
  };
}
