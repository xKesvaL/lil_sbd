export const DEFAULT_PUBLIC_SITE_URL = "https://lilsbd.com";

function readVitePublicSiteUrl(): string | undefined {
  try {
    const meta = import.meta as unknown as {
      env?: { VITE_PUBLIC_SITE_URL?: string; DEV?: boolean };
    };
    const configured = meta.env?.VITE_PUBLIC_SITE_URL?.trim();
    if (configured) return configured;
    if (meta.env?.DEV) return "http://localhost:3000";
  } catch {
    // ignore in non-Vite runtimes
  }
  return undefined;
}

function readNodeEnv(): Record<string, string | undefined> | undefined {
  const g = globalThis as unknown as {
    process?: { env?: Record<string, string | undefined> };
  };
  return g.process?.env;
}

function readNodePublicSiteUrl(): string | undefined {
  const env = readNodeEnv();
  if (!env) return undefined;
  const configured = env.PUBLIC_SITE_URL?.trim() || env.VITE_PUBLIC_SITE_URL?.trim();
  if (configured) return configured;
  if (env.NODE_ENV !== "production" && !env.VITEST) {
    return "http://localhost:3000";
  }
  return undefined;
}

/**
 * Returns the public artist site origin (`https://lilsbd.com` in production,
 * `http://localhost:3000` in local dev unless overridden via PUBLIC_SITE_URL / VITE_PUBLIC_SITE_URL).
 */
export function getPublicSiteOrigin(): string {
  const raw = readVitePublicSiteUrl() ?? readNodePublicSiteUrl() ?? DEFAULT_PUBLIC_SITE_URL;
  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return DEFAULT_PUBLIC_SITE_URL;
  }
}

/**
 * Normalizes a public-facing site URL used in outward smart links, captions, and bios.
 * Always falls back to `https://lilsbd.com` rather than leaking localhost URLs into published social posts.
 */
export function normalizeBaseSiteUrl(baseUrl?: string | null): string {
  const envPublic = readNodeEnv()?.PUBLIC_SITE_URL?.trim();
  const isEnvLocal =
    !envPublic ||
    envPublic.includes("localhost") ||
    envPublic.includes("127.0.0.1") ||
    envPublic.includes("0.0.0.0");

  const raw = (baseUrl?.trim() || (!isEnvLocal ? envPublic : "") || DEFAULT_PUBLIC_SITE_URL).trim();
  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    if (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "0.0.0.0"
    ) {
      return DEFAULT_PUBLIC_SITE_URL;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return DEFAULT_PUBLIC_SITE_URL;
  }
}

/**
 * Resolves static track asset URLs (`/covers/*`, `/songs/*`) against the public site origin
 * when rendered from a separate host like `studio.lilsbd.com`.
 * Leaves absolute URLs (`http(s)://`, `blob:`, `data:`) and Studio API URLs (`/api/*`) untouched.
 */
export function resolvePublicAssetUrl(
  url?: string | null,
  originOverride?: string | null,
): string {
  const trimmed = url?.trim() ?? "";
  if (!trimmed) return "";
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("/api/")
  ) {
    return trimmed;
  }
  if (trimmed.startsWith("/covers/") || trimmed.startsWith("/songs/")) {
    const origin = (originOverride?.trim() || getPublicSiteOrigin()).replace(/\/+$/, "");
    return `${origin}${trimmed}`;
  }
  return trimmed;
}

export function buildTrackSmartLink(slug: string, baseUrl?: string | null): string {
  const cleanSlug = slug.trim().replace(/^\/+/, "");
  const origin = normalizeBaseSiteUrl(baseUrl);
  return `${origin}/listen/${encodeURIComponent(cleanSlug)}`;
}

export function buildTrackDownloadLink(slug: string, baseUrl?: string | null): string {
  const cleanSlug = slug.trim().replace(/^\/+/, "");
  const origin = normalizeBaseSiteUrl(baseUrl);
  return `${origin}/download?track=${encodeURIComponent(cleanSlug)}`;
}

export function isFreeDownloadBootleg(track: {
  isFreeDownload?: boolean | null;
  streamingLinks?: {
    spotify?: string;
    appleMusic?: string;
    soundcloud?: string;
    youtube?: string;
  } | null;
}): boolean {
  if (track.isFreeDownload) return true;
  const links = track.streamingLinks ?? {};
  // Tracks with SoundCloud/YouTube but no Spotify/Apple Music are bootlegs/DJ tools
  return !links.spotify && !links.appleMusic && Boolean(links.soundcloud || links.youtube);
}

export function resolvePrimaryTrackLink(
  track: {
    slug?: string | null;
    isFreeDownload?: boolean | null;
    streamingLinks?: {
      spotify?: string;
      appleMusic?: string;
      soundcloud?: string;
      youtube?: string;
      preSaveUrl?: string;
      customUrl?: string;
    } | null;
  } | null,
  defaultBioLink?: string | null,
): string {
  if (!track) {
    return normalizeBaseSiteUrl(defaultBioLink);
  }
  const slug = track.slug?.trim();
  if (isFreeDownloadBootleg(track) && slug) {
    return buildTrackDownloadLink(slug, defaultBioLink);
  }
  if (slug) {
    return buildTrackSmartLink(slug, defaultBioLink);
  }
  return (
    track.streamingLinks?.spotify ||
    track.streamingLinks?.soundcloud ||
    track.streamingLinks?.youtube ||
    track.streamingLinks?.preSaveUrl ||
    track.streamingLinks?.customUrl ||
    normalizeBaseSiteUrl(defaultBioLink)
  );
}
