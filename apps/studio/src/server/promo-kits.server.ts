import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  type PromoKitFeedbackRecord,
  type PromoKitRecord,
  promoKitFeedback,
  promoKits,
  socialPosts,
  workspaces,
} from "@lilsbd/db/schema";
import { isValidDiscordWebhookUrl, sendDiscordWebhookMessage } from "./discord-alerts.server";
import { createNotification } from "./notifications.server";
import { signMediaUrl } from "./security.server";

function signPromoAssetUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/socials/media/")) {
    const key = trimmed.slice("/api/socials/media/".length);
    return signMediaUrl(key, 6 * 3600);
  }
  if (!trimmed.startsWith("/") && !trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    return signMediaUrl(trimmed, 6 * 3600);
  }
  return trimmed;
}

export interface PromoKitDownloadBundle {
  masterAudioUrl: string | null;
  artworkUrl: string | null;
  teaserVideos: Array<{
    postId: string;
    title: string;
    videoUrl: string;
    thumbnailUrl: string | null;
  }>;
}

export interface PromoKitWithStats extends PromoKitRecord {
  trackTitle: string;
  trackBpm: number | null;
  artworkUrl: string | null;
  feedbackCount: number;
  avgRating: number | null;
  supportCount: number;
  feedback: PromoKitFeedbackRecord[];
}

export interface PublicPromoKitPayload {
  kit: {
    id: string;
    title: string;
    pressNote: string;
    requireFeedbackForDownload: boolean;
    allowMasterDownload: boolean;
    includeTeaserClips: boolean;
    expiresAt: string | null;
  };
  workspaceName: string;
  artistGenre: string;
  track: {
    id: string;
    title: string;
    artists: string[];
    bpm: number | null;
    keySignature: string | null;
    genreTag: string | null;
    releaseDateIso: string;
    artworkUrl: string | null;
    streamAudioUrl: string | null;
    drops: Array<{ label: string; startSec: number; dropImpactSec: number }>;
  };
  downloads: PromoKitDownloadBundle | null;
}

export async function createPromoKit(params: {
  userId: string;
  workspaceId: string;
  catalogItemId: string;
  campaignId?: string | null;
  title?: string;
  pressNote?: string;
  requireFeedbackForDownload?: boolean;
  allowMasterDownload?: boolean;
  includeTeaserClips?: boolean;
  expiresInDays?: number;
}): Promise<PromoKitRecord> {
  await ensureSchemaInitialized();
  const [track] = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, params.catalogItemId), eq(artistCatalogItems.userId, params.userId)),
    )
    .limit(1);
  if (!track) {
    throw new Error("Select a valid track before creating a Promo Kit.");
  }

  const token = randomBytes(18).toString("base64url");
  const expiresInDays = Math.max(1, Math.min(180, Math.round(params.expiresInDays ?? 30)));
  const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000);

  const [created] = await db
    .insert(promoKits)
    .values({
      id: randomUUID(),
      token,
      workspaceId: params.workspaceId,
      createdByUserId: params.userId,
      catalogItemId: track.id,
      campaignId: params.campaignId ?? null,
      title: (params.title?.trim() || `${track.title} — DJ / Press Promo Kit`).slice(0, 140),
      pressNote: (params.pressNote?.trim() || "").slice(0, 1500),
      requireFeedbackForDownload: params.requireFeedbackForDownload ?? true,
      allowMasterDownload: params.allowMasterDownload ?? true,
      includeTeaserClips: params.includeTeaserClips ?? true,
      expiresAt,
    })
    .returning();

  return created!;
}

export async function listWorkspacePromoKits(
  userId: string,
  workspaceId: string,
): Promise<PromoKitWithStats[]> {
  await ensureSchemaInitialized();
  const kits = await db
    .select()
    .from(promoKits)
    .where(
      and(
        eq(promoKits.createdByUserId, userId),
        eq(promoKits.workspaceId, workspaceId),
        isNull(promoKits.revokedAt),
      ),
    )
    .orderBy(desc(promoKits.createdAt))
    .limit(50);

  if (kits.length === 0) return [];

  const kitIds = kits.map((k) => k.id);
  const trackIds = Array.from(new Set(kits.map((k) => k.catalogItemId)));

  const [tracks, kitFeedback] = await Promise.all([
    db
      .select({
        id: artistCatalogItems.id,
        title: artistCatalogItems.title,
        bpm: artistCatalogItems.bpm,
        artworkUrl: artistCatalogItems.artworkUrl,
      })
      .from(artistCatalogItems)
      .where(and(eq(artistCatalogItems.userId, userId), inArray(artistCatalogItems.id, trackIds))),
    db
      .select()
      .from(promoKitFeedback)
      .where(inArray(promoKitFeedback.promoKitId, kitIds))
      .orderBy(desc(promoKitFeedback.createdAt))
      .limit(300),
  ]);

  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const feedbackByKit = new Map<string, PromoKitFeedbackRecord[]>();
  for (const fb of kitFeedback) {
    const list = feedbackByKit.get(fb.promoKitId) ?? [];
    list.push(fb);
    feedbackByKit.set(fb.promoKitId, list);
  }

  return kits.map((kit) => {
    const track = trackById.get(kit.catalogItemId);
    const fbList = feedbackByKit.get(kit.id) ?? [];
    const avgRating =
      fbList.length > 0
        ? Number((fbList.reduce((acc, f) => acc + f.rating, 0) / fbList.length).toFixed(1))
        : null;
    const supportCount = fbList.filter((f) => f.willSupport).length;
    return {
      ...kit,
      trackTitle: track?.title || "Untitled Track",
      trackBpm: track?.bpm ?? null,
      artworkUrl: track?.artworkUrl ?? null,
      feedbackCount: fbList.length,
      avgRating,
      supportCount,
      feedback: fbList,
    };
  });
}

export async function revokePromoKit(userId: string, kitId: string): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .update(promoKits)
    .set({ revokedAt: new Date() })
    .where(and(eq(promoKits.id, kitId), eq(promoKits.createdByUserId, userId)));
  return { ok: true };
}

async function buildSignedDownloadBundle(
  kit: PromoKitRecord,
  track: typeof artistCatalogItems.$inferSelect,
): Promise<PromoKitDownloadBundle> {
  const masterAudioUrl = kit.allowMasterDownload
    ? signPromoAssetUrl(track.masterAudioPath || track.audioPreviewUrl)
    : null;
  const artworkUrl = signPromoAssetUrl(track.artworkUrl);

  let teaserVideos: PromoKitDownloadBundle["teaserVideos"] = [];
  if (kit.includeTeaserClips) {
    const posts = await db
      .select({
        id: socialPosts.id,
        title: socialPosts.title,
        videoUrl: socialPosts.videoUrl,
        thumbnailUrl: socialPosts.thumbnailUrl,
        reviewStatus: socialPosts.reviewStatus,
      })
      .from(socialPosts)
      .where(
        and(
          eq(socialPosts.workspaceId, kit.workspaceId),
          eq(socialPosts.catalogItemId, track.id),
        ),
      )
      .orderBy(desc(socialPosts.updatedAt))
      .limit(12);

    teaserVideos = posts
      .filter((p) => Boolean(p.videoUrl) && p.reviewStatus !== "failed")
      .slice(0, 4)
      .map((p) => ({
        postId: p.id,
        title: p.title,
        videoUrl: signPromoAssetUrl(p.videoUrl) || p.videoUrl!,
        thumbnailUrl: signPromoAssetUrl(p.thumbnailUrl),
      }));
  }

  return {
    masterAudioUrl,
    artworkUrl,
    teaserVideos,
  };
}

export async function getPublicPromoKitByToken(
  token: string,
): Promise<PublicPromoKitPayload | null> {
  await ensureSchemaInitialized();
  const cleanToken = token.trim();
  if (!cleanToken) return null;

  const [kit] = await db
    .select()
    .from(promoKits)
    .where(eq(promoKits.token, cleanToken))
    .limit(1);

  if (!kit || kit.revokedAt) return null;
  if (kit.expiresAt && new Date(kit.expiresAt).getTime() < Date.now()) {
    return null;
  }

  const [trackRows, wsRows, profileRows] = await Promise.all([
    db
      .select()
      .from(artistCatalogItems)
      .where(eq(artistCatalogItems.id, kit.catalogItemId))
      .limit(1),
    db
      .select({ name: workspaces.name, primaryGenre: workspaces.primaryGenre })
      .from(workspaces)
      .where(eq(workspaces.id, kit.workspaceId))
      .limit(1),
    db
      .select({ stageName: artistProfiles.stageName, genre: artistProfiles.genre })
      .from(artistProfiles)
      .where(eq(artistProfiles.workspaceId, kit.workspaceId))
      .limit(1),
  ]);

  const track = trackRows[0];
  if (!track) return null;

  const streamAudioUrl = signPromoAssetUrl(track.audioPreviewUrl || track.masterAudioPath);
  const artworkUrl = signPromoAssetUrl(track.artworkUrl);

  // Increment view counter concurrently with building the signed download bundle (if open)
  const [, downloads] = await Promise.all([
    db
      .update(promoKits)
      .set({ viewsCount: sql`${promoKits.viewsCount} + 1` })
      .where(eq(promoKits.id, kit.id))
      .catch(() => {}),
    kit.requireFeedbackForDownload
      ? Promise.resolve(null)
      : buildSignedDownloadBundle(kit, track),
  ]);

  const drops = (track.audioAnalysis?.drops ?? []).slice(0, 6).map((d) => ({
    label: d.label,
    startSec: Number(d.startSec.toFixed(1)),
    dropImpactSec: Number(d.dropImpactSec.toFixed(1)),
  }));

  const stageName = profileRows[0]?.stageName || wsRows[0]?.name || "Artist";

  return {
    kit: {
      id: kit.id,
      title: kit.title,
      pressNote: kit.pressNote,
      requireFeedbackForDownload: kit.requireFeedbackForDownload,
      allowMasterDownload: kit.allowMasterDownload,
      includeTeaserClips: kit.includeTeaserClips,
      expiresAt: kit.expiresAt ? new Date(kit.expiresAt).toISOString() : null,
    },
    workspaceName: stageName,
    artistGenre: track.genreTag || profileRows[0]?.genre || wsRows[0]?.primaryGenre || "Electronic",
    track: {
      id: track.id,
      title: track.title,
      artists: track.artists && track.artists.length > 0 ? track.artists : [stageName],
      bpm: track.audioAnalysis?.bpm ? Math.round(track.audioAnalysis.bpm) : (track.bpm ?? null),
      keySignature: track.keySignature ?? null,
      genreTag: track.genreTag ?? null,
      releaseDateIso: new Date(track.releaseDate).toISOString(),
      artworkUrl,
      streamAudioUrl,
      drops,
    },
    downloads,
  };
}

export async function submitPromoKitFeedback(params: {
  token: string;
  recipientName: string;
  recipientEmail: string;
  affiliation?: string;
  rating: number;
  willSupport: boolean;
  favoriteDropLabel?: string | null;
  comment?: string;
}): Promise<{
  feedback: PromoKitFeedbackRecord;
  downloads: PromoKitDownloadBundle;
}> {
  await ensureSchemaInitialized();
  const [kit] = await db
    .select()
    .from(promoKits)
    .where(eq(promoKits.token, params.token.trim()))
    .limit(1);

  if (!kit || kit.revokedAt) {
    throw new Error("This Promo Kit link is no longer active.");
  }
  if (kit.expiresAt && new Date(kit.expiresAt).getTime() < Date.now()) {
    throw new Error("This Promo Kit link has expired.");
  }

  const [track] = await db
    .select()
    .from(artistCatalogItems)
    .where(eq(artistCatalogItems.id, kit.catalogItemId))
    .limit(1);
  if (!track) throw new Error("Linked track not found.");

  const recipientName = params.recipientName.trim().slice(0, 80);
  const recipientEmail = params.recipientEmail.trim().toLowerCase().slice(0, 140);
  if (!recipientName || !recipientEmail.includes("@")) {
    throw new Error("Enter your name and a valid email address to unlock downloads.");
  }

  const rating = Math.max(1, Math.min(5, Math.round(params.rating || 5)));
  const affiliation = (params.affiliation ?? "").trim().slice(0, 100);
  const comment = (params.comment ?? "").trim().slice(0, 1000);
  const now = new Date();

  const [created] = await db
    .insert(promoKitFeedback)
    .values({
      id: randomUUID(),
      promoKitId: kit.id,
      recipientName,
      recipientEmail,
      affiliation,
      rating,
      willSupport: Boolean(params.willSupport),
      favoriteDropLabel: params.favoriteDropLabel?.trim().slice(0, 60) || null,
      comment,
      downloadedAt: now,
      createdAt: now,
    })
    .returning();

  const labelStr = affiliation ? `${recipientName} (${affiliation})` : recipientName;

  const [, downloads, , profileRows] = await Promise.all([
    db
      .update(promoKits)
      .set({ downloadsCount: sql`${promoKits.downloadsCount} + 1` })
      .where(eq(promoKits.id, kit.id))
      .catch(() => {}),
    buildSignedDownloadBundle(kit, track),
    createNotification({
      userId: kit.createdByUserId,
      workspaceId: kit.workspaceId,
      category: "review_comment",
      title: `Promo Kit Support: ${labelStr} rated ${track.title} ${rating}/5`,
      body:
        comment ||
        (params.willSupport ? "Marked as supporting / playing out." : "Unlocked promo downloads."),
      href: "/socials/releases?section=promos",
      metadata: { promoKitId: kit.id, rating, willSupport: params.willSupport },
    }).catch(() => {}),
    db
      .select({
        stageName: artistProfiles.stageName,
        discordWebhookUrl: artistProfiles.discordWebhookUrl,
      })
      .from(artistProfiles)
      .where(eq(artistProfiles.workspaceId, kit.workspaceId))
      .limit(1),
  ]);

  const profile = profileRows[0];

  if (profile?.discordWebhookUrl && isValidDiscordWebhookUrl(profile.discordWebhookUrl)) {
    void sendDiscordWebhookMessage(profile.discordWebhookUrl, {
      username: `${profile.stageName || "Studio"} Promo Kit`,
      embeds: [
        {
          title: `DJ / Curator Feedback: ${track.title} (${rating}/5)`,
          description: comment || "Unlocked promo kit downloads.",
          color: params.willSupport ? 0x10b981 : 0x9333ea,
          fields: [
            { name: "From", value: labelStr, inline: true },
            { name: "Support", value: params.willSupport ? "Will Play / Support" : "Listening", inline: true },
            ...(params.favoriteDropLabel
              ? [{ name: "Favorite Section", value: params.favoriteDropLabel, inline: true }]
              : []),
          ],
          timestamp: now.toISOString(),
        },
      ],
    }).catch(() => {});
  }

  return { feedback: created!, downloads };
}
