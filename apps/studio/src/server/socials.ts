import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type {
  BrollEnergyLevel,
  BrollVibeTag,
  CampaignType,
  ColorGradePreset,
  ContentMode,
  ContentPillar,
  IdeaCategory,
  IdeaDifficulty,
  OrganizationKind,
  PerformanceRating,
  PlatformDeliveries,
  PostStatus,
  PublishablePlatform,
  SocialPlatform,
  WorkspaceKind,
} from "@lilsbd/db/schema";

// ============================================================================
// 1. Auth & Session Status
// ============================================================================

export const getAuthSessionServerFn = createServerFn({ method: "GET" }).handler(async () => {
  const { getAuthSessionImpl } = await import("./socials.server");
  return getAuthSessionImpl();
});

// ============================================================================
// 2. Full Studio Dashboard Loader
// ============================================================================

export const getStudioDashboardServerFn = createServerFn({ method: "GET" }).handler(async () => {
  const { getStudioDashboardImpl } = await import("./socials.server");
  return getStudioDashboardImpl();
});

// ============================================================================
// 2B. Multi-Tenant Workspaces & Guided Onboarding
// ============================================================================

export const createWorkspaceServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1).max(80),
      kind: z.enum(["artist", "creator", "label_roster"]).optional(),
      primaryGenre: z.string().max(80).optional(),
      brandVoice: z.string().max(400).optional(),
      defaultContentMode: z.enum(["music", "creator_brand"]).optional(),
      defaultBioLink: z.string().max(240).optional(),
      organizationKind: z.enum(["solo_artist", "label", "agency"]).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createWorkspaceImpl } = await import("./socials.server");
    return createWorkspaceImpl({
      ...data,
      kind: data.kind as WorkspaceKind | undefined,
      defaultContentMode: data.defaultContentMode as ContentMode | undefined,
      organizationKind: data.organizationKind as OrganizationKind | undefined,
    });
  });

export const switchWorkspaceServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ workspaceId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { switchWorkspaceImpl } = await import("./socials.server");
    return switchWorkspaceImpl(data);
  });

export const completeOnboardingServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      stageName: z.string().min(1).max(80),
      genre: z.string().min(1).max(80),
      tagline: z.string().max(240).optional(),
      brandVoice: z.string().max(400).optional(),
      defaultBioLink: z.string().max(240).optional(),
      defaultContentMode: z.enum(["music", "creator_brand"]).optional(),
      organizationKind: z.enum(["solo_artist", "label", "agency"]).optional(),
      timezone: z.string().max(80).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { completeOnboardingImpl } = await import("./socials.server");
    return completeOnboardingImpl({
      ...data,
      defaultContentMode: data.defaultContentMode as ContentMode | undefined,
      organizationKind: data.organizationKind as OrganizationKind | undefined,
    });
  });

// ============================================================================
// 3. Producer Profile, Connected Social Accounts & Catalog Mutations
// ============================================================================

const updateProfileSchema = z.object({
  stageName: z.string().min(1),
  genre: z.string().min(1),
  tagline: z.string(),
  brandVoice: z.string().max(500).optional(),
  defaultContentMode: z.enum(["music", "creator_brand"]).optional(),
  primaryLanguage: z.enum(["en", "fr", "bilingual"]),
  defaultBioLink: z.string(),
  weeklyPostTarget: z.number().int().min(1).max(21),
  targetPlatforms: z
    .array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"]))
    .optional(),
  timezone: z.string().optional(),
  cadenceDays: z.array(z.number().int().min(0).max(6)).optional(),
  cadenceTime: z.string().optional(),
  avoidConsecutiveTrack: z.boolean().optional(),
  fullAutopilot: z.boolean().optional(),
  defaultEditPreset: z.enum(["subtle", "punchy", "hard"]).optional(),
  defaultColorGrade: z
    .enum(["clean_natural", "midnight_purple", "club_tungsten", "raw_hard"])
    .optional(),
  burnHookOverlay: z.boolean().optional(),
  autoFirstComment: z.boolean().optional(),
  audioHeadroomDb: z.number().min(-6).max(0).optional(),
  rawRetentionDays: z.number().int().min(1).max(90).optional(),
  renderedRetentionDays: z.number().int().min(7).max(3650).optional(),
  storageCapGb: z.number().int().min(1).max(2000).optional(),
  geminiModel: z.string().optional(),
  discordWebhookUrl: z.string().optional(),
});

export const updateArtistProfileServerFn = createServerFn({ method: "POST" })
  .validator(updateProfileSchema)
  .handler(async ({ data }) => {
    const { updateArtistProfileImpl } = await import("./socials.server");
    return updateArtistProfileImpl({
      ...data,
      targetPlatforms: data.targetPlatforms as SocialPlatform[] | undefined,
      defaultColorGrade: data.defaultColorGrade as ColorGradePreset | undefined,
    });
  });

export const testDiscordWebhookServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      webhookUrl: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { testDiscordWebhookImpl } = await import("./socials.server");
    return testDiscordWebhookImpl(data);
  });

export const sendWeeklyDigestNowServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      webhookUrl: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { sendWeeklyDigestNowImpl } = await import("./socials.server");
    return sendWeeklyDigestNowImpl(data);
  });

export const createAutopilotDraftServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().nullable().optional(),
      contentMode: z.enum(["music", "creator_brand"]).optional(),
      creatorNotes: z.string().max(600).optional(),
      useAiCopy: z.boolean().optional(),
      title: z.string().optional(),
      videoUrl: z.string().min(1),
      videoFileName: z.string().nullable().optional(),
      videoSizeBytes: z.number().int().nullable().optional(),
      caption: z.string().optional(),
      hashtags: z.array(z.string()).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
      editMode: z.enum(["single_take", "multi_take", "manual"]).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createAutopilotDraftImpl } = await import("./socials.server");
    return createAutopilotDraftImpl({
      ...data,
      contentMode: data.contentMode as ContentMode | undefined,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

export const approveReviewPostServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string(),
      scheduledFor: z.string().nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { approveReviewPostImpl } = await import("./socials.server");
    return approveReviewPostImpl(data);
  });

export const approveAllReviewPostsServerFn = createServerFn({ method: "POST" }).handler(
  async () => {
    const { approveAllReviewPostsImpl } = await import("./socials.server");
    return approveAllReviewPostsImpl();
  },
);

export const updateReviewPostServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string(),
      title: z.string().optional(),
      caption: z.string().optional(),
      onScreenHook: z.string().optional(),
      hashtags: z.array(z.string()).optional(),
      platformCopy: z
        .object({
          youtube_shorts: z
            .object({
              title: z.string().max(100).optional(),
              description: z.string().max(900).optional(),
            })
            .optional(),
          instagram_reels: z
            .object({
              caption: z.string().max(600).optional(),
              hashtags: z.array(z.string()).optional(),
            })
            .optional(),
          tiktok: z
            .object({
              caption: z.string().max(400).optional(),
              hashtags: z.array(z.string()).optional(),
            })
            .optional(),
        })
        .optional(),
      autoFirstComment: z.boolean().optional(),
      firstCommentText: z.string().max(400).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
      catalogItemId: z.string().nullable().optional(),
      scheduledFor: z.string().nullable().optional(),
      reviewStatus: z.enum(["needs_review", "approved"]).optional(),
      autoPublish: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updateReviewPostImpl } = await import("./socials.server");
    return updateReviewPostImpl({
      ...data,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

export const rebalanceAutopilotQueueServerFn = createServerFn({ method: "POST" }).handler(
  async () => {
    const { rebalanceAutopilotQueueImpl } = await import("./socials.server");
    return rebalanceAutopilotQueueImpl();
  },
);

export const retryFailedPublishServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ postId: z.string() }))
  .handler(async ({ data }) => {
    const { retryFailedPublishImpl } = await import("./socials.server");
    return retryFailedPublishImpl(data);
  });

const rawClipInputSchema = z.object({
  storageKey: z.string().min(1),
  fileName: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  durationSec: z.number().nullable().optional(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  fps: z.number().nullable().optional(),
  detectedOffsetSec: z.number().min(0).nullable().optional(),
  syncConfidence: z.number().min(0).max(1).nullable().optional(),
});

export const createAutoEditPostServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      existingPostId: z.string().min(1).optional(),
      rawClip: rawClipInputSchema.optional(),
      rawClips: z.array(rawClipInputSchema).min(1).max(6).optional(),
      preset: z.enum(["subtle", "punchy", "hard"]).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
      burnHookOverlay: z.boolean().optional(),
      hookOverlayText: z.string().optional(),
      fullAutopilot: z.boolean().optional(),
      overrideMasterStartSec: z.number().min(0).optional(),
      overrideDurationSec: z.number().min(3).max(45).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createAutoEditPostImpl } = await import("./socials.server");
    return createAutoEditPostImpl({
      ...data,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

export const createContentPackServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      rawClips: z.array(rawClipInputSchema).min(1).max(6),
      packCount: z.union([z.literal("auto"), z.number().int().min(2).max(8)]).default("auto"),
      preset: z.enum(["subtle", "punchy", "hard"]).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
      burnHookOverlay: z.boolean().optional(),
      hookOverlayText: z.string().optional(),
      fullAutopilot: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createContentPackImpl } = await import("./socials.server");
    return createContentPackImpl({
      ...data,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

export const previewSyncRawClipsServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      clips: z
        .array(
          z.object({
            storageKey: z.string().min(1),
            durationSec: z.number().nullable().optional(),
          }),
        )
        .min(1)
        .max(6),
    }),
  )
  .handler(async ({ data }) => {
    const { previewSyncRawClipsImpl } = await import("./socials.server");
    return previewSyncRawClipsImpl(data);
  });

export const rerenderPostServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string().min(1),
      preset: z.enum(["subtle", "punchy", "hard"]).optional(),
      colorGrade: z
        .enum(["clean_natural", "midnight_purple", "club_tungsten", "raw_hard"])
        .optional(),
      overrideOffsetSec: z.number().optional(),
      overrideClipOffsets: z.record(z.string(), z.number().min(0).max(3600)).optional(),
      overrideMasterStartSec: z.number().optional(),
      overrideDurationSec: z.number().min(3).max(45).optional(),
      audioHeadroomDb: z.number().min(-6).max(0).optional(),
      burnHookOverlay: z.boolean().optional(),
      hookOverlayText: z.string().optional(),
      forceResync: z.boolean().optional(),
      variationSeed: z.number().int().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { rerenderPostImpl } = await import("./socials.server");
    return rerenderPostImpl(data);
  });

export const rerollPostCopyServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ postId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { rerollPostCopyImpl } = await import("./socials.server");
    return rerollPostCopyImpl(data);
  });

export const rerollPostEditServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ postId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { rerollPostEditImpl } = await import("./socials.server");
    return rerollPostEditImpl(data);
  });

export const runMediaCleanupNowServerFn = createServerFn({ method: "POST" }).handler(async () => {
  const { runMediaCleanupNowImpl } = await import("./socials.server");
  return runMediaCleanupNowImpl();
});

export const listStoredMediaServerFn = createServerFn({ method: "GET" }).handler(async () => {
  const { listStoredMediaImpl } = await import("./socials.server");
  return listStoredMediaImpl();
});

export const deleteStoredMediaServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      storageKeys: z.array(z.string().min(1)).min(1).max(100),
    }),
  )
  .handler(async ({ data }) => {
    const { deleteStoredMediaImpl } = await import("./socials.server");
    return deleteStoredMediaImpl(data);
  });

const readinessProbeIdEnum = z.enum([
  "database",
  "ffmpeg",
  "media_storage",
  "gemini_ai",
  "public_url",
  "discord_webhook",
  "cron_secret",
  "social_channels",
]);

export const runReadinessProbesServerFn = createServerFn({ method: "POST" })
  .validator(
    z
      .object({
        probeIds: z.array(readinessProbeIdEnum).optional(),
      })
      .optional(),
  )
  .handler(async ({ data }) => {
    const { runReadinessProbesImpl } = await import("./socials.server");
    return runReadinessProbesImpl(data);
  });

const upsertSocialConnectionSchema = z.object({
  platform: z.enum(["instagram_reels", "tiktok", "youtube_shorts"]),
  accountName: z.string().min(1),
  externalAccountId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().optional(),
  metadata: z
    .object({
      tiktokPostMode: z.enum(["inbox", "direct"]).optional(),
      tiktokPrivacyLevel: z
        .enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"])
        .optional(),
      youtubePrivacy: z.enum(["public", "unlisted", "private"]).optional(),
      igPageId: z.string().optional(),
    })
    .optional(),
});

export const upsertSocialConnectionServerFn = createServerFn({ method: "POST" })
  .validator(upsertSocialConnectionSchema)
  .handler(async ({ data }) => {
    const { upsertSocialConnectionImpl } = await import("./socials.server");
    return upsertSocialConnectionImpl({
      ...data,
      platform: data.platform as PublishablePlatform,
    });
  });

export const disconnectSocialAccountServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      platform: z.enum(["instagram_reels", "tiktok", "youtube_shorts"]),
    }),
  )
  .handler(async ({ data }) => {
    const { disconnectSocialAccountImpl } = await import("./socials.server");
    return disconnectSocialAccountImpl({
      platform: data.platform as PublishablePlatform,
    });
  });

export const testSocialConnectionServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      platform: z.enum(["instagram_reels", "tiktok", "youtube_shorts"]),
    }),
  )
  .handler(async ({ data }) => {
    const { testSocialConnectionImpl } = await import("./socials.server");
    return testSocialConnectionImpl({
      platform: data.platform as PublishablePlatform,
    });
  });

export const syncLilSbdCatalogServerFn = createServerFn({ method: "POST" }).handler(async () => {
  const { syncLilSbdCatalogImpl } = await import("./socials.server");
  return syncLilSbdCatalogImpl();
});

const upsertCatalogItemSchema = z.object({
  id: z.string().optional(),
  type: z.enum(["track", "ep", "course_lesson", "lead_magnet"]),
  title: z.string().min(1),
  albumOrChapter: z.string().optional(),
  releaseDate: z.string(),
  artworkUrl: z.string().optional(),
  audioPreviewUrl: z.string().optional(),
  masterAudioPath: z.string().optional(),
  bpm: z.number().int().min(60).max(350).default(200),
  keySignature: z.string().default("F Minor"),
  genreTag: z.string().default("Uptempo Hardcore"),
  description: z.string().optional(),
  artists: z.array(z.string()).optional(),
  collaboratorHandles: z.array(z.string()).optional(),
  isFreeDownload: z.boolean().optional(),
  streamingLinks: z
    .object({
      spotify: z.string().optional(),
      soundcloud: z.string().optional(),
      youtubeMusic: z.string().optional(),
      appleMusic: z.string().optional(),
      youtube: z.string().optional(),
      preSaveUrl: z.string().optional(),
      courseUrl: z.string().optional(),
      customUrl: z.string().optional(),
    })
    .default({}),
});

export const upsertCatalogItemServerFn = createServerFn({ method: "POST" })
  .validator(upsertCatalogItemSchema)
  .handler(async ({ data }) => {
    const { upsertCatalogItemImpl } = await import("./socials.server");
    return upsertCatalogItemImpl(data);
  });

export const analyzeCatalogTrackServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string(),
      runImmediately: z.boolean().default(true),
    }),
  )
  .handler(async ({ data }) => {
    const { analyzeCatalogTrackImpl } = await import("./socials.server");
    return analyzeCatalogTrackImpl(data);
  });

export const analyzeAllCatalogTracksServerFn = createServerFn({ method: "POST" })
  .validator(
    z
      .object({
        forceReanalyze: z.boolean().optional(),
      })
      .optional(),
  )
  .handler(async ({ data }) => {
    const { analyzeAllCatalogTracksImpl } = await import("./socials.server");
    return analyzeAllCatalogTracksImpl(data);
  });

export const updateTrackAudioMetadataServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      bpm: z.number().int().min(60).max(350).optional(),
      bpmLocked: z.boolean().optional(),
      addMarker: z
        .object({
          kind: z.enum(["drop", "highlight", "kick_switch", "kickroll"]),
          dropImpactSec: z.number().min(0).max(3600),
          label: z.string().max(48).optional(),
        })
        .optional(),
      removeMarkerIndex: z.number().int().min(0).optional(),
      removeMarkerId: z.string().optional(),
      promotePreDropId: z.string().optional(),
      promotePreDropIndex: z.number().int().min(0).optional(),
      removePreDropId: z.string().optional(),
      removePreDropIndex: z.number().int().min(0).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updateTrackAudioMetadataImpl } = await import("./socials.server");
    return updateTrackAudioMetadataImpl(data);
  });

export const getBackgroundJobsServerFn = createServerFn({ method: "GET" }).handler(async () => {
  const { getBackgroundJobsImpl } = await import("./socials.server");
  return getBackgroundJobsImpl();
});

export const deleteCatalogItemServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteCatalogItemImpl } = await import("./socials.server");
    return deleteCatalogItemImpl(data);
  });

// ============================================================================
// 4. Social Post CRUD, Auto-Scheduling & Direct Publishing
// ============================================================================

const upsertSocialPostSchema = z.object({
  id: z.string().optional(),
  campaignId: z.string().nullable().optional(),
  catalogItemId: z.string().nullable().optional(),
  templateId: z.string().nullable().optional(),
  title: z.string().min(1),
  status: z.enum(["idea", "filming", "editing", "ready", "posted"]),
  platforms: z.array(
    z.enum([
      "instagram_reels",
      "instagram_carousel",
      "instagram_story",
      "tiktok",
      "youtube_shorts",
    ]),
  ),
  pillar: z.enum([
    "drop_showcase",
    "sound_design_tutorial",
    "behind_the_scenes",
    "meme_relatable",
    "course_funnel",
    "release_promo",
  ]),
  scheduledFor: z.string().nullable().optional(),
  videoUrl: z.string().nullable().optional(),
  videoFileName: z.string().nullable().optional(),
  videoSizeBytes: z.number().int().nullable().optional(),
  autoPublish: z.boolean().default(false),
  platformDeliveries: z.record(z.string(), z.any()).optional(),
  onScreenHookEn: z.string().default(""),
  onScreenHookFr: z.string().default(""),
  hookVariantsEn: z
    .object({
      curiosity: z.string().optional(),
      contrarian: z.string().optional(),
      tutorial: z.string().optional(),
      pov: z.string().optional(),
      showcase: z.string().optional(),
    })
    .optional(),
  hookVariantsFr: z
    .object({
      curiosity: z.string().optional(),
      contrarian: z.string().optional(),
      tutorial: z.string().optional(),
      pov: z.string().optional(),
      showcase: z.string().optional(),
    })
    .optional(),
  shotList: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        completed: z.boolean(),
      }),
    )
    .default([]),
  audioTimestamp: z.string().nullable().optional(),
  captionEn: z.string().default(""),
  captionFr: z.string().default(""),
  ctaEn: z.string().default(""),
  ctaFr: z.string().default(""),
  hashtags: z.array(z.string()).default([]),
  preFlightChecklist: z
    .object({
      highResExport: z.boolean(),
      coverFrameSelected: z.boolean(),
      audioSynced: z.boolean(),
      linkInBioUpdated: z.boolean(),
    })
    .optional(),
  publishedUrl: z.string().nullable().optional(),
  views: z.number().int().min(0).default(0),
  likes: z.number().int().min(0).default(0),
  saves: z.number().int().min(0).default(0),
  shares: z.number().int().min(0).default(0),
  comments: z.number().int().min(0).default(0),
  performanceRating: z
    .enum(["viral", "above_average", "average", "underperformed"])
    .nullable()
    .optional(),
  retrospectiveNotes: z.string().nullable().optional(),
});

export const upsertSocialPostServerFn = createServerFn({ method: "POST" })
  .validator(upsertSocialPostSchema)
  .handler(async ({ data }) => {
    const { upsertSocialPostImpl } = await import("./socials.server");
    return upsertSocialPostImpl({
      ...data,
      status: data.status as PostStatus,
      platforms: data.platforms as SocialPlatform[],
      pillar: data.pillar as ContentPillar,
      platformDeliveries: data.platformDeliveries as PlatformDeliveries | undefined,
      performanceRating: (data.performanceRating as PerformanceRating | null) ?? null,
    });
  });

export const publishPostNowServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string(),
      platforms: z
        .array(z.enum(["instagram_reels", "tiktok", "youtube_shorts", "instagram_story"]))
        .optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { publishPostNowImpl } = await import("./socials.server");
    return publishPostNowImpl({
      postId: data.postId,
      platforms: data.platforms as Array<PublishablePlatform | "instagram_story"> | undefined,
    });
  });

export const updatePostStatusServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string(),
      status: z.enum(["idea", "filming", "editing", "ready", "posted"]),
      scheduledFor: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updatePostStatusImpl } = await import("./socials.server");
    return updatePostStatusImpl({
      ...data,
      status: data.status as PostStatus,
    });
  });

export const deleteSocialPostServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteSocialPostImpl } = await import("./socials.server");
    return deleteSocialPostImpl(data);
  });

// ============================================================================
// 5. Idea Vault Instantiation & Custom Producer Templates
// ============================================================================

export const instantiateIdeaTemplateServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      templateId: z.string(),
      catalogItemId: z.string().nullable().optional(),
      scheduledFor: z.string().optional(),
      status: z.enum(["idea", "filming", "editing", "ready"]).default("idea"),
    }),
  )
  .handler(async ({ data }) => {
    const { instantiateIdeaTemplateImpl } = await import("./socials.server");
    return instantiateIdeaTemplateImpl(data);
  });

export const createCustomIdeaTemplateServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().optional(),
      title: z.string().min(1),
      description: z.string().min(1),
      category: z.enum([
        "kick_sound_design",
        "drop_reaction",
        "gym_hard_edit",
        "producer_hot_take",
        "course_teaser",
        "release_story",
      ]),
      pillar: z.enum([
        "drop_showcase",
        "sound_design_tutorial",
        "behind_the_scenes",
        "meme_relatable",
        "course_funnel",
        "release_promo",
      ]),
      difficulty: z.enum(["quick_5min", "daw_capture", "high_effort"]).default("daw_capture"),
      recommendedPlatforms: z
        .array(
          z.enum([
            "instagram_reels",
            "instagram_carousel",
            "instagram_story",
            "tiktok",
            "youtube_shorts",
          ]),
        )
        .default(["instagram_reels", "tiktok", "youtube_shorts"]),
      hookFormulaEn: z.string().min(1),
      hookFormulaFr: z.string().default(""),
      captionTemplateEn: z.string().default(""),
      captionTemplateFr: z.string().default(""),
      defaultCtaEn: z.string().default(""),
      defaultCtaFr: z.string().default(""),
      defaultShotList: z.array(z.string()).default([]),
      suggestedHashtags: z.array(z.string()).default([]),
      whyItWorks: z.string().default("Custom producer template."),
    }),
  )
  .handler(async ({ data }) => {
    const { createCustomIdeaTemplateImpl } = await import("./socials.server");
    return createCustomIdeaTemplateImpl({
      ...data,
      category: data.category as IdeaCategory,
      pillar: data.pillar as ContentPillar,
      difficulty: data.difficulty as IdeaDifficulty,
      recommendedPlatforms: data.recommendedPlatforms as SocialPlatform[],
    });
  });

export const deleteCustomIdeaTemplateServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteCustomIdeaTemplateImpl } = await import("./socials.server");
    return deleteCustomIdeaTemplateImpl(data);
  });

// ============================================================================
// 6. Release Campaign Auto-Generator
// ============================================================================

export const generateReleaseCampaignServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().nullable().optional(),
      campaignType: z.enum([
        "single_release",
        "ep_rollout",
        "free_bootleg_drop",
        "course_promo",
        "evergreen_growth",
      ]),
      title: z.string().min(1),
      releaseDate: z.string(),
      notes: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { generateReleaseCampaignImpl } = await import("./socials.server");
    return generateReleaseCampaignImpl({
      ...data,
      campaignType: data.campaignType as CampaignType,
    });
  });

export const deleteCampaignServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), deletePosts: z.boolean().default(false) }))
  .handler(async ({ data }) => {
    const { deleteCampaignImpl } = await import("./socials.server");
    return deleteCampaignImpl(data);
  });

export const updateCampaignDetailsServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      campaignId: z.string().min(1),
      title: z.string().min(1).max(120),
      releaseDate: z.string().min(1),
      notes: z.string().max(1000).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updateCampaignDetailsImpl } = await import("./socials.server");
    return updateCampaignDetailsImpl(data);
  });

// ============================================================================
// 7. Hashtag Preset Management
// ============================================================================

export const createHashtagPresetServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1),
      platform: z.enum(["all", "instagram", "tiktok", "youtube_shorts"]).default("all"),
      tags: z.array(z.string()).min(1),
    }),
  )
  .handler(async ({ data }) => {
    const { createHashtagPresetImpl } = await import("./socials.server");
    return createHashtagPresetImpl(data);
  });

export const updateHashtagPresetServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      platform: z.enum(["all", "instagram", "tiktok", "youtube_shorts"]).default("all"),
      tags: z.array(z.string()).min(1),
    }),
  )
  .handler(async ({ data }) => {
    const { updateHashtagPresetImpl } = await import("./socials.server");
    return updateHashtagPresetImpl(data);
  });

export const deleteHashtagPresetServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const { deleteHashtagPresetImpl } = await import("./socials.server");
    return deleteHashtagPresetImpl(data);
  });

// ============================================================================
// 8. B-Roll Vault, "Fill Next 2 Weeks" & Evergreen Recycle Engine
// ============================================================================

const brollTagEnum = z.enum([
  "rave",
  "studio",
  "dark_night",
  "performance",
  "crowd",
  "behind_the_scenes",
]);

const brollEnergyEnum = z.enum(["low", "medium", "high"]);

export const updateBrollClipServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().min(1),
      label: z.string().max(80).optional(),
      tags: z.array(brollTagEnum).optional(),
      energyLevel: brollEnergyEnum.optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updateBrollClipImpl } = await import("./socials.server");
    return updateBrollClipImpl({
      ...data,
      tags: data.tags as BrollVibeTag[] | undefined,
      energyLevel: data.energyLevel as BrollEnergyLevel | undefined,
    });
  });

export const deleteBrollClipServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { deleteBrollClipImpl } = await import("./socials.server");
    return deleteBrollClipImpl(data);
  });

export const saveRawClipToVaultServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      rawClipId: z.string().min(1),
      label: z.string().max(80).optional(),
      tags: z.array(brollTagEnum).optional(),
      energyLevel: brollEnergyEnum.optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { saveRawClipToVaultImpl } = await import("./socials.server");
    return saveRawClipToVaultImpl({
      ...data,
      tags: data.tags as BrollVibeTag[] | undefined,
      energyLevel: data.energyLevel as BrollEnergyLevel | undefined,
    });
  });

export const generateVaultFillBatchServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      slotCount: z.number().int().min(1).max(12).optional(),
      horizonDays: z.number().int().min(1).max(60).optional(),
      trackIds: z.array(z.string()).optional(),
      vibeTags: z.array(brollTagEnum).optional(),
      clipStyle: z.enum(["auto", "single", "mashup"]).optional(),
      preset: z.enum(["subtle", "punchy", "hard"]).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { generateVaultFillBatchImpl } = await import("./socials.server");
    return generateVaultFillBatchImpl({
      ...data,
      vibeTags: data.vibeTags as BrollVibeTag[] | undefined,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

export const recycleEvergreenPostServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      sourcePostId: z.string().optional(),
      brollClipIds: z.array(z.string()).optional(),
      vibeTags: z.array(brollTagEnum).optional(),
      preset: z.enum(["subtle", "punchy", "hard"]).optional(),
      platforms: z.array(z.enum(["instagram_reels", "tiktok", "youtube_shorts"])).optional(),
      useOriginalClips: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { recycleEvergreenPostImpl } = await import("./socials.server");
    return recycleEvergreenPostImpl({
      ...data,
      vibeTags: data.vibeTags as BrollVibeTag[] | undefined,
      platforms: data.platforms as PublishablePlatform[] | undefined,
    });
  });

// ============================================================================
// 9. Cover Frame Picker & Custom Cover Renderer
// ============================================================================

export const extractPostCoverCandidatesServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ postId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { extractPostCoverCandidatesImpl } = await import("./socials.server");
    return extractPostCoverCandidatesImpl(data);
  });

export const setPostCoverFrameServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string().min(1),
      offsetSec: z.number().min(0),
      titleText: z.string().max(80).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { setPostCoverFrameImpl } = await import("./socials.server");
    return setPostCoverFrameImpl(data);
  });

// ============================================================================
// 10. Release Rollout Planner, Track Collab/Smart-Link Meta & 9:16 Promo Stories
// ============================================================================

export const updateTrackReleaseMetaServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      releaseDate: z.string().optional(),
      artists: z.array(z.string()).optional(),
      collaboratorHandles: z.array(z.string()).optional(),
      isFreeDownload: z.boolean().optional(),
      preSaveUrl: z.string().optional(),
      spotify: z.string().optional(),
      soundcloud: z.string().optional(),
      youtubeMusic: z.string().optional(),
      appleMusic: z.string().optional(),
      youtube: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { updateTrackReleaseMetaImpl } = await import("./socials.server");
    return updateTrackReleaseMetaImpl(data);
  });

export const toggleCampaignChecklistItemServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      campaignId: z.string().min(1),
      itemId: z.string().min(1),
      completed: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    const { toggleCampaignChecklistItemImpl } = await import("./socials.server");
    return toggleCampaignChecklistItemImpl(data);
  });

export const updateCampaignStatusServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      campaignId: z.string().min(1),
      status: z.enum(["planning", "active", "completed"]),
    }),
  )
  .handler(async ({ data }) => {
    const { updateCampaignStatusImpl } = await import("./socials.server");
    return updateCampaignStatusImpl(data);
  });

export const generatePromoStoryCardServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      catalogItemId: z.string().min(1),
      campaignId: z.string().nullable().optional(),
      badgeText: z.string().max(28).optional(),
      footerText: z.string().max(48).optional(),
      themeVariant: z.enum(["dark_purple", "minimal_dark", "raw_violet"]).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { generatePromoStoryCardImpl } = await import("./socials.server");
    return generatePromoStoryCardImpl(data);
  });

export const publishPromoStoryToInstagramServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      imageUrl: z.string().min(1),
      title: z.string().max(100).optional(),
      catalogItemId: z.string().nullable().optional(),
      campaignId: z.string().nullable().optional(),
      storyAssetId: z.string().nullable().optional(),
      scheduledFor: z.string().nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { publishPromoStoryToInstagramImpl } = await import("./socials.server");
    return publishPromoStoryToInstagramImpl(data);
  });

// ============================================================================
// 11. Phase 3 — Notifications, Approval Links, Analytics, Bulk Queue/Vault & PLG
// ============================================================================

export const markNotificationReadServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      notificationId: z.string().optional(),
      markAll: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { markNotificationReadImpl } = await import("./socials.server");
    return markNotificationReadImpl(data);
  });

export const bulkShiftAutopilotQueueServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      shiftDays: z.number().int().min(-30).max(30),
    }),
  )
  .handler(async ({ data }) => {
    const { bulkShiftAutopilotQueueImpl } = await import("./socials.server");
    return bulkShiftAutopilotQueueImpl(data);
  });

export const bulkUpdateBrollClipsServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      clipIds: z.array(z.string().min(1)).min(1).max(100),
      addTag: z
        .enum(["rave", "studio", "dark_night", "performance", "crowd", "behind_the_scenes"])
        .optional(),
      energyLevel: z.enum(["high", "medium", "low"]).optional(),
      deleteAll: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { bulkUpdateBrollClipsImpl } = await import("./socials.server");
    return bulkUpdateBrollClipsImpl(data);
  });

export const createReviewLinkServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string().min(1),
      label: z.string().max(120).optional(),
      allowApproval: z.boolean().optional(),
      expiresInDays: z.number().int().min(1).max(90).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createReviewLinkImpl } = await import("./socials.server");
    return createReviewLinkImpl(data);
  });

export const revokeReviewLinkServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ linkId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { revokeReviewLinkImpl } = await import("./socials.server");
    return revokeReviewLinkImpl(data);
  });

export const getPublicReviewLinkServerFn = createServerFn({ method: "GET" })
  .validator(z.object({ token: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { getPublicReviewLinkImpl } = await import("./socials.server");
    return getPublicReviewLinkImpl(data);
  });

export const submitPublicReviewCommentServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: z.string().min(1),
      authorName: z.string().min(1).max(80),
      body: z.string().max(1200).default(""),
      timestampSec: z.number().min(0).nullable().optional(),
      decision: z.enum(["comment", "approved", "changes_requested"]).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { submitPublicReviewCommentImpl } = await import("./socials.server");
    return submitPublicReviewCommentImpl(data);
  });

export const getAnalyticsGrowthDashboardServerFn = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getAnalyticsGrowthDashboardImpl } = await import("./socials.server");
    return getAnalyticsGrowthDashboardImpl();
  },
);

export const recordManualPostMetricsServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      postId: z.string().min(1),
      platform: z.enum([
        "instagram_reels",
        "instagram_carousel",
        "instagram_story",
        "tiktok",
        "youtube_shorts",
      ]),
      views: z.number().int().min(0),
      likes: z.number().int().min(0).optional(),
      comments: z.number().int().min(0).optional(),
      shares: z.number().int().min(0).optional(),
      saves: z.number().int().min(0).optional(),
      completionRatePct: z.number().min(0).max(100).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { recordManualPostMetricsImpl } = await import("./socials.server");
    return recordManualPostMetricsImpl({
      ...data,
      platform: data.platform as SocialPlatform,
    });
  });

export const syncWorkspaceAnalyticsServerFn = createServerFn({ method: "POST" }).handler(
  async () => {
    const { syncWorkspaceAnalyticsImpl } = await import("./socials.server");
    return syncWorkspaceAnalyticsImpl();
  },
);

// ============================================================================
// 12. Phase 4 — Stripe Billing, Developer API Keys, Webhooks & Compliance Export
// ============================================================================

export const getDeveloperBillingPanelServerFn = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getDeveloperBillingPanelImpl } = await import("./socials.server");
    return getDeveloperBillingPanelImpl();
  },
);

export const createStripeCheckoutServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ planTier: z.enum(["creator_pro", "label_studio"]) }))
  .handler(async ({ data }) => {
    const { createStripeCheckoutImpl } = await import("./socials.server");
    return createStripeCheckoutImpl(data);
  });

export const createStripePortalServerFn = createServerFn({ method: "POST" }).handler(async () => {
  const { createStripePortalImpl } = await import("./socials.server");
  return createStripePortalImpl();
});

export const createApiKeyServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1).max(80),
      scopes: z
        .array(z.enum(["posts:read", "posts:write", "analytics:read", "vault:read", "webhooks:manage"]))
        .min(1),
      expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { createApiKeyImpl } = await import("./socials.server");
    return createApiKeyImpl(data);
  });

export const revokeApiKeyServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ keyId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { revokeApiKeyImpl } = await import("./socials.server");
    return revokeApiKeyImpl(data);
  });

export const createOutboundWebhookServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      label: z.string().min(1).max(80),
      url: z.string().url(),
      events: z
        .array(
          z.enum([
            "render.completed",
            "render.failed",
            "post.published",
            "post.approved",
            "review.commented",
          ]),
        )
        .min(1),
    }),
  )
  .handler(async ({ data }) => {
    const { createOutboundWebhookImpl } = await import("./socials.server");
    return createOutboundWebhookImpl(data);
  });

export const deleteOutboundWebhookServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ webhookId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { deleteOutboundWebhookImpl } = await import("./socials.server");
    return deleteOutboundWebhookImpl(data);
  });

export const exportComplianceBundleServerFn = createServerFn({ method: "POST" }).handler(
  async () => {
    const { exportComplianceBundleImpl } = await import("./socials.server");
    return exportComplianceBundleImpl();
  },
);
