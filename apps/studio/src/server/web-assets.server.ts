import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { getPublicSiteOrigin } from "@lilsbd/catalog/urls";
import { getScratchDir } from "./media-storage.server";

function sanitizeRelativeAssetPath(rawPath: string): string | null {
  const cleaned = rawPath.trim().replace(/^\/+/, "");
  if (!cleaned) return null;
  const normalized = normalize(cleaned).replace(/\\/g, "/");
  if (normalized.startsWith("..") || normalized.includes("/../")) {
    return null;
  }
  return normalized;
}

/**
 * Checks local monorepo/workspace `public` folders synchronously without hitting the network.
 */
export function findLocalPublicWebAsset(rawPath: string): string | null {
  const rel = sanitizeRelativeAssetPath(rawPath);
  if (!rel) return null;

  const cwd = process.cwd();
  const candidates = [
    resolve(cwd, "public", rel),
    resolve(cwd, ".output", "public", rel),
    // Local monorepo sibling `apps/web/public` and `apps/web/media` (used in `turbo dev` and Vitest)
    resolve(cwd, "..", "web", "public", rel),
    resolve(cwd, "..", "web", "media", rel),
    // When invoked from monorepo root
    resolve(cwd, "apps", "web", "public", rel),
    resolve(cwd, "apps", "web", "media", rel),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves a public site asset (`/songs/*`, `/covers/*`) to a local file path for FFmpeg/DSP.
 * 1. Reads directly from local `apps/web/public` during local dev & Vitest (zero copy).
 * 2. In production (separate Docker containers), fetches once from `PUBLIC_SITE_URL` (`https://lilsbd.com`)
 *    and caches under `<SOCIAL_DATA_DIR>/scratch/web-assets/` for subsequent renders.
 */
export async function resolvePublicWebAsset(
  rawPath: string,
): Promise<{ localPath: string; isTemporary: boolean } | null> {
  const local = findLocalPublicWebAsset(rawPath);
  if (local) {
    return { localPath: local, isTemporary: false };
  }

  const rel = sanitizeRelativeAssetPath(rawPath);
  if (!rel) return null;

  const cachePath = join(getScratchDir(), "web-assets", ...rel.split("/"));
  if (existsSync(cachePath)) {
    return { localPath: cachePath, isTemporary: false };
  }

  const origin = getPublicSiteOrigin().replace(/\/+$/, "");
  const encodedPath = rel
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const remoteUrl = `${origin}/${encodedPath}`;

  try {
    const res = await fetch(remoteUrl);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0) return null;

    mkdirSync(dirname(cachePath), { recursive: true });
    const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, buf);
    renameSync(tmpPath, cachePath);
    return { localPath: cachePath, isTemporary: false };
  } catch {
    return null;
  }
}
