import { eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "#/db";
import {
  artistProfiles,
  type PublishablePlatform,
  socialConnections,
  socialPosts,
} from "#/db/schema";
import { evaluateTokenHealth } from "./social-publisher.server";

export interface DiscordEmbedField {
  name: string;
  value: string;
  inline?: boolean;
}

export interface DiscordEmbed {
  title: string;
  description?: string;
  color: number;
  fields?: DiscordEmbedField[];
  url?: string;
  footer?: { text: string };
  timestamp?: string;
}

export interface DiscordWebhookPayload {
  username?: string;
  content?: string;
  embeds: DiscordEmbed[];
}

const DISCORD_COLORS = {
  purple: 0x9333ea,
  amber: 0xf59e0b,
  red: 0xef4444,
  cyan: 0x06b6d4,
  emerald: 0x10b981,
} as const;

const PLATFORM_LABELS: Record<PublishablePlatform, string> = {
  youtube_shorts: "YouTube Shorts",
  instagram_reels: "Instagram Reels",
  tiktok: "TikTok",
};

const globalForAlerts = globalThis as unknown as {
  __lilSbdTokenAlertDedupe?: Map<string, number>;
  __lilSbdRunwayAlertDedupe?: Map<string, number>;
  __lilSbdWeeklyDigestDedupe?: Map<string, string>;
};

function getTokenDedupeMap(): Map<string, number> {
  if (!globalForAlerts.__lilSbdTokenAlertDedupe) {
    globalForAlerts.__lilSbdTokenAlertDedupe = new Map();
  }
  return globalForAlerts.__lilSbdTokenAlertDedupe;
}

function getRunwayDedupeMap(): Map<string, number> {
  if (!globalForAlerts.__lilSbdRunwayAlertDedupe) {
    globalForAlerts.__lilSbdRunwayAlertDedupe = new Map();
  }
  return globalForAlerts.__lilSbdRunwayAlertDedupe;
}

function getWeeklyDigestDedupeMap(): Map<string, string> {
  if (!globalForAlerts.__lilSbdWeeklyDigestDedupe) {
    globalForAlerts.__lilSbdWeeklyDigestDedupe = new Map();
  }
  return globalForAlerts.__lilSbdWeeklyDigestDedupe;
}

export function resetTokenAlertDedupeForTests(): void {
  getTokenDedupeMap().clear();
  getRunwayDedupeMap().clear();
  getWeeklyDigestDedupeMap().clear();
}

export function isValidDiscordWebhookUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    const allowedHosts = new Set([
      "discord.com",
      "discordapp.com",
      "canary.discord.com",
      "ptb.discord.com",
    ]);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname.startsWith("/api/webhooks/");
  } catch {
    return false;
  }
}

function getStudioBaseUrl(): string {
  return (
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/$/, "");
}

function safeStudioUrl(path: string): string | undefined {
  const base = getStudioBaseUrl();
  if (base.startsWith("https://") || base.startsWith("http://")) {
    return `${base}${path}`;
  }
  return undefined;
}

export async function sendDiscordWebhookMessage(
  webhookUrl: string,
  payload: DiscordWebhookPayload,
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = webhookUrl.trim();
  if (!isValidDiscordWebhookUrl(trimmed)) {
    return {
      ok: false,
      error: "Invalid Discord webhook URL (must start with https://discord.com/api/webhooks/...)",
    };
  }

  try {
    const res = await fetch(trimmed, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: payload.username || "Lil SBD Autopilot",
        ...(payload.content ? { content: payload.content } : {}),
        embeds: payload.embeds,
      }),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Discord returned HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ""}`,
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error sending Discord webhook",
    };
  }
}

async function getUserWebhookConfig(
  userId: string,
): Promise<{ webhookUrl: string; stageName: string } | null> {
  await ensureSchemaInitialized();
  const rows = await db
    .select({
      discordWebhookUrl: artistProfiles.discordWebhookUrl,
      stageName: artistProfiles.stageName,
    })
    .from(artistProfiles)
    .where(eq(artistProfiles.userId, userId))
    .limit(1);

  const profile = rows[0];
  if (!profile?.discordWebhookUrl?.trim()) return null;
  if (!isValidDiscordWebhookUrl(profile.discordWebhookUrl)) return null;
  return {
    webhookUrl: profile.discordWebhookUrl.trim(),
    stageName: profile.stageName || "LIL SBD",
  };
}

export async function sendTestDiscordAlert(
  webhookUrl: string,
  stageName = "LIL SBD",
): Promise<{ ok: boolean; error?: string }> {
  return sendDiscordWebhookMessage(webhookUrl, {
    username: `${stageName} Autopilot`,
    embeds: [
      {
        title: "Discord Autopilot Alerts Connected",
        description:
          "You will receive pings here when a clip is held for review, a publish fails, a TikTok draft hits your inbox, or a platform token is expiring.",
        color: DISCORD_COLORS.emerald,
        url: safeStudioUrl("/admin/socials/settings"),
        footer: { text: `${stageName} • Social Autopilot Studio` },
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

export async function notifyClipHeldForReview(params: {
  userId: string;
  postTitle: string;
  trackTitle?: string | null;
  reason: string;
}): Promise<boolean> {
  try {
    const cfg = await getUserWebhookConfig(params.userId);
    if (!cfg) return false;

    const reviewUrl = safeStudioUrl("/admin/socials");
    const res = await sendDiscordWebhookMessage(cfg.webhookUrl, {
      username: `${cfg.stageName} Autopilot`,
      embeds: [
        {
          title: `Held in Review Inbox: ${params.postTitle.slice(0, 120)}`,
          description: params.reason.slice(0, 400),
          color: DISCORD_COLORS.amber,
          ...(reviewUrl ? { url: reviewUrl } : {}),
          fields: [
            ...(params.trackTitle
              ? [{ name: "Track", value: params.trackTitle, inline: true }]
              : []),
            ...(reviewUrl
              ? [{ name: "Action", value: `[Open Review Inbox](${reviewUrl})`, inline: true }]
              : []),
          ],
          footer: { text: `${cfg.stageName} • Autopilot Safety Net` },
          timestamp: new Date().toISOString(),
        },
      ],
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function notifyPublishFailed(params: {
  userId: string;
  postTitle: string;
  errorSummary: string;
  platforms?: PublishablePlatform[];
}): Promise<boolean> {
  try {
    const cfg = await getUserWebhookConfig(params.userId);
    if (!cfg) return false;

    const queueUrl = safeStudioUrl("/admin/socials/queue");
    const platformList =
      params.platforms && params.platforms.length > 0
        ? params.platforms.map((p) => PLATFORM_LABELS[p] ?? p).join(", ")
        : "Target platform(s)";

    const res = await sendDiscordWebhookMessage(cfg.webhookUrl, {
      username: `${cfg.stageName} Autopilot`,
      embeds: [
        {
          title: `Publish Failed: ${params.postTitle.slice(0, 120)}`,
          description: params.errorSummary.slice(0, 450),
          color: DISCORD_COLORS.red,
          ...(queueUrl ? { url: queueUrl } : {}),
          fields: [
            { name: "Platforms", value: platformList, inline: true },
            ...(queueUrl
              ? [{ name: "Retry", value: `[Open Autopilot Queue](${queueUrl})`, inline: true }]
              : []),
          ],
          footer: { text: `${cfg.stageName} • Auto-Publish Exhausted Retries` },
          timestamp: new Date().toISOString(),
        },
      ],
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function notifyTikTokInboxReady(params: {
  userId: string;
  postTitle: string;
  captionPreview?: string | null;
}): Promise<boolean> {
  try {
    const cfg = await getUserWebhookConfig(params.userId);
    if (!cfg) return false;

    const queueUrl = safeStudioUrl("/admin/socials/queue");
    const res = await sendDiscordWebhookMessage(cfg.webhookUrl, {
      username: `${cfg.stageName} Autopilot`,
      embeds: [
        {
          title: `TikTok Draft Ready in Inbox: ${params.postTitle.slice(0, 110)}`,
          description:
            "Your rendered vertical video has been pushed to your TikTok app notifications. Open TikTok on your phone to tap Post.",
          color: DISCORD_COLORS.cyan,
          url: "https://www.tiktok.com/tiktokstudio/content",
          fields: [
            ...(params.captionPreview?.trim()
              ? [
                  {
                    name: "Caption (ready to paste)",
                    value: params.captionPreview.trim().slice(0, 300),
                    inline: false,
                  },
                ]
              : []),
            ...(queueUrl
              ? [{ name: "Studio", value: `[View Queue](${queueUrl})`, inline: true }]
              : []),
          ],
          footer: { text: `${cfg.stageName} • TikTok Inbox Draft Push` },
          timestamp: new Date().toISOString(),
        },
      ],
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Scans all connected social accounts for expired or soon-expiring (<= 7 days) tokens
 * and sends a Discord alert at most once every 24 hours per connection.
 */
export async function scanAndNotifyExpiringTokens(now = new Date()): Promise<number> {
  await ensureSchemaInitialized();
  const [profiles, connections] = await Promise.all([
    db
      .select({
        userId: artistProfiles.userId,
        stageName: artistProfiles.stageName,
        discordWebhookUrl: artistProfiles.discordWebhookUrl,
      })
      .from(artistProfiles),
    db.select().from(socialConnections),
  ]);

  const profileByUser = new Map(profiles.map((p) => [p.userId, p]));
  const dedupe = getTokenDedupeMap();
  const nowMs = now.getTime();
  const cooldownMs = 24 * 3600_000;
  let alertsSent = 0;

  for (const conn of connections) {
    const health = evaluateTokenHealth(conn);
    if (health.tokenHealth !== "expired" && health.tokenHealth !== "expiring_soon") {
      continue;
    }

    const profile = profileByUser.get(conn.userId);
    if (!profile?.discordWebhookUrl?.trim() || !isValidDiscordWebhookUrl(profile.discordWebhookUrl)) {
      continue;
    }

    const dedupeKey = `${conn.userId}:${conn.platform}:${health.tokenHealth}`;
    const lastSentMs = dedupe.get(dedupeKey) ?? 0;
    if (nowMs - lastSentMs < cooldownMs) {
      continue;
    }

    const settingsUrl = safeStudioUrl("/admin/socials/settings");
    const platformLabel = PLATFORM_LABELS[conn.platform] ?? conn.platform;
    const isExpired = health.tokenHealth === "expired";

    const res = await sendDiscordWebhookMessage(profile.discordWebhookUrl, {
      username: `${profile.stageName || "LIL SBD"} Autopilot`,
      embeds: [
        {
          title: isExpired
            ? `${platformLabel} Token Expired (${conn.accountName})`
            : `${platformLabel} Token Expiring in ${health.daysUntilExpiry ?? 0}d (${conn.accountName})`,
          description: isExpired
            ? `Auto-publishing to ${platformLabel} will fail until you reconnect or paste a fresh token.`
            : `Reconnect ${platformLabel} soon so scheduled Autopilot posts keep firing without interruption.`,
          color: isExpired ? DISCORD_COLORS.red : DISCORD_COLORS.amber,
          ...(settingsUrl ? { url: settingsUrl } : {}),
          fields: [
            { name: "Account", value: conn.accountName, inline: true },
            ...(settingsUrl
              ? [{ name: "Reconnect", value: `[Open Tracks & Settings](${settingsUrl})`, inline: true }]
              : []),
          ],
          footer: { text: `${profile.stageName || "LIL SBD"} • Token Health Monitor` },
          timestamp: now.toISOString(),
        },
      ],
    });

    if (res.ok) {
      dedupe.set(dedupeKey, nowMs);
      alertsSent++;
    }
  }

  return alertsSent;
}

function getIsoWeekKey(date: Date): string {
  const tmp = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * Low Queue Runway Alert (deduplicated once every 48h per user):
 * Pings Discord when approved upcoming Autopilot posts drop below `minPosts` (default 2)
 * or remaining runway is under `minRunwayDays` (default 4 days), linking straight to
 * `/admin/socials/vault` to 1-click "Fill Next 2 Weeks".
 */
export async function scanAndNotifyLowRunway(
  now = new Date(),
  options?: { minPosts?: number; minRunwayDays?: number; force?: boolean },
): Promise<number> {
  await ensureSchemaInitialized();
  const minPosts = options?.minPosts ?? 2;
  const minRunwayDays = options?.minRunwayDays ?? 4;
  const nowMs = now.getTime();
  const cooldownMs = 48 * 3600_000;

  const [profiles, allPosts] = await Promise.all([
    db
      .select({
        userId: artistProfiles.userId,
        stageName: artistProfiles.stageName,
        discordWebhookUrl: artistProfiles.discordWebhookUrl,
      })
      .from(artistProfiles),
    db.select().from(socialPosts),
  ]);

  const dedupe = getRunwayDedupeMap();
  let sent = 0;

  for (const profile of profiles) {
    if (!profile.discordWebhookUrl?.trim() || !isValidDiscordWebhookUrl(profile.discordWebhookUrl)) {
      continue;
    }

    const lastSentMs = dedupe.get(profile.userId) ?? 0;
    if (!options?.force && nowMs - lastSentMs < cooldownMs) {
      continue;
    }

    const userPosts = allPosts.filter((p) => p.userId === profile.userId);
    const upcomingApproved = userPosts
      .filter(
        (p) =>
          p.status !== "posted" &&
          p.reviewStatus === "approved" &&
          p.autoPublish &&
          p.scheduledFor &&
          new Date(p.scheduledFor).getTime() > nowMs,
      )
      .sort(
        (a, b) => new Date(a.scheduledFor!).getTime() - new Date(b.scheduledFor!).getTime(),
      );

    const lastScheduledMs =
      upcomingApproved.length > 0
        ? new Date(upcomingApproved[upcomingApproved.length - 1]!.scheduledFor!).getTime()
        : nowMs;
    const runwayDays = Math.max(0, Math.round((lastScheduledMs - nowMs) / 86_400_000));

    if (upcomingApproved.length >= minPosts && runwayDays >= minRunwayDays) {
      continue;
    }

    const reviewPendingCount = userPosts.filter(
      (p) => p.status !== "posted" && p.reviewStatus === "needs_review",
    ).length;

    const vaultUrl = safeStudioUrl("/admin/socials/vault");
    const reviewUrl = safeStudioUrl("/admin/socials");
    const stageName = profile.stageName || "LIL SBD";

    const res = await sendDiscordWebhookMessage(profile.discordWebhookUrl, {
      username: `${stageName} Autopilot`,
      embeds: [
        {
          title:
            upcomingApproved.length === 0
              ? "Queue Empty — 0 Upcoming Autopilot Posts"
              : `Low Queue Runway — ${upcomingApproved.length} Post${upcomingApproved.length === 1 ? "" : "s"} Left (${runwayDays}d)`,
          description:
            "Your scheduled posting queue is running low. Open your B-Roll Vault to 1-click Fill Next 2 Weeks or approve pending drafts.",
          color: upcomingApproved.length === 0 ? DISCORD_COLORS.red : DISCORD_COLORS.amber,
          ...(vaultUrl ? { url: vaultUrl } : {}),
          fields: [
            { name: "Queued Posts", value: String(upcomingApproved.length), inline: true },
            { name: "Runway", value: `${runwayDays} day${runwayDays === 1 ? "" : "s"}`, inline: true },
            { name: "In Review Inbox", value: String(reviewPendingCount), inline: true },
            ...(vaultUrl
              ? [{ name: "Quick Fill", value: `[Open B-Roll Vault](${vaultUrl})`, inline: true }]
              : []),
            ...(reviewUrl && reviewPendingCount > 0
              ? [{ name: "Approve Drafts", value: `[Open Review Inbox](${reviewUrl})`, inline: true }]
              : []),
          ],
          footer: { text: `${stageName} • Queue Runway Monitor` },
          timestamp: now.toISOString(),
        },
      ],
    });

    if (res.ok) {
      dedupe.set(profile.userId, nowMs);
      sent++;
    }
  }

  return sent;
}

export async function sendWeeklyDigestForUser(
  userId: string,
  now = new Date(),
  overrideWebhookUrl?: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureSchemaInitialized();

  const [profileRows, userPosts, userConnections] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.userId, userId)).limit(1),
    db.select().from(socialPosts).where(eq(socialPosts.userId, userId)),
    db.select().from(socialConnections).where(eq(socialConnections.userId, userId)),
  ]);

  const profile = profileRows[0];
  const webhookUrl = (overrideWebhookUrl ?? profile?.discordWebhookUrl ?? "").trim();
  if (!webhookUrl || !isValidDiscordWebhookUrl(webhookUrl)) {
    return {
      ok: false,
      error: "Configure a valid Discord webhook URL first.",
    };
  }

  const nowMs = now.getTime();
  const weekAgoMs = nowMs - 7 * 86_400_000;
  const weekAheadMs = nowMs + 7 * 86_400_000;

  const publishedThisWeek = userPosts.filter(
    (p) => p.status === "posted" && p.postedAt && new Date(p.postedAt).getTime() >= weekAgoMs,
  );
  const upcomingNextWeek = userPosts
    .filter(
      (p) =>
        p.status !== "posted" &&
        p.reviewStatus === "approved" &&
        p.autoPublish &&
        p.scheduledFor &&
        new Date(p.scheduledFor).getTime() > nowMs &&
        new Date(p.scheduledFor).getTime() <= weekAheadMs,
    )
    .sort((a, b) => new Date(a.scheduledFor!).getTime() - new Date(b.scheduledFor!).getTime());

  const reviewCount = userPosts.filter(
    (p) => p.status !== "posted" && p.reviewStatus === "needs_review",
  ).length;

  const tokenWarnings = userConnections
    .map((c) => ({ conn: c, health: evaluateTokenHealth(c) }))
    .filter(
      ({ health }) => health.tokenHealth === "expired" || health.tokenHealth === "expiring_soon",
    );

  const upcomingLines =
    upcomingNextWeek.length > 0
      ? upcomingNextWeek
          .slice(0, 6)
          .map((p) => {
            const dt = new Date(p.scheduledFor!).toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
              timeZone: "UTC",
            });
            return `• **${dt}** — ${p.title.slice(0, 55)}`;
          })
          .join("\n")
      : "No approved posts scheduled for the next 7 days.";

  const tokenStatusLine =
    tokenWarnings.length === 0
      ? `All ${userConnections.length} connected channel(s) healthy`
      : tokenWarnings
          .map(
            ({ conn, health }) =>
              `${PLATFORM_LABELS[conn.platform] ?? conn.platform}: ${health.tokenHealth === "expired" ? "EXPIRED" : `expires in ${health.daysUntilExpiry}d`}`,
          )
          .join(" • ");

  const queueUrl = safeStudioUrl("/admin/socials/queue");
  const vaultUrl = safeStudioUrl("/admin/socials/vault");
  const stageName = profile?.stageName || "LIL SBD";

  return sendDiscordWebhookMessage(webhookUrl, {
    username: `${stageName} Autopilot`,
    embeds: [
      {
        title: `Weekly Autopilot Digest (${getIsoWeekKey(now)})`,
        description: `Here is your weekly summary across publishing, upcoming slots, and connected channels.`,
        color: DISCORD_COLORS.purple,
        ...(queueUrl ? { url: queueUrl } : {}),
        fields: [
          { name: "Published (Last 7d)", value: String(publishedThisWeek.length), inline: true },
          { name: "Queued (Next 7d)", value: String(upcomingNextWeek.length), inline: true },
          { name: "Needs Review", value: String(reviewCount), inline: true },
          { name: "Upcoming Drops", value: upcomingLines.slice(0, 950), inline: false },
          { name: "Channel Health", value: tokenStatusLine.slice(0, 300), inline: false },
          ...(vaultUrl
            ? [{ name: "Quick Actions", value: `[Open Queue](${queueUrl}) • [Fill from Vault](${vaultUrl})`, inline: false }]
            : []),
        ],
        footer: { text: `${stageName} • Weekly Digest` },
        timestamp: now.toISOString(),
      },
    ],
  });
}

/**
 * Sends a deduplicated Weekly Digest every Sunday evening (UTC >= 17:00),
 * or immediately when `options.force` is true.
 */
export async function scanAndSendWeeklyDigest(
  now = new Date(),
  options?: { force?: boolean },
): Promise<number> {
  const isSundayEveningUtc = now.getUTCDay() === 0 && now.getUTCHours() >= 17;
  if (!options?.force && !isSundayEveningUtc) {
    return 0;
  }

  await ensureSchemaInitialized();
  const weekKey = getIsoWeekKey(now);
  const dedupe = getWeeklyDigestDedupeMap();

  const profiles = await db
    .select({
      userId: artistProfiles.userId,
      discordWebhookUrl: artistProfiles.discordWebhookUrl,
    })
    .from(artistProfiles);

  let sent = 0;
  for (const profile of profiles) {
    if (!profile.discordWebhookUrl?.trim() || !isValidDiscordWebhookUrl(profile.discordWebhookUrl)) {
      continue;
    }
    if (!options?.force && dedupe.get(profile.userId) === weekKey) {
      continue;
    }
    const res = await sendWeeklyDigestForUser(profile.userId, now);
    if (res.ok) {
      dedupe.set(profile.userId, weekKey);
      sent++;
    }
  }

  return sent;
}
