import { z } from "zod";

/**
 * Shared client-safe Zod input schemas for Studio server functions (`socials.ts`).
 *
 * Keeping schemas in a dedicated module with zero server-only imports allows:
 * 1. `socials.ts` to use them as the single source of truth for `.validator(...)`.
 * 2. Unit, contract, and mocked UI tests to validate real client payloads against
 *    the exact production schemas so validation mismatches never reach production.
 */

/**
 * Sync offset bounds (`masterTimeSec = rawClipTimeSec + detectedOffsetSec`).
 * Negative offsets are physically valid whenever a camera starts recording before
 * `t = 0` of the master track (pre-roll). Downstream video-editor and AI director
 * modules compute `sourceStartSec = Math.max(0, masterStartSec - detectedOffsetSec)`
 * to trim pre-roll cleanly.
 */
export const MIN_SYNC_OFFSET_SEC = -3600;
export const MAX_SYNC_OFFSET_SEC = 3600;

export const syncOffsetSchema = z
  .number()
  .finite()
  .min(MIN_SYNC_OFFSET_SEC)
  .max(MAX_SYNC_OFFSET_SEC);

export const publishablePlatformSchema = z.enum([
  "instagram_reels",
  "tiktok",
  "youtube_shorts",
]);

export const editPresetSchema = z.enum(["subtle", "punchy", "hard"]);

export const visualizerTemplateSchema = z.enum([
  "pulse_cover",
  "vinyl_spin",
  "kinetic_drop_card",
]);

export const hookOverlayStyleSchema = z.enum(["clean_pill", "kinetic_pop", "bold_headline"]);

export const silenceCutModeSchema = z.enum(["off", "natural", "tight"]);

export const captionStylePresetSchema = z.enum(["studio_clean", "kinetic_pop", "minimal_mono"]);

export const timedCaptionWordSchema = z.object({
  word: z.string().min(1).max(40),
  startSec: z.number().min(0),
  endSec: z.number().min(0),
});

export const renderCreatorVideoInputSchema = z.object({
  postId: z.string().min(1),
  silenceCutMode: silenceCutModeSchema.default("natural"),
  captionsEnabled: z.boolean().default(true),
  captionStyle: captionStylePresetSchema.default("studio_clean"),
  transcript: z.array(timedCaptionWordSchema).max(600).optional(),
  backgroundTrackId: z.string().nullable().optional(),
  backgroundTrackStartSec: z.number().min(0).max(3600).optional(),
  musicVolumeDb: z.number().min(-30).max(-6).optional(),
});

export const createHookVariantPackInputSchema = z.object({
  sourcePostId: z.string().min(1),
  hookOverlayStyle: hookOverlayStyleSchema.default("kinetic_pop"),
});

export const createVisualizerPostInputSchema = z.object({
  catalogItemId: z.string().min(1),
  existingPostId: z.string().min(1).optional(),
  template: visualizerTemplateSchema.default("pulse_cover"),
  preset: editPresetSchema.optional(),
  hookOverlayText: z.string().max(90).optional(),
  badgeText: z.string().max(32).optional(),
  overrideMasterStartSec: z.number().finite().min(0).optional(),
  overrideDurationSec: z.number().finite().min(4).max(35).optional(),
  platforms: z.array(publishablePlatformSchema).optional(),
  fullAutopilot: z.boolean().optional(),
});

export const autoFillCampaignPostsInputSchema = z.object({
  campaignId: z.string().min(1),
  source: z.enum(["vault", "visualizer"]).default("visualizer"),
  visualizerTemplate: visualizerTemplateSchema.default("pulse_cover"),
  preset: editPresetSchema.optional(),
});

export const colorGradePresetSchema = z.enum([
  "clean_natural",
  "midnight_purple",
  "club_tungsten",
  "raw_hard",
]);

export const rawClipInputSchema = z.object({
  storageKey: z.string().min(1),
  fileName: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  durationSec: z.number().nullable().optional(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  fps: z.number().nullable().optional(),
  detectedOffsetSec: syncOffsetSchema.nullable().optional(),
  syncConfidence: z.number().min(0).max(1).nullable().optional(),
});

export const createAutopilotDraftInputSchema = z.object({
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
  platforms: z.array(publishablePlatformSchema).optional(),
  editMode: z.enum(["single_take", "multi_take", "manual"]).optional(),
});

export const approveReviewPostInputSchema = z.object({
  postId: z.string(),
  scheduledFor: z.string().nullable().optional(),
});

export const updateReviewPostInputSchema = z.object({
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
  platforms: z.array(publishablePlatformSchema).optional(),
  catalogItemId: z.string().nullable().optional(),
  scheduledFor: z
    .string()
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: "Invalid scheduled date",
    })
    .nullable()
    .optional(),
  reviewStatus: z.enum(["needs_review", "approved"]).optional(),
  autoPublish: z.boolean().optional(),
});

export const createAutoEditPostInputSchema = z.object({
  catalogItemId: z.string().min(1),
  existingPostId: z.string().min(1).optional(),
  rawClip: rawClipInputSchema.optional(),
  rawClips: z.array(rawClipInputSchema).min(1).max(6).optional(),
  preset: editPresetSchema.optional(),
  platforms: z.array(publishablePlatformSchema).optional(),
  burnHookOverlay: z.boolean().optional(),
  hookOverlayText: z.string().optional(),
  hookOverlayStyle: hookOverlayStyleSchema.optional(),
  fullAutopilot: z.boolean().optional(),
  overrideMasterStartSec: z.number().finite().min(0).optional(),
  overrideDurationSec: z.number().finite().min(3).max(45).optional(),
});

export const createContentPackInputSchema = z.object({
  catalogItemId: z.string().min(1),
  rawClips: z.array(rawClipInputSchema).min(1).max(6),
  packCount: z.union([z.literal("auto"), z.number().int().min(2).max(8)]).default("auto"),
  preset: editPresetSchema.optional(),
  platforms: z.array(publishablePlatformSchema).optional(),
  burnHookOverlay: z.boolean().optional(),
  hookOverlayText: z.string().optional(),
  hookOverlayStyle: hookOverlayStyleSchema.optional(),
  fullAutopilot: z.boolean().optional(),
});

export const previewSyncRawClipsInputSchema = z.object({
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
});

export const rerenderPostInputSchema = z.object({
  postId: z.string().min(1),
  preset: editPresetSchema.optional(),
  colorGrade: colorGradePresetSchema.optional(),
  overrideOffsetSec: syncOffsetSchema.optional(),
  overrideClipOffsets: z.record(z.string(), syncOffsetSchema).optional(),
  overrideMasterStartSec: z.number().finite().min(0).optional(),
  overrideDurationSec: z.number().finite().min(3).max(45).optional(),
  audioHeadroomDb: z.number().min(-6).max(0).optional(),
  burnHookOverlay: z.boolean().optional(),
  hookOverlayText: z.string().optional(),
  hookOverlayStyle: hookOverlayStyleSchema.optional(),
  forceResync: z.boolean().optional(),
  variationSeed: z.number().int().optional(),
});

export const updateTrackAudioMetadataInputSchema = z.object({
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
});

export const setPostCoverFrameInputSchema = z.object({
  postId: z.string().min(1),
  offsetSec: z.number().min(0),
  titleText: z.string().max(80).optional(),
});

export const copyTemplatesConfigSchema = z.object({
  title: z.string().max(200).optional(),
  caption: z.string().max(1000).optional(),
  hookOverlay: z.string().max(160).optional(),
  hashtags: z.string().max(300).optional(),
});

export const autoReplenishModeSchema = z.enum(["review_inbox", "autopilot_queue"]);

export const applyOptimalCadenceInputSchema = z.object({
  cadenceDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  cadenceTime: z.string().regex(/^\d{1,2}:\d{2}$/, "Use HH:MM format"),
  enableSmartSlots: z.boolean().optional(),
});

export const updateArtistProfileInputSchema = z.object({
  stageName: z.string().min(1),
  genre: z.string().min(1),
  tagline: z.string(),
  brandVoice: z.string().max(500).optional(),
  defaultContentMode: z.enum(["music", "creator_brand"]).optional(),
  primaryLanguage: z.enum(["en", "fr", "bilingual"]),
  defaultBioLink: z.string(),
  weeklyPostTarget: z.number().int().min(1).max(21),
  targetPlatforms: z.array(publishablePlatformSchema).optional(),
  timezone: z.string().optional(),
  cadenceDays: z.array(z.number().int().min(0).max(6)).optional(),
  cadenceTime: z.string().optional(),
  avoidConsecutiveTrack: z.boolean().optional(),
  smartSlotsEnabled: z.boolean().optional(),
  autoReplenishEnabled: z.boolean().optional(),
  autoReplenishMinRunwayDays: z.number().int().min(1).max(30).optional(),
  autoReplenishMode: autoReplenishModeSchema.optional(),
  fullAutopilot: z.boolean().optional(),
  alwaysPreviewSync: z.boolean().optional(),
  defaultEditPreset: editPresetSchema.optional(),
  defaultColorGrade: colorGradePresetSchema.optional(),
  burnHookOverlay: z.boolean().optional(),
  autoFirstComment: z.boolean().optional(),
  audioHeadroomDb: z.number().min(-6).max(0).optional(),
  rawRetentionDays: z.number().int().min(1).max(90).optional(),
  renderedRetentionDays: z.number().int().min(7).max(3650).optional(),
  storageCapGb: z.number().int().min(1).max(2000).optional(),
  geminiModel: z.string().optional(),
  discordWebhookUrl: z.string().optional(),
  copyTemplates: copyTemplatesConfigSchema.optional(),
});

// ============================================================================
// Analytics, Experimentation Engine & Weekly BYO-AI Sync Schemas
// ============================================================================

export const socialPlatformSchema = z.enum([
  "instagram_reels",
  "instagram_carousel",
  "instagram_story",
  "tiktok",
  "youtube_shorts",
]);

export const experimentVariableSchema = z.enum([
  "pacing_preset",
  "content_mode",
  "hook_style",
  "cta_type",
  "platform_focus",
]);

export const experimentStatusSchema = z.enum([
  "active",
  "queued",
  "completed_winner",
  "completed_inconclusive",
  "retired_guardrail",
  "archived",
]);

export const hookStyleTagSchema = z.enum([
  "curiosity",
  "contrarian",
  "tutorial",
  "pov",
  "showcase",
  "direct_drop",
  "story",
  "other",
]);

export const ctaTypeTagSchema = z.enum([
  "bio_link",
  "stream_now",
  "pre_save",
  "free_download",
  "comment_prompt",
  "follow",
  "none",
]);

export const featureIdeaCategorySchema = z.enum(["editing", "marketing_growth"]);
export const featureIdeaImpactSchema = z.enum(["high", "medium", "low"]);
export const featureIdeaEffortSchema = z.enum(["low", "medium", "high"]);
export const featureIdeaStatusSchema = z.enum(["backlog", "planned", "shipped", "dismissed"]);

export const recordManualPostMetricsInputSchema = z.object({
  postId: z.string().min(1),
  platform: socialPlatformSchema,
  views: z.number().int().min(0),
  likes: z.number().int().min(0).optional(),
  comments: z.number().int().min(0).optional(),
  shares: z.number().int().min(0).optional(),
  saves: z.number().int().min(0).optional(),
  downstreamClicks: z.number().int().min(0).optional(),
  completionRatePct: z.number().min(0).max(100).nullable().optional(),
});

export const createGrowthExperimentInputSchema = z.object({
  title: z.string().min(3).max(120),
  hypothesis: z.string().min(5).max(400),
  variable: experimentVariableSchema,
  controlValue: z.string().min(1).max(60),
  challengerValue: z.string().min(1).max(60),
  targetPlatform: socialPlatformSchema.nullable().optional(),
  targetSamplePosts: z.number().int().min(3).max(30).default(5),
  targetMinViews: z.number().int().min(100).max(1_000_000).default(2500),
  activateImmediately: z.boolean().optional(),
  source: z.enum(["auto_director", "weekly_ai_sync", "manual"]).optional(),
});

export const updateGrowthExperimentStatusInputSchema = z.object({
  experimentId: z.string().min(1),
  status: experimentStatusSchema,
  resultSummary: z.string().max(400).optional(),
});

export const updateFeatureIdeaStatusInputSchema = z.object({
  ideaId: z.string().min(1),
  status: featureIdeaStatusSchema,
});

export const updateDirectorConfigInputSchema = z.object({
  exploreRatioPct: z.number().int().min(0).max(50).optional(),
  minSamplePosts: z.number().int().min(3).max(20).optional(),
  minViewsThreshold: z.number().int().min(200).max(100_000).optional(),
  preferredPreset: editPresetSchema.nullable().optional(),
  preferredContentMode: z.enum(["music", "creator_brand"]).nullable().optional(),
  preferredHookStyle: hookStyleTagSchema.nullable().optional(),
  preferredCtaType: ctaTypeTagSchema.nullable().optional(),
  directorNotes: z.string().max(600).optional(),
  unretireVariant: z
    .object({
      variable: experimentVariableSchema,
      value: z.string().min(1),
    })
    .optional(),
});

export const weeklyAiSyncExperimentSchema = z.object({
  title: z.string().min(3).max(120),
  hypothesis: z.string().min(5).max(400),
  variable: experimentVariableSchema,
  controlValue: z.string().min(1).max(60),
  challengerValue: z.string().min(1).max(60),
  targetPlatform: socialPlatformSchema.nullable().optional(),
  targetSamplePosts: z.number().int().min(3).max(20).default(5),
  targetMinViews: z.number().int().min(100).max(500_000).default(2500),
});

export const weeklyAiSyncFeatureIdeaSchema = z.object({
  category: featureIdeaCategorySchema,
  title: z.string().min(3).max(120),
  rationale: z.string().min(5).max(500),
  impact: featureIdeaImpactSchema,
  effort: featureIdeaEffortSchema,
});

export const weeklyAiSyncPayloadSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  bottleneckDiagnosis: z.string().min(5).max(1200),
  sampleSizeWarning: z.string().max(600).nullable().optional(),
  keepFormulaSummary: z.string().min(5).max(800),
  directorBias: z
    .object({
      preferredPreset: editPresetSchema.nullable().optional(),
      preferredContentMode: z.enum(["music", "creator_brand"]).nullable().optional(),
      preferredHookStyle: hookStyleTagSchema.nullable().optional(),
      preferredCtaType: ctaTypeTagSchema.nullable().optional(),
      exploreRatioPct: z.number().int().min(0).max(50).optional(),
      directorNotes: z.string().max(600).optional(),
    })
    .default({}),
  experiments: z.array(weeklyAiSyncExperimentSchema).max(3).default([]),
  featureIdeas: z.array(weeklyAiSyncFeatureIdeaSchema).max(10).default([]),
});

export type WeeklyAiSyncPayload = z.infer<typeof weeklyAiSyncPayloadSchema>;

export const applyWeeklyAiSyncInputSchema = z.object({
  rawAiResponse: z.string().min(10).max(40_000),
  payload: weeklyAiSyncPayloadSchema,
  activateFirstExperiment: z.boolean().default(true),
});

// ============================================================================
// Industry & Release Leverage (Zero-API Track Import & DJ Promo Kits)
// ============================================================================

export const importTrackLinksInputSchema = z.object({
  url: z.string().url("Enter a valid https:// track URL"),
});

export const createPromoKitInputSchema = z.object({
  catalogItemId: z.string().min(1),
  campaignId: z.string().nullable().optional(),
  title: z.string().max(140).optional(),
  pressNote: z.string().max(1500).optional(),
  requireFeedbackForDownload: z.boolean().optional(),
  allowMasterDownload: z.boolean().optional(),
  includeTeaserClips: z.boolean().optional(),
  expiresInDays: z.number().int().min(1).max(180).optional(),
});

export const revokePromoKitInputSchema = z.object({
  kitId: z.string().min(1),
});

export const getPublicPromoKitInputSchema = z.object({
  token: z.string().min(1),
});

export const submitPublicPromoKitFeedbackInputSchema = z.object({
  token: z.string().min(1),
  recipientName: z.string().min(1).max(80),
  recipientEmail: z.string().email().max(140),
  affiliation: z.string().max(100).optional(),
  rating: z.number().int().min(1).max(5),
  willSupport: z.boolean(),
  favoriteDropLabel: z.string().max(60).nullable().optional(),
  comment: z.string().max(1000).optional(),
});

// ============================================================================
// Client / Label Review Links & Frame-Accurate Feedback
// ============================================================================

export const createReviewLinkInputSchema = z.object({
  postId: z.string().min(1),
  label: z.string().max(120).optional(),
  allowApproval: z.boolean().optional(),
  expiresInDays: z.number().int().min(1).max(90).optional(),
});

export const revokeReviewLinkInputSchema = z.object({
  linkId: z.string().min(1),
});

export const getPublicReviewLinkInputSchema = z.object({
  token: z.string().min(1),
});

export const submitPublicReviewCommentInputSchema = z.object({
  token: z.string().min(1),
  authorName: z.string().min(1).max(80),
  body: z.string().max(1200).default(""),
  timestampSec: z.number().min(0).nullable().optional(),
  decision: z.enum(["comment", "approved", "changes_requested"]).optional(),
});
