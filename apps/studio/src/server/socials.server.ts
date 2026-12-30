import { existsSync, unlinkSync } from "node:fs";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized, getDatabaseMode } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  type AutoReplenishMode,
  type BrollEnergyLevel,
  type BrollVibeTag,
  type CampaignType,
  type CaptionStylePreset,
  type CatalogItemType,
  type ColorGradePreset,
  type ContentMode,
  type ContentPillar,
  type CopyTemplatesConfig,
  type EditPreset,
  growthExperiments,
  hashtagPresets,
  type HookOverlayStyle,
  type IdeaCategory,
  type IdeaDifficulty,
  ideaTemplates,
  type OrganizationKind,
  organizations,
  type PerformanceRating,
  type PlatformCopyVariants,
  type PlatformDeliveries,
  type PostStatus,
  type PublishablePlatform,
  releaseCampaigns,
  reviewComments,
  type SilenceCutMode,
  type SocialConnectionMetadata,
  type SocialPlatform,
  socialBrollClips,
  socialConnections,
  socialPosts,
  socialRawClips,
  type TimedCaptionWord,
  type TrackDropSection,
  type TrackSectionKind,
  type VisualizerTemplate,
  type WorkspaceKind,
  workspaceMemberships,
  workspaces,
} from "@lilsbd/db/schema";
import { auth, getConfiguredAuthInfo } from "@lilsbd/auth";
import { songs } from "@lilsbd/catalog/songs";
import {
  computeRebalancedQueue,
  enqueueDueAutopilotPosts,
  findNextAvailableSlot,
} from "./autopilot-scheduler.server";
import {
  decryptOptionalSecret,
  decryptSecret,
  encryptOptionalSecret,
  encryptSecret,
} from "./security.server";
import {
  buildTrackDropCandidates,
  extractVaultThumbnail,
  findEvergreenRecycleCandidates,
  findOpenCadenceSlots,
  planVaultFillBatch,
  sanitizeBrollTags,
  sanitizeEnergyLevel,
} from "./broll-vault.server";
import {
  isValidDiscordWebhookUrl,
  sendTestDiscordAlert,
  sendWeeklyDigestForUser,
} from "./discord-alerts.server";
import {
  buildTemplatePostCopy,
  generateCreatorBrandCopyWithGemini,
  rerollCopyWithGemini,
  resolveGeminiConfig,
} from "./gemini-director.server";
import { normalizeCopyTemplatesConfig } from "../lib/copy-templates";
import {
  assertMonthlyQuota,
  clampStorageCapToPlan,
  isModelAllowedForPlan,
  recordAuditLog,
} from "./entitlements.server";
import {
  applyWeeklyAiSyncImport,
  createGrowthExperiment,
  getWorkspaceAnalyticsSummary,
  recordPostMetricsSnapshot,
  resolveSmartPostingWindowsForWorkspace,
  syncWorkspaceAnalyticsSnapshots,
  updateDirectorConfig,
  updateFeatureIdeaStatus,
  updateGrowthExperimentStatus,
} from "./analytics.server";
import type { WeeklyAiSyncPayload } from "./socials.schemas";
import {
  exportWorkspaceComplianceBundle,
  listWorkspaceAuditLogs,
} from "./compliance.server";
import {
  createOutboundWebhook,
  createWorkspaceApiKey,
  deleteOutboundWebhook,
  listOutboundWebhooks,
  listWorkspaceApiKeys,
  revokeWorkspaceApiKey,
} from "./developer-api.server";
import {
  createStripeBillingPortalSession,
  createStripeCheckoutSession,
  isStripeConfigured,
  type PaidPlanTier,
} from "./stripe-billing.server";
import {
  listWorkspaceNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "./notifications.server";
import {
  createPromoKit,
  getPublicPromoKitByToken,
  listWorkspacePromoKits,
  revokePromoKit,
  submitPromoKitFeedback,
} from "./promo-kits.server";
import { resolveTrackMetadataFromUrl } from "./track-import.server";
import { emitWorkspaceEvent } from "./realtime.server";
import { getOrCreateReferralCode } from "./referrals.server";
import {
  createReviewLink,
  getPublicReviewByToken,
  listWorkspaceReviewLinks,
  revokeReviewLink,
  submitPublicReviewComment,
} from "./review-links.server";
import {
  buildWorkspaceCookieHeader,
  createWorkspaceForUser,
  ensureWorkspaceContext,
  readActiveWorkspaceCookie,
} from "./workspaces.server";
import {
  enqueueJob,
  ensureBackgroundWorkerRunning,
  listActiveJobsForUser,
  listUserJobs,
  processJobById,
  triggerWorkerTickSoon,
} from "./jobs.server";
import {
  deleteUserStoredMedia,
  listUserStoredMedia,
} from "./media-browser.server";
import {
  getSystemReadinessDiagnostics,
  runMediaLifecycleCleanup,
} from "./media-cleanup.server";
import {
  buildStudioSetupReminders,
  type ReadinessProbeId,
  runLiveReadinessProbes,
} from "./readiness-probes.server";
import {
  deleteMediaObject,
  ensureLocalMediaFile,
  getMediaStorageStats,
  mediaObjectExists,
} from "./media-storage.server";
import {
  evaluateTokenHealth,
  isPublishablePlatform,
  publishImageToInstagramStory,
  publishSocialPostToPlatforms,
  testSocialConnection,
} from "./social-publisher.server";
import { type PromoStoryTheme, renderPromoStoryCard } from "./promo-story.server";
import {
  buildDateAtCadenceTime,
  buildReleaseRolloutPlan,
  buildTrackDownloadLink,
  buildTrackSmartLink,
  computeReleasePhase,
  isFreeDownloadBootleg,
  normalizeCollaboratorHandles,
  resolvePrimaryTrackLink,
} from "./release-campaigns.server";
import { buildDailyShootBriefs } from "./shoot-brief.server";
import { generateHookAbVariants } from "./hook-ab-pack.server";
import {
  buildDirectorTrackContext,
  markPendingDeliveriesScheduled,
  resolveTargetPlatforms,
} from "./studio-helpers.server";
import {
  extractCoverCandidatesFromLocalMp4,
  planContentPackWindows,
  renderCustomCoverFrame,
} from "./video-editor.server";
import {
  analyzeAudioFile,
  probeMediaFile,
  resolveCatalogAudioFile,
} from "./audio-analysis.server";
import { syncRawClipFilesToMasterFile } from "./audio-sync.server";
import {
  reclaimSupersededOriginalMedia,
  resolveNormalizedMediaKey,
  resolveNormalizedMediaMeta,
} from "./media-upload.server";

export async function requireSessionImpl() {
  await ensureSchemaInitialized();
  const { getRequestHeaders } = await import("@tanstack/react-start/server");
  const headers = getRequestHeaders();
  const session = await auth.api.getSession({
    headers: new Headers(headers as unknown as HeadersInit),
  });
  if (!session?.user) {
    throw new Error("UNAUTHORIZED");
  }
  return session;
}

export async function requireWorkspaceSessionImpl() {
  await ensureSchemaInitialized();
  const { getRequestHeaders } = await import("@tanstack/react-start/server");
  const headers = new Headers(getRequestHeaders() as unknown as HeadersInit);
  const session = await auth.api.getSession({ headers });
  if (!session?.user) {
    throw new Error("UNAUTHORIZED");
  }
  const requestedWorkspaceId = readActiveWorkspaceCookie(headers);
  const ctx = await ensureWorkspaceContext(session.user.id, session.user, requestedWorkspaceId);
  return { session, ...ctx };
}

export async function createWorkspaceImpl(data: {
  name: string;
  kind?: WorkspaceKind;
  primaryGenre?: string;
  brandVoice?: string;
  defaultContentMode?: ContentMode;
  defaultBioLink?: string;
  organizationKind?: OrganizationKind;
}) {
  const session = await requireSessionImpl();
  const created = await createWorkspaceForUser({
    userId: session.user.id,
    userInfo: session.user,
    name: data.name,
    kind: data.kind,
    primaryGenre: data.primaryGenre,
    brandVoice: data.brandVoice,
    defaultContentMode: data.defaultContentMode,
    defaultBioLink: data.defaultBioLink,
    organizationKind: data.organizationKind,
  });

  try {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Set-Cookie", buildWorkspaceCookieHeader(created.workspace.id));
  } catch {
    // Non-HTTP test invocation
  }

  return {
    ok: true,
    workspace: created.workspace,
    organization: created.organization,
  };
}

export async function switchWorkspaceImpl(data: { workspaceId: string }) {
  const session = await requireSessionImpl();
  const membershipRows = await db
    .select({
      membership: workspaceMemberships,
      workspace: workspaces,
    })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.id))
    .where(
      and(
        eq(workspaceMemberships.workspaceId, data.workspaceId),
        eq(workspaceMemberships.userId, session.user.id),
      ),
    )
    .limit(1);

  const match = membershipRows[0];
  if (!match) {
    throw new Error("FORBIDDEN: You do not have access to this workspace.");
  }

  try {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Set-Cookie", buildWorkspaceCookieHeader(match.workspace.id));
  } catch {
    // Non-HTTP test invocation
  }

  await recordAuditLog({
    organizationId: match.workspace.organizationId,
    workspaceId: match.workspace.id,
    actorUserId: session.user.id,
    action: "workspace.switched",
    resourceType: "workspace",
    resourceId: match.workspace.id,
  });

  return { ok: true, workspaceId: match.workspace.id, name: match.workspace.name };
}

export async function completeOnboardingImpl(data: {
  stageName: string;
  genre: string;
  tagline?: string;
  brandVoice?: string;
  defaultBioLink?: string;
  defaultContentMode?: ContentMode;
  organizationKind?: OrganizationKind;
  timezone?: string;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const stageName = data.stageName.trim() || workspace.name;
  const genre = data.genre.trim() || "Electronic / Pop";
  const brandVoice = data.brandVoice?.trim() ?? "";
  const defaultContentMode: ContentMode = data.defaultContentMode ?? "music";
  const now = new Date();

  await Promise.all([
    db
      .update(artistProfiles)
      .set({
        stageName,
        genre,
        ...(data.tagline !== undefined ? { tagline: data.tagline.trim() } : {}),
        brandVoice,
        defaultContentMode,
        ...(data.defaultBioLink !== undefined ? { defaultBioLink: data.defaultBioLink.trim() } : {}),
        ...(data.timezone?.trim() ? { timezone: data.timezone.trim() } : {}),
        onboardingCompletedAt: now,
        updatedAt: now,
      })
      .where(eq(artistProfiles.workspaceId, workspace.id)),
    db
      .update(workspaces)
      .set({
        name: stageName,
        primaryGenre: genre,
        brandVoice,
        defaultContentMode,
        updatedAt: now,
      })
      .where(eq(workspaces.id, workspace.id)),
    ...(data.organizationKind
      ? [
          db
            .update(organizations)
            .set({ kind: data.organizationKind, updatedAt: now })
            .where(eq(organizations.id, organization.id)),
        ]
      : []),
  ]);

  await recordAuditLog({
    organizationId: organization.id,
    workspaceId: workspace.id,
    actorUserId: session.user.id,
    action: "onboarding.completed",
    resourceType: "workspace",
    resourceId: workspace.id,
    metadata: { stageName, genre, defaultContentMode },
  });

  return { ok: true };
}

export async function ensureArtistProfile(userId: string, userName?: string) {
  await ensureSchemaInitialized();
  const ctx = await ensureWorkspaceContext(userId, { name: userName });
  const existingProfile = await db
    .select()
    .from(artistProfiles)
    .where(eq(artistProfiles.workspaceId, ctx.workspace.id))
    .limit(1);

  if (existingProfile.length === 0) {
    await db.insert(artistProfiles).values({
      id: `profile-${ctx.workspace.id}`,
      userId,
      workspaceId: ctx.workspace.id,
      stageName: userName?.trim() || "New Artist",
      genre: "Electronic / Pop",
      tagline: "",
      brandVoice: "",
      defaultContentMode: "music",
      primaryLanguage: "en",
      defaultBioLink: "",
      weeklyPostTarget: 5,
      targetPlatforms: ["instagram_reels", "tiktok", "youtube_shorts"],
    });
  }
}

function interpolateTemplateText(
  template: string,
  vars: {
    trackTitle: string;
    bpm: number;
    stageName: string;
    genre: string;
  },
): string {
  return template
    .replaceAll("{track_title}", vars.trackTitle)
    .replaceAll("{title}", vars.trackTitle)
    .replaceAll("{bpm}", String(vars.bpm))
    .replaceAll("{stage_name}", vars.stageName)
    .replaceAll("{genre}", vars.genre);
}

export async function getAuthSessionImpl() {
  await ensureSchemaInitialized();
  const { getRequestHeaders } = await import("@tanstack/react-start/server");
  const headers = getRequestHeaders();
  const session = await auth.api.getSession({
    headers: new Headers(headers as unknown as HeadersInit),
  });

  return {
    user: session?.user ?? null,
    authConfig: getConfiguredAuthInfo(),
  };
}

export async function getStudioDashboardImpl() {
  const {
    session,
    organization,
    workspace,
    membership,
    allWorkspaces,
    entitlements,
    usage,
    isPlatformAdmin,
  } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  ensureBackgroundWorkerRunning();
  void enqueueDueAutopilotPosts().catch(() => {});

  const [
    profileRows,
    catalog,
    campaigns,
    posts,
    templates,
    presets,
    rawConnections,
    recentJobs,
    rawClips,
    brollClips,
    activeExperiments,
    promoKits,
    storageStats,
    notificationFeed,
  ] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(eq(artistCatalogItems.userId, userId), eq(artistCatalogItems.workspaceId, workspaceId)),
      )
      .orderBy(desc(artistCatalogItems.releaseDate)),
    db
      .select()
      .from(releaseCampaigns)
      .where(
        and(eq(releaseCampaigns.userId, userId), eq(releaseCampaigns.workspaceId, workspaceId)),
      )
      .orderBy(desc(releaseCampaigns.releaseDate)),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId)))
      .orderBy(asc(socialPosts.sortOrder), desc(socialPosts.createdAt)),
    db
      .select()
      .from(ideaTemplates)
      .where(or(isNull(ideaTemplates.userId), eq(ideaTemplates.userId, userId)))
      .orderBy(desc(ideaTemplates.createdAt)),
    db
      .select()
      .from(hashtagPresets)
      .where(or(isNull(hashtagPresets.userId), eq(hashtagPresets.userId, userId)))
      .orderBy(asc(hashtagPresets.name)),
    db
      .select()
      .from(socialConnections)
      .where(
        and(eq(socialConnections.userId, userId), eq(socialConnections.workspaceId, workspaceId)),
      )
      .orderBy(asc(socialConnections.platform)),
    listUserJobs(userId, 20, workspaceId),
    db
      .select()
      .from(socialRawClips)
      .where(and(eq(socialRawClips.userId, userId), eq(socialRawClips.workspaceId, workspaceId)))
      .orderBy(asc(socialRawClips.orderIndex)),
    db
      .select()
      .from(socialBrollClips)
      .where(
        and(eq(socialBrollClips.userId, userId), eq(socialBrollClips.workspaceId, workspaceId)),
      )
      .orderBy(desc(socialBrollClips.createdAt)),
    db
      .select()
      .from(growthExperiments)
      .where(
        and(
          eq(growthExperiments.userId, userId),
          eq(growthExperiments.workspaceId, workspaceId),
          eq(growthExperiments.status, "active"),
        ),
      )
      .orderBy(desc(growthExperiments.createdAt))
      .limit(1),
    listWorkspacePromoKits(userId, workspaceId),
    getMediaStorageStats(),
    listWorkspaceNotifications(userId, workspaceId, 20),
  ]);

  const postIds = posts.map((p) => p.id);
  const workspaceReviewComments =
    postIds.length > 0
      ? await db
          .select()
          .from(reviewComments)
          .where(inArray(reviewComments.postId, postIds))
          .orderBy(desc(reviewComments.createdAt))
          .limit(200)
      : [];

  const connections = rawConnections.map((c) => {
    const health = evaluateTokenHealth(c);
    return {
      id: c.id,
      platform: c.platform,
      accountName: c.accountName,
      externalAccountId: c.externalAccountId,
      hasRefreshToken: Boolean(c.refreshToken),
      tokenExpiresAt: c.tokenExpiresAt,
      tokenHealth: health.tokenHealth,
      daysUntilExpiry: health.daysUntilExpiry,
      metadata: c.metadata,
      updatedAt: c.updatedAt,
    };
  });

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile: profileRows[0],
    preloadedPosts: posts,
  });

  const nextAvailableSlot = findNextAvailableSlot({
    profile: profileRows[0],
    existingPosts: posts,
    preferredWindows,
  });

  const openSlotsNext14Days = findOpenCadenceSlots({
    profile: profileRows[0],
    existingPosts: posts,
    horizonDays: 14,
    maxSlots: 12,
  }).map((d) => d.toISOString());

  const recycleCandidates = findEvergreenRecycleCandidates({
    posts,
    catalog,
    rawClips,
    minAgeDays: 30,
  });

  const dailyShootBriefs = buildDailyShootBriefs({
    profile: profileRows[0],
    catalog,
    campaigns,
    posts,
    templates,
    activeExperiment: activeExperiments[0] ?? null,
  });

  const oauthEnvConfigured = {
    instagram_reels: Boolean(
      (process.env.META_APP_ID?.trim() || process.env.INSTAGRAM_APP_ID?.trim()) &&
        process.env.META_APP_SECRET?.trim(),
    ),
    tiktok: Boolean(
      process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim(),
    ),
    youtube_shorts: Boolean(
      (process.env.GOOGLE_CLIENT_ID?.trim() || process.env.YOUTUBE_CLIENT_ID?.trim()) &&
        (process.env.GOOGLE_CLIENT_SECRET?.trim() || process.env.YOUTUBE_CLIENT_SECRET?.trim()),
    ),
  };

  const geminiCfg = resolveGeminiConfig(profileRows[0]?.geminiModel);
  const discordWebhookConfigured = isValidDiscordWebhookUrl(
    profileRows[0]?.discordWebhookUrl ?? "",
  );
  const setupReminders = buildStudioSetupReminders({
    catalog,
    posts,
    brollCount: brollClips.length,
    connectionsCount: connections.length,
    expiringConnectionCount: connections.filter(
      (c) => c.tokenHealth === "expired" || c.tokenHealth === "expiring_soon",
    ).length,
    discordConfigured: discordWebhookConfigured,
  });

  return {
    user: session.user,
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      kind: organization.kind,
      planTier: organization.planTier,
      subscriptionStatus: organization.subscriptionStatus,
      billingPeriodEnd: organization.billingPeriodEnd,
    },
    activeWorkspace: {
      id: workspace.id,
      organizationId: workspace.organizationId,
      name: workspace.name,
      slug: workspace.slug,
      kind: workspace.kind,
      primaryGenre: workspace.primaryGenre,
      brandVoice: workspace.brandVoice,
      defaultContentMode: workspace.defaultContentMode,
      role: membership.role,
      isPersonalDefault: workspace.isPersonalDefault,
    },
    workspaces: allWorkspaces,
    entitlements,
    usage,
    isPlatformAdmin,
    profile: profileRows[0]!,
    catalog,
    campaigns,
    posts,
    templates,
    hashtagPresets: presets,
    connections,
    oauthEnvConfigured,
    databaseMode: isPlatformAdmin ? getDatabaseMode() : undefined,
    storageStats,
    recentJobs,
    rawClips,
    brollClips,
    reviewComments: workspaceReviewComments,
    promoKits,
    openSlotsNext14Days,
    recycleCandidates,
    dailyShootBriefs,
    nextAvailableSlot: nextAvailableSlot.toISOString(),
    geminiStatus: {
      configured: Boolean(geminiCfg.apiKey),
      model: geminiCfg.model,
    },
    diagnostics: isPlatformAdmin
      ? getSystemReadinessDiagnostics(
          Boolean(geminiCfg.apiKey),
          geminiCfg.model,
          discordWebhookConfigured,
        )
      : undefined,
    setupReminders,
    notifications: notificationFeed.items,
    unreadNotificationsCount: notificationFeed.unreadCount,
  };
}

export async function updateArtistProfileImpl(data: {
  stageName: string;
  genre: string;
  tagline: string;
  brandVoice?: string;
  defaultContentMode?: ContentMode;
  primaryLanguage: "en" | "fr" | "bilingual";
  defaultBioLink: string;
  weeklyPostTarget: number;
  targetPlatforms?: SocialPlatform[];
  timezone?: string;
  cadenceDays?: number[];
  cadenceTime?: string;
  avoidConsecutiveTrack?: boolean;
  smartSlotsEnabled?: boolean;
  autoReplenishEnabled?: boolean;
  autoReplenishMinRunwayDays?: number;
  autoReplenishMode?: AutoReplenishMode;
  fullAutopilot?: boolean;
  alwaysPreviewSync?: boolean;
  defaultEditPreset?: "subtle" | "punchy" | "hard";
  defaultColorGrade?: ColorGradePreset;
  burnHookOverlay?: boolean;
  autoFirstComment?: boolean;
  audioHeadroomDb?: number;
  rawRetentionDays?: number;
  renderedRetentionDays?: number;
  storageCapGb?: number;
  geminiModel?: string;
  discordWebhookUrl?: string;
  copyTemplates?: CopyTemplatesConfig;
}) {
  const { session, organization, workspace, entitlements } = await requireWorkspaceSessionImpl();

  if (data.discordWebhookUrl !== undefined && data.discordWebhookUrl.trim() !== "") {
    if (!isValidDiscordWebhookUrl(data.discordWebhookUrl)) {
      throw new Error(
        "Discord webhook URL must start with https://discord.com/api/webhooks/...",
      );
    }
  }

  // Enforce server-side SaaS plan entitlements (never trust client-submitted quotas or model overrides)
  if (data.fullAutopilot === true && !entitlements.allowFullAutopilot) {
    throw new Error(
      `QUOTA_EXCEEDED: Full Autopilot requires Creator Pro or higher (current plan: ${entitlements.label}).`,
    );
  }
  if (data.autoReplenishMode === "autopilot_queue" && !entitlements.allowFullAutopilot) {
    throw new Error(
      `QUOTA_EXCEEDED: Auto-Replenish directly into Autopilot Queue requires Creator Pro or higher (current plan: ${entitlements.label}).`,
    );
  }

  const trimmedModel = data.geminiModel?.trim() ?? "";
  if (trimmedModel && !isModelAllowedForPlan(trimmedModel, organization.planTier)) {
    throw new Error(
      `QUOTA_EXCEEDED: Model "${trimmedModel}" is not included in your ${entitlements.label} plan.`,
    );
  }

  const enforcedStorageCapGb =
    data.storageCapGb !== undefined
      ? clampStorageCapToPlan(data.storageCapGb, organization.planTier)
      : undefined;

  const now = new Date();
  await Promise.all([
    db
      .update(artistProfiles)
      .set({
        stageName: data.stageName,
        genre: data.genre,
        tagline: data.tagline,
        ...(data.brandVoice !== undefined ? { brandVoice: data.brandVoice.trim() } : {}),
        ...(data.defaultContentMode !== undefined
          ? { defaultContentMode: data.defaultContentMode }
          : {}),
        primaryLanguage: data.primaryLanguage,
        defaultBioLink: data.defaultBioLink,
        weeklyPostTarget: data.weeklyPostTarget,
        ...(data.targetPlatforms ? { targetPlatforms: data.targetPlatforms } : {}),
        ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
        ...(data.cadenceDays !== undefined ? { cadenceDays: data.cadenceDays } : {}),
        ...(data.cadenceTime !== undefined ? { cadenceTime: data.cadenceTime } : {}),
        ...(data.avoidConsecutiveTrack !== undefined
          ? { avoidConsecutiveTrack: data.avoidConsecutiveTrack }
          : {}),
        ...(data.smartSlotsEnabled !== undefined
          ? { smartSlotsEnabled: data.smartSlotsEnabled }
          : {}),
        ...(data.autoReplenishEnabled !== undefined
          ? { autoReplenishEnabled: data.autoReplenishEnabled }
          : {}),
        ...(data.autoReplenishMinRunwayDays !== undefined
          ? {
              autoReplenishMinRunwayDays: Math.max(
                1,
                Math.min(30, Math.round(data.autoReplenishMinRunwayDays)),
              ),
            }
          : {}),
        ...(data.autoReplenishMode !== undefined
          ? { autoReplenishMode: data.autoReplenishMode }
          : {}),
        ...(data.fullAutopilot !== undefined ? { fullAutopilot: data.fullAutopilot } : {}),
        ...(data.alwaysPreviewSync !== undefined
          ? { alwaysPreviewSync: data.alwaysPreviewSync }
          : {}),
        ...(data.defaultEditPreset !== undefined
          ? { defaultEditPreset: data.defaultEditPreset }
          : {}),
        ...(data.defaultColorGrade !== undefined
          ? { defaultColorGrade: data.defaultColorGrade }
          : {}),
        ...(data.burnHookOverlay !== undefined ? { burnHookOverlay: data.burnHookOverlay } : {}),
        ...(data.autoFirstComment !== undefined ? { autoFirstComment: data.autoFirstComment } : {}),
        ...(data.audioHeadroomDb !== undefined ? { audioHeadroomDb: data.audioHeadroomDb } : {}),
        ...(data.rawRetentionDays !== undefined ? { rawRetentionDays: data.rawRetentionDays } : {}),
        ...(data.renderedRetentionDays !== undefined
          ? { renderedRetentionDays: data.renderedRetentionDays }
          : {}),
        ...(enforcedStorageCapGb !== undefined ? { storageCapGb: enforcedStorageCapGb } : {}),
        ...(data.geminiModel !== undefined ? { geminiModel: trimmedModel } : {}),
        ...(data.discordWebhookUrl !== undefined
          ? { discordWebhookUrl: data.discordWebhookUrl.trim() }
          : {}),
        ...(data.copyTemplates !== undefined
          ? { copyTemplates: normalizeCopyTemplatesConfig(data.copyTemplates) }
          : {}),
        updatedAt: now,
      })
      .where(eq(artistProfiles.workspaceId, workspace.id)),
    db
      .update(workspaces)
      .set({
        name: data.stageName.trim() || workspace.name,
        primaryGenre: data.genre.trim() || workspace.primaryGenre,
        ...(data.brandVoice !== undefined ? { brandVoice: data.brandVoice.trim() } : {}),
        ...(data.defaultContentMode !== undefined
          ? { defaultContentMode: data.defaultContentMode }
          : {}),
        updatedAt: now,
      })
      .where(eq(workspaces.id, workspace.id)),
  ]);

  await recordAuditLog({
    organizationId: organization.id,
    workspaceId: workspace.id,
    actorUserId: session.user.id,
    action: "profile.updated",
    resourceType: "artist_profile",
    resourceId: workspace.id,
    metadata: {
      stageName: data.stageName,
      storageCapGb: enforcedStorageCapGb ?? null,
      fullAutopilot: data.fullAutopilot ?? null,
    },
  });

  return { ok: true, enforcedStorageCapGb };
}

export async function applyOptimalCadenceImpl(data: {
  cadenceDays: number[];
  cadenceTime: string;
  enableSmartSlots?: boolean;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const cleanDays = Array.from(
    new Set(data.cadenceDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  ).sort((a, b) => a - b);
  if (cleanDays.length === 0) {
    throw new Error("Select at least one posting day.");
  }

  const [hRaw = "18", mRaw = "00"] = data.cadenceTime.split(":");
  const hh = String(Math.max(0, Math.min(23, Number(hRaw) || 18))).padStart(2, "0");
  const mm = String(Math.max(0, Math.min(59, Number(mRaw) || 0))).padStart(2, "0");
  const normalizedTime = `${hh}:${mm}`;

  await db
    .update(artistProfiles)
    .set({
      cadenceDays: cleanDays,
      cadenceTime: normalizedTime,
      ...(data.enableSmartSlots !== undefined
        ? { smartSlotsEnabled: data.enableSmartSlots }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(artistProfiles.workspaceId, workspace.id));

  await recordAuditLog({
    organizationId: organization.id,
    workspaceId: workspace.id,
    actorUserId: session.user.id,
    action: "profile.optimal_cadence_applied",
    resourceType: "artist_profile",
    resourceId: workspace.id,
    metadata: {
      cadenceDays: cleanDays,
      cadenceTime: normalizedTime,
      smartSlotsEnabled: data.enableSmartSlots ?? null,
    },
  });

  return { ok: true, cadenceDays: cleanDays, cadenceTime: normalizedTime };
}

export async function testDiscordWebhookImpl(data: { webhookUrl?: string }) {
  const { workspace } = await requireWorkspaceSessionImpl();

  const profileRows = await db
    .select()
    .from(artistProfiles)
    .where(eq(artistProfiles.workspaceId, workspace.id))
    .limit(1);
  const profile = profileRows[0];

  const targetUrl = (data.webhookUrl ?? profile?.discordWebhookUrl ?? "").trim();
  if (!targetUrl) {
    return { ok: false, error: "Paste a Discord webhook URL first." };
  }

  return sendTestDiscordAlert(targetUrl, profile?.stageName || workspace.name || "Studio");
}

export async function sendWeeklyDigestNowImpl(data: { webhookUrl?: string }) {
  const session = await requireSessionImpl();
  return sendWeeklyDigestForUser(
    session.user.id,
    new Date(),
    data.webhookUrl?.trim() || undefined,
  );
}

export async function createAutopilotDraftImpl(data: {
  catalogItemId?: string | null;
  contentMode?: ContentMode;
  creatorNotes?: string;
  useAiCopy?: boolean;
  title?: string;
  videoUrl: string;
  videoFileName?: string | null;
  videoSizeBytes?: number | null;
  caption?: string;
  hashtags?: string[];
  platforms?: PublishablePlatform[];
  editMode?: "single_take" | "multi_take" | "manual";
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, existingPosts, trackRows] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    data.catalogItemId
      ? db
          .select()
          .from(artistCatalogItems)
          .where(
            and(
              eq(artistCatalogItems.id, data.catalogItemId),
              eq(artistCatalogItems.userId, userId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const profile = profileRows[0];
  const track = trackRows[0] ?? null;
  const contentMode: ContentMode =
    data.contentMode ?? (track ? "music" : "creator_brand");

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
  });

  const nextSlot = findNextAvailableSlot({
    profile,
    existingPosts,
    catalogItemId: track?.id ?? null,
    preferredWindows,
  });

  const defaultPlatforms = (profile?.targetPlatforms ?? ["youtube_shorts", "instagram_reels", "tiktok"]).filter(
    isPublishablePlatform,
  );
  const chosenPlatforms: PublishablePlatform[] =
    data.platforms && data.platforms.length > 0
      ? data.platforms
      : defaultPlatforms.length > 0
        ? defaultPlatforms
        : ["youtube_shorts", "instagram_reels", "tiktok"];

  const stageTag = (profile?.stageName || workspace.name || "artist")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 22);
  const genericTags = [
    ...(stageTag.length >= 2 ? [`#${stageTag}`] : []),
    "#newmusic",
    "#musicartist",
    "#behindthescenes",
  ].slice(0, 4);

  const musicTemplateCopy =
    contentMode === "music" && track
      ? buildTemplatePostCopy({
          title: track.title,
          slug: track.slug,
          bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 128),
          albumOrChapter: track.albumOrChapter,
          releaseDate: track.releaseDate,
          scheduledFor: nextSlot,
          stageName: profile?.stageName || workspace.name,
          genre: track.genreTag || profile?.genre || workspace.primaryGenre,
          tagline: profile?.tagline,
          brandVoice: profile?.brandVoice || workspace.brandVoice,
          defaultBioLink: profile?.defaultBioLink || "",
          streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
          smartLinkUrl: track.slug
            ? buildTrackSmartLink(track.slug, profile?.defaultBioLink)
            : null,
          downloadUrl: track.slug
            ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink)
            : null,
          artists: track.artists ?? [],
          collaboratorHandles: track.collaboratorHandles ?? [],
          isFreeDownload: isFreeDownloadBootleg(track),
          copyTemplates: profile?.copyTemplates,
        })
      : null;

  let resolvedTitle =
    data.title?.trim() ||
    musicTemplateCopy?.title ||
    (track
      ? track.title
      : data.videoFileName?.replace(/\.[^/.]+$/, "") ||
        `${profile?.stageName || "Artist"} — Creator Clip`);

  let defaultCaption =
    data.caption?.trim() ||
    musicTemplateCopy?.caption ||
    (track
      ? `${track.title} (${track.bpm ?? 128} BPM). ${isFreeDownloadBootleg(track) ? "Free WAV & MP3 download" : "Listen everywhere"} — ${resolvePrimaryTrackLink(track, profile?.defaultBioLink)}`
      : data.creatorNotes?.trim() ||
        `${resolvedTitle}${profile?.defaultBioLink ? ` — ${profile.defaultBioLink}` : ""}`);

  let defaultHashtags =
    data.hashtags && data.hashtags.length > 0
      ? data.hashtags
      : musicTemplateCopy?.hashtags?.length
        ? musicTemplateCopy.hashtags
        : genericTags;
  let onScreenHook = musicTemplateCopy?.hookOverlayText || "";
  let platformCopy: PlatformCopyVariants = musicTemplateCopy?.platformCopy ?? {};

  if (contentMode === "creator_brand" && data.useAiCopy !== false && !data.caption?.trim()) {
    const templateCopy = await generateCreatorBrandCopyWithGemini({
      stageName: profile?.stageName || workspace.name,
      genre: profile?.genre || workspace.primaryGenre,
      tagline: profile?.tagline,
      brandVoice: profile?.brandVoice || workspace.brandVoice,
      defaultBioLink: profile?.defaultBioLink,
      topicOrTitle: resolvedTitle,
      notes: data.creatorNotes,
      copyTemplates: profile?.copyTemplates,
    });
    resolvedTitle = templateCopy.copy.title || resolvedTitle;
    defaultCaption = templateCopy.copy.caption || defaultCaption;
    onScreenHook = templateCopy.copy.hookOverlayText || "";
    if (!data.hashtags?.length && templateCopy.copy.hashtags.length > 0) {
      defaultHashtags = templateCopy.copy.hashtags;
    }
    if (templateCopy.copy.platformCopy) {
      platformCopy = templateCopy.copy.platformCopy;
    }
  }

  const resolvedDirectNorm = resolveNormalizedMediaMeta(data.videoUrl);
  const resolvedVideoUrl = resolvedDirectNorm
    ? resolvedDirectNorm.publicUrl
    : data.videoUrl;
  const resolvedVideoSizeBytes = resolvedDirectNorm
    ? resolvedDirectNorm.sizeBytes
    : (data.videoSizeBytes ?? null);

  const id = `post-${userId}-${Date.now()}`;
  await db.insert(socialPosts).values({
    id,
    userId,
    workspaceId,
    contentMode,
    catalogItemId: track?.id ?? null,
    title: resolvedTitle,
    status: "ready",
    reviewStatus: "needs_review",
    editMode: data.editMode ?? "manual",
    platforms: chosenPlatforms,
    pillar: contentMode === "creator_brand" ? "behind_the_scenes" : "drop_showcase",
    scheduledFor: nextSlot,
    videoUrl: resolvedVideoUrl,
    videoFileName: data.videoFileName ?? null,
    videoSizeBytes: resolvedVideoSizeBytes,
    autoPublish: false,
    platformDeliveries: {},
    platformCopy,
    onScreenHookEn: onScreenHook,
    onScreenHookFr: onScreenHook,
    captionEn: defaultCaption,
    captionFr: defaultCaption,
    ctaEn: "",
    ctaFr: "",
    hashtags: defaultHashtags,
    shotList: [],
  });

  if (resolvedDirectNorm) {
    await reclaimSupersededOriginalMedia(data.videoUrl);
  }

  return { id, scheduledFor: nextSlot.toISOString(), contentMode };
}

export async function approveReviewPostImpl(data: {
  postId: string;
  scheduledFor?: string | null;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, allPosts] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
  ]);

  const post = allPosts.find((p) => p.id === data.postId);
  if (!post) throw new Error("Post not found");
  if (!post.videoUrl) throw new Error("Attach a video before approving for Autopilot");

  let targetSlot = data.scheduledFor
    ? new Date(data.scheduledFor)
    : post.scheduledFor
      ? new Date(post.scheduledFor)
      : null;

  if (!targetSlot || Number.isNaN(targetSlot.getTime()) || targetSlot.getTime() < Date.now() + 60_000) {
    const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
      userId,
      workspaceId,
      profile: profileRows[0],
      preloadedPosts: allPosts,
    });
    targetSlot = findNextAvailableSlot({
      profile: profileRows[0],
      existingPosts: allPosts,
      catalogItemId: post.catalogItemId,
      excludePostId: post.id,
      preferredWindows,
    });
  }

  const nextDeliveries = markPendingDeliveriesScheduled(post.platformDeliveries, post.platforms);

  await db
    .update(socialPosts)
    .set({
      status: "ready",
      reviewStatus: "approved",
      autoPublish: true,
      scheduledFor: targetSlot,
      platformDeliveries: nextDeliveries,
      updatedAt: new Date(),
    })
    .where(and(eq(socialPosts.id, post.id), eq(socialPosts.userId, userId)));

  return { ok: true, scheduledFor: targetSlot.toISOString() };
}

export async function updateReviewPostImpl(data: {
  postId: string;
  title?: string;
  caption?: string;
  onScreenHook?: string;
  hashtags?: string[];
  platformCopy?: PlatformCopyVariants;
  autoFirstComment?: boolean;
  firstCommentText?: string;
  platforms?: PublishablePlatform[];
  catalogItemId?: string | null;
  scheduledFor?: string | null;
  reviewStatus?: "needs_review" | "approved";
  autoPublish?: boolean;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (data.title !== undefined) updates.title = data.title.trim() || "Untitled Clip";
  if (data.caption !== undefined) {
    updates.captionEn = data.caption;
    updates.captionFr = data.caption;
  }
  if (data.onScreenHook !== undefined) {
    updates.onScreenHookEn = data.onScreenHook;
    updates.onScreenHookFr = data.onScreenHook;
  }
  if (data.hashtags !== undefined) updates.hashtags = data.hashtags;
  if (data.platformCopy !== undefined) updates.platformCopy = data.platformCopy;
  if (data.autoFirstComment !== undefined) updates.autoFirstComment = data.autoFirstComment;
  if (data.firstCommentText !== undefined) updates.firstCommentText = data.firstCommentText;
  if (data.platforms !== undefined && data.platforms.length > 0) updates.platforms = data.platforms;
  if (data.catalogItemId !== undefined) updates.catalogItemId = data.catalogItemId;
  if (data.scheduledFor !== undefined) {
    updates.scheduledFor = data.scheduledFor ? new Date(data.scheduledFor) : null;
  }
  if (data.reviewStatus !== undefined) {
    updates.reviewStatus = data.reviewStatus;
    if (data.reviewStatus === "needs_review") {
      updates.autoPublish = false;
    }
  }
  if (data.autoPublish !== undefined) updates.autoPublish = data.autoPublish;

  await db
    .update(socialPosts)
    .set(updates)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)));

  return { ok: true };
}

export async function rebalanceAutopilotQueueImpl() {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, allPosts] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
  ]);

  const approvedUpcoming = allPosts.filter(
    (p) => p.status !== "posted" && p.reviewStatus === "approved" && p.autoPublish,
  );
  const lastPublished = allPosts
    .filter((p) => p.status === "posted" && p.postedAt)
    .sort((a, b) => new Date(b.postedAt!).getTime() - new Date(a.postedAt!).getTime())[0];

  const rebalanced = computeRebalancedQueue({
    profile: profileRows[0],
    posts: approvedUpcoming,
    lastPublishedTrackId: lastPublished?.catalogItemId ?? null,
  });

  const now = new Date();
  await Promise.all(
    rebalanced.map((entry) =>
      db
        .update(socialPosts)
        .set({ scheduledFor: entry.scheduledFor, updatedAt: now })
        .where(and(eq(socialPosts.id, entry.postId), eq(socialPosts.userId, userId))),
    ),
  );

  return { rebalancedCount: rebalanced.length };
}

export async function retryFailedPublishImpl(data: { postId: string }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  const post = rows[0];
  if (!post) throw new Error("Post not found");

  const isStoryPost = (post.platforms ?? []).includes("instagram_story");
  const pendingPlatforms = isStoryPost
    ? post.platformDeliveries?.instagram_story?.status === "published"
      ? []
      : (["instagram_story"] as SocialPlatform[])
    : (post.platforms ?? [])
        .filter(isPublishablePlatform)
        .filter((p) => {
          const st = post.platformDeliveries?.[p]?.status;
          return st !== "published" && st !== "inbox_ready";
        });

  if (pendingPlatforms.length === 0) {
    return { ok: true, message: "Already published to all selected platforms." };
  }

  const job = await enqueueJob({
    userId,
    postId: post.id,
    jobType: "publish_post",
    stageLabel: `Retrying publish for "${post.title}"`,
    payload: { postId: post.id, platforms: pendingPlatforms },
    maxAttempts: 3,
  });
  ensureBackgroundWorkerRunning();
  return { ok: true, jobId: job.id };
}

type RawClipInput = {
  storageKey: string;
  fileName: string;
  sizeBytes: number;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  detectedOffsetSec?: number | null;
  syncConfidence?: number | null;
};

function resolveIncomingRawClips(clips: RawClipInput[]): {
  resolvedClips: RawClipInput[];
  supersededOriginals: string[];
} {
  const supersededOriginals: string[] = [];
  const resolvedClips = clips.map((clip) => {
    const completed = resolveNormalizedMediaMeta(clip.storageKey);
    if (!completed || completed.storageKey === clip.storageKey) {
      return clip;
    }
    supersededOriginals.push(clip.storageKey);
    return {
      ...clip,
      storageKey: completed.storageKey,
      sizeBytes: completed.sizeBytes,
      width: completed.width ?? clip.width ?? null,
      height: completed.height ?? clip.height ?? null,
      fps: completed.fps ?? clip.fps ?? null,
    };
  });
  return { resolvedClips, supersededOriginals };
}

export async function createAutoEditPostImpl(data: {
  catalogItemId: string;
  existingPostId?: string;
  rawClip?: RawClipInput;
  rawClips?: RawClipInput[];
  preset?: EditPreset;
  platforms?: PublishablePlatform[];
  burnHookOverlay?: boolean;
  hookOverlayText?: string;
  hookOverlayStyle?: HookOverlayStyle;
  fullAutopilot?: boolean;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
}) {
  const { session, organization, workspace, entitlements } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const rawIncomingClips: RawClipInput[] =
    data.rawClips && data.rawClips.length > 0
      ? data.rawClips.slice(0, 6)
      : data.rawClip
        ? [data.rawClip]
        : [];
  if (rawIncomingClips.length === 0) {
    throw new Error("Upload at least one raw clip to auto-edit.");
  }
  const { resolvedClips: clipsToAttach, supersededOriginals } =
    resolveIncomingRawClips(rawIncomingClips);

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: 1,
  });

  if (data.fullAutopilot === true && !entitlements.allowFullAutopilot) {
    throw new Error(
      `QUOTA_EXCEEDED: Full Autopilot requires Creator Pro or higher (current plan: ${entitlements.label}).`,
    );
  }

  const [profileRows, existingPosts, trackRows] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, data.catalogItemId),
          eq(artistCatalogItems.userId, userId),
        ),
      )
      .limit(1),
  ]);

  const profile = profileRows[0];
  const track = trackRows[0];
  if (!track) {
    throw new Error("Select a valid track with master audio for auto-editing.");
  }

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
  });

  const nextSlot = findNextAvailableSlot({
    profile,
    existingPosts,
    catalogItemId: track.id,
    preferredWindows,
  });

  const chosenPlatforms: PublishablePlatform[] =
    data.platforms && data.platforms.length > 0
      ? data.platforms
      : (profile?.targetPlatforms ?? ["youtube_shorts", "instagram_reels", "tiktok"]).filter(
          isPublishablePlatform,
        );

  const isMultiTake = clipsToAttach.length > 1;
  const preset: EditPreset = data.preset ?? profile?.defaultEditPreset ?? "punchy";
  const existingPost = data.existingPostId
    ? existingPosts.find((p) => p.id === data.existingPostId)
    : undefined;
  const postId = existingPost ? existingPost.id : `post-${userId}-${Date.now()}`;
  const initialTemplateCopy = buildTemplatePostCopy({
    title: track.title,
    slug: track.slug,
    bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 128),
    albumOrChapter: track.albumOrChapter,
    releaseDate: track.releaseDate,
    scheduledFor: nextSlot,
    stageName: profile?.stageName || workspace.name,
    genre: track.genreTag || profile?.genre || workspace.primaryGenre,
    tagline: profile?.tagline,
    brandVoice: profile?.brandVoice || workspace.brandVoice,
    defaultBioLink: profile?.defaultBioLink || "",
    streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
    smartLinkUrl: track.slug ? buildTrackSmartLink(track.slug, profile?.defaultBioLink) : null,
    downloadUrl: track.slug ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink) : null,
    artists: track.artists ?? [],
    collaboratorHandles: track.collaboratorHandles ?? [],
    isFreeDownload: isFreeDownloadBootleg(track),
    copyTemplates: profile?.copyTemplates,
  });

  if (existingPost) {
    await db
      .delete(socialRawClips)
      .where(and(eq(socialRawClips.postId, existingPost.id), eq(socialRawClips.userId, userId)));
    await db
      .update(socialPosts)
      .set({
        catalogItemId: track.id,
        status: "editing",
        reviewStatus: "processing",
        editMode: isMultiTake ? "multi_take" : "single_take",
        ...(chosenPlatforms.length > 0 ? { platforms: chosenPlatforms } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(socialPosts.id, existingPost.id), eq(socialPosts.userId, userId)));
  } else {
    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId,
      contentMode: "music",
      catalogItemId: track.id,
      title: initialTemplateCopy.title,
      status: "editing",
      reviewStatus: "processing",
      editMode: isMultiTake ? "multi_take" : "single_take",
      platforms:
        chosenPlatforms.length > 0
          ? chosenPlatforms
          : ["youtube_shorts", "instagram_reels", "tiktok"],
      pillar: "drop_showcase",
      scheduledFor: nextSlot,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: data.hookOverlayText?.trim() || initialTemplateCopy.hookOverlayText,
      onScreenHookFr: data.hookOverlayText?.trim() || initialTemplateCopy.hookOverlayText,
      captionEn: initialTemplateCopy.caption,
      captionFr: initialTemplateCopy.caption,
      platformCopy: initialTemplateCopy.platformCopy ?? {},
      ctaEn: "",
      ctaFr: "",
      hashtags: initialTemplateCopy.hashtags,
      shotList: [],
    });
  }

  for (let i = 0; i < clipsToAttach.length; i++) {
    const clip = clipsToAttach[i]!;
    await db.insert(socialRawClips).values({
      id: `raw-${userId}-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      userId,
      workspaceId,
      postId,
      storageKey: clip.storageKey,
      fileName: clip.fileName,
      sizeBytes: clip.sizeBytes,
      durationSec: clip.durationSec ?? null,
      width: clip.width ?? null,
      height: clip.height ?? null,
      fps: clip.fps ?? null,
      detectedOffsetSec:
        typeof clip.detectedOffsetSec === "number" && Number.isFinite(clip.detectedOffsetSec)
          ? clip.detectedOffsetSec
          : null,
      syncConfidence:
        typeof clip.syncConfidence === "number" && Number.isFinite(clip.syncConfidence)
          ? clip.syncConfidence
          : null,
      orderIndex: i,
    });
  }

  const job = await enqueueJob({
    userId,
    workspaceId,
    postId,
    catalogItemId: track.id,
    jobType: "render_video",
    stageLabel: isMultiTake
      ? `Queued ${clipsToAttach.length}-angle beat-cut mashup (${preset}) for ${track.title}`
      : `Queued auto-edit (${preset}) for ${track.title}`,
    payload: {
      postId,
      preset,
      burnHookOverlay: data.burnHookOverlay ?? profile?.burnHookOverlay ?? false,
      hookOverlayText: data.hookOverlayText?.trim() || "",
      fullAutopilot:
        entitlements.allowFullAutopilot &&
        (data.fullAutopilot ?? profile?.fullAutopilot ?? false),
      ...(typeof data.overrideMasterStartSec === "number" &&
      Number.isFinite(data.overrideMasterStartSec)
        ? { overrideMasterStartSec: data.overrideMasterStartSec }
        : {}),
      ...(typeof data.overrideDurationSec === "number" && Number.isFinite(data.overrideDurationSec)
        ? { overrideDurationSec: data.overrideDurationSec }
        : {}),
    },
    maxAttempts: 2,
  });

  if (supersededOriginals.length > 0) {
    await Promise.all(supersededOriginals.map((origKey) => reclaimSupersededOriginalMedia(origKey)));
  }

  ensureBackgroundWorkerRunning();

  return {
    postId,
    jobId: job.id,
    scheduledFor: nextSlot.toISOString(),
  };
}

/**
 * Zero-footage Reel/TikTok/Short creator: generates a beat-reactive 9:16 Audio Visualizer
 * directly from a catalog track's master audio + artwork and enqueues `render_visualizer`.
 */
export async function createVisualizerPostImpl(data: {
  catalogItemId: string;
  existingPostId?: string;
  template?: VisualizerTemplate;
  preset?: EditPreset;
  hookOverlayText?: string;
  badgeText?: string;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
  platforms?: PublishablePlatform[];
  fullAutopilot?: boolean;
}) {
  const { session, organization, workspace, entitlements } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, existingPosts, trackRows] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(eq(artistCatalogItems.id, data.catalogItemId), eq(artistCatalogItems.userId, userId)),
      )
      .limit(1),
  ]);

  const profile = profileRows[0];
  const track = trackRows[0];
  if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) {
    throw new Error("Select a catalog track with master audio to generate an Audio Visualizer.");
  }

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: 1,
  });

  const template: VisualizerTemplate = data.template ?? "pulse_cover";
  const preset: EditPreset = data.preset ?? profile?.defaultEditPreset ?? "punchy";
  const isFree = isFreeDownloadBootleg(track);
  const existingPost = data.existingPostId
    ? (existingPosts.find((p) => p.id === data.existingPostId) ?? null)
    : null;

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
  });

  const scheduledFor =
    existingPost?.scheduledFor ??
    findNextAvailableSlot({
      profile,
      existingPosts,
      catalogItemId: track.id,
      preferredWindows,
    });

  const phase = computeReleasePhase(track.releaseDate, scheduledFor, isFree);
  const badgeText = data.badgeText?.trim() || phase.badgeSuggestion;
  const chosenPlatforms: PublishablePlatform[] =
    data.platforms && data.platforms.length > 0
      ? data.platforms
      : (profile?.targetPlatforms ?? ["youtube_shorts", "instagram_reels", "tiktok"]).filter(
          isPublishablePlatform,
        );
  const finalPlatforms: PublishablePlatform[] =
    chosenPlatforms.length > 0
      ? chosenPlatforms
      : ["youtube_shorts", "instagram_reels", "tiktok"];

  const allowAutoApprove = Boolean(data.fullAutopilot && entitlements.allowFullAutopilot);
  let postId: string;

  if (existingPost) {
    postId = existingPost.id;
    await db
      .update(socialPosts)
      .set({
        catalogItemId: track.id,
        status: "editing",
        reviewStatus: "processing",
        ...(data.hookOverlayText?.trim()
          ? {
              onScreenHookEn: data.hookOverlayText.trim(),
              onScreenHookFr: data.hookOverlayText.trim(),
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(socialPosts.id, existingPost.id));
  } else {
    postId = `post-${userId}-${Date.now()}-vis-${Math.random().toString(36).slice(2, 5)}`;
    const copy = buildTemplatePostCopy({
      title: track.title,
      slug: track.slug,
      bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 128),
      albumOrChapter: track.albumOrChapter,
      releaseDate: track.releaseDate,
      scheduledFor,
      stageName: profile?.stageName || workspace.name,
      genre: track.genreTag || profile?.genre || workspace.primaryGenre,
      tagline: profile?.tagline,
      brandVoice: profile?.brandVoice || workspace.brandVoice,
      defaultBioLink: profile?.defaultBioLink || "",
      streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
      smartLinkUrl: track.slug ? buildTrackSmartLink(track.slug, profile?.defaultBioLink) : null,
      downloadUrl: track.slug ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink) : null,
      artists: track.artists ?? [],
      collaboratorHandles: track.collaboratorHandles ?? [],
      isFreeDownload: isFree,
      copyTemplates: profile?.copyTemplates,
    });

    const hookText = data.hookOverlayText?.trim() || copy.hookOverlayText;
    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId,
      contentMode: "music",
      catalogItemId: track.id,
      title: copy.title,
      status: "editing",
      reviewStatus: "processing",
      editMode: "single_take",
      platforms: finalPlatforms,
      pillar: "drop_showcase",
      scheduledFor,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: hookText,
      onScreenHookFr: hookText,
      captionEn: copy.caption,
      captionFr: copy.caption,
      platformCopy: copy.platformCopy ?? {},
      ctaEn: "",
      ctaFr: "",
      hashtags: copy.hashtags,
      shotList: [],
    });
  }

  const job = await enqueueJob({
    userId,
    workspaceId,
    postId,
    catalogItemId: track.id,
    jobType: "render_visualizer",
    stageLabel: `Audio Visualizer: ${track.title}`,
    payload: {
      postId,
      visualizerTemplate: template,
      preset,
      badgeText,
      hookOverlayText: data.hookOverlayText?.trim() || existingPost?.onScreenHookEn || "",
      overrideMasterStartSec: data.overrideMasterStartSec ?? null,
      overrideDurationSec: data.overrideDurationSec ?? null,
      fullAutopilot: allowAutoApprove,
    },
    maxAttempts: 2,
  });

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    postId,
    jobId: job.id,
    scheduledFor: new Date(scheduledFor).toISOString(),
  };
}

/**
 * 1-click Auto-Fill for Release Rollout campaigns:
 * Fills every video-less unposted draft in a campaign using either B-Roll Vault
 * clips (anti-repeat) or Audio-Reactive 9:16 Visualizers across distinct drops.
 */
export async function autoFillCampaignPostsImpl(data: {
  campaignId: string;
  source: "vault" | "visualizer";
  visualizerTemplate?: VisualizerTemplate;
  preset?: EditPreset;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [campRows, profileRows, campaignPosts, brollClips] = await Promise.all([
    db
      .select()
      .from(releaseCampaigns)
      .where(
        and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, userId)),
      )
      .limit(1),
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.campaignId, data.campaignId), eq(socialPosts.userId, userId)))
      .orderBy(asc(socialPosts.scheduledFor), asc(socialPosts.createdAt)),
    data.source === "vault"
      ? db
          .select()
          .from(socialBrollClips)
          .where(
            and(
              eq(socialBrollClips.userId, userId),
              eq(socialBrollClips.workspaceId, workspaceId),
            ),
          )
          .orderBy(desc(socialBrollClips.createdAt))
      : Promise.resolve([]),
  ]);

  const campaign = campRows[0];
  if (!campaign) {
    throw new Error("Release campaign not found.");
  }

  const emptyPosts = campaignPosts.filter(
    (p) => !p.videoUrl && p.status !== "posted" && p.reviewStatus !== "processing",
  );
  if (emptyPosts.length === 0) {
    return { filledCount: 0, postIds: [] as string[], jobIds: [] as string[] };
  }

  const targetTrackId = campaign.catalogItemId ?? emptyPosts.find((p) => p.catalogItemId)?.catalogItemId;
  if (!targetTrackId) {
    throw new Error("Link a catalog track with master audio to this rollout before auto-filling.");
  }

  const [track] = await db
    .select()
    .from(artistCatalogItems)
    .where(and(eq(artistCatalogItems.id, targetTrackId), eq(artistCatalogItems.userId, userId)))
    .limit(1);

  if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) {
    throw new Error("Upload master audio for the campaign track before auto-filling.");
  }

  if (data.source === "vault" && brollClips.length === 0) {
    throw new Error(
      "Your B-Roll Vault is empty. Upload Vault clips first or switch Auto-Fill source to Audio Visualizer.",
    );
  }

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: emptyPosts.length,
  });

  const profile = profileRows[0];
  const preset: EditPreset = data.preset ?? profile?.defaultEditPreset ?? "punchy";
  const template: VisualizerTemplate = data.visualizerTemplate ?? "pulse_cover";
  const drops = buildTrackDropCandidates(track);
  const isFree = isFreeDownloadBootleg(track);

  const postIds: string[] = [];
  const jobIds: string[] = [];
  const now = new Date();
  const baseStamp = now.getTime();
  const clipUsageIncrements = new Map<string, number>();

  for (let i = 0; i < emptyPosts.length; i++) {
    const post = emptyPosts[i]!;
    const drop = drops[i % Math.max(1, drops.length)]!;
    const phase = computeReleasePhase(track.releaseDate, post.scheduledFor ?? now, isFree);

    await db
      .update(socialPosts)
      .set({
        catalogItemId: track.id,
        status: "editing",
        reviewStatus: "processing",
        updatedAt: now,
      })
      .where(eq(socialPosts.id, post.id));

    if (data.source === "visualizer") {
      const job = await enqueueJob({
        userId,
        workspaceId,
        postId: post.id,
        catalogItemId: track.id,
        jobType: "render_visualizer",
        stageLabel: `Rollout Visualizer ${i + 1}/${emptyPosts.length}: ${track.title} (${drop.label})`,
        payload: {
          postId: post.id,
          visualizerTemplate: template,
          preset,
          badgeText: phase.badgeSuggestion,
          hookOverlayText: post.onScreenHookEn || "",
          overrideMasterStartSec: drop.masterStartSec,
          overrideDurationSec: Math.min(24, Math.max(10, drop.durationSec)),
          fullAutopilot: false,
        },
        maxAttempts: 2,
      });
      jobIds.push(job.id);
    } else {
      const clip = brollClips[i % brollClips.length]!;
      const clipDur = Math.max(4, Number(clip.durationSec || 15));
      const effDur = Math.min(clipDur, Math.max(8, drop.durationSec));
      const maxIn = Math.max(0, clipDur - effDur);
      const inPt = maxIn > 1 ? (i * 3.1) % maxIn : 0;
      const offsetSec = Number(Math.max(0, drop.masterStartSec - Math.min(inPt, drop.masterStartSec)).toFixed(2));

      await db.insert(socialRawClips).values({
        id: `raw-${userId}-${baseStamp}-camp-${i}-${Math.random().toString(36).slice(2, 5)}`,
        userId,
        workspaceId,
        postId: post.id,
        storageKey: clip.storageKey,
        fileName: clip.fileName,
        sizeBytes: clip.sizeBytes,
        durationSec: clipDur,
        width: clip.width ?? null,
        height: clip.height ?? null,
        fps: clip.fps ?? null,
        detectedOffsetSec: offsetSec,
        syncConfidence: 1,
        orderIndex: 0,
      });
      clipUsageIncrements.set(clip.id, (clipUsageIncrements.get(clip.id) ?? 0) + 1);

      const job = await enqueueJob({
        userId,
        workspaceId,
        postId: post.id,
        catalogItemId: track.id,
        jobType: "render_video",
        stageLabel: `Rollout Vault Fill ${i + 1}/${emptyPosts.length}: ${track.title} (${drop.label})`,
        payload: {
          postId: post.id,
          preset,
          burnHookOverlay: profile?.burnHookOverlay ?? false,
          fullAutopilot: false,
          overrideMasterStartSec: drop.masterStartSec,
          overrideDurationSec: effDur,
          packSectionLabel: drop.label,
          variationSeed: i + 1,
          vaultSource: {
            kind: "broll_vault",
            brollClipIds: [clip.id],
            dropKey: drop.dropKey,
          },
        },
        maxAttempts: 2,
      });
      jobIds.push(job.id);
    }

    postIds.push(post.id);
  }

  for (const [clipId, delta] of clipUsageIncrements.entries()) {
    const original = brollClips.find((c) => c.id === clipId);
    if (!original) continue;
    await db
      .update(socialBrollClips)
      .set({
        usageCount: (original.usageCount ?? 0) + delta,
        lastUsedAt: now,
        updatedAt: now,
      })
      .where(eq(socialBrollClips.id, clipId));
  }

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    filledCount: postIds.length,
    postIds,
    jobIds,
  };
}

/**
 * Creator Brand Retention Edit: enqueues `render_creator_video` for automatic
 * silence jump-cutting, Gemini word-level kinetic ASS captions, and sidechain-ducked
 * background track mixing.
 */
export async function renderCreatorVideoImpl(data: {
  postId: string;
  silenceCutMode: SilenceCutMode;
  captionsEnabled: boolean;
  captionStyle: CaptionStylePreset;
  transcript?: TimedCaptionWord[];
  backgroundTrackId?: string | null;
  backgroundTrackStartSec?: number;
  musicVolumeDb?: number;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  if (!post) throw new Error("Post not found.");
  if (!post.videoUrl) {
    throw new Error("Attach or record a video before running Creator Retention Edit.");
  }

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: 1,
  });

  await db
    .update(socialPosts)
    .set({
      reviewStatus: "processing",
      status: "editing",
      autoPublish: false,
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  const job = await enqueueJob({
    userId,
    workspaceId,
    postId: post.id,
    catalogItemId: data.backgroundTrackId ?? post.catalogItemId,
    jobType: "render_creator_video",
    stageLabel: "Queued Creator Retention Edit (silence cut + captions)...",
    payload: {
      postId: post.id,
      silenceCutMode: data.silenceCutMode,
      captionsEnabled: data.captionsEnabled,
      captionStyle: data.captionStyle,
      ...(data.transcript && data.transcript.length > 0
        ? {
            transcript: data.transcript.map((w) => ({
              word: w.word,
              startSec: w.startSec,
              endSec: w.endSec,
            })),
          }
        : {}),
      backgroundTrackId: data.backgroundTrackId ?? null,
      backgroundTrackStartSec: data.backgroundTrackStartSec ?? 0,
      musicVolumeDb: data.musicVolumeDb ?? -18,
    },
    maxAttempts: 2,
  });

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return { ok: true, postId: post.id, jobId: job.id };
}

/**
 * 1-Click 3-Hook A/B Pack:
 * Clones a finished post into 3 distinct opening-hook variants (Direct Drop control +
 * Curiosity & Contrarian challengers), spaces them across open cadence slots, creates
 * a linked `growth_experiments` test, and enqueues lightweight kinetic-hook renders.
 */
export async function createHookVariantPackImpl(data: {
  sourcePostId: string;
  hookOverlayStyle?: HookOverlayStyle;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [sourcePostRows, profileRows, existingPosts, sourceRawClips] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.id, data.sourcePostId), eq(socialPosts.userId, userId)))
      .limit(1),
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(socialRawClips)
      .where(eq(socialRawClips.postId, data.sourcePostId))
      .orderBy(asc(socialRawClips.orderIndex)),
  ]);

  const sourcePost = sourcePostRows[0];
  if (!sourcePost) throw new Error("Source post not found.");

  const isVisualizerSource = Boolean(sourcePost.editRecipe?.visualizerTemplate);
  const hasRawClips = sourceRawClips.length > 0 && !sourcePost.rawCleanedAt;
  if (!hasRawClips && !isVisualizerSource) {
    throw new Error(
      "3-Hook A/B Pack requires surviving raw clips or an Audio Visualizer source post.",
    );
  }
  if (!sourcePost.catalogItemId) {
    throw new Error("Link a catalog track to run a 3-Hook A/B Pack.");
  }

  const [track] = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, sourcePost.catalogItemId), eq(artistCatalogItems.userId, userId)),
    )
    .limit(1);
  if (!track) throw new Error("Linked catalog track not found.");

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: 3,
  });

  const profile = profileRows[0];
  const hookStyle: HookOverlayStyle = data.hookOverlayStyle ?? "kinetic_pop";
  const generated = await generateHookAbVariants({
    stageName: profile?.stageName || workspace.name || "Artist",
    genre: track.genreTag || profile?.genre || workspace.primaryGenre,
    trackTitle: track.title,
    bpm: track.audioAnalysis?.bpm || track.bpm,
    baseHook: sourcePost.onScreenHookEn,
    caption: sourcePost.captionEn,
    profileModelOverride: profile?.geminiModel,
    telemetryContext: { userId, workspaceId, postId: sourcePost.id },
  });

  const experiment = await createGrowthExperiment({
    userId,
    workspaceId,
    title: `3-Hook A/B Test: ${track.title}`,
    hypothesis: `Testing curiosity and contrarian kinetic openers against direct showcase hook on "${track.title}".`,
    variable: "hook_style",
    controlValue: "direct_drop",
    challengerValue: "curiosity",
    targetPlatform: null,
    targetSamplePosts: 3,
    targetMinViews: 1500,
    activateImmediately: true,
    source: "auto_director",
  });

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
  });

  const workingPosts = [...existingPosts];
  const createdPostIds: string[] = [];
  const jobIds: string[] = [];
  const baseStamp = Date.now();
  const preset: EditPreset =
    sourcePost.editRecipe?.preset ?? profile?.defaultEditPreset ?? "punchy";

  for (let i = 0; i < generated.variants.length; i++) {
    const variant = generated.variants[i]!;
    const slot = findNextAvailableSlot({
      profile,
      existingPosts: workingPosts,
      catalogItemId: track.id,
      preferredWindows,
    });

    const postId = `post-${userId}-${baseStamp}-ab${i + 1}-${Math.random().toString(36).slice(2, 5)}`;
    const tagSuffix =
      variant.hookStyle === "direct_drop"
        ? "Hook A (Direct)"
        : variant.hookStyle === "curiosity"
          ? "Hook B (Curiosity)"
          : "Hook C (Contrarian)";

    const baseRecipe = sourcePost.editRecipe ?? {
      mode: "single_take" as const,
      preset,
      masterStartSec: 0,
      masterEndSec: 18,
      audioHeadroomDb: profile?.audioHeadroomDb ?? -1.5,
      burnHookOverlay: true,
      segments: [],
      fxEvents: [],
    };

    const nextRecipe = {
      ...baseRecipe,
      burnHookOverlay: true,
      hookOverlayText: variant.hookText,
      hookOverlayStyle: hookStyle,
      experimentMeta: {
        experimentId: experiment.id,
        arm: variant.arm,
        variable: "hook_style" as const,
        variantValue: variant.hookStyle,
        hookStyle: variant.hookStyle,
      },
    };

    const [inserted] = await db
      .insert(socialPosts)
      .values({
        id: postId,
        userId,
        workspaceId,
        contentMode: sourcePost.contentMode,
        campaignId: sourcePost.campaignId,
        catalogItemId: track.id,
        title: `${sourcePost.title.slice(0, 72)} · ${tagSuffix}`,
        status: "editing",
        reviewStatus: "processing",
        editMode: sourcePost.editMode,
        editRecipe: nextRecipe,
        platforms: sourcePost.platforms,
        pillar: sourcePost.pillar,
        scheduledFor: slot,
        autoPublish: false,
        platformDeliveries: {},
        onScreenHookEn: variant.hookText,
        onScreenHookFr: variant.hookText,
        captionEn: sourcePost.captionEn,
        captionFr: sourcePost.captionFr,
        platformCopy: sourcePost.platformCopy ?? {},
        ctaEn: sourcePost.ctaEn,
        ctaFr: sourcePost.ctaFr,
        hashtags: sourcePost.hashtags ?? [],
        shotList: [],
      })
      .returning();

    if (inserted) {
      workingPosts.push(inserted);
    }

    if (isVisualizerSource && !hasRawClips) {
      const job = await enqueueJob({
        userId,
        workspaceId,
        postId,
        catalogItemId: track.id,
        jobType: "render_visualizer",
        stageLabel: `Hook A/B ${i + 1}/3 (${variant.hookStyle}): ${track.title}`,
        payload: {
          postId,
          visualizerTemplate: sourcePost.editRecipe?.visualizerTemplate ?? "pulse_cover",
          preset,
          hookOverlayText: variant.hookText,
          overrideMasterStartSec: sourcePost.editRecipe?.masterStartSec ?? null,
          overrideDurationSec: sourcePost.editRecipe
            ? Math.max(4, sourcePost.editRecipe.masterEndSec - sourcePost.editRecipe.masterStartSec)
            : 18,
          fullAutopilot: false,
        },
        maxAttempts: 2,
      });
      jobIds.push(job.id);
    } else {
      for (let cIdx = 0; cIdx < sourceRawClips.length; cIdx++) {
        const clip = sourceRawClips[cIdx]!;
        await db.insert(socialRawClips).values({
          id: `raw-${userId}-${baseStamp}-ab${i}-${cIdx}-${Math.random().toString(36).slice(2, 5)}`,
          userId,
          workspaceId,
          postId,
          storageKey: clip.storageKey,
          fileName: clip.fileName,
          sizeBytes: clip.sizeBytes,
          durationSec: clip.durationSec,
          width: clip.width,
          height: clip.height,
          fps: clip.fps,
          detectedOffsetSec: clip.detectedOffsetSec,
          syncConfidence: clip.syncConfidence,
          orderIndex: clip.orderIndex,
        });
      }

      const job = await enqueueJob({
        userId,
        workspaceId,
        postId,
        catalogItemId: track.id,
        jobType: "render_video",
        stageLabel: `Hook A/B ${i + 1}/3 (${variant.hookStyle}): ${track.title}`,
        payload: {
          postId,
          preset,
          ...(sourcePost.editRecipe?.colorGrade
            ? { colorGrade: sourcePost.editRecipe.colorGrade }
            : {}),
          burnHookOverlay: true,
          hookOverlayText: variant.hookText,
          hookOverlayStyle: hookStyle,
          skipAiDirector: true,
          fullAutopilot: false,
          ...(sourcePost.editRecipe
            ? {
                overrideMasterStartSec: sourcePost.editRecipe.masterStartSec,
                overrideDurationSec: Math.max(
                  4,
                  Math.min(
                    45,
                    sourcePost.editRecipe.masterEndSec - sourcePost.editRecipe.masterStartSec,
                  ),
                ),
              }
            : {}),
        },
        maxAttempts: 2,
      });
      jobIds.push(job.id);
    }

    createdPostIds.push(postId);
  }

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    experimentId: experiment.id,
    postIds: createdPostIds,
    jobIds,
    variants: generated.variants,
    aiSource: generated.source,
  };
}

/**
 * Mines 1–6 full-song or multi-angle takes into a batch of 2–8 distinct videos
 * across different Drops, Kick Switches, and Highlights without duplicating raw files.
 */
export async function createContentPackImpl(data: {
  catalogItemId: string;
  rawClips: RawClipInput[];
  packCount?: "auto" | number;
  preset?: EditPreset;
  platforms?: PublishablePlatform[];
  burnHookOverlay?: boolean;
  hookOverlayText?: string;
  hookOverlayStyle?: HookOverlayStyle;
  fullAutopilot?: boolean;
}) {
  const { session, organization, workspace, entitlements } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const rawIncomingClips = data.rawClips.slice(0, 6);
  if (rawIncomingClips.length === 0) {
    throw new Error("Provide at least one clip to generate a content pack.");
  }
  const { resolvedClips: clipsToAttach, supersededOriginals } =
    resolveIncomingRawClips(rawIncomingClips);

  const [profileRows, existingPosts, trackRows] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, data.catalogItemId),
          eq(artistCatalogItems.userId, userId),
        ),
      )
      .limit(1),
  ]);

  const profile = profileRows[0];
  const track = trackRows[0];
  if (!track) {
    throw new Error("Select a valid track with master audio to generate a content pack.");
  }

  const chosenPlatforms: PublishablePlatform[] =
    data.platforms && data.platforms.length > 0
      ? data.platforms
      : (profile?.targetPlatforms ?? ["youtube_shorts", "instagram_reels", "tiktok"]).filter(
          isPublishablePlatform,
        );
  const finalPlatforms: PublishablePlatform[] =
    chosenPlatforms.length > 0
      ? chosenPlatforms
      : ["youtube_shorts", "instagram_reels", "tiktok"];

  const isMultiTake = clipsToAttach.length > 1;
  const preset: EditPreset = data.preset ?? profile?.defaultEditPreset ?? "punchy";
  const allPreSynced = clipsToAttach.every(
    (c) => typeof c.detectedOffsetSec === "number" && Number.isFinite(c.detectedOffsetSec),
  );

  // Plan exact windows now if analysis exists; for un-synced uploaded clips, render_video re-plans
  // using true synced offsets after the shared acoustic sync pass runs once!
  const analysis = track.audioAnalysis;
  const plannedWindows = analysis
    ? planContentPackWindows({
        takes: clipsToAttach.map((c) => ({
          detectedOffsetSec:
            typeof c.detectedOffsetSec === "number" && Number.isFinite(c.detectedOffsetSec)
              ? c.detectedOffsetSec
              : 0,
          durationSec: c.durationSec && c.durationSec > 0 ? c.durationSec : analysis.durationSec,
        })),
        trackAnalysis: analysis,
        requestedCount: data.packCount ?? "auto",
      })
    : null;

  const packCount =
    plannedWindows?.length ??
    (typeof data.packCount === "number" ? Math.max(2, Math.min(8, data.packCount)) : 4);

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: packCount,
  });

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
  });

  const accumulatedPosts = [...existingPosts];
  const createdPostIds: string[] = [];
  const baseStamp = Date.now();

  for (let i = 0; i < packCount; i++) {
    const win = plannedWindows?.[i];
    const nextSlot = findNextAvailableSlot({
      profile,
      existingPosts: accumulatedPosts,
      catalogItemId: track.id,
      preferredWindows,
    });

    const postId = `post-${userId}-${baseStamp}-p${i + 1}-${Math.random().toString(36).slice(2, 5)}`;
    const sectionLabel = win?.label ?? `Cut ${i + 1}/${packCount}`;
    const packTemplateCopy = buildTemplatePostCopy({
      title: track.title,
      slug: track.slug,
      bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 128),
      albumOrChapter: track.albumOrChapter,
      releaseDate: track.releaseDate,
      scheduledFor: nextSlot,
      stageName: profile?.stageName || workspace.name,
      genre: track.genreTag || profile?.genre || workspace.primaryGenre,
      tagline: profile?.tagline,
      brandVoice: profile?.brandVoice || workspace.brandVoice,
      defaultBioLink: profile?.defaultBioLink || "",
      streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
      smartLinkUrl: track.slug ? buildTrackSmartLink(track.slug, profile?.defaultBioLink) : null,
      downloadUrl: track.slug ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink) : null,
      artists: track.artists ?? [],
      collaboratorHandles: track.collaboratorHandles ?? [],
      isFreeDownload: isFreeDownloadBootleg(track),
      copyTemplates: profile?.copyTemplates,
    });

    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId,
      contentMode: "music",
      catalogItemId: track.id,
      title: packTemplateCopy.title || `${track.title} — ${sectionLabel}`,
      status: "editing",
      reviewStatus: "processing",
      editMode: isMultiTake ? "multi_take" : "single_take",
      platforms: finalPlatforms,
      pillar: "drop_showcase",
      scheduledFor: nextSlot,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: data.hookOverlayText?.trim() || packTemplateCopy.hookOverlayText,
      onScreenHookFr: data.hookOverlayText?.trim() || packTemplateCopy.hookOverlayText,
      captionEn: packTemplateCopy.caption,
      captionFr: packTemplateCopy.caption,
      platformCopy: packTemplateCopy.platformCopy ?? {},
      ctaEn: "",
      ctaFr: "",
      hashtags: packTemplateCopy.hashtags,
      shotList: [],
    });

    // Reserve this slot in memory so the next post in the pack gets the following cadence slot
    accumulatedPosts.push({
      id: postId,
      status: "editing",
      scheduledFor: nextSlot,
      catalogItemId: track.id,
      reviewStatus: "processing",
    } as (typeof existingPosts)[number]);

    for (let cIdx = 0; cIdx < clipsToAttach.length; cIdx++) {
      const clip = clipsToAttach[cIdx]!;
      await db.insert(socialRawClips).values({
        id: `raw-${userId}-${baseStamp}-p${i}-c${cIdx}-${Math.random().toString(36).slice(2, 6)}`,
        userId,
        workspaceId,
        postId,
        storageKey: clip.storageKey,
        fileName: clip.fileName,
        sizeBytes: clip.sizeBytes,
        durationSec: clip.durationSec ?? null,
        width: clip.width ?? null,
        height: clip.height ?? null,
        fps: clip.fps ?? null,
        detectedOffsetSec:
          typeof clip.detectedOffsetSec === "number" && Number.isFinite(clip.detectedOffsetSec)
            ? clip.detectedOffsetSec
            : null,
        syncConfidence:
          typeof clip.syncConfidence === "number" && Number.isFinite(clip.syncConfidence)
            ? clip.syncConfidence
            : null,
        orderIndex: cIdx,
      });
    }

    await enqueueJob({
      userId,
      workspaceId,
      postId,
      catalogItemId: track.id,
      jobType: "render_video",
      stageLabel: `Pack ${i + 1}/${packCount}: ${sectionLabel} (${preset})`,
      payload: {
        postId,
        preset,
        burnHookOverlay: data.burnHookOverlay ?? profile?.burnHookOverlay ?? false,
        hookOverlayText: data.hookOverlayText?.trim() || "",
        fullAutopilot:
          entitlements.allowFullAutopilot &&
          (data.fullAutopilot ?? profile?.fullAutopilot ?? false),
        packPlanIndex: i,
        packTotalCount: packCount,
        packSectionLabel: sectionLabel,
        variationSeed: i + 1,
        ...(win?.preferredTakeOrder ? { preferredTakeOrder: win.preferredTakeOrder } : {}),
        ...(allPreSynced && win
          ? {
              overrideMasterStartSec: win.masterStartSec,
              overrideDurationSec: win.durationSec,
            }
          : {}),
      },
      maxAttempts: 2,
    });

    createdPostIds.push(postId);
  }

  if (supersededOriginals.length > 0) {
    await Promise.all(supersededOriginals.map((origKey) => reclaimSupersededOriginalMedia(origKey)));
  }

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    postIds: createdPostIds,
    count: createdPostIds.length,
  };
}

export async function approveAllReviewPostsImpl() {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, allPosts] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId)))
      .orderBy(asc(socialPosts.createdAt)),
  ]);

  const profile = profileRows[0];
  const readyToApprove = allPosts.filter(
    (p) => p.status !== "posted" && p.reviewStatus === "needs_review" && Boolean(p.videoUrl),
  );

  if (readyToApprove.length === 0) {
    return { approvedCount: 0 };
  }

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
    preloadedPosts: allPosts,
  });

  const workingPosts = [...allPosts];
  const now = new Date();
  const nowIso = now.toISOString();
  const updates: Array<{
    postId: string;
    scheduledFor: Date;
    deliveries: PlatformDeliveries;
  }> = [];

  for (const post of readyToApprove) {
    const chosenSlot =
      post.scheduledFor && new Date(post.scheduledFor).getTime() > Date.now() + 5 * 60_000
        ? new Date(post.scheduledFor)
        : findNextAvailableSlot({
            profile,
            existingPosts: workingPosts,
            catalogItemId: post.catalogItemId,
            excludePostId: post.id,
            preferredWindows,
          });

    const nextDeliveries = markPendingDeliveriesScheduled(
      post.platformDeliveries,
      post.platforms,
      nowIso,
    );
    updates.push({ postId: post.id, scheduledFor: chosenSlot, deliveries: nextDeliveries });

    const idx = workingPosts.findIndex((wp) => wp.id === post.id);
    if (idx >= 0) {
      workingPosts[idx] = {
        ...workingPosts[idx]!,
        reviewStatus: "approved",
        status: "ready",
        scheduledFor: chosenSlot,
      };
    }
  }

  await Promise.all(
    updates.map((u) =>
      db
        .update(socialPosts)
        .set({
          reviewStatus: "approved",
          status: "ready",
          autoPublish: true,
          scheduledFor: u.scheduledFor,
          platformDeliveries: u.deliveries,
          updatedAt: now,
        })
        .where(and(eq(socialPosts.id, u.postId), eq(socialPosts.userId, userId))),
    ),
  );

  return { approvedCount: updates.length };
}

export async function previewSyncRawClipsImpl(data: {
  catalogItemId: string;
  clips: Array<{ storageKey: string; durationSec?: number | null }>;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const trackRows = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(
        eq(artistCatalogItems.id, data.catalogItemId),
        eq(artistCatalogItems.userId, userId),
      ),
    )
    .limit(1);
  const track = trackRows[0];
  if (!track) {
    throw new Error("Track not found in catalog.");
  }

  const masterFile = await resolveCatalogAudioFile(track);
  try {
    let trackAnalysis = track.audioAnalysis;
    if (!trackAnalysis || (trackAnalysis.version ?? 1) < 3) {
      trackAnalysis = await analyzeAudioFile(masterFile.localPath, track.bpm, {
        lockedBpm: track.audioAnalysis?.bpmLocked && track.bpm ? track.bpm : null,
      });
      // Preserve any manual markers when lazily upgrading
      const manualMarkers = (track.audioAnalysis?.drops ?? []).filter((d) => d.isManual);
      if (manualMarkers.length > 0) {
        const merged = [...trackAnalysis.drops];
        for (const m of manualMarkers) {
          if (!merged.some((d) => Math.abs(d.dropImpactSec - m.dropImpactSec) < 0.75)) {
            merged.push(m);
          }
        }
        merged.sort((a, b) => a.dropImpactSec - b.dropImpactSec);
        trackAnalysis.drops = merged;
      }
      await db
        .update(artistCatalogItems)
        .set({
          bpm: track.audioAnalysis?.bpmLocked && track.bpm ? track.bpm : Math.round(trackAnalysis.bpm),
          audioAnalysis: trackAnalysis,
          updatedAt: new Date(),
        })
        .where(eq(artistCatalogItems.id, track.id));
    }

    const syncResults = await syncRawClipFilesToMasterFile({
      rawClipStorageKeysOrPaths: data.clips.map((c) => resolveNormalizedMediaKey(c.storageKey)),
      masterAudioLocalPath: masterFile.localPath,
      trackAnalysis,
    });

    return {
      trackAnalysis,
      results: data.clips.map((clip, idx) => {
        const sync = syncResults[idx]!;
        const needsManualSync =
          sync.method === "drop_snap_fallback" || sync.confidence < 0.35;
        return {
          storageKey: clip.storageKey,
          offsetSec: sync.offsetSec,
          confidence: sync.confidence,
          method: sync.method,
          audioRmsDb: sync.audioRmsDb ?? -60,
          needsManualSync,
        };
      }),
    };
  } finally {
    if (masterFile.isTemporary && existsSync(masterFile.localPath)) {
      try {
        unlinkSync(masterFile.localPath);
      } catch {
        // Ignore scratch cleanup errors
      }
    }
  }
}

export async function rerenderPostImpl(data: {
  postId: string;
  preset?: EditPreset;
  colorGrade?: ColorGradePreset;
  overrideOffsetSec?: number;
  overrideClipOffsets?: Record<string, number>;
  overrideMasterStartSec?: number;
  overrideDurationSec?: number;
  audioHeadroomDb?: number;
  burnHookOverlay?: boolean;
  hookOverlayText?: string;
  hookOverlayStyle?: HookOverlayStyle;
  forceResync?: boolean;
  variationSeed?: number;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const postRows = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  const post = postRows[0];
  if (!post) throw new Error("Post not found");

  await db
    .update(socialPosts)
    .set({
      reviewStatus: "processing",
      status: "editing",
      autoPublish: false,
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  const payload: Record<string, string | number | boolean | null | Record<string, number>> = {
    postId: post.id,
    // Keep manual tweaks/preset switches/cut shuffles fast and preserve user's edited copy
    skipAiDirector: true,
  };
  if (data.preset !== undefined) payload.preset = data.preset;
  if (data.colorGrade !== undefined) payload.colorGrade = data.colorGrade;
  if (data.overrideOffsetSec !== undefined) payload.overrideOffsetSec = data.overrideOffsetSec;
  if (data.overrideClipOffsets && Object.keys(data.overrideClipOffsets).length > 0) {
    payload.overrideClipOffsets = data.overrideClipOffsets;
  }
  if (data.overrideMasterStartSec !== undefined)
    payload.overrideMasterStartSec = data.overrideMasterStartSec;
  if (data.overrideDurationSec !== undefined)
    payload.overrideDurationSec = data.overrideDurationSec;
  if (data.audioHeadroomDb !== undefined) payload.audioHeadroomDb = data.audioHeadroomDb;
  if (data.burnHookOverlay !== undefined) payload.burnHookOverlay = data.burnHookOverlay;
  if (data.hookOverlayText !== undefined) payload.hookOverlayText = data.hookOverlayText;
  if (data.hookOverlayStyle !== undefined) payload.hookOverlayStyle = data.hookOverlayStyle;
  if (data.forceResync !== undefined) payload.forceResync = data.forceResync;
  if (data.variationSeed !== undefined) payload.variationSeed = data.variationSeed;

  const targetPreset = data.preset ?? post.editRecipe?.preset ?? "punchy";
  const targetLook = data.colorGrade ?? post.editRecipe?.colorGrade;
  const lookSuffix =
    data.colorGrade && data.colorGrade !== post.editRecipe?.colorGrade
      ? ` · ${data.colorGrade.replace("_", " ")}`
      : targetLook && targetLook !== "clean_natural"
        ? ` · ${targetLook.replace("_", " ")}`
        : "";

  const job = await enqueueJob({
    userId,
    workspaceId: post.workspaceId,
    postId: post.id,
    catalogItemId: post.catalogItemId,
    jobType: "render_video",
    stageLabel:
      data.variationSeed !== undefined
        ? "Shuffling multi-take angle cuts..."
        : `Re-rendering (${targetPreset}${lookSuffix})...`,
    payload,
    maxAttempts: 2,
  });

  ensureBackgroundWorkerRunning();
  return { ok: true, jobId: job.id };
}

export async function rerollPostCopyImpl(data: { postId: string }) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [postRows, profileRows] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
      .limit(1),
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
  ]);

  const post = postRows[0];
  if (!post) throw new Error("Post not found");
  const profile = profileRows[0];

  const trackRows = post.catalogItemId
    ? await db
        .select()
        .from(artistCatalogItems)
        .where(
          and(
            eq(artistCatalogItems.id, post.catalogItemId),
            eq(artistCatalogItems.userId, userId),
          ),
        )
        .limit(1)
    : [];
  const track = trackRows[0];

  const result =
    !track && post.contentMode === "creator_brand"
      ? await generateCreatorBrandCopyWithGemini({
          stageName: profile?.stageName || workspace.name,
          genre: profile?.genre || workspace.primaryGenre,
          tagline: profile?.tagline,
          brandVoice: profile?.brandVoice || workspace.brandVoice,
          defaultBioLink: profile?.defaultBioLink,
          topicOrTitle: post.title,
          notes: post.captionEn,
          copyTemplates: profile?.copyTemplates,
        })
      : await rerollCopyWithGemini({
          trackContext: {
            title: track?.title || post.title,
            slug: track?.slug ?? null,
            bpm: Math.round(track?.audioAnalysis?.bpm || track?.bpm || 128),
            albumOrChapter: track?.albumOrChapter,
            releaseDate: track?.releaseDate,
            scheduledFor: post.scheduledFor,
            stageName: profile?.stageName || workspace.name,
            genre: track?.genreTag || profile?.genre || workspace.primaryGenre,
            tagline: profile?.tagline,
            brandVoice: profile?.brandVoice || workspace.brandVoice,
            defaultBioLink: profile?.defaultBioLink || "",
            streamingUrl: track?.streamingLinks?.spotify || track?.streamingLinks?.soundcloud || null,
            smartLinkUrl: track?.slug
              ? buildTrackSmartLink(track.slug, profile?.defaultBioLink)
              : null,
            downloadUrl: track?.slug
              ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink)
              : null,
            artists: track?.artists ?? [],
            collaboratorHandles: track?.collaboratorHandles ?? [],
            isFreeDownload: track ? isFreeDownloadBootleg(track) : false,
            copyTemplates: profile?.copyTemplates,
          },
          sceneSummary: post.editRecipe?.aiDirector?.sceneSummary,
          previousCaption: post.captionEn,
        });

  await db
    .update(socialPosts)
    .set({
      title: result.copy.title,
      captionEn: result.copy.caption,
      captionFr: result.copy.caption,
      onScreenHookEn: result.copy.hookOverlayText,
      onScreenHookFr: result.copy.hookOverlayText,
      hashtags: result.copy.hashtags,
      platformCopy: {},
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  return {
    ok: true,
    source: result.source,
    model: result.model,
    copy: result.copy,
  };
}

export async function rerollPostEditImpl(data: { postId: string }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const postRows = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  const post = postRows[0];
  if (!post) throw new Error("Post not found");

  await db
    .update(socialPosts)
    .set({
      reviewStatus: "processing",
      status: "editing",
      autoPublish: false,
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  const variationSeed = Math.floor(Math.random() * 10_000) + 1;
  const job = await enqueueJob({
    userId,
    workspaceId: post.workspaceId,
    postId: post.id,
    catalogItemId: post.catalogItemId,
    jobType: "render_video",
    stageLabel: "AI Director picking an alternate cut & copy...",
    payload: {
      postId: post.id,
      skipAiDirector: false,
      variationSeed,
    },
    maxAttempts: 2,
  });

  ensureBackgroundWorkerRunning();
  return { ok: true, jobId: job.id };
}

export async function runMediaCleanupNowImpl() {
  const session = await requireSessionImpl();
  const summary = await runMediaLifecycleCleanup({ userId: session.user.id });
  return { ok: true, summary };
}

export async function listStoredMediaImpl() {
  const session = await requireSessionImpl();
  return listUserStoredMedia(session.user.id);
}

export async function deleteStoredMediaImpl(data: { storageKeys: string[] }) {
  const session = await requireSessionImpl();
  return deleteUserStoredMedia(session.user.id, data.storageKeys);
}

export async function runReadinessProbesImpl(data?: { probeIds?: ReadinessProbeId[] }) {
  const { session, isPlatformAdmin } = await requireWorkspaceSessionImpl();
  if (!isPlatformAdmin && process.env.NODE_ENV === "production") {
    throw new Error("FORBIDDEN: System readiness diagnostics are restricted to platform administrators.");
  }
  const results = await runLiveReadinessProbes({
    userId: session.user.id,
    probeIds: data?.probeIds,
  });
  return {
    ok: results.every((r) => r.status !== "failed"),
    results,
    checkedAt: new Date().toISOString(),
  };
}

export async function upsertSocialConnectionImpl(data: {
  platform: PublishablePlatform;
  accountName: string;
  externalAccountId: string;
  accessToken: string;
  refreshToken?: string;
  metadata?: SocialConnectionMetadata;
}) {
  const { session, organization, workspace, entitlements } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [existing, allOrgConnections] = await Promise.all([
    db
      .select()
      .from(socialConnections)
      .where(
        and(
          eq(socialConnections.userId, userId),
          eq(socialConnections.workspaceId, workspaceId),
          eq(socialConnections.platform, data.platform),
        ),
      )
      .limit(1),
    db
      .select({ id: socialConnections.id })
      .from(socialConnections)
      .where(eq(socialConnections.userId, userId)),
  ]);

  if (existing.length === 0 && allOrgConnections.length >= entitlements.maxSocialConnections) {
    throw new Error(
      `QUOTA_EXCEEDED: Your ${entitlements.label} plan supports up to ${entitlements.maxSocialConnections} connected social accounts. Upgrade your plan to connect more channels.`,
    );
  }

  let tokenToSave =
    data.accessToken === "__KEEP_EXISTING__" && existing[0]
      ? decryptSecret(existing[0].accessToken)
      : data.accessToken.trim();

  const refreshToSave =
    data.refreshToken === "__KEEP_EXISTING__" && existing[0]
      ? decryptOptionalSecret(existing[0].refreshToken)
      : data.refreshToken?.trim() || decryptOptionalSecret(existing[0]?.refreshToken) || null;

  let resolvedAccountId = data.externalAccountId.trim();
  let resolvedAccountName = data.accountName.trim();
  let tokenExpiresAt: Date | null = existing[0]?.tokenExpiresAt ?? null;

  // Dev-mode ergonomics: auto-exchange short-lived Meta token & auto-discover Account ID if "auto"
  if (data.platform === "instagram_reels" && data.accessToken !== "__KEEP_EXISTING__") {
    const appId = process.env.META_APP_ID?.trim() || process.env.INSTAGRAM_APP_ID?.trim();
    const appSecret =
      process.env.META_APP_SECRET?.trim() || process.env.INSTAGRAM_APP_SECRET?.trim();
    if (appId && appSecret) {
      try {
        const longUrl = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
        longUrl.searchParams.set("grant_type", "fb_exchange_token");
        longUrl.searchParams.set("client_id", appId);
        longUrl.searchParams.set("client_secret", appSecret);
        longUrl.searchParams.set("fb_exchange_token", tokenToSave);
        const longRes = await fetch(longUrl);
        const longJson = (await longRes.json()) as {
          access_token?: string;
          expires_in?: number;
        };
        if (longRes.ok && longJson.access_token) {
          tokenToSave = longJson.access_token;
          if (longJson.expires_in) {
            tokenExpiresAt = new Date(Date.now() + longJson.expires_in * 1000);
          }
        }
      } catch {
        // Keep original token if exchange fails
      }
    }

    if (!resolvedAccountId || resolvedAccountId.toLowerCase() === "auto") {
      const pagesUrl = new URL("https://graph.facebook.com/v21.0/me/accounts");
      pagesUrl.searchParams.set(
        "fields",
        "id,name,instagram_business_account{id,username,name}",
      );
      const pagesRes = await fetch(pagesUrl, {
        headers: { Authorization: `Bearer ${tokenToSave}` },
      });
      const pagesJson = (await pagesRes.json()) as {
        data?: Array<{
          instagram_business_account?: {
            id: string;
            username?: string;
            name?: string;
          };
        }>;
        error?: { message?: string };
      };
      const igBiz = pagesJson.data?.find((p) => p.instagram_business_account)
        ?.instagram_business_account;
      if (!igBiz?.id) {
        throw new Error(
          pagesJson.error?.message ||
            "Could not auto-detect an Instagram Creator/Business account linked to your Facebook Page. Ensure instagram_basic + pages_show_list scopes are checked, or enter your IG Business Account ID manually.",
        );
      }
      resolvedAccountId = igBiz.id;
      if (igBiz.username) {
        resolvedAccountName = `@${igBiz.username}`;
      }
    }
  } else if (
    data.platform === "tiktok" &&
    (!resolvedAccountId || resolvedAccountId.toLowerCase() === "auto")
  ) {
    try {
      const userRes = await fetch(
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
        { headers: { Authorization: `Bearer ${tokenToSave}` } },
      );
      const userJson = (await userRes.json()) as {
        data?: { user?: { open_id?: string; display_name?: string } };
      };
      resolvedAccountId = userJson.data?.user?.open_id || "tiktok-user";
      if (userJson.data?.user?.display_name) {
        resolvedAccountName = userJson.data.user.display_name;
      }
    } catch {
      resolvedAccountId = "tiktok-user";
    }
  } else if (
    data.platform === "youtube_shorts" &&
    (!resolvedAccountId ||
      resolvedAccountId.toLowerCase() === "auto" ||
      resolvedAccountId.toLowerCase() === "mine")
  ) {
    try {
      const chRes = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        { headers: { Authorization: `Bearer ${tokenToSave}` } },
      );
      const chJson = (await chRes.json()) as {
        items?: Array<{ id?: string; snippet?: { title?: string } }>;
      };
      const ch = chJson.items?.[0];
      resolvedAccountId = ch?.id || "mine";
      if (ch?.snippet?.title) {
        resolvedAccountName = ch.snippet.title;
      }
    } catch {
      resolvedAccountId = "mine";
    }
  }

  const id = `conn-${workspaceId}-${data.platform}`;
  const encryptedAccess = encryptSecret(tokenToSave);
  const encryptedRefresh = encryptOptionalSecret(refreshToSave);

  await db.transaction(async (tx) => {
    await tx
      .delete(socialConnections)
      .where(
        and(
          eq(socialConnections.userId, userId),
          eq(socialConnections.workspaceId, workspaceId),
          eq(socialConnections.platform, data.platform),
        ),
      );

    await tx.insert(socialConnections).values({
      id,
      userId,
      workspaceId,
      platform: data.platform,
      accountName: resolvedAccountName || data.platform,
      externalAccountId: resolvedAccountId || "auto",
      accessToken: encryptedAccess,
      refreshToken: encryptedRefresh,
      tokenExpiresAt,
      metadata: {
        ...(existing[0]?.metadata ?? {}),
        ...(data.metadata ?? {}),
      },
      updatedAt: new Date(),
    });
  });

  await recordAuditLog({
    organizationId: organization.id,
    workspaceId,
    actorUserId: userId,
    action: "social_connection.connected",
    resourceType: "social_connection",
    resourceId: id,
    metadata: { platform: data.platform, accountName: resolvedAccountName || data.platform },
  });

  return { id };
}

export async function disconnectSocialAccountImpl(data: { platform: PublishablePlatform }) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  await db
    .delete(socialConnections)
    .where(
      and(
        eq(socialConnections.userId, session.user.id),
        eq(socialConnections.workspaceId, workspace.id),
        eq(socialConnections.platform, data.platform),
      ),
    );
  await recordAuditLog({
    organizationId: organization.id,
    workspaceId: workspace.id,
    actorUserId: session.user.id,
    action: "social_connection.disconnected",
    resourceType: "social_connection",
    resourceId: `${workspace.id}:${data.platform}`,
    metadata: { platform: data.platform },
  });
  return { ok: true };
}

export async function testSocialConnectionImpl(data: { platform: PublishablePlatform }) {
  const session = await requireSessionImpl();
  const rows = await db
    .select()
    .from(socialConnections)
    .where(
      and(
        eq(socialConnections.userId, session.user.id),
        eq(socialConnections.platform, data.platform),
      ),
    )
    .limit(1);

  const conn = rows[0];
  if (!conn) {
    return {
      ok: false,
      accountLabel: "",
      message: "Account is not connected yet.",
    };
  }

  const res = await testSocialConnection(conn);
  if (res.ok && res.accountLabel && res.accountLabel !== conn.accountName) {
    await db
      .update(socialConnections)
      .set({ accountName: res.accountLabel, updatedAt: new Date() })
      .where(eq(socialConnections.id, conn.id));
  }
  return res;
}

export async function syncLilSbdCatalogImpl() {
  const { session, workspace, isPlatformAdmin } = await requireWorkspaceSessionImpl();
  if (!isPlatformAdmin && process.env.NODE_ENV === "production") {
    throw new Error("FORBIDDEN: Personal catalog sync is restricted to the site owner.");
  }
  const userId = session.user.id;
  const workspaceId = workspace.id;
  let syncedCount = 0;

  for (const song of songs) {
    const existing = await db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.userId, userId),
          eq(artistCatalogItems.workspaceId, workspaceId),
          eq(artistCatalogItems.slug, song.slug),
        ),
      )
      .limit(1);

    const hasSpotify = "spotify" in song.links && Boolean(song.links.spotify);
    const songStreamingLinks = {
      spotify: "spotify" in song.links ? song.links.spotify : undefined,
      soundcloud: song.links.soundcloud,
      youtubeMusic: "youtubeMusic" in song.links ? song.links.youtubeMusic : undefined,
      appleMusic: "appleMusic" in song.links ? song.links.appleMusic : undefined,
      youtube: song.links.youtube,
    };

    if (existing.length === 0) {
      await db.insert(artistCatalogItems).values({
        id: `cat-sync-${workspaceId}-${song.slug}`,
        userId,
        workspaceId,
        type: "track",
        slug: song.slug,
        title: song.title,
        albumOrChapter: song.album ?? "Single",
        releaseDate: song.releaseDate,
        artworkUrl: song.artworkUrl ?? "/covers/DEAD-OPS.png",
        audioPreviewUrl: song.urlMP3,
        masterAudioPath: song.urlWAV || song.urlMP3,
        bpm: song.slug === "ascension" || song.slug === "lock-the-doors" ? 205 : 200,
        keySignature: "F Minor",
        genreTag: "Uptempo Hardcore",
        description: `${song.title} by ${song.artists.join(" & ")}${song.album ? ` (${song.album})` : ""}`,
        artists: song.artists,
        collaboratorHandles: [],
        isFreeDownload: !hasSpotify && song.downloadable !== false,
        streamingLinks: songStreamingLinks,
        hookTimestamps: [],
      });
      syncedCount++;
    } else {
      // Backfill newly added Phase 3 metadata (artists, YouTube link, free-bootleg flag)
      // without overwriting any user-edited handles, preSaveUrl, BPM, or audioAnalysis.
      const row = existing[0]!;
      const needsArtists = !row.artists || row.artists.length === 0;
      const mergedLinks = {
        ...songStreamingLinks,
        ...(row.streamingLinks ?? {}),
        youtube: row.streamingLinks?.youtube || songStreamingLinks.youtube,
      };
      const inferredFree = !hasSpotify && song.downloadable !== false;
      await db
        .update(artistCatalogItems)
        .set({
          ...(needsArtists ? { artists: song.artists } : {}),
          ...(inferredFree && !row.isFreeDownload ? { isFreeDownload: true } : {}),
          streamingLinks: mergedLinks,
          updatedAt: new Date(),
        })
        .where(eq(artistCatalogItems.id, row.id));
    }
  }

  return { syncedCount };
}

export async function upsertCatalogItemImpl(data: {
  id?: string;
  type: "track" | "ep" | "course_lesson" | "lead_magnet";
  title: string;
  albumOrChapter?: string;
  releaseDate: string;
  artworkUrl?: string;
  audioPreviewUrl?: string;
  masterAudioPath?: string;
  bpm: number;
  keySignature: string;
  genreTag: string;
  description?: string;
  artists?: string[];
  collaboratorHandles?: string[];
  isFreeDownload?: boolean;
  streamingLinks: {
    spotify?: string;
    soundcloud?: string;
    youtubeMusic?: string;
    appleMusic?: string;
    youtube?: string;
    preSaveUrl?: string;
    courseUrl?: string;
    customUrl?: string;
  };
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;
  const slug = data.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

  const cleanArtists = data.artists?.map((a) => a.trim()).filter(Boolean);
  const cleanHandles =
    data.collaboratorHandles !== undefined
      ? normalizeCollaboratorHandles(data.collaboratorHandles)
      : undefined;

  if (data.id) {
    const existingRows = await db
      .select()
      .from(artistCatalogItems)
      .where(and(eq(artistCatalogItems.id, data.id), eq(artistCatalogItems.userId, userId)))
      .limit(1);
    const existingItem = existingRows[0];

    // Merge streamingLinks so saving from partial forms never erases Apple Music / YouTube / Pre-Save URLs
    const definedLinks: Record<string, string | undefined> = {};
    for (const [key, val] of Object.entries(data.streamingLinks ?? {})) {
      if (val !== undefined) {
        definedLinks[key] = val.trim() || undefined;
      }
    }
    const mergedStreamingLinks = {
      ...(existingItem?.streamingLinks ?? {}),
      ...definedLinks,
    };

    const nextMasterAudio =
      data.masterAudioPath !== undefined
        ? data.masterAudioPath || null
        : (existingItem?.masterAudioPath ?? null);
    const masterAudioChanged =
      data.masterAudioPath !== undefined &&
      Boolean(nextMasterAudio) &&
      nextMasterAudio !== (existingItem?.masterAudioPath ?? null);

    await db
      .update(artistCatalogItems)
      .set({
        type: data.type as CatalogItemType,
        slug,
        title: data.title,
        albumOrChapter: data.albumOrChapter ?? null,
        releaseDate: new Date(data.releaseDate),
        artworkUrl: data.artworkUrl || existingItem?.artworkUrl || "/covers/DEAD-OPS.png",
        audioPreviewUrl: data.audioPreviewUrl || null,
        ...(data.masterAudioPath !== undefined
          ? { masterAudioPath: data.masterAudioPath || null }
          : {}),
        bpm: data.bpm,
        keySignature: data.keySignature,
        genreTag: data.genreTag,
        description: data.description ?? null,
        ...(cleanArtists !== undefined ? { artists: cleanArtists } : {}),
        ...(cleanHandles !== undefined ? { collaboratorHandles: cleanHandles } : {}),
        ...(data.isFreeDownload !== undefined ? { isFreeDownload: data.isFreeDownload } : {}),
        streamingLinks: mergedStreamingLinks,
        updatedAt: new Date(),
      })
      .where(and(eq(artistCatalogItems.id, data.id), eq(artistCatalogItems.userId, userId)));

    if (masterAudioChanged) {
      await enqueueJob({
        userId,
        catalogItemId: data.id,
        jobType: "analyze_track",
        stageLabel: `Queued audio analysis for ${data.title}`,
        payload: { catalogItemId: data.id },
      });
      ensureBackgroundWorkerRunning();
      triggerWorkerTickSoon();
    }

    return { id: data.id };
  }

  const id = `cat-${userId}-${Date.now()}`;
  await db.insert(artistCatalogItems).values({
    id,
    userId,
    workspaceId,
    type: data.type as CatalogItemType,
    slug,
    title: data.title,
    albumOrChapter: data.albumOrChapter ?? null,
    releaseDate: new Date(data.releaseDate),
    artworkUrl: data.artworkUrl || "/covers/DEAD-OPS.png",
    audioPreviewUrl: data.audioPreviewUrl || null,
    masterAudioPath: data.masterAudioPath || null,
    bpm: data.bpm,
    keySignature: data.keySignature,
    genreTag: data.genreTag,
    description: data.description ?? null,
    artists: cleanArtists && cleanArtists.length > 0 ? cleanArtists : [workspace.name || "Artist"],
    collaboratorHandles: cleanHandles ?? [],
    isFreeDownload: Boolean(data.isFreeDownload),
    streamingLinks: data.streamingLinks,
    hookTimestamps: [
      { label: "1st Drop", startSec: 40, endSec: 56 },
      { label: "2nd Section", startSec: 72, endSec: 88 },
    ],
  });

  if (data.masterAudioPath || data.audioPreviewUrl) {
    await enqueueJob({
      userId,
      workspaceId,
      catalogItemId: id,
      jobType: "analyze_track",
      stageLabel: `Queued audio analysis for ${data.title}`,
      payload: { catalogItemId: id },
    });
    ensureBackgroundWorkerRunning();
  }

  return { id };
}

export async function analyzeCatalogTrackImpl(data: { catalogItemId: string; runImmediately?: boolean }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, data.catalogItemId), eq(artistCatalogItems.userId, userId)),
    )
    .limit(1);

  const item = rows[0];
  if (!item) {
    throw new Error("Track not found in catalog");
  }

  const job = await enqueueJob({
    userId,
    catalogItemId: item.id,
    jobType: "analyze_track",
    stageLabel: `Queued audio analysis for ${item.title}`,
    payload: { catalogItemId: item.id },
  });

  if (data.runImmediately) {
    const processed = await processJobById(job.id);
    if (processed && (processed.status === "failed" || processed.error)) {
      throw new Error(processed.error || `Audio analysis failed for ${item.title}`);
    }
    const updatedRows = await db
      .select()
      .from(artistCatalogItems)
      .where(eq(artistCatalogItems.id, item.id))
      .limit(1);
    return {
      job: processed ?? job,
      analysis: updatedRows[0]?.audioAnalysis ?? null,
    };
  }

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();
  return { job, analysis: item.audioAnalysis ?? null };
}

export async function analyzeAllCatalogTracksImpl(data?: { forceReanalyze?: boolean }) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;
  const [items, activeJobs] = await Promise.all([
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(eq(artistCatalogItems.userId, userId), eq(artistCatalogItems.workspaceId, workspaceId)),
      ),
    listActiveJobsForUser(userId, workspaceId),
  ]);

  const activeTrackIds = new Set(
    activeJobs
      .filter((j) => j.jobType === "analyze_track" && j.catalogItemId)
      .map((j) => j.catalogItemId!),
  );

  const itemsToQueue = items.filter((item) => {
    const hasAudio = Boolean(item.masterAudioPath || item.audioPreviewUrl);
    const needsAnalysis =
      data?.forceReanalyze || !item.audioAnalysis || (item.audioAnalysis.version ?? 1) < 3;
    return hasAudio && needsAnalysis && !activeTrackIds.has(item.id);
  });

  await Promise.all(
    itemsToQueue.map((item) =>
      enqueueJob({
        userId,
        workspaceId,
        catalogItemId: item.id,
        jobType: "analyze_track",
        stageLabel: `Queued Audio Brain v3 analysis for ${item.title}`,
        payload: { catalogItemId: item.id },
      }),
    ),
  );
  const queuedCount = itemsToQueue.length;

  ensureBackgroundWorkerRunning();
  if (queuedCount > 0) {
    triggerWorkerTickSoon();
  }
  return { queuedCount };
}

export async function updateTrackAudioMetadataImpl(data: {
  catalogItemId: string;
  bpm?: number;
  bpmLocked?: boolean;
  addMarker?: {
    kind: TrackSectionKind;
    dropImpactSec: number;
    label?: string;
  };
  removeMarkerIndex?: number;
  removeMarkerId?: string;
  promotePreDropId?: string;
  promotePreDropIndex?: number;
  removePreDropId?: string;
  removePreDropIndex?: number;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, data.catalogItemId), eq(artistCatalogItems.userId, userId)),
    )
    .limit(1);

  const item = rows[0];
  if (!item) {
    throw new Error("Track not found in catalog");
  }

  const nextBpm =
    data.bpm !== undefined && Number.isFinite(data.bpm)
      ? Math.max(60, Math.min(350, Math.round(data.bpm)))
      : (item.bpm ?? 200);

  const existingAnalysis = item.audioAnalysis;
  let nextAnalysis = existingAnalysis ? { ...existingAnalysis } : null;

  if (nextAnalysis) {
    if (data.bpmLocked !== undefined) {
      nextAnalysis.bpmLocked = data.bpmLocked;
    }
    if (data.bpm !== undefined) {
      nextAnalysis.bpm = nextBpm;
      if (nextAnalysis.bpmLocked) {
        delete nextAnalysis.bpmRange;
      }
    }

    let nextDrops: TrackDropSection[] = [...(nextAnalysis.drops ?? [])];
    let nextPreDrops: TrackDropSection[] = [...(nextAnalysis.preDrops ?? [])];

    if (data.removeMarkerId) {
      nextDrops = nextDrops.filter((d) => d.id !== data.removeMarkerId);
    } else if (
      data.removeMarkerIndex !== undefined &&
      data.removeMarkerIndex >= 0 &&
      data.removeMarkerIndex < nextDrops.length
    ) {
      nextDrops.splice(data.removeMarkerIndex, 1);
    }

    if (data.removePreDropId) {
      nextPreDrops = nextPreDrops.filter((p) => p.id !== data.removePreDropId);
    } else if (
      data.removePreDropIndex !== undefined &&
      data.removePreDropIndex >= 0 &&
      data.removePreDropIndex < nextPreDrops.length
    ) {
      nextPreDrops.splice(data.removePreDropIndex, 1);
    }

    if (
      data.promotePreDropId ||
      (data.promotePreDropIndex !== undefined &&
        data.promotePreDropIndex >= 0 &&
        data.promotePreDropIndex < nextPreDrops.length)
    ) {
      const idx = data.promotePreDropId
        ? nextPreDrops.findIndex((p) => p.id === data.promotePreDropId)
        : (data.promotePreDropIndex ?? -1);
      if (idx >= 0 && idx < nextPreDrops.length) {
        const promoted = nextPreDrops[idx]!;
        nextPreDrops.splice(idx, 1);
        const dropNumber = nextDrops.filter((d) => (d.kind ?? "drop") === "drop").length + 1;
        const impact = Number(promoted.dropImpactSec.toFixed(2));
        nextDrops.push({
          id: `manual-drop-${Date.now()}-${Math.round(impact * 10)}`,
          kind: "drop",
          label: `Drop ${dropNumber}`,
          startSec: Number(Math.max(0, impact - 4).toFixed(2)),
          endSec: Number(
            Math.max(
              impact + 6,
              Math.min(nextAnalysis.durationSec || promoted.endSec, promoted.endSec),
            ).toFixed(2),
          ),
          dropImpactSec: impact,
          peakEnergy: promoted.peakEnergy,
          ...(promoted.lufs !== undefined ? { lufs: promoted.lufs } : {}),
          bpm: promoted.bpm ?? nextBpm,
          isManual: true,
        });
        nextDrops.sort((a, b) => a.dropImpactSec - b.dropImpactSec);
      }
    }

    if (data.addMarker) {
      const impact = Number(
        Math.max(0, Math.min(nextAnalysis.durationSec || 600, data.addMarker.dropImpactSec)).toFixed(
          2,
        ),
      );
      const kind: TrackSectionKind = data.addMarker.kind;
      const defaultLabel =
        kind === "kick_switch"
          ? "Kick Switch"
          : kind === "kickroll"
            ? "Kickroll"
            : kind === "highlight"
              ? "Highlight"
              : `Drop ${nextDrops.filter((d) => (d.kind ?? "drop") === "drop").length + 1}`;
      const preRoll = kind === "highlight" ? 2.5 : kind === "kickroll" ? 2 : 3.5;
      const tailLen = kind === "highlight" ? 12 : 16;
      nextDrops.push({
        id: `manual-${kind}-${Date.now()}-${Math.round(impact * 10)}`,
        kind,
        label: data.addMarker.label?.trim() || defaultLabel,
        startSec: Number(Math.max(0, impact - preRoll).toFixed(2)),
        endSec: Number(Math.min(nextAnalysis.durationSec || impact + tailLen, impact + tailLen).toFixed(2)),
        dropImpactSec: impact,
        peakEnergy: 1,
        bpm: nextBpm,
        isManual: true,
      });
      nextDrops.sort((a, b) => a.dropImpactSec - b.dropImpactSec);
      if (kind === "drop") {
        nextPreDrops = nextPreDrops.filter((p) => Math.abs(p.dropImpactSec - impact) >= 2.0);
      }
    }

    nextAnalysis.drops = nextDrops;
    nextAnalysis.preDrops = nextPreDrops;
  }

  await db
    .update(artistCatalogItems)
    .set({
      bpm: nextBpm,
      ...(nextAnalysis
        ? {
            audioAnalysis: nextAnalysis,
            hookTimestamps: nextAnalysis.drops.map((d) => ({
              label: d.label,
              startSec: Math.round(d.startSec),
              endSec: Math.round(d.endSec),
            })),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(artistCatalogItems.id, item.id));

  return { ok: true, bpm: nextBpm, audioAnalysis: nextAnalysis };
}

export async function getBackgroundJobsImpl(limit = 25) {
  const session = await requireSessionImpl();
  return listUserJobs(session.user.id, limit);
}

export async function deleteCatalogItemImpl(data: { id: string }) {
  const session = await requireSessionImpl();
  await db
    .delete(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, data.id), eq(artistCatalogItems.userId, session.user.id)),
    );
  return { ok: true };
}

export async function upsertSocialPostImpl(data: {
  id?: string;
  campaignId?: string | null;
  catalogItemId?: string | null;
  templateId?: string | null;
  title: string;
  status: PostStatus;
  platforms: SocialPlatform[];
  pillar: ContentPillar;
  scheduledFor?: string | null;
  videoUrl?: string | null;
  videoFileName?: string | null;
  videoSizeBytes?: number | null;
  autoPublish?: boolean;
  platformDeliveries?: PlatformDeliveries;
  onScreenHookEn: string;
  onScreenHookFr: string;
  hookVariantsEn?: {
    curiosity?: string;
    contrarian?: string;
    tutorial?: string;
    pov?: string;
    showcase?: string;
  };
  hookVariantsFr?: {
    curiosity?: string;
    contrarian?: string;
    tutorial?: string;
    pov?: string;
    showcase?: string;
  };
  shotList: Array<{ id: string; text: string; completed: boolean }>;
  audioTimestamp?: string | null;
  captionEn: string;
  captionFr: string;
  ctaEn: string;
  ctaFr: string;
  hashtags: string[];
  preFlightChecklist?: {
    highResExport: boolean;
    coverFrameSelected: boolean;
    audioSynced: boolean;
    linkInBioUpdated: boolean;
  };
  publishedUrl?: string | null;
  views: number;
  likes: number;
  saves: number;
  shares: number;
  comments: number;
  performanceRating?: PerformanceRating | null;
  retrospectiveNotes?: string | null;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;
  const scheduledDate = data.scheduledFor ? new Date(data.scheduledFor) : null;
  const postedDate = data.status === "posted" ? new Date() : null;
  const autoPublish = Boolean(data.autoPublish);

  // Build updated platform deliveries state when autoPublish is toggled
  const buildDeliveries = (existing: PlatformDeliveries = {}): PlatformDeliveries => {
    const next: PlatformDeliveries = { ...existing, ...(data.platformDeliveries ?? {}) };
    if (autoPublish) {
      for (const p of data.platforms) {
        if (isPublishablePlatform(p)) {
          const cur = next[p]?.status;
          if (!cur || cur === "idle") {
            next[p] = {
              status: "scheduled",
              updatedAt: new Date().toISOString(),
            };
          }
        }
      }
    }
    return next;
  };

  // Verify tenant ownership on any linked foreign keys to prevent cross-tenant IDORs
  const [verifiedCatalog, verifiedCampaign, verifiedTemplate] = await Promise.all([
    data.catalogItemId
      ? db
          .select({ id: artistCatalogItems.id })
          .from(artistCatalogItems)
          .where(
            and(
              eq(artistCatalogItems.id, data.catalogItemId),
              eq(artistCatalogItems.userId, userId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
    data.campaignId
      ? db
          .select({ id: releaseCampaigns.id })
          .from(releaseCampaigns)
          .where(
            and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, userId)),
          )
          .limit(1)
      : Promise.resolve([]),
    data.templateId
      ? db
          .select({ id: ideaTemplates.id })
          .from(ideaTemplates)
          .where(
            and(
              eq(ideaTemplates.id, data.templateId),
              or(eq(ideaTemplates.userId, userId), isNull(ideaTemplates.userId)),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const safeCatalogItemId = data.catalogItemId ? (verifiedCatalog[0]?.id ?? null) : null;
  const safeCampaignId = data.campaignId ? (verifiedCampaign[0]?.id ?? null) : null;
  const safeTemplateId = data.templateId ? (verifiedTemplate[0]?.id ?? null) : null;

  if (data.id) {
    const existingRows = await db
      .select({ platformDeliveries: socialPosts.platformDeliveries })
      .from(socialPosts)
      .where(and(eq(socialPosts.id, data.id), eq(socialPosts.userId, userId)))
      .limit(1);

    const mergedDeliveries = buildDeliveries(existingRows[0]?.platformDeliveries ?? {});

    await db
      .update(socialPosts)
      .set({
        campaignId: safeCampaignId,
        catalogItemId: safeCatalogItemId,
        templateId: safeTemplateId,
        title: data.title,
        status: data.status,
        platforms: data.platforms,
        pillar: data.pillar,
        scheduledFor: scheduledDate,
        ...(data.status === "posted" ? { postedAt: postedDate } : {}),
        videoUrl: data.videoUrl ?? null,
        videoFileName: data.videoFileName ?? null,
        videoSizeBytes: data.videoSizeBytes ?? null,
        autoPublish,
        platformDeliveries: mergedDeliveries,
        onScreenHookEn: data.onScreenHookEn,
        onScreenHookFr: data.onScreenHookFr,
        ...(data.hookVariantsEn ? { hookVariantsEn: data.hookVariantsEn } : {}),
        ...(data.hookVariantsFr ? { hookVariantsFr: data.hookVariantsFr } : {}),
        shotList: data.shotList,
        audioTimestamp: data.audioTimestamp ?? "0:42 - 0:58",
        captionEn: data.captionEn,
        captionFr: data.captionFr,
        ctaEn: data.ctaEn,
        ctaFr: data.ctaFr,
        hashtags: data.hashtags,
        ...(data.preFlightChecklist ? { preFlightChecklist: data.preFlightChecklist } : {}),
        publishedUrl: data.publishedUrl ?? null,
        views: data.views,
        likes: data.likes,
        saves: data.saves,
        shares: data.shares,
        comments: data.comments,
        performanceRating: data.performanceRating ?? null,
        retrospectiveNotes: data.retrospectiveNotes ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(socialPosts.id, data.id), eq(socialPosts.userId, userId)));

    return { id: data.id };
  }

  const id = `post-${userId}-${Date.now()}`;
  await db.insert(socialPosts).values({
    id,
    userId,
    campaignId: safeCampaignId,
    catalogItemId: safeCatalogItemId,
    templateId: safeTemplateId,
    title: data.title,
    status: data.status,
    platforms: data.platforms,
    pillar: data.pillar,
    scheduledFor: scheduledDate ?? new Date(),
    postedAt: postedDate,
    sortOrder: 0,
    videoUrl: data.videoUrl ?? null,
    videoFileName: data.videoFileName ?? null,
    videoSizeBytes: data.videoSizeBytes ?? null,
    autoPublish,
    platformDeliveries: buildDeliveries({}),
    onScreenHookEn: data.onScreenHookEn,
    onScreenHookFr: data.onScreenHookFr,
    hookVariantsEn: data.hookVariantsEn ?? {},
    hookVariantsFr: data.hookVariantsFr ?? {},
    shotList: data.shotList,
    audioTimestamp: data.audioTimestamp ?? "0:42 - 0:58",
    captionEn: data.captionEn,
    captionFr: data.captionFr,
    ctaEn: data.ctaEn,
    ctaFr: data.ctaFr,
    hashtags: data.hashtags,
    preFlightChecklist: data.preFlightChecklist ?? {
      highResExport: false,
      coverFrameSelected: false,
      audioSynced: false,
      linkInBioUpdated: false,
    },
    publishedUrl: data.publishedUrl ?? null,
    views: data.views,
    likes: data.likes,
    saves: data.saves,
    shares: data.shares,
    comments: data.comments,
    performanceRating: data.performanceRating ?? null,
    retrospectiveNotes: data.retrospectiveNotes ?? null,
  });

  return { id };
}

export async function publishPostNowImpl(data: {
  postId: string;
  platforms?: Array<PublishablePlatform | "instagram_story">;
}) {
  const session = await requireSessionImpl();
  return publishSocialPostToPlatforms(data.postId, session.user.id, data.platforms, {
    isImmediatePublish: true,
  });
}

export async function updatePostStatusImpl(data: {
  id: string;
  status: PostStatus;
  scheduledFor?: string;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  await db
    .update(socialPosts)
    .set({
      status: data.status,
      ...(data.status === "posted" ? { postedAt: new Date() } : {}),
      ...(data.scheduledFor ? { scheduledFor: new Date(data.scheduledFor) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(socialPosts.id, data.id), eq(socialPosts.userId, userId)));

  return { ok: true };
}

export async function deleteSocialPostImpl(data: { id: string }) {
  const session = await requireSessionImpl();
  await db
    .delete(socialPosts)
    .where(and(eq(socialPosts.id, data.id), eq(socialPosts.userId, session.user.id)));
  return { ok: true };
}

export async function instantiateIdeaTemplateImpl(data: {
  templateId: string;
  catalogItemId?: string | null;
  scheduledFor?: string;
  status: "idea" | "filming" | "editing" | "ready";
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const [tplRows, profileRows, catalogRows] = await Promise.all([
    db
      .select()
      .from(ideaTemplates)
      .where(
        and(
          eq(ideaTemplates.id, data.templateId),
          or(eq(ideaTemplates.userId, userId), isNull(ideaTemplates.userId)),
        ),
      )
      .limit(1),
    db.select().from(artistProfiles).where(eq(artistProfiles.userId, userId)).limit(1),
    data.catalogItemId
      ? db
          .select()
          .from(artistCatalogItems)
          .where(
            and(
              eq(artistCatalogItems.id, data.catalogItemId),
              eq(artistCatalogItems.userId, userId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const tpl = tplRows[0];
  if (!tpl) {
    throw new Error("Template not found");
  }

  const profile = profileRows[0];
  const catalogItem = catalogRows[0];

  const vars = {
    trackTitle: catalogItem?.title ?? "my new track",
    bpm: catalogItem?.bpm ?? 200,
    stageName: profile?.stageName ?? "LIL SBD",
    genre: catalogItem?.genreTag ?? profile?.genre ?? "Uptempo Hardcore",
  };

  const interpolateRecord = (rec: { [key: string]: string | undefined } | object) => {
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === "string" && v) result[k] = interpolateTemplateText(v, vars);
    }
    return result;
  };

  const postId = `post-${userId}-${Date.now()}`;
  const postTitle = catalogItem ? `${catalogItem.title} — ${tpl.title}` : tpl.title;
  const rawCaption = interpolateTemplateText(tpl.captionTemplateEn, vars);
  const rawCta = interpolateTemplateText(tpl.defaultCtaEn, vars);
  const combinedCaption =
    rawCta && !rawCaption.includes(rawCta)
      ? `${rawCaption}\n\n${rawCta}`.trim()
      : rawCaption;

  await db.insert(socialPosts).values({
    id: postId,
    userId,
    catalogItemId: catalogItem?.id ?? null,
    templateId: tpl.id,
    title: postTitle,
    status: data.status as PostStatus,
    platforms: tpl.recommendedPlatforms.filter(isPublishablePlatform),
    pillar: tpl.pillar,
    scheduledFor: data.scheduledFor ? new Date(data.scheduledFor) : new Date(),
    sortOrder: 0,
    onScreenHookEn: interpolateTemplateText(tpl.hookFormulaEn, vars),
    onScreenHookFr: interpolateTemplateText(tpl.hookFormulaFr, vars),
    hookVariantsEn: interpolateRecord(tpl.hookVariantsEn),
    hookVariantsFr: interpolateRecord(tpl.hookVariantsFr),
    shotList: tpl.defaultShotList.map((text, index) => ({
      id: `shot-${index + 1}`,
      text: interpolateTemplateText(text, vars),
      completed: false,
    })),
    audioTimestamp: "0:42 - 0:58 (Main Drop)",
    captionEn: combinedCaption,
    captionFr: combinedCaption,
    ctaEn: "",
    ctaFr: "",
    hashtags: tpl.suggestedHashtags,
    preFlightChecklist: {
      highResExport: false,
      coverFrameSelected: false,
      audioSynced: false,
      linkInBioUpdated: false,
    },
  });

  return { id: postId };
}

export async function createCustomIdeaTemplateImpl(data: {
  id?: string;
  title: string;
  description: string;
  category: IdeaCategory;
  pillar: ContentPillar;
  difficulty: IdeaDifficulty;
  recommendedPlatforms: SocialPlatform[];
  hookFormulaEn: string;
  hookFormulaFr: string;
  captionTemplateEn: string;
  captionTemplateFr: string;
  defaultCtaEn: string;
  defaultCtaFr: string;
  defaultShotList: string[];
  suggestedHashtags: string[];
  whyItWorks: string;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  if (data.id) {
    await db
      .update(ideaTemplates)
      .set({
        category: data.category,
        pillar: data.pillar,
        title: data.title,
        description: data.description,
        difficulty: data.difficulty,
        recommendedPlatforms: data.recommendedPlatforms,
        hookFormulaEn: data.hookFormulaEn,
        hookFormulaFr: data.hookFormulaFr || data.hookFormulaEn,
        hookVariantsEn: { showcase: data.hookFormulaEn },
        hookVariantsFr: { showcase: data.hookFormulaFr || data.hookFormulaEn },
        captionTemplateEn: data.captionTemplateEn,
        captionTemplateFr: data.captionTemplateFr || data.captionTemplateEn,
        defaultCtaEn: data.defaultCtaEn,
        defaultCtaFr: data.defaultCtaFr || data.defaultCtaEn,
        defaultShotList: data.defaultShotList,
        suggestedHashtags: data.suggestedHashtags,
        whyItWorks: data.whyItWorks,
      })
      .where(and(eq(ideaTemplates.id, data.id), eq(ideaTemplates.userId, userId)));
    return { id: data.id };
  }

  const id = `tpl-${userId}-${Date.now()}`;

  await db.insert(ideaTemplates).values({
    id,
    userId,
    isSystem: false,
    category: data.category,
    pillar: data.pillar,
    title: data.title,
    description: data.description,
    difficulty: data.difficulty,
    recommendedPlatforms: data.recommendedPlatforms,
    hookFormulaEn: data.hookFormulaEn,
    hookFormulaFr: data.hookFormulaFr || data.hookFormulaEn,
    hookVariantsEn: { showcase: data.hookFormulaEn },
    hookVariantsFr: { showcase: data.hookFormulaFr || data.hookFormulaEn },
    captionTemplateEn: data.captionTemplateEn,
    captionTemplateFr: data.captionTemplateFr || data.captionTemplateEn,
    defaultCtaEn: data.defaultCtaEn,
    defaultCtaFr: data.defaultCtaFr,
    defaultShotList: data.defaultShotList,
    suggestedHashtags: data.suggestedHashtags,
    whyItWorks: data.whyItWorks,
  });

  return { id };
}

export async function deleteCustomIdeaTemplateImpl(data: { id: string }) {
  const session = await requireSessionImpl();
  await db
    .delete(ideaTemplates)
    .where(and(eq(ideaTemplates.id, data.id), eq(ideaTemplates.userId, session.user.id)));
  return { ok: true };
}

export async function generateReleaseCampaignImpl(data: {
  catalogItemId?: string | null;
  campaignType: CampaignType;
  title: string;
  releaseDate: string;
  notes?: string;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, catalogRows] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    data.catalogItemId
      ? db
          .select()
          .from(artistCatalogItems)
          .where(
            and(
              eq(artistCatalogItems.id, data.catalogItemId),
              eq(artistCatalogItems.userId, userId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);

  const profile = profileRows[0];
  const catalogItem = catalogRows[0] ?? null;

  const anchorDate = new Date(data.releaseDate);
  if (Number.isNaN(anchorDate.getTime())) {
    throw new Error("Invalid release date.");
  }

  // Keep catalog track releaseDate in sync if user sets a campaign release date
  if (catalogItem) {
    await db
      .update(artistCatalogItems)
      .set({ releaseDate: anchorDate, updatedAt: new Date() })
      .where(eq(artistCatalogItems.id, catalogItem.id));
  }

  const rollout = buildReleaseRolloutPlan({
    track: catalogItem,
    title: data.title.trim(),
    campaignType: data.campaignType === "course_promo" ? "single_release" : data.campaignType,
    releaseDate: anchorDate,
    stageName: profile?.stageName ?? workspace.name,
    genre: catalogItem?.genreTag || profile?.genre || workspace.primaryGenre,
    defaultBioLink: profile?.defaultBioLink ?? "",
    cadenceTime: profile?.cadenceTime ?? "18:00",
    timezone: profile?.timezone ?? "UTC",
  });

  const campaignId = `camp-${userId}-${Date.now()}`;
  const cadenceTime = profile?.cadenceTime ?? "18:00";
  const timezone = profile?.timezone ?? "UTC";

  await db.insert(releaseCampaigns).values({
    id: campaignId,
    userId,
    workspaceId,
    catalogItemId: catalogItem?.id ?? null,
    title: data.title.trim(),
    campaignType: data.campaignType === "course_promo" ? "single_release" : data.campaignType,
    status: "active",
    startDate: rollout.startDate,
    releaseDate: anchorDate,
    endDate: rollout.endDate,
    notes: data.notes?.trim() || `${rollout.steps.length}-post music rollout`,
    checklist: rollout.checklist,
    storyAssets: [],
  });

  const trackTitle = catalogItem?.title ?? data.title.trim();

  for (let i = 0; i < rollout.steps.length; i++) {
    const step = rollout.steps[i]!;
    const scheduledFor = buildDateAtCadenceTime(anchorDate, step.dayOffset, cadenceTime, timezone);

    await db.insert(socialPosts).values({
      id: `post-${campaignId}-${i + 1}`,
      userId,
      workspaceId,
      contentMode: "music",
      campaignId,
      catalogItemId: catalogItem?.id ?? null,
      title: `${trackTitle} — ${step.titleSuffix}`,
      status: i === 0 ? "filming" : "idea",
      reviewStatus: "needs_review",
      platforms: step.platforms,
      pillar: step.pillar,
      scheduledFor,
      sortOrder: i + 1,
      onScreenHookEn: step.onScreenHook,
      onScreenHookFr: step.onScreenHook,
      hookVariantsEn: { showcase: step.onScreenHook },
      hookVariantsFr: { showcase: step.onScreenHook },
      shotList: step.shotList.map((text, idx) => ({
        id: `s-${idx + 1}`,
        text,
        completed: false,
      })),
      audioTimestamp: step.audioTimestamp,
      captionEn: step.caption,
      captionFr: step.caption,
      ctaEn: "",
      ctaFr: "",
      hashtags: ["#uptempohardcore", "#zaagkick", "#harddance", "#lilsbd"],
      preFlightChecklist: {
        highResExport: false,
        coverFrameSelected: false,
        audioSynced: false,
        linkInBioUpdated: false,
      },
    });
  }

  return { campaignId, generatedPostsCount: rollout.steps.length };
}

export async function deleteCampaignImpl(data: { id: string; deletePosts: boolean }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  if (data.deletePosts) {
    await db
      .delete(socialPosts)
      .where(
        and(
          eq(socialPosts.campaignId, data.id),
          eq(socialPosts.userId, userId),
          ne(socialPosts.status, "posted"),
        ),
      );
  }

  await db
    .delete(releaseCampaigns)
    .where(and(eq(releaseCampaigns.id, data.id), eq(releaseCampaigns.userId, userId)));

  return { ok: true };
}

export async function updateCampaignDetailsImpl(data: {
  campaignId: string;
  title: string;
  releaseDate: string;
  notes?: string;
}) {
  const session = await requireSessionImpl();
  const parsedDate = new Date(data.releaseDate);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error("Invalid release date.");
  }
  await db
    .update(releaseCampaigns)
    .set({
      title: data.title.trim(),
      releaseDate: parsedDate,
      notes: data.notes?.trim() || null,
      updatedAt: new Date(),
    })
    .where(
      and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, session.user.id)),
    );
  return { ok: true };
}

export async function createHashtagPresetImpl(data: {
  name: string;
  platform: "all" | "instagram" | "tiktok" | "youtube_shorts";
  tags: string[];
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;
  const id = `tags-${userId}-${Date.now()}`;

  await db.insert(hashtagPresets).values({
    id,
    userId,
    isSystem: false,
    name: data.name,
    platform: data.platform,
    tags: data.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)),
  });

  return { id };
}

export async function updateHashtagPresetImpl(data: {
  id: string;
  name: string;
  platform: "all" | "instagram" | "tiktok" | "youtube_shorts";
  tags: string[];
}) {
  const session = await requireSessionImpl();
  await db
    .update(hashtagPresets)
    .set({
      name: data.name.trim(),
      platform: data.platform,
      tags: data.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)),
    })
    .where(and(eq(hashtagPresets.id, data.id), eq(hashtagPresets.userId, session.user.id)));
  return { ok: true };
}

export async function deleteHashtagPresetImpl(data: { id: string }) {
  const session = await requireSessionImpl();
  await db
    .delete(hashtagPresets)
    .where(and(eq(hashtagPresets.id, data.id), eq(hashtagPresets.userId, session.user.id)));
  return { ok: true };
}

// ============================================================================
// 8. B-Roll Vault, On-Demand "Fill Next 2 Weeks" & Evergreen Recycle Engine
// ============================================================================

export async function updateBrollClipImpl(data: {
  id: string;
  label?: string;
  tags?: BrollVibeTag[];
  energyLevel?: BrollEnergyLevel;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const existing = await db
    .select()
    .from(socialBrollClips)
    .where(and(eq(socialBrollClips.id, data.id), eq(socialBrollClips.userId, userId)))
    .limit(1);

  if (existing.length === 0) {
    throw new Error("Vault clip not found.");
  }

  const updateSet: Partial<typeof socialBrollClips.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (typeof data.label === "string") {
    updateSet.label = data.label.trim().slice(0, 80) || existing[0]!.fileName;
  }
  if (Array.isArray(data.tags)) {
    const cleaned = sanitizeBrollTags(data.tags);
    updateSet.tags = cleaned.length > 0 ? cleaned : ["rave"];
  }
  if (data.energyLevel) {
    updateSet.energyLevel = sanitizeEnergyLevel(data.energyLevel);
  }

  const [updated] = await db
    .update(socialBrollClips)
    .set(updateSet)
    .where(eq(socialBrollClips.id, data.id))
    .returning();

  return { clip: updated! };
}

export async function deleteBrollClipImpl(data: { id: string }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(socialBrollClips)
    .where(and(eq(socialBrollClips.id, data.id), eq(socialBrollClips.userId, userId)))
    .limit(1);

  const clip = rows[0];
  if (!clip) {
    throw new Error("Vault clip not found.");
  }

  await db.delete(socialBrollClips).where(eq(socialBrollClips.id, clip.id));

  // Only delete underlying media if no remaining raw clips or vault rows still reference it
  const [rawRefs, otherVaultRefs] = await Promise.all([
    db
      .select({ id: socialRawClips.id })
      .from(socialRawClips)
      .where(eq(socialRawClips.storageKey, clip.storageKey))
      .limit(1),
    db
      .select({ id: socialBrollClips.id })
      .from(socialBrollClips)
      .where(eq(socialBrollClips.storageKey, clip.storageKey))
      .limit(1),
  ]);

  if (rawRefs.length === 0 && otherVaultRefs.length === 0) {
    await deleteMediaObject(clip.storageKey).catch(() => {});
  }

  if (clip.thumbnailUrl && clip.thumbnailUrl.includes("/thumbs/")) {
    await deleteMediaObject(clip.thumbnailUrl).catch(() => {});
  }

  return { ok: true };
}

/**
 * Promotes an existing raw clip from Review Inbox / any post into the B-Roll Vault,
 * automatically exempting its storage key from raw-clip retention cleanup.
 */
export async function saveRawClipToVaultImpl(data: {
  rawClipId: string;
  label?: string;
  tags?: BrollVibeTag[];
  energyLevel?: BrollEnergyLevel;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const rawRows = await db
    .select()
    .from(socialRawClips)
    .where(and(eq(socialRawClips.id, data.rawClipId), eq(socialRawClips.userId, userId)))
    .limit(1);

  const rawClip = rawRows[0];
  if (!rawClip) {
    throw new Error("Raw clip not found.");
  }

  // Deduplicate if this exact storageKey is already protected in the Vault
  const existingVault = await db
    .select()
    .from(socialBrollClips)
    .where(
      and(
        eq(socialBrollClips.userId, userId),
        eq(socialBrollClips.storageKey, rawClip.storageKey),
      ),
    )
    .limit(1);

  if (existingVault[0]) {
    return { clip: existingVault[0], alreadyExisted: true };
  }

  const postRows = await db
    .select({ thumbnailUrl: socialPosts.thumbnailUrl, title: socialPosts.title })
    .from(socialPosts)
    .where(eq(socialPosts.id, rawClip.postId))
    .limit(1);

  let thumbnailUrl: string | null = postRows[0]?.thumbnailUrl ?? null;
  try {
    const local = await ensureLocalMediaFile(rawClip.storageKey);
    try {
      const extracted = await extractVaultThumbnail(
        local.localPath,
        rawClip.durationSec ?? 15,
        rawClip.fileName,
      );
      if (extracted) thumbnailUrl = extracted;
    } finally {
      if (local.isTemporary && existsSync(local.localPath)) {
        try {
          unlinkSync(local.localPath);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // Keep fallback post thumbnail
  }

  const tags = sanitizeBrollTags(data.tags ?? []);
  const energyLevel = sanitizeEnergyLevel(data.energyLevel);
  const label =
    data.label?.trim().slice(0, 80) ||
    postRows[0]?.title?.trim().slice(0, 80) ||
    rawClip.fileName.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 80) ||
    "Saved Take";

  const now = new Date();
  const [created] = await db
    .insert(socialBrollClips)
    .values({
      id: `broll-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId,
      workspaceId,
      storageKey: rawClip.storageKey,
      thumbnailUrl,
      label,
      fileName: rawClip.fileName,
      sizeBytes: rawClip.sizeBytes,
      durationSec: rawClip.durationSec,
      width: rawClip.width,
      height: rawClip.height,
      fps: rawClip.fps,
      tags: tags.length > 0 ? tags : ["performance"],
      energyLevel,
      usageCount: 0,
      sourceRawClipId: rawClip.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return { clip: created!, alreadyExisted: false };
}

/**
 * On-demand "Fill Next 2 Weeks" generator: pairs unused track drops with tagged B-Roll Vault
 * footage using smart anti-repeat rules and queues FFmpeg + AI Director renders into Review Inbox.
 */
export async function generateVaultFillBatchImpl(data: {
  slotCount?: number;
  horizonDays?: number;
  trackIds?: string[];
  vibeTags?: BrollVibeTag[];
  clipStyle?: "auto" | "single" | "mashup";
  preset?: EditPreset;
  platforms?: PublishablePlatform[];
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, catalog, brollClips, existingPosts] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(eq(artistCatalogItems.userId, userId), eq(artistCatalogItems.workspaceId, workspaceId)),
      )
      .orderBy(desc(artistCatalogItems.releaseDate)),
    db
      .select()
      .from(socialBrollClips)
      .where(
        and(eq(socialBrollClips.userId, userId), eq(socialBrollClips.workspaceId, workspaceId)),
      )
      .orderBy(desc(socialBrollClips.createdAt)),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
  ]);

  await assertMonthlyQuota({
    organizationId: organization.id,
    planTier: organization.planTier,
    eventType: "render_video",
    requestedQty: Math.max(1, data.slotCount ?? 1),
  });

  const profile = profileRows[0];
  if (brollClips.length === 0) {
    throw new Error("Upload at least 1 B-Roll clip to your Vault first.");
  }

  const filteredTracks =
    data.trackIds && data.trackIds.length > 0
      ? catalog.filter((t) => data.trackIds!.includes(t.id))
      : catalog;
  const tracksWithAudio = filteredTracks.filter((t) =>
    Boolean(t.masterAudioPath || t.audioPreviewUrl),
  );
  if (tracksWithAudio.length === 0) {
    throw new Error("Select at least 1 track with master audio in Tracks & Settings.");
  }

  let planned = planVaultFillBatch({
    profile,
    tracks: tracksWithAudio,
    brollClips,
    existingPosts,
    slotCount: data.slotCount,
    horizonDays: data.horizonDays ?? 14,
    vibeTags: data.vibeTags,
    clipStyle: data.clipStyle ?? "auto",
    preset: data.preset ?? profile?.defaultEditPreset ?? "punchy",
  });

  // If the requested horizon is full, extend search up to 60 days so users aren't blocked by a full 14-day window
  if (planned.length === 0) {
    planned = planVaultFillBatch({
      profile,
      tracks: tracksWithAudio,
      brollClips,
      existingPosts,
      slotCount: data.slotCount ?? 4,
      horizonDays: 60,
      vibeTags: data.vibeTags,
      clipStyle: data.clipStyle ?? "auto",
      preset: data.preset ?? profile?.defaultEditPreset ?? "punchy",
    });
  }

  if (planned.length === 0) {
    throw new Error("No open cadence slots available in the next 60 days.");
  }

  const chosenPlatforms: PublishablePlatform[] =
    data.platforms && data.platforms.length > 0
      ? data.platforms
      : (profile?.targetPlatforms ?? ["youtube_shorts", "instagram_reels", "tiktok"]).filter(
          isPublishablePlatform,
        );
  const finalPlatforms: PublishablePlatform[] =
    chosenPlatforms.length > 0
      ? chosenPlatforms
      : ["youtube_shorts", "instagram_reels", "tiktok"];

  const trackMap = new Map(tracksWithAudio.map((t) => [t.id, t]));
  const clipUsageIncrements = new Map<string, number>();
  const createdPostIds: string[] = [];
  const baseStamp = Date.now();
  const now = new Date();

  for (let i = 0; i < planned.length; i++) {
    const item = planned[i]!;
    const track = trackMap.get(item.catalogItemId)!;
    const isMultiTake = item.clips.length > 1;
    const postId = `post-${userId}-${baseStamp}-vault-${i}`;
    const vaultTemplateCopy = buildTemplatePostCopy({
      title: track.title,
      slug: track.slug,
      bpm: Math.round(track.audioAnalysis?.bpm || track.bpm || 200),
      albumOrChapter: track.albumOrChapter,
      releaseDate: track.releaseDate,
      scheduledFor: item.scheduledFor,
      stageName: profile?.stageName || workspace.name,
      genre: track.genreTag || profile?.genre || workspace.primaryGenre,
      tagline: profile?.tagline,
      brandVoice: profile?.brandVoice || workspace.brandVoice,
      defaultBioLink: profile?.defaultBioLink || "",
      streamingUrl: track.streamingLinks?.spotify || track.streamingLinks?.soundcloud || null,
      smartLinkUrl: track.slug ? buildTrackSmartLink(track.slug, profile?.defaultBioLink) : null,
      downloadUrl: track.slug ? buildTrackDownloadLink(track.slug, profile?.defaultBioLink) : null,
      artists: track.artists ?? [],
      collaboratorHandles: track.collaboratorHandles ?? [],
      isFreeDownload: isFreeDownloadBootleg(track),
      copyTemplates: profile?.copyTemplates,
    });

    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId,
      contentMode: "music",
      catalogItemId: track.id,
      title: vaultTemplateCopy.title,
      status: "editing",
      reviewStatus: "processing",
      editMode: isMultiTake ? "multi_take" : "single_take",
      platforms: finalPlatforms,
      pillar: "drop_showcase",
      scheduledFor: item.scheduledFor,
      autoPublish: false,
      platformDeliveries: {},
      onScreenHookEn: vaultTemplateCopy.hookOverlayText,
      onScreenHookFr: vaultTemplateCopy.hookOverlayText,
      captionEn: vaultTemplateCopy.caption,
      captionFr: vaultTemplateCopy.caption,
      platformCopy: vaultTemplateCopy.platformCopy ?? {},
      ctaEn: "",
      ctaFr: "",
      hashtags: vaultTemplateCopy.hashtags,
      shotList: [],
    });

    for (let cIdx = 0; cIdx < item.clips.length; cIdx++) {
      const placement = item.clips[cIdx]!;
      await db.insert(socialRawClips).values({
        id: `raw-${userId}-${baseStamp}-${i}-${cIdx}-${Math.random().toString(36).slice(2, 5)}`,
        userId,
        workspaceId,
        postId,
        storageKey: placement.storageKey,
        fileName: placement.fileName,
        sizeBytes: placement.sizeBytes,
        durationSec: placement.durationSec,
        width: placement.width,
        height: placement.height,
        fps: placement.fps,
        detectedOffsetSec: placement.detectedOffsetSec,
        syncConfidence: 1,
        orderIndex: cIdx,
      });
      clipUsageIncrements.set(
        placement.brollClipId,
        (clipUsageIncrements.get(placement.brollClipId) ?? 0) + 1,
      );
    }

    await enqueueJob({
      userId,
      workspaceId,
      postId,
      catalogItemId: track.id,
      jobType: "render_video",
      stageLabel: `Vault Fill ${i + 1}/${planned.length}: ${track.title} (${item.dropLabel})`,
      payload: {
        postId,
        preset: item.preset,
        burnHookOverlay: profile?.burnHookOverlay ?? false,
        fullAutopilot: false,
        overrideMasterStartSec: item.masterStartSec,
        overrideDurationSec: item.durationSec,
        packSectionLabel: item.dropLabel,
        variationSeed: item.variationSeed,
        vaultSource: {
          kind: "broll_vault",
          brollClipIds: item.clips.map((c) => c.brollClipId),
          dropKey: item.dropKey,
        },
      },
      maxAttempts: 2,
    });

    createdPostIds.push(postId);
  }

  // Persist incremented usageCount & lastUsedAt on each selected Vault clip
  for (const [clipId, delta] of clipUsageIncrements.entries()) {
    const original = brollClips.find((c) => c.id === clipId);
    if (!original) continue;
    await db
      .update(socialBrollClips)
      .set({
        usageCount: (original.usageCount ?? 0) + delta,
        lastUsedAt: now,
        updatedAt: now,
      })
      .where(eq(socialBrollClips.id, clipId));
  }

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    createdCount: createdPostIds.length,
    postIds: createdPostIds,
    slots: planned.map((p) => p.scheduledFor.toISOString()),
  };
}

/**
 * Evergreen Repost / Recycle Engine: resurfaces a published post or quiet back-catalog
 * track with an alternate drop, fresh B-roll (or surviving raw clips), and fresh AI copy.
 */
export async function recycleEvergreenPostImpl(data: {
  catalogItemId: string;
  sourcePostId?: string;
  brollClipIds?: string[];
  vibeTags?: BrollVibeTag[];
  preset?: EditPreset;
  platforms?: PublishablePlatform[];
  useOriginalClips?: boolean;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [profileRows, trackRows, existingPosts, brollClips] = await Promise.all([
    db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, workspaceId)).limit(1),
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, data.catalogItemId),
          eq(artistCatalogItems.userId, userId),
          eq(artistCatalogItems.workspaceId, workspaceId),
        ),
      )
      .limit(1),
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(socialBrollClips)
      .where(
        and(eq(socialBrollClips.userId, userId), eq(socialBrollClips.workspaceId, workspaceId)),
      )
      .orderBy(desc(socialBrollClips.createdAt)),
  ]);

  const profile = profileRows[0];
  const track = trackRows[0];
  if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) {
    throw new Error("Track not found or missing master audio.");
  }

  const sourcePost = data.sourcePostId
    ? existingPosts.find((p) => p.id === data.sourcePostId)
    : undefined;

  const drops = buildTrackDropCandidates(track);
  const prevStart = sourcePost?.editRecipe?.masterStartSec;
  const chosenDrop =
    prevStart !== undefined
      ? (drops.find((d) => Math.abs(d.masterStartSec - prevStart) >= 8) ?? drops[0]!)
      : drops[0]!;

  const chosenPreset: EditPreset =
    data.preset ??
    (sourcePost?.editRecipe?.preset === "punchy"
      ? "hard"
      : sourcePost?.editRecipe?.preset === "hard"
        ? "punchy"
        : (profile?.defaultEditPreset ?? "punchy"));

  const finalPlatforms = resolveTargetPlatforms(data.platforms, profile);

  const preferredWindows = await resolveSmartPostingWindowsForWorkspace({
    userId,
    workspaceId,
    profile,
    preloadedPosts: existingPosts,
  });

  const nextSlot = findNextAvailableSlot({
    profile,
    existingPosts,
    catalogItemId: track.id,
    preferredWindows,
  });

  // Resolve footage: either surviving raw clips from source post or B-Roll Vault clips
  let clipPlacements: Array<{
    brollClipId?: string;
    storageKey: string;
    fileName: string;
    sizeBytes: number;
    durationSec: number;
    width: number | null;
    height: number | null;
    fps: number | null;
    detectedOffsetSec: number | null;
    syncConfidence: number | null;
  }> = [];

  if (data.useOriginalClips && sourcePost) {
    const sourceRaw = await db
      .select()
      .from(socialRawClips)
      .where(eq(socialRawClips.postId, sourcePost.id))
      .orderBy(asc(socialRawClips.orderIndex));

    for (const c of sourceRaw) {
      if (await mediaObjectExists(c.storageKey)) {
        clipPlacements.push({
          storageKey: c.storageKey,
          fileName: c.fileName,
          sizeBytes: c.sizeBytes,
          durationSec: c.durationSec ?? 16,
          width: c.width,
          height: c.height,
          fps: c.fps,
          detectedOffsetSec: c.detectedOffsetSec,
          syncConfidence: c.syncConfidence,
        });
      }
    }
  }

  let effectiveDuration = chosenDrop.durationSec;
  let effectiveMasterStart = chosenDrop.masterStartSec;

  if (clipPlacements.length === 0) {
    const vaultPool =
      data.brollClipIds && data.brollClipIds.length > 0
        ? brollClips.filter((c) => data.brollClipIds!.includes(c.id))
        : brollClips;

    if (vaultPool.length === 0) {
      throw new Error("Upload at least 1 B-Roll clip to your Vault to recycle this track.");
    }

    const planned = planVaultFillBatch({
      profile,
      tracks: [track],
      brollClips: vaultPool,
      existingPosts,
      slotCount: 1,
      horizonDays: 30,
      vibeTags: data.vibeTags,
      clipStyle: "auto",
      preset: chosenPreset,
    });

    const firstPlan = planned[0];
    if (!firstPlan || firstPlan.clips.length === 0) {
      throw new Error("Could not pair B-Roll Vault footage for this track.");
    }

    effectiveMasterStart = firstPlan.masterStartSec;
    effectiveDuration = firstPlan.durationSec;
    clipPlacements = firstPlan.clips.map((c) => ({
      brollClipId: c.brollClipId,
      storageKey: c.storageKey,
      fileName: c.fileName,
      sizeBytes: c.sizeBytes,
      durationSec: c.durationSec,
      width: c.width,
      height: c.height,
      fps: c.fps,
      detectedOffsetSec: c.detectedOffsetSec,
      syncConfidence: 1,
    }));
  }

  const baseStamp = Date.now();
  const now = new Date();
  const postId = `post-${userId}-${baseStamp}-recycle`;
  const isMultiTake = clipPlacements.length > 1;
  const recycleTemplateCopy = buildTemplatePostCopy(
    buildDirectorTrackContext({
      track,
      profile,
      workspace,
      scheduledFor: nextSlot,
    }),
  );

  await db.insert(socialPosts).values({
    id: postId,
    userId,
    workspaceId,
    catalogItemId: track.id,
    title: recycleTemplateCopy.title,
    status: "editing",
    reviewStatus: "processing",
    editMode: isMultiTake ? "multi_take" : "single_take",
    platforms: finalPlatforms,
    pillar: "drop_showcase",
    scheduledFor: nextSlot,
    autoPublish: false,
    platformDeliveries: {},
    onScreenHookEn: recycleTemplateCopy.hookOverlayText,
    onScreenHookFr: recycleTemplateCopy.hookOverlayText,
    captionEn: recycleTemplateCopy.caption,
    captionFr: recycleTemplateCopy.caption,
    platformCopy: recycleTemplateCopy.platformCopy ?? {},
    ctaEn: "",
    ctaFr: "",
    hashtags: recycleTemplateCopy.hashtags,
    shotList: [],
  });

  const usedBrollIds: string[] = [];
  const rawClipRows = clipPlacements.map((c, i) => {
    if (c.brollClipId) usedBrollIds.push(c.brollClipId);
    return {
      id: `raw-${userId}-${baseStamp}-rec-${i}-${Math.random().toString(36).slice(2, 5)}`,
      userId,
      workspaceId,
      postId,
      storageKey: c.storageKey,
      fileName: c.fileName,
      sizeBytes: c.sizeBytes,
      durationSec: c.durationSec,
      width: c.width,
      height: c.height,
      fps: c.fps,
      detectedOffsetSec: c.detectedOffsetSec,
      syncConfidence: c.syncConfidence,
      orderIndex: i,
    };
  });

  await Promise.all([
    rawClipRows.length > 0 ? db.insert(socialRawClips).values(rawClipRows) : Promise.resolve(),
    ...usedBrollIds.map((clipId) =>
      db
        .update(socialBrollClips)
        .set({
          usageCount: sql`COALESCE(${socialBrollClips.usageCount}, 0) + 1`,
          lastUsedAt: now,
          updatedAt: now,
        })
        .where(eq(socialBrollClips.id, clipId)),
    ),
  ]);

  const job = await enqueueJob({
    userId,
    workspaceId,
    postId,
    catalogItemId: track.id,
    jobType: "render_video",
    stageLabel: `Recycling ${track.title} (${chosenDrop.label})...`,
    payload: {
      postId,
      preset: chosenPreset,
      burnHookOverlay: profile?.burnHookOverlay ?? false,
      fullAutopilot: false,
      overrideMasterStartSec: effectiveMasterStart,
      overrideDurationSec: effectiveDuration,
      packSectionLabel: chosenDrop.label,
      variationSeed: Math.floor(Math.random() * 500) + 17,
      vaultSource: {
        kind: "evergreen_recycle",
        brollClipIds: usedBrollIds,
        dropKey: chosenDrop.dropKey,
        ...(sourcePost ? { recycledFromPostId: sourcePost.id } : {}),
      },
    },
    maxAttempts: 2,
  });

  ensureBackgroundWorkerRunning();
  triggerWorkerTickSoon();

  return {
    postId,
    jobId: job.id,
    scheduledFor: nextSlot.toISOString(),
    dropLabel: chosenDrop.label,
  };
}

// ============================================================================
// 9. Cover Frame Picker & Custom Instagram Cover Renderer
// ============================================================================

export async function extractPostCoverCandidatesImpl(data: { postId: string }) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  const post = rows[0];
  if (!post || !post.videoUrl) {
    throw new Error("Post has no rendered video yet.");
  }

  const localVideo = await ensureLocalMediaFile(post.videoUrl);
  try {
    const probed = await probeMediaFile(localVideo.localPath).catch(() => ({ durationSec: 15 }));
    const durationSec =
      probed.durationSec > 0
        ? probed.durationSec
        : post.editRecipe
          ? Math.max(1, post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)
          : 15;
    const firstFlash = post.editRecipe?.fxEvents?.find((e) => e.type === "drop_flash");
    const candidates = await extractCoverCandidatesFromLocalMp4({
      localMp4Path: localVideo.localPath,
      durationSec,
      dropImpactRelSec: firstFlash?.timeSec,
      cleanSlug: `post-${post.id.slice(-8)}`,
    });

    const nextRecipe = post.editRecipe
      ? { ...post.editRecipe, coverCandidates: candidates }
      : {
          mode: "manual" as const,
          preset: "punchy" as const,
          colorGrade: "clean_natural" as const,
          masterStartSec: 0,
          masterEndSec: durationSec,
          audioHeadroomDb: -1.5,
          burnHookOverlay: false,
          segments: [],
          fxEvents: [],
          coverCandidates: candidates,
        };

    await db
      .update(socialPosts)
      .set({
        editRecipe: nextRecipe,
        thumbnailUrl: post.thumbnailUrl || candidates[1]?.url || candidates[0]?.url || null,
        updatedAt: new Date(),
      })
      .where(eq(socialPosts.id, post.id));

    return { candidates };
  } finally {
    if (localVideo.isTemporary && existsSync(localVideo.localPath)) {
      try {
        unlinkSync(localVideo.localPath);
      } catch {
        // ignore
      }
    }
  }
}

export async function setPostCoverFrameImpl(data: {
  postId: string;
  offsetSec: number;
  titleText?: string;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, userId)))
    .limit(1);
  const post = rows[0];
  if (!post || !post.videoUrl) {
    throw new Error("Post has no video to extract a cover frame from.");
  }

  const renderedCover = await renderCustomCoverFrame({
    videoStorageKeyOrPath: post.videoUrl,
    offsetSec: Math.max(0, data.offsetSec),
    titleText: data.titleText,
    outputSlug: `${post.title || "cover"}-${post.id.slice(-6)}`,
  });

  const baseDuration = post.editRecipe
    ? Math.max(1, post.editRecipe.masterEndSec - post.editRecipe.masterStartSec)
    : 15;
  const nextRecipe = post.editRecipe
    ? {
        ...post.editRecipe,
        coverOffsetSec: renderedCover.offsetSec,
        coverTitleText: data.titleText?.trim() || undefined,
      }
    : {
        mode: "manual" as const,
        preset: "punchy" as const,
        colorGrade: "clean_natural" as const,
        masterStartSec: 0,
        masterEndSec: baseDuration,
        audioHeadroomDb: -1.5,
        burnHookOverlay: false,
        segments: [],
        fxEvents: [],
        coverOffsetSec: renderedCover.offsetSec,
        coverTitleText: data.titleText?.trim() || undefined,
      };

  await db
    .update(socialPosts)
    .set({
      thumbnailUrl: renderedCover.url,
      editRecipe: nextRecipe,
      preFlightChecklist: {
        ...(post.preFlightChecklist ?? {
          highResExport: true,
          coverFrameSelected: true,
          audioSynced: true,
          linkInBioUpdated: false,
        }),
        coverFrameSelected: true,
      },
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  return {
    thumbnailUrl: renderedCover.url,
    coverOffsetSec: renderedCover.offsetSec,
  };
}

// ============================================================================
// 10. Release Rollout Tools, Smart Link Meta & 9:16 Promo Story Cards
// ============================================================================

export async function updateTrackReleaseMetaImpl(data: {
  catalogItemId: string;
  releaseDate?: string;
  artists?: string[];
  collaboratorHandles?: string[];
  isFreeDownload?: boolean;
  preSaveUrl?: string;
  spotify?: string;
  soundcloud?: string;
  youtubeMusic?: string;
  appleMusic?: string;
  youtube?: string;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(artistCatalogItems)
    .where(
      and(eq(artistCatalogItems.id, data.catalogItemId), eq(artistCatalogItems.userId, userId)),
    )
    .limit(1);
  const track = rows[0];
  if (!track) {
    throw new Error("Track not found in catalog.");
  }

  const nextLinks = { ...(track.streamingLinks ?? {}) };
  if (data.preSaveUrl !== undefined) nextLinks.preSaveUrl = data.preSaveUrl.trim() || undefined;
  if (data.spotify !== undefined) nextLinks.spotify = data.spotify.trim() || undefined;
  if (data.soundcloud !== undefined) nextLinks.soundcloud = data.soundcloud.trim() || undefined;
  if (data.youtubeMusic !== undefined)
    nextLinks.youtubeMusic = data.youtubeMusic.trim() || undefined;
  if (data.appleMusic !== undefined) nextLinks.appleMusic = data.appleMusic.trim() || undefined;
  if (data.youtube !== undefined) nextLinks.youtube = data.youtube.trim() || undefined;

  const updates: Partial<typeof artistCatalogItems.$inferInsert> = {
    streamingLinks: nextLinks,
    updatedAt: new Date(),
  };

  if (data.releaseDate !== undefined) {
    const parsed = new Date(data.releaseDate);
    if (!Number.isNaN(parsed.getTime())) {
      updates.releaseDate = parsed;
    }
  }
  if (data.artists !== undefined) {
    const cleaned = data.artists.map((a) => a.trim()).filter(Boolean);
    updates.artists = cleaned.length > 0 ? cleaned : ["LIL SBD"];
  }
  if (data.collaboratorHandles !== undefined) {
    updates.collaboratorHandles = normalizeCollaboratorHandles(data.collaboratorHandles);
  }
  if (data.isFreeDownload !== undefined) {
    updates.isFreeDownload = data.isFreeDownload;
  }

  const [updated] = await db
    .update(artistCatalogItems)
    .set(updates)
    .where(eq(artistCatalogItems.id, track.id))
    .returning();

  return { track: updated! };
}

export async function toggleCampaignChecklistItemImpl(data: {
  campaignId: string;
  itemId: string;
  completed: boolean;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const rows = await db
    .select()
    .from(releaseCampaigns)
    .where(and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, userId)))
    .limit(1);
  const campaign = rows[0];
  if (!campaign) {
    throw new Error("Campaign not found.");
  }

  const nextChecklist = (campaign.checklist ?? []).map((item) =>
    item.id === data.itemId ? { ...item, completed: data.completed } : item,
  );

  await db
    .update(releaseCampaigns)
    .set({ checklist: nextChecklist, updatedAt: new Date() })
    .where(eq(releaseCampaigns.id, campaign.id));

  return { checklist: nextChecklist };
}

export async function updateCampaignStatusImpl(data: {
  campaignId: string;
  status: "planning" | "active" | "completed";
}) {
  const session = await requireSessionImpl();
  await db
    .update(releaseCampaigns)
    .set({ status: data.status, updatedAt: new Date() })
    .where(
      and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, session.user.id)),
    );
  return { ok: true };
}

export async function generatePromoStoryCardImpl(data: {
  catalogItemId: string;
  campaignId?: string | null;
  badgeText?: string;
  footerText?: string;
  themeVariant?: PromoStoryTheme;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const userId = session.user.id;
  const workspaceId = workspace.id;

  const [trackRows, profileRows] = await Promise.all([
    db
      .select()
      .from(artistCatalogItems)
      .where(
        and(eq(artistCatalogItems.id, data.catalogItemId), eq(artistCatalogItems.userId, userId)),
      )
      .limit(1),
    db
      .select()
      .from(artistProfiles)
      .where(eq(artistProfiles.workspaceId, workspaceId))
      .limit(1),
  ]);

  const track = trackRows[0];
  if (!track) {
    throw new Error("Select a valid track to generate a Promo Story Card.");
  }
  const profile = profileRows[0];

  const isFree = isFreeDownloadBootleg(track);
  const phase = computeReleasePhase(track.releaseDate, new Date(), isFree);
  const resolvedBadge = data.badgeText?.trim() || phase.badgeSuggestion;
  const bioLink = profile?.defaultBioLink?.trim() || "";
  const rawLink = bioLink
    ? resolvePrimaryTrackLink(track, bioLink)
    : track.streamingLinks?.spotify ||
      track.streamingLinks?.soundcloud ||
      track.streamingLinks?.appleMusic ||
      track.streamingLinks?.youtube ||
      "";
  const cleanDisplayLink = rawLink.replace(/^https?:\/\//i, "");
  const resolvedFooter = data.footerText?.trim() || cleanDisplayLink;
  const stageName = profile?.stageName?.trim() || workspace.name || "Artist";
  const genreLabel = track.genreTag?.trim() || profile?.genre?.trim() || workspace.primaryGenre || "";

  const rendered = await renderPromoStoryCard({
    title: track.title,
    artists: track.artists && track.artists.length > 0 ? track.artists : [stageName],
    bpm: track.audioAnalysis?.bpm ? Math.round(track.audioAnalysis.bpm) : track.bpm,
    genreLabel,
    brandWordmark: stageName,
    badgeText: resolvedBadge,
    footerText: resolvedFooter,
    artworkUrl: track.artworkUrl,
    themeVariant: data.themeVariant ?? "dark_purple",
    outputSlug: `${track.slug || track.title}-${resolvedBadge.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  });

  const asset = {
    id: `story-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    url: rendered.publicUrl,
    storageKey: rendered.storageKey,
    badgeText: rendered.badgeText,
    themeVariant: rendered.themeVariant,
    createdAt: new Date().toISOString(),
  };

  if (data.campaignId) {
    const campRows = await db
      .select()
      .from(releaseCampaigns)
      .where(and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, userId)))
      .limit(1);
    const camp = campRows[0];
    if (camp) {
      const nextAssets = [asset, ...(camp.storyAssets ?? [])].slice(0, 12);
      await db
        .update(releaseCampaigns)
        .set({ storyAssets: nextAssets, updatedAt: new Date() })
        .where(eq(releaseCampaigns.id, camp.id));
    }
  }

  return {
    asset,
    width: rendered.width,
    height: rendered.height,
    sizeBytes: rendered.sizeBytes,
  };
}

export async function publishPromoStoryToInstagramImpl(data: {
  imageUrl: string;
  title?: string;
  catalogItemId?: string | null;
  campaignId?: string | null;
  storyAssetId?: string | null;
  scheduledFor?: string | null;
}) {
  const session = await requireSessionImpl();
  const userId = session.user.id;

  const connRows = await db
    .select()
    .from(socialConnections)
    .where(
      and(
        eq(socialConnections.userId, userId),
        eq(socialConnections.platform, "instagram_reels"),
      ),
    )
    .limit(1);
  const igConn = connRows[0];
  if (!igConn) {
    throw new Error("Connect your Instagram Business account in Settings before publishing Stories.");
  }

  // Scheduled IG Story -> create an approved Autopilot post targeting instagram_story
  if (data.scheduledFor) {
    const scheduledDate = new Date(data.scheduledFor);
    if (Number.isNaN(scheduledDate.getTime())) {
      throw new Error("Invalid schedule date for Instagram Story.");
    }
    const postId = `story-post-${userId}-${Date.now()}`;
    await db.insert(socialPosts).values({
      id: postId,
      userId,
      campaignId: data.campaignId ?? null,
      catalogItemId: data.catalogItemId ?? null,
      title: data.title?.trim() || "IG Promo Story Card",
      status: "ready",
      reviewStatus: "approved",
      editMode: "manual",
      platforms: ["instagram_story"],
      pillar: "release_promo",
      scheduledFor: scheduledDate,
      thumbnailUrl: data.imageUrl,
      autoPublish: true,
      platformDeliveries: {
        instagram_story: {
          status: "scheduled",
          updatedAt: new Date().toISOString(),
        },
      },
      onScreenHookEn: "",
      onScreenHookFr: "",
      captionEn: "",
      captionFr: "",
      ctaEn: "",
      ctaFr: "",
      hashtags: [],
      shotList: [],
    });

    ensureBackgroundWorkerRunning();
    return {
      mode: "scheduled" as const,
      postId,
      scheduledFor: scheduledDate.toISOString(),
    };
  }

  // Immediate IG Story Publish
  const delivery = await publishImageToInstagramStory(data.imageUrl, igConn);

  // Record delivery status on campaign storyAsset if linked
  if (data.campaignId && data.storyAssetId) {
    const campRows = await db
      .select()
      .from(releaseCampaigns)
      .where(and(eq(releaseCampaigns.id, data.campaignId), eq(releaseCampaigns.userId, userId)))
      .limit(1);
    const camp = campRows[0];
    if (camp) {
      const updatedAssets = (camp.storyAssets ?? []).map((a) =>
        a.id === data.storyAssetId ? { ...a, igDelivery: delivery } : a,
      );
      await db
        .update(releaseCampaigns)
        .set({ storyAssets: updatedAssets, updatedAt: new Date() })
        .where(eq(releaseCampaigns.id, camp.id));
    }
  }

  return {
    mode: "published" as const,
    delivery,
  };
}

// ============================================================================
// 11. Phase 3 — Notifications, Approval Links, Analytics, Bulk Queue/Vault & PLG
// ============================================================================

export async function markNotificationReadImpl(data: { notificationId?: string; markAll?: boolean }) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  if (data.markAll) {
    return markAllNotificationsRead(session.user.id, workspace.id);
  }
  if (data.notificationId) {
    return markNotificationRead(session.user.id, data.notificationId);
  }
  return { ok: true };
}

export async function bulkShiftAutopilotQueueImpl(data: { shiftDays: number }) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const shiftDays = Math.max(-30, Math.min(30, Math.round(data.shiftDays)));
  if (shiftDays === 0) return { shiftedCount: 0 };

  const queued = await db
    .select({
      id: socialPosts.id,
      scheduledFor: socialPosts.scheduledFor,
      reviewStatus: socialPosts.reviewStatus,
      autoPublish: socialPosts.autoPublish,
    })
    .from(socialPosts)
    .where(
      and(
        eq(socialPosts.userId, session.user.id),
        eq(socialPosts.workspaceId, workspace.id),
        ne(socialPosts.status, "posted"),
      ),
    );

  const shiftMs = shiftDays * 86_400_000;
  const now = new Date();
  const targets = queued.filter(
    (post) => post.scheduledFor && (post.reviewStatus === "approved" || post.autoPublish),
  );
  await Promise.all(
    targets.map((post) =>
      db
        .update(socialPosts)
        .set({
          scheduledFor: new Date(new Date(post.scheduledFor!).getTime() + shiftMs),
          updatedAt: now,
        })
        .where(eq(socialPosts.id, post.id)),
    ),
  );
  const shiftedCount = targets.length;

  emitWorkspaceEvent({
    type: "post.updated",
    userId: session.user.id,
    workspaceId: workspace.id,
    payload: { action: "bulk_shift", shiftDays, shiftedCount },
  });

  return { shiftedCount };
}

export async function bulkUpdateBrollClipsImpl(data: {
  clipIds: string[];
  addTag?: BrollVibeTag;
  energyLevel?: BrollEnergyLevel;
  deleteAll?: boolean;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const uniqueIds = Array.from(new Set(data.clipIds.filter(Boolean))).slice(0, 100);
  if (uniqueIds.length === 0) return { affectedCount: 0 };

  const targets = await db
    .select()
    .from(socialBrollClips)
    .where(
      and(
        eq(socialBrollClips.userId, session.user.id),
        eq(socialBrollClips.workspaceId, workspace.id),
        inArray(socialBrollClips.id, uniqueIds),
      ),
    );

  if (targets.length === 0) return { affectedCount: 0 };

  if (data.deleteAll) {
    await db
      .delete(socialBrollClips)
      .where(
        and(
          inArray(
            socialBrollClips.id,
            targets.map((c) => c.id),
          ),
          eq(socialBrollClips.userId, session.user.id),
        ),
      );
    return { affectedCount: targets.length };
  }

  const now = new Date();
  await Promise.all(
    targets.map((clip) => {
      const nextTags = data.addTag
        ? Array.from(new Set([...(clip.tags ?? []), data.addTag]))
        : clip.tags;
      return db
        .update(socialBrollClips)
        .set({
          ...(data.addTag ? { tags: nextTags } : {}),
          ...(data.energyLevel ? { energyLevel: data.energyLevel } : {}),
          updatedAt: now,
        })
        .where(and(eq(socialBrollClips.id, clip.id), eq(socialBrollClips.userId, session.user.id)));
    }),
  );

  return { affectedCount: targets.length };
}

export async function createReviewLinkImpl(data: {
  postId: string;
  label?: string;
  allowApproval?: boolean;
  expiresInDays?: number;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return createReviewLink({
    userId: session.user.id,
    workspaceId: workspace.id,
    postId: data.postId,
    label: data.label,
    allowApproval: data.allowApproval,
    expiresInDays: data.expiresInDays,
  });
}

export async function revokeReviewLinkImpl(data: { linkId: string }) {
  const { session } = await requireWorkspaceSessionImpl();
  return revokeReviewLink(session.user.id, data.linkId);
}

export async function getPublicReviewLinkImpl(data: { token: string }) {
  return getPublicReviewByToken(data.token);
}

export async function submitPublicReviewCommentImpl(data: {
  token: string;
  authorName: string;
  body: string;
  timestampSec?: number | null;
  decision?: "comment" | "approved" | "changes_requested";
}) {
  return submitPublicReviewComment(data);
}

export async function getAnalyticsGrowthDashboardImpl() {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  const [analytics, reviewLinksList, referral] = await Promise.all([
    getWorkspaceAnalyticsSummary(session.user.id, workspace.id),
    listWorkspaceReviewLinks(session.user.id, workspace.id),
    getOrCreateReferralCode({
      organizationId: organization.id,
      ownerUserId: session.user.id,
      slugHint: workspace.slug || organization.slug,
    }),
  ]);
  return { analytics, reviewLinks: reviewLinksList, referral };
}

export async function recordManualPostMetricsImpl(data: {
  postId: string;
  platform: SocialPlatform;
  views: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  downstreamClicks?: number;
  completionRatePct?: number | null;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const [owned] = await db
    .select({ id: socialPosts.id })
    .from(socialPosts)
    .where(and(eq(socialPosts.id, data.postId), eq(socialPosts.userId, session.user.id)))
    .limit(1);
  if (!owned) {
    throw new Error("Post not found");
  }
  return recordPostMetricsSnapshot({
    userId: session.user.id,
    workspaceId: workspace.id,
    postId: data.postId,
    platform: data.platform,
    views: data.views,
    likes: data.likes,
    comments: data.comments,
    shares: data.shares,
    saves: data.saves,
    downstreamClicks: data.downstreamClicks,
    completionRatePct: data.completionRatePct,
  });
}

export async function syncWorkspaceAnalyticsImpl() {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return syncWorkspaceAnalyticsSnapshots(session.user.id, workspace.id);
}

export async function createGrowthExperimentImpl(data: {
  title: string;
  hypothesis: string;
  variable: "pacing_preset" | "content_mode" | "hook_style" | "cta_type" | "platform_focus";
  controlValue: string;
  challengerValue: string;
  targetPlatform?: SocialPlatform | null;
  targetSamplePosts?: number;
  targetMinViews?: number;
  activateImmediately?: boolean;
  source?: "auto_director" | "weekly_ai_sync" | "manual";
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return createGrowthExperiment({
    userId: session.user.id,
    workspaceId: workspace.id,
    ...data,
  });
}

export async function updateGrowthExperimentStatusImpl(data: {
  experimentId: string;
  status:
    | "active"
    | "queued"
    | "completed_winner"
    | "completed_inconclusive"
    | "retired_guardrail"
    | "archived";
  resultSummary?: string;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return updateGrowthExperimentStatus({
    userId: session.user.id,
    workspaceId: workspace.id,
    ...data,
  });
}

export async function updateFeatureIdeaStatusImpl(data: {
  ideaId: string;
  status: "backlog" | "planned" | "shipped" | "dismissed";
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return updateFeatureIdeaStatus({
    userId: session.user.id,
    workspaceId: workspace.id,
    ...data,
  });
}

export async function updateDirectorConfigImpl(data: {
  exploreRatioPct?: number;
  minSamplePosts?: number;
  minViewsThreshold?: number;
  preferredPreset?: EditPreset | null;
  preferredContentMode?: ContentMode | null;
  preferredHookStyle?:
    | "curiosity"
    | "contrarian"
    | "tutorial"
    | "pov"
    | "showcase"
    | "direct_drop"
    | "story"
    | "other"
    | null;
  preferredCtaType?:
    | "bio_link"
    | "stream_now"
    | "pre_save"
    | "free_download"
    | "comment_prompt"
    | "follow"
    | "none"
    | null;
  directorNotes?: string;
  unretireVariant?: {
    variable: "pacing_preset" | "content_mode" | "hook_style" | "cta_type" | "platform_focus";
    value: string;
  };
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return updateDirectorConfig({
    userId: session.user.id,
    workspaceId: workspace.id,
    ...data,
  });
}

export async function applyWeeklyAiSyncImpl(data: {
  rawAiResponse: string;
  payload: WeeklyAiSyncPayload;
  activateFirstExperiment?: boolean;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  return applyWeeklyAiSyncImport({
    userId: session.user.id,
    workspaceId: workspace.id,
    rawAiResponse: data.rawAiResponse,
    payload: data.payload,
    activateFirstExperiment: data.activateFirstExperiment,
  });
}

// ============================================================================
// 12. Phase 4 — Stripe Billing, Developer API Keys, Webhooks & Compliance Export
// ============================================================================

export async function getDeveloperBillingPanelImpl() {
  const { organization, workspace } = await requireWorkspaceSessionImpl();
  const [keys, webhooks, auditTrail] = await Promise.all([
    listWorkspaceApiKeys(workspace.id),
    listOutboundWebhooks(workspace.id),
    listWorkspaceAuditLogs(workspace.id, 30),
  ]);
  return {
    stripeConfigured: isStripeConfigured(),
    hasStripeCustomer: Boolean(organization.stripeCustomerId),
    planTier: organization.planTier,
    subscriptionStatus: organization.subscriptionStatus,
    apiKeys: keys,
    webhooks,
    auditTrail,
  };
}

export async function createStripeCheckoutImpl(data: { planTier: PaidPlanTier }) {
  const { session, organization } = await requireWorkspaceSessionImpl();
  return createStripeCheckoutSession({
    organizationId: organization.id,
    userId: session.user.id,
    userEmail: session.user.email,
    planTier: data.planTier,
    stripeCustomerId: organization.stripeCustomerId,
  });
}

export async function createStripePortalImpl() {
  const { organization } = await requireWorkspaceSessionImpl();
  if (!organization.stripeCustomerId) {
    throw new Error("No active Stripe billing profile found for this organization yet.");
  }
  return createStripeBillingPortalSession({
    stripeCustomerId: organization.stripeCustomerId,
  });
}

export async function createApiKeyImpl(data: {
  name: string;
  scopes: Array<"posts:read" | "posts:write" | "analytics:read" | "vault:read" | "webhooks:manage">;
  expiresInDays?: number | null;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  return createWorkspaceApiKey({
    organizationId: organization.id,
    workspaceId: workspace.id,
    userId: session.user.id,
    name: data.name,
    scopes: data.scopes,
    expiresInDays: data.expiresInDays,
  });
}

export async function revokeApiKeyImpl(data: { keyId: string }) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  return revokeWorkspaceApiKey({
    organizationId: organization.id,
    workspaceId: workspace.id,
    userId: session.user.id,
    keyId: data.keyId,
  });
}

export async function createOutboundWebhookImpl(data: {
  label: string;
  url: string;
  events: Array<
    "render.completed" | "render.failed" | "post.published" | "post.approved" | "review.commented"
  >;
}) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  return createOutboundWebhook({
    organizationId: organization.id,
    workspaceId: workspace.id,
    userId: session.user.id,
    label: data.label,
    url: data.url,
    events: data.events,
  });
}

export async function deleteOutboundWebhookImpl(data: { webhookId: string }) {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  return deleteOutboundWebhook({
    organizationId: organization.id,
    workspaceId: workspace.id,
    userId: session.user.id,
    webhookId: data.webhookId,
  });
}

export async function exportComplianceBundleImpl() {
  const { session, organization, workspace } = await requireWorkspaceSessionImpl();
  return exportWorkspaceComplianceBundle({
    organizationId: organization.id,
    workspaceId: workspace.id,
    actorUserId: session.user.id,
  });
}

// ============================================================================
// 13. Industry & Release Leverage — Track URL Auto-Import & DJ / Press Promo Kits
// ============================================================================

export async function importTrackLinksImpl(data: { url: string }) {
  await requireWorkspaceSessionImpl();
  return resolveTrackMetadataFromUrl(data.url);
}

export async function createPromoKitImpl(data: {
  catalogItemId: string;
  campaignId?: string | null;
  title?: string;
  pressNote?: string;
  requireFeedbackForDownload?: boolean;
  allowMasterDownload?: boolean;
  includeTeaserClips?: boolean;
  expiresInDays?: number;
}) {
  const { session, workspace } = await requireWorkspaceSessionImpl();
  const kit = await createPromoKit({
    userId: session.user.id,
    workspaceId: workspace.id,
    ...data,
  });
  return { ok: true, kit };
}

export async function revokePromoKitImpl(data: { kitId: string }) {
  const { session } = await requireWorkspaceSessionImpl();
  return revokePromoKit(session.user.id, data.kitId);
}

export async function getPublicPromoKitImpl(data: { token: string }) {
  return getPublicPromoKitByToken(data.token);
}

export async function submitPublicPromoKitFeedbackImpl(data: {
  token: string;
  recipientName: string;
  recipientEmail: string;
  affiliation?: string;
  rating: number;
  willSupport: boolean;
  favoriteDropLabel?: string | null;
  comment?: string;
}) {
  return submitPromoKitFeedback(data);
}
