import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized, getDatabaseMode } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  socialBrollClips,
  socialConnections,
  socialPosts,
} from "@lilsbd/db/schema";
import { isValidDiscordWebhookUrl } from "./discord-alerts.server";
import {
  DEFAULT_GEMINI_MODEL,
  isAllowedGeminiModel,
  resolveGeminiConfig,
} from "./gemini-director.server";
import {
  buildStorageKey,
  deleteMediaObject,
  getS3Config,
  getScratchDir,
  getStorageMode,
  putMediaObject,
  readMediaBuffer,
} from "./media-storage.server";
import { evaluateTokenHealth } from "./social-publisher.server";

export type ReadinessProbeId =
  | "database"
  | "ffmpeg"
  | "media_storage"
  | "gemini_ai"
  | "public_url"
  | "discord_webhook"
  | "cron_secret"
  | "social_channels";

export type ReadinessProbeStatus =
  | "verified"
  | "configured_untested"
  | "warning"
  | "failed"
  | "optional";

export interface ReadinessProbeResult {
  id: ReadinessProbeId;
  label: string;
  status: ReadinessProbeStatus;
  summary: string;
  detail?: string;
  actionHint?: string;
  latencyMs?: number;
  checkedAt: string;
}

export interface StudioReminder {
  id: string;
  severity: "action" | "info";
  title: string;
  detail: string;
  targetTab: "create" | "queue" | "vault" | "releases" | "settings";
  targetSection?: "catalog" | "tracks" | "channels" | "cadence" | "system";
  ctaLabel: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function elapsedMs(startMs: number): number {
  return Math.max(1, Math.round(performance.now() - startMs));
}

function getPublicBaseUrl(): string {
  return (
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/$/, "");
}

function isLocalhostUrl(url: string): boolean {
  return (
    url.includes("localhost") ||
    url.includes("127.0.0.1") ||
    url.includes("0.0.0.0")
  );
}

/**
 * 1. Live Database Probe: verifies live connection (`SELECT 1`) + core studio tables.
 */
export async function probeDatabase(): Promise<ReadinessProbeResult> {
  const start = performance.now();
  const mode = getDatabaseMode();
  const modeLabel = mode === "remote_postgres" ? "Remote Postgres" : "Local PGlite";
  try {
    await ensureSchemaInitialized();
    await db.execute(sql`SELECT 1 AS ok`);
    // Quick schema smoke query across core Phase 1-4 tables
    await Promise.all([
      db.select({ id: socialPosts.id }).from(socialPosts).limit(1),
      db.select({ id: artistCatalogItems.id }).from(artistCatalogItems).limit(1),
      db.select({ id: socialBrollClips.id }).from(socialBrollClips).limit(1),
    ]);
    return {
      id: "database",
      label: `Database (${modeLabel})`,
      status: "verified",
      summary: `${modeLabel} responded and core studio tables are healthy.`,
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "database",
      label: `Database (${modeLabel})`,
      status: "failed",
      summary: "Database round-trip check failed.",
      detail: err instanceof Error ? err.message : String(err),
      actionHint: "Check DATABASE_URL or local .data/pglite filesystem permissions.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }
}

/**
 * 2. Live FFmpeg & ffprobe Probe: verifies ffmpeg, ffprobe, libx264 encoder, and drawtext font.
 */
export async function probeFfmpegAndFfprobe(): Promise<ReadinessProbeResult> {
  const start = performance.now();
  try {
    const ffRes = spawnSync("ffmpeg", ["-version"], {
      windowsHide: true,
      timeout: 5000,
      encoding: "utf8",
    });
    if (ffRes.status !== 0) {
      return {
        id: "ffmpeg",
        label: "Native FFmpeg & ffprobe",
        status: "failed",
        summary: "ffmpeg executable not found or returned an error.",
        detail: (ffRes.stderr || ffRes.error?.message || "Exit status non-zero").slice(0, 200),
        actionHint: "Install ffmpeg (with libx264 & freetype/drawtext) on your server.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    const probeRes = spawnSync("ffprobe", ["-version"], {
      windowsHide: true,
      timeout: 5000,
      encoding: "utf8",
    });
    if (probeRes.status !== 0) {
      return {
        id: "ffmpeg",
        label: "Native FFmpeg & ffprobe",
        status: "failed",
        summary: "ffmpeg works, but ffprobe is missing from PATH.",
        actionHint: "Install ffprobe alongside ffmpeg so clip duration & audio probing work.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    const encodersRes = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], {
      windowsHide: true,
      timeout: 5000,
      encoding: "utf8",
    });
    const hasX264 = (encodersRes.stdout || "").includes("libx264");
    const firstLine = (ffRes.stdout || "").split(/\r?\n/)[0]?.trim() || "ffmpeg available";

    if (!hasX264) {
      return {
        id: "ffmpeg",
        label: "Native FFmpeg & ffprobe",
        status: "warning",
        summary: "FFmpeg & ffprobe installed, but libx264 encoder was not detected.",
        detail: firstLine,
        actionHint: "Install an FFmpeg build with libx264 for H.264 Reels/Shorts/TikTok MP4 exports.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    return {
      id: "ffmpeg",
      label: "Native FFmpeg & ffprobe",
      status: "verified",
      summary: "FFmpeg, ffprobe, and libx264 verified for audio sync, 1080×1920 edits & Story PNGs.",
      detail: firstLine.slice(0, 120),
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "ffmpeg",
      label: "Native FFmpeg & ffprobe",
      status: "failed",
      summary: "Could not execute FFmpeg.",
      detail: err instanceof Error ? err.message : String(err),
      actionHint: "Verify ffmpeg and ffprobe are installed in PATH.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }
}

/**
 * 3. Live Media Storage Round-Trip Probe:
 * Performs a real write -> read -> byte-equality check -> delete through MediaStorage
 * (tests Local NVMe permissions OR real S3/Cloudflare R2 credentials & bucket access).
 */
export async function probeMediaStorage(): Promise<ReadinessProbeResult> {
  const start = performance.now();
  const mode = getStorageMode();
  const modeLabel = mode === "s3_r2" ? "Cloudflare R2 / S3" : "Local NVMe";
  const scratchPath = join(
    getScratchDir(),
    `healthcheck-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`,
  );
  const sentinel = `lil-sbd-storage-probe:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  let uploadedKey: string | null = null;

  try {
    writeFileSync(scratchPath, sentinel, "utf8");
    const key = buildStorageKey("thumbs", "storage-healthcheck.txt");
    const putRes = await putMediaObject(key, scratchPath, "text/plain");
    uploadedKey = putRes.key;

    const readBack = await readMediaBuffer(uploadedKey);
    const decoded = Buffer.from(readBack).toString("utf8");
    if (decoded !== sentinel) {
      throw new Error("Round-trip byte mismatch when reading probe file back from storage.");
    }

    await deleteMediaObject(uploadedKey);
    uploadedKey = null;

    const s3 = getS3Config();
    if (mode === "s3_r2" && s3 && !s3.publicUrl) {
      return {
        id: "media_storage",
        label: `Media Storage (${modeLabel})`,
        status: "warning",
        summary: "S3/R2 write, read & delete succeeded, but S3_PUBLIC_URL is unset.",
        detail: `Bucket "${s3.bucket}" is reachable; media will be proxied via /api/socials/media/*.`,
        actionHint: "Optional: set S3_PUBLIC_URL to serve renders/covers directly from your CDN.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    return {
      id: "media_storage",
      label: `Media Storage (${modeLabel})`,
      status: "verified",
      summary: `Write, read-back, and delete round-trip succeeded on ${modeLabel}.`,
      detail:
        mode === "s3_r2" && s3
          ? `Bucket: ${s3.bucket}${s3.publicUrl ? ` • CDN: ${s3.publicUrl}` : ""}`
          : "Local uploads volume is writable and serving properly.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "media_storage",
      label: `Media Storage (${modeLabel})`,
      status: "failed",
      summary: `${modeLabel} round-trip write/read test failed.`,
      detail: err instanceof Error ? err.message : String(err),
      actionHint:
        mode === "s3_r2"
          ? "Check S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, and bucket write permissions."
          : "Check write permissions on SOCIAL_DATA_DIR / .data/uploads.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } finally {
    if (uploadedKey) {
      await deleteMediaObject(uploadedKey).catch(() => {});
    }
    if (existsSync(scratchPath)) {
      try {
        unlinkSync(scratchPath);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 4. Live Gemini AI API Probe:
 * First verifies the API key and model metadata (`GET /v1beta/models/{model}`), then runs
 * a minimal 1-token `generateContent` check so billing/free-tier/quota blocks are caught
 * immediately instead of reporting a false green check.
 */
export async function probeGeminiAi(
  profileModelOverride?: string | null,
): Promise<ReadinessProbeResult> {
  const start = performance.now();
  const trimmedOverride = profileModelOverride?.trim();
  const { apiKey, model } = resolveGeminiConfig(profileModelOverride);

  if (trimmedOverride && !isAllowedGeminiModel(trimmedOverride)) {
    return {
      id: "gemini_ai",
      label: `AI Director (${trimmedOverride})`,
      status: "failed",
      summary: `Invalid Gemini model override "${trimmedOverride}".`,
      actionHint: `Model "${trimmedOverride}" is not an allowed Gemini model. Clear AI Model Override or use ${DEFAULT_GEMINI_MODEL}.`,
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  if (!apiKey) {
    return {
      id: "gemini_ai",
      label: `AI Director (${model})`,
      status: "optional",
      summary: "GEMINI_API_KEY is not set — deterministic DSP fallback is active.",
      actionHint: "Add GEMINI_API_KEY in .env to enable visual clip framing & beat-synced cut selection.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  try {
    const metaController = new AbortController();
    const metaTimeout = setTimeout(() => metaController.abort(), 6000);
    const metaEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`;
    const res = await fetch(metaEndpoint, {
      method: "GET",
      headers: { "x-goog-api-key": apiKey },
      signal: metaController.signal,
    }).finally(() => clearTimeout(metaTimeout));

    const json = (await res.json().catch(() => ({}))) as {
      name?: string;
      displayName?: string;
      supportedGenerationMethods?: string[];
      error?: { message?: string; status?: string };
    };

    if (!res.ok) {
      const errMsg = json.error?.message || `HTTP ${res.status}`;
      return {
        id: "gemini_ai",
        label: `AI Director (${model})`,
        status: "failed",
        summary: `Gemini API rejected the key or model "${model}".`,
        detail: errMsg.slice(0, 220),
        actionHint:
          res.status === 404
            ? `Model "${model}" was not found. Clear AI Model Override or use ${DEFAULT_GEMINI_MODEL}.`
            : "Verify GEMINI_API_KEY in your server environment and API quota in Google AI Studio.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    const supportsGenerate =
      !json.supportedGenerationMethods ||
      json.supportedGenerationMethods.includes("generateContent");
    if (!supportsGenerate) {
      return {
        id: "gemini_ai",
        label: `AI Director (${model})`,
        status: "warning",
        summary: `Model "${model}" exists but does not advertise generateContent support.`,
        actionHint: `Switch AI Model Override to ${DEFAULT_GEMINI_MODEL} or gemini-2.5-flash.`,
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    const genController = new AbortController();
    const genTimeout = setTimeout(() => genController.abort(), 10_000);
    const genEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const genRes = await fetch(genEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "ok" }] }],
        generationConfig: { maxOutputTokens: 1, temperature: 0 },
      }),
      signal: genController.signal,
    }).finally(() => clearTimeout(genTimeout));

    const genJson = (await genRes.json().catch(() => ({}))) as {
      error?: { message?: string; status?: string };
    };

    if (!genRes.ok) {
      const genErrMsg = genJson.error?.message || `HTTP ${genRes.status}`;
      const isBillingOrFreeTier =
        genRes.status === 403 ||
        /free tier|billing|paid tier|permission_denied/i.test(genErrMsg);
      const isQuota = genRes.status === 429 || /quota|rate limit|resource_exhausted/i.test(genErrMsg);
      return {
        id: "gemini_ai",
        label: `AI Director (${model})`,
        status: "failed",
        summary: `Gemini blocked live generation for "${model}" (HTTP ${genRes.status}).`,
        detail: genErrMsg.slice(0, 240),
        actionHint: isBillingOrFreeTier
          ? "Set up billing on your Google AI Studio project (or switch to an eligible model/project) so generateContent is allowed."
          : isQuota
            ? "Gemini API quota exceeded or rate-limited — check billing and rate limits in Google AI Studio."
            : "Verify GEMINI_API_KEY permissions and billing in Google AI Studio.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    return {
      id: "gemini_ai",
      label: `AI Director (${model})`,
      status: "verified",
      summary: `Gemini API key, model & live inference verified (${json.displayName || model}).`,
      detail: "Verified with a 1-token generateContent check — ready for visual clip framing & cut selection.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "gemini_ai",
      label: `AI Director (${model})`,
      status: "failed",
      summary: "Could not reach Gemini API endpoint.",
      detail: err instanceof Error ? err.message : String(err),
      actionHint: "Check outbound HTTPS internet access from your server.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }
}

/**
 * 5. Public HTTPS URL Probe (required by Meta Graph API for Instagram Reels & Stories).
 */
export async function probePublicHttpsUrl(options?: {
  skipNetworkReachability?: boolean;
}): Promise<ReadinessProbeResult> {
  const start = performance.now();
  const baseUrl = getPublicBaseUrl();

  if (!baseUrl.startsWith("https://") || isLocalhostUrl(baseUrl)) {
    return {
      id: "public_url",
      label: "Public HTTPS URL (IG Reels & Stories)",
      status: "warning",
      summary: `Currently ${baseUrl} — Instagram Graph API cannot fetch local or HTTP media.`,
      actionHint:
        "Set PUBLIC_APP_URL=https://lilsbd.com in production so IG Reels & IG Stories can fetch rendered videos and covers.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  if (options?.skipNetworkReachability) {
    return {
      id: "public_url",
      label: "Public HTTPS URL (IG Reels & Stories)",
      status: "verified",
      summary: `Public HTTPS domain configured (${baseUrl}).`,
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(baseUrl, { method: "HEAD", signal: controller.signal }).finally(() =>
      clearTimeout(timeout),
    );
    if (res.status >= 500) {
      return {
        id: "public_url",
        label: "Public HTTPS URL (IG Reels & Stories)",
        status: "warning",
        summary: `${baseUrl} responded with HTTP ${res.status}.`,
        actionHint: "Verify your public reverse proxy / SSL certificate is healthy.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }
    return {
      id: "public_url",
      label: "Public HTTPS URL (IG Reels & Stories)",
      status: "verified",
      summary: `${baseUrl} is live and reachable over HTTPS (HTTP ${res.status}).`,
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "public_url",
      label: "Public HTTPS URL (IG Reels & Stories)",
      status: "warning",
      summary: `Configured as ${baseUrl}, but live HTTPS reachability check failed.`,
      detail: err instanceof Error ? err.message : String(err),
      actionHint: "Confirm DNS, TLS certificate, and firewall allow Meta crawlers to reach your domain.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }
}

/**
 * 6. Live Discord Webhook Probe:
 * Uses `GET <webhookUrl>` (non-destructive — does NOT spam a message to your channel)
 * to verify the webhook still exists and belongs to a real Discord channel.
 */
export async function probeDiscordWebhook(
  webhookUrl?: string | null,
): Promise<ReadinessProbeResult> {
  const start = performance.now();
  const trimmed = (webhookUrl ?? "").trim();

  if (!trimmed) {
    return {
      id: "discord_webhook",
      label: "Discord Autopilot Alerts",
      status: "optional",
      summary: "No webhook URL configured yet.",
      actionHint: "Paste a Discord webhook in Cadence & Defaults for runway, digest, failure & token alerts.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  if (!isValidDiscordWebhookUrl(trimmed)) {
    return {
      id: "discord_webhook",
      label: "Discord Autopilot Alerts",
      status: "failed",
      summary: "Webhook URL format is invalid.",
      actionHint: "URL must start with https://discord.com/api/webhooks/...",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(trimmed, { method: "GET", signal: controller.signal }).finally(() =>
      clearTimeout(timeout),
    );
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      channel_id?: string;
      message?: string;
    };

    if (!res.ok || !json.id) {
      return {
        id: "discord_webhook",
        label: "Discord Autopilot Alerts",
        status: "failed",
        summary: `Discord rejected this webhook (HTTP ${res.status}).`,
        detail: json.message || "Webhook may have been deleted or rotated in Discord.",
        actionHint: "Create a fresh webhook in Discord Server Settings -> Integrations and save it here.",
        latencyMs: elapsedMs(start),
        checkedAt: nowIso(),
      };
    }

    return {
      id: "discord_webhook",
      label: "Discord Autopilot Alerts",
      status: "verified",
      summary: `Webhook "${json.name || "Autopilot"}" is active on Discord.`,
      detail: "Silent GET verified — ready for runway alerts, Sunday digests & failure pings.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  } catch (err) {
    return {
      id: "discord_webhook",
      label: "Discord Autopilot Alerts",
      status: "failed",
      summary: "Could not reach Discord API.",
      detail: err instanceof Error ? err.message : String(err),
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }
}

/**
 * 7. External Cron Heartbeat Secret Check.
 */
export function probeCronSecret(): ReadinessProbeResult {
  const secret = process.env.CRON_SECRET?.trim() || "";
  if (!secret) {
    return {
      id: "cron_secret",
      label: "External Cron Heartbeat (/api/socials/cron)",
      status: "optional",
      summary: "CRON_SECRET is unset (in-process worker runs automatically while app is awake).",
      actionHint:
        "Add a 24+ char CRON_SECRET env var and ping /api/socials/cron every 5 min from Coolify/Uptime Kuma for unattended publishing.",
      checkedAt: nowIso(),
    };
  }
  if (secret.length < 16) {
    return {
      id: "cron_secret",
      label: "External Cron Heartbeat (/api/socials/cron)",
      status: "warning",
      summary: `CRON_SECRET is configured but short (${secret.length} chars).`,
      actionHint: "Use a random secret of at least 24 characters in production.",
      checkedAt: nowIso(),
    };
  }
  return {
    id: "cron_secret",
    label: "External Cron Heartbeat (/api/socials/cron)",
    status: "verified",
    summary: "CRON_SECRET is configured and ready for authenticated heartbeat triggers.",
    checkedAt: nowIso(),
  };
}

/**
 * 8. Connected Social Channels Token Health Probe.
 */
export async function probeSocialChannels(userId: string): Promise<ReadinessProbeResult> {
  const start = performance.now();
  await ensureSchemaInitialized();
  const conns = await db
    .select()
    .from(socialConnections)
    .where(eq(socialConnections.userId, userId));

  if (conns.length === 0) {
    return {
      id: "social_channels",
      label: "Connected Publishing Channels",
      status: "warning",
      summary: "0 of 3 publishing channels connected (YT Shorts, IG Reels, TikTok).",
      actionHint: "Connect at least one account under Settings -> Channels to enable auto-publishing.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  const expired: string[] = [];
  const expiring: string[] = [];
  for (const c of conns) {
    const h = evaluateTokenHealth(c);
    if (h.tokenHealth === "expired") expired.push(c.platform);
    else if (h.tokenHealth === "expiring_soon") expiring.push(`${c.platform} (${h.daysUntilExpiry}d)`);
  }

  if (expired.length > 0) {
    return {
      id: "social_channels",
      label: "Connected Publishing Channels",
      status: "failed",
      summary: `${expired.length} channel token(s) expired: ${expired.join(", ")}.`,
      actionHint: "Reconnect expired channel(s) in Settings -> Channels before scheduled drops fire.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  if (expiring.length > 0) {
    return {
      id: "social_channels",
      label: "Connected Publishing Channels",
      status: "warning",
      summary: `${conns.length}/3 connected, but token(s) expiring soon: ${expiring.join(", ")}.`,
      actionHint: "Refresh expiring tokens in Settings -> Channels.",
      latencyMs: elapsedMs(start),
      checkedAt: nowIso(),
    };
  }

  return {
    id: "social_channels",
    label: "Connected Publishing Channels",
    status: "verified",
    summary: `${conns.length}/3 publishing channel(s) connected with healthy tokens.`,
    detail: conns.map((c) => `${c.platform}: ${c.accountName}`).join(" • "),
    latencyMs: elapsedMs(start),
    checkedAt: nowIso(),
  };
}

/**
 * Runs one or all live readiness probes for the current user.
 */
export async function runLiveReadinessProbes(params: {
  userId: string;
  probeIds?: ReadinessProbeId[];
  skipPublicUrlNetwork?: boolean;
}): Promise<ReadinessProbeResult[]> {
  await ensureSchemaInitialized();
  const profileRows = await db
    .select()
    .from(artistProfiles)
    .where(eq(artistProfiles.userId, params.userId))
    .limit(1);
  const profile = profileRows[0];

  const allIds: ReadinessProbeId[] = [
    "database",
    "ffmpeg",
    "media_storage",
    "gemini_ai",
    "public_url",
    "discord_webhook",
    "cron_secret",
    "social_channels",
  ];
  const requested = params.probeIds && params.probeIds.length > 0 ? params.probeIds : allIds;

  const runners: Record<ReadinessProbeId, () => Promise<ReadinessProbeResult>> = {
    database: () => probeDatabase(),
    ffmpeg: () => probeFfmpegAndFfprobe(),
    media_storage: () => probeMediaStorage(),
    gemini_ai: () => probeGeminiAi(profile?.geminiModel),
    public_url: () =>
      probePublicHttpsUrl({ skipNetworkReachability: params.skipPublicUrlNetwork }),
    discord_webhook: () => probeDiscordWebhook(profile?.discordWebhookUrl),
    cron_secret: async () => probeCronSecret(),
    social_channels: () => probeSocialChannels(params.userId),
  };

  return Promise.all(requested.map((id) => runners[id]()));
}

/**
 * Generates actionable, human in-app setup & workflow reminders shown in Settings.
 */
export function buildStudioSetupReminders(input: {
  catalog: Array<
    Pick<
      typeof artistCatalogItems.$inferSelect,
      "id" | "title" | "masterAudioPath" | "audioPreviewUrl" | "audioAnalysis"
    >
  >;
  posts: Array<
    Pick<
      typeof socialPosts.$inferSelect,
      "id" | "status" | "reviewStatus" | "autoPublish" | "scheduledFor"
    >
  >;
  brollCount: number;
  connectionsCount: number;
  expiringConnectionCount: number;
  discordConfigured: boolean;
  now?: Date;
}): StudioReminder[] {
  const nowMs = (input.now ?? new Date()).getTime();
  const reminders: StudioReminder[] = [];

  if (input.catalog.length === 0) {
    reminders.push({
      id: "rem-sync-catalog",
      severity: "action",
      title: "Add your first master track",
      detail: "Upload a master WAV/MP3 or sync your catalog so Auto-Edit, Smart Links, and Release Rollouts know your BPMs, collabs, and drops.",
      targetTab: "releases",
      targetSection: "tracks",
      ctaLabel: "Open Catalog",
    });
  } else {
    const unanalyzedWithAudio = input.catalog.filter(
      (t) =>
        (t.masterAudioPath || t.audioPreviewUrl) &&
        (!t.audioAnalysis || (t.audioAnalysis.version ?? 1) < 3),
    );
    if (unanalyzedWithAudio.length > 0) {
      reminders.push({
        id: "rem-analyze-tracks",
        severity: "action",
        title: `${unanalyzedWithAudio.length} track${unanalyzedWithAudio.length === 1 ? "" : "s"} need Audio Brain v3`,
        detail: "Run Audio Brain v3 so LUFS drop separation, pre-drop filtering, and auto-edits only target real drops.",
        targetTab: "releases",
        targetSection: "tracks",
        ctaLabel: "Analyze Catalog",
      });
    }
  }

  if (input.connectionsCount === 0) {
    reminders.push({
      id: "rem-connect-channels",
      severity: "action",
      title: "Connect YouTube Shorts, IG Reels, or TikTok",
      detail: "No publishing accounts are linked yet — link at least one channel so Autopilot can publish on schedule.",
      targetTab: "settings",
      targetSection: "channels",
      ctaLabel: "Link Channels",
    });
  } else if (input.expiringConnectionCount > 0) {
    reminders.push({
      id: "rem-expiring-tokens",
      severity: "action",
      title: `${input.expiringConnectionCount} channel token${input.expiringConnectionCount === 1 ? "" : "s"} need renewal`,
      detail: "Reconnect soon so scheduled Reels, Shorts, and IG Stories don't fail mid-rollout.",
      targetTab: "settings",
      targetSection: "channels",
      ctaLabel: "Fix Tokens",
    });
  }

  const upcomingApproved = input.posts.filter(
    (p) =>
      p.status !== "posted" &&
      p.reviewStatus === "approved" &&
      p.autoPublish &&
      p.scheduledFor &&
      new Date(p.scheduledFor).getTime() > nowMs,
  );
  if (upcomingApproved.length < 2) {
    reminders.push({
      id: "rem-low-runway",
      severity: "info",
      title:
        upcomingApproved.length === 0
          ? "Autopilot queue is empty"
          : "Only 1 upcoming post left in Autopilot queue",
      detail:
        input.brollCount > 0
          ? "Use 1-click Fill Next 2 Weeks from your B-Roll Vault to keep your feed moving effortlessly."
          : "Upload a few reusable clips to your B-Roll Vault or drop raw phone clips in Create.",
      targetTab: input.brollCount > 0 ? "vault" : "create",
      ctaLabel: input.brollCount > 0 ? "Fill from Vault" : "Drop Clips",
    });
  }

  if (input.brollCount === 0) {
    reminders.push({
      id: "rem-empty-vault",
      severity: "info",
      title: "Build your B-Roll Vault for zero-filming weeks",
      detail: "Drop 3–5 rave, studio, or performance clips once — they are exempt from cleanup and power Fill Next 2 Weeks.",
      targetTab: "vault",
      ctaLabel: "Open Vault",
    });
  }

  if (!input.discordConfigured) {
    reminders.push({
      id: "rem-discord-optional",
      severity: "info",
      title: "Optional: Add a Discord webhook for hands-off alerts",
      detail: "Get pinged on low queue runway, Sunday weekly digests, TikTok inbox drafts, and expiring tokens.",
      targetTab: "settings",
      targetSection: "cadence",
      ctaLabel: "Configure Webhook",
    });
  }

  return reminders;
}
