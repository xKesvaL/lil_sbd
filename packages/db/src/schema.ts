import {
  bigint,
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

// ============================================================================
// 1. Better Auth Core Tables (Multi-User / Multi-Producer Ready)
// ============================================================================

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// ============================================================================
// 1B. Multi-Tenant SaaS: Organizations, Workspaces, Memberships, Usage & Audit
// ============================================================================

export type OrganizationKind = "solo_artist" | "label" | "agency";
export type PlanTier = "free" | "creator_pro" | "label_studio" | "enterprise";
export type SubscriptionStatus = "active" | "trialing" | "past_due" | "canceled";
export type WorkspaceKind = "artist" | "creator" | "label_roster";
export type WorkspaceRole = "owner" | "admin" | "editor" | "approver" | "viewer";
export type ContentMode = "music" | "creator_brand";
export type UsageEventType =
  | "render_video"
  | "ai_direct"
  | "ai_copy_reroll"
  | "storage_upload"
  | "publish_post"
  | "audio_analyze";

export const organizations = pgTable("organizations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  kind: text("kind").$type<OrganizationKind>().notNull().default("solo_artist"),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  planTier: text("plan_tier").$type<PlanTier>().notNull().default("free"),
  subscriptionStatus: text("subscription_status")
    .$type<SubscriptionStatus>()
    .notNull()
    .default("active"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  billingPeriodEnd: timestamp("billing_period_end"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  kind: text("kind").$type<WorkspaceKind>().notNull().default("artist"),
  avatarUrl: text("avatar_url"),
  primaryGenre: text("primary_genre").notNull().default("Electronic / Pop"),
  brandVoice: text("brand_voice").notNull().default(""),
  bpmMin: integer("bpm_min").notNull().default(65),
  bpmMax: integer("bpm_max").notNull().default(240),
  defaultContentMode: text("default_content_mode").$type<ContentMode>().notNull().default("music"),
  isPersonalDefault: boolean("is_personal_default").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const workspaceMemberships = pgTable("workspace_memberships", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  role: text("role").$type<WorkspaceRole>().notNull().default("owner"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const usageEvents = pgTable("usage_events", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").references(() => organizations.id, {
    onDelete: "cascade",
  }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  eventType: text("event_type").$type<UsageEventType>().notNull(),
  quantity: doublePrecision("quantity").notNull().default(1),
  unit: text("unit").notNull().default("count"),
  metadata: jsonb("metadata").$type<JsonRecord>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").references(() => organizations.id, {
    onDelete: "cascade",
  }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id"),
  metadata: jsonb("metadata").$type<JsonRecord>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ============================================================================
// 2. Domain Types for Social Growth Studio
// ============================================================================

export type SocialPlatform =
  | "instagram_reels"
  | "instagram_carousel"
  | "instagram_story"
  | "tiktok"
  | "youtube_shorts";

export type PostStatus = "idea" | "filming" | "editing" | "ready" | "posted";

export type ContentPillar =
  | "drop_showcase"
  | "sound_design_tutorial"
  | "behind_the_scenes"
  | "meme_relatable"
  | "course_funnel"
  | "release_promo";

export type CatalogItemType = "track" | "ep" | "course_lesson" | "lead_magnet";

export type CampaignType =
  | "single_release"
  | "ep_rollout"
  | "free_bootleg_drop"
  | "course_promo"
  | "evergreen_growth";

export type IdeaCategory =
  | "kick_sound_design"
  | "drop_reaction"
  | "gym_hard_edit"
  | "producer_hot_take"
  | "course_teaser"
  | "release_story";

export type IdeaDifficulty = "quick_5min" | "daw_capture" | "high_effort";

export type PerformanceRating = "viral" | "above_average" | "average" | "underperformed";

export interface HookTimestamp {
  label: string;
  startSec: number;
  endSec: number;
}

export interface StreamingLinks {
  spotify?: string;
  soundcloud?: string;
  youtubeMusic?: string;
  appleMusic?: string;
  youtube?: string;
  preSaveUrl?: string;
  courseUrl?: string;
  customUrl?: string;
}

export type ReleasePhase = "teaser" | "countdown" | "release_day" | "post_release" | "catalog";

export interface ReleaseChecklistItem {
  id: string;
  label: string;
  phase: ReleasePhase;
  dayOffset: number;
  completed: boolean;
}

export interface GeneratedStoryAsset {
  id: string;
  url: string;
  storageKey: string;
  badgeText: string;
  themeVariant: "dark_purple" | "minimal_dark" | "raw_violet";
  createdAt: string;
  igDelivery?: PlatformDeliveryState;
}

export interface ShotListItem {
  id: string;
  text: string;
  completed: boolean;
}

export interface PreFlightChecklist {
  highResExport: boolean;
  coverFrameSelected: boolean;
  audioSynced: boolean;
  linkInBioUpdated: boolean;
}

export interface HookVariants {
  curiosity?: string;
  contrarian?: string;
  tutorial?: string;
  pov?: string;
  showcase?: string;
}

export type PublishablePlatform = "instagram_reels" | "tiktok" | "youtube_shorts";

export type DeliveryStatus =
  | "idle"
  | "scheduled"
  | "publishing"
  | "published"
  | "inbox_ready"
  | "failed";

export interface PlatformDeliveryState {
  status: DeliveryStatus;
  externalPostId?: string;
  externalUrl?: string;
  error?: string;
  updatedAt?: string;
  firstCommentStatus?: "posted" | "skipped" | "failed";
  firstCommentId?: string;
  firstCommentError?: string;
}

export interface PlatformCopyVariants {
  youtube_shorts?: {
    title?: string;
    description?: string;
  };
  instagram_reels?: {
    caption?: string;
    hashtags?: string[];
  };
  tiktok?: {
    caption?: string;
    hashtags?: string[];
  };
}

export interface CopyTemplatesConfig {
  title?: string;
  caption?: string;
  hookOverlay?: string;
  hashtags?: string;
}

export type PlatformDeliveries = Partial<Record<SocialPlatform, PlatformDeliveryState>>;

export interface SocialConnectionMetadata {
  tiktokPostMode?: "inbox" | "direct";
  tiktokPrivacyLevel?: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "SELF_ONLY";
  tiktokDisableDuet?: boolean;
  tiktokDisableStitch?: boolean;
  tiktokDisableComment?: boolean;
  youtubePrivacy?: "public" | "unlisted" | "private";
  youtubeCategoryId?: string;
  igPageId?: string;
  /** Set when OAuth refresh or a live API call fails with 401/invalid_grant; cleared on reconnect/refresh */
  lastAuthError?: string | null;
}

export type EditMode = "single_take" | "multi_take" | "manual";

export type ReviewStatus = "processing" | "needs_review" | "approved" | "published" | "failed";

export type EditPreset = "subtle" | "punchy" | "hard";

export type ColorGradePreset =
  | "clean_natural"
  | "midnight_purple"
  | "club_tungsten"
  | "raw_hard";

export interface CoverFrameCandidate {
  offsetSec: number;
  url: string;
}

export type BrollVibeTag =
  | "rave"
  | "studio"
  | "dark_night"
  | "performance"
  | "crowd"
  | "behind_the_scenes";

export type BrollEnergyLevel = "low" | "medium" | "high";

export type BackgroundJobType =
  | "analyze_track"
  | "sync_and_direct"
  | "render_video"
  | "render_visualizer"
  | "render_creator_video"
  | "publish_post"
  | "cleanup_media"
  | "sync_analytics"
  | "auto_replenish";

export type AutoReplenishMode = "review_inbox" | "autopilot_queue";

export type VisualizerTemplate = "pulse_cover" | "vinyl_spin" | "kinetic_drop_card";

export type HookOverlayStyle = "clean_pill" | "kinetic_pop" | "bold_headline";

export type SilenceCutMode = "off" | "natural" | "tight";

export type CaptionStylePreset = "studio_clean" | "kinetic_pop" | "minimal_mono";

export interface TimedCaptionWord {
  word: string;
  startSec: number;
  endSec: number;
}

export interface CreatorEditConfig {
  silenceCutMode: SilenceCutMode;
  captionsEnabled: boolean;
  captionStyle: CaptionStylePreset;
  transcript?: TimedCaptionWord[];
  backgroundTrackId?: string | null;
  backgroundTrackStartSec?: number;
  musicVolumeDb?: number;
}

export type BackgroundJobStatus = "queued" | "running" | "succeeded" | "failed";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonRecord = { [key: string]: JsonValue };

export type TrackSectionKind = "drop" | "highlight" | "kick_switch" | "kickroll" | "pre_drop";

export interface TrackDropSection {
  id?: string;
  kind?: TrackSectionKind;
  label: string;
  startSec: number;
  endSec: number;
  dropImpactSec: number;
  peakEnergy: number;
  lufs?: number;
  bpm?: number;
  isManual?: boolean;
}

export interface TrackAudioAnalysis {
  version: number;
  durationSec: number;
  sampleRate: number;
  bpm: number;
  bpmRange?: [number, number];
  bpmLocked?: boolean;
  beatConfidence: number;
  firstBeatSec: number;
  beatsSec: number[];
  barsSec: number[];
  drops: TrackDropSection[];
  preDrops?: TrackDropSection[];
  energyEnvelope: number[];
  envelopeStepSec: number;
  analyzedAt: string;
}

export interface EditRecipeSegment {
  clipId: string;
  sourceStartSec: number;
  sourceEndSec: number;
  masterStartSec: number;
}

export interface EditRecipeFxEvent {
  timeSec: number;
  type: "punch_zoom" | "micro_shake" | "drop_flash";
  intensity: number;
}

export type ExperimentVariable =
  | "pacing_preset"
  | "content_mode"
  | "hook_style"
  | "cta_type"
  | "platform_focus";

export type ExperimentStatus =
  | "active"
  | "queued"
  | "completed_winner"
  | "completed_inconclusive"
  | "retired_guardrail"
  | "archived";

export type ExperimentSource = "auto_director" | "weekly_ai_sync" | "manual";

export type HookStyleTag =
  | "curiosity"
  | "contrarian"
  | "tutorial"
  | "pov"
  | "showcase"
  | "direct_drop"
  | "story"
  | "other";

export type CtaTypeTag =
  | "bio_link"
  | "stream_now"
  | "pre_save"
  | "free_download"
  | "comment_prompt"
  | "follow"
  | "none";

export type FeatureIdeaCategory = "editing" | "marketing_growth";
export type FeatureIdeaImpact = "high" | "medium" | "low";
export type FeatureIdeaEffort = "low" | "medium" | "high";
export type FeatureIdeaStatus = "backlog" | "planned" | "shipped" | "dismissed";

export interface RetiredVariantEntry {
  variable: ExperimentVariable;
  value: string;
  reason: string;
  retiredAt: string;
}

export interface DirectorAppliedBias {
  preferredPreset?: EditPreset | null;
  preferredContentMode?: ContentMode | null;
  preferredHookStyle?: HookStyleTag | null;
  preferredCtaType?: CtaTypeTag | null;
  exploreRatioPct?: number;
  directorNotes?: string;
}

export interface PostEditRecipe {
  mode: EditMode;
  preset: EditPreset;
  colorGrade?: ColorGradePreset;
  visualizerTemplate?: VisualizerTemplate;
  hookOverlayStyle?: HookOverlayStyle;
  creatorEdit?: CreatorEditConfig;
  coverOffsetSec?: number;
  coverTitleText?: string;
  coverCandidates?: CoverFrameCandidate[];
  masterStartSec: number;
  masterEndSec: number;
  audioHeadroomDb: number;
  burnHookOverlay: boolean;
  hookOverlayText?: string;
  segments: EditRecipeSegment[];
  fxEvents: EditRecipeFxEvent[];
  experimentMeta?: {
    experimentId?: string;
    arm: "exploit" | "explore";
    variable?: ExperimentVariable;
    variantValue?: string;
    hookStyle?: HookStyleTag;
    ctaType?: CtaTypeTag;
  };
  aiDirector?: {
    source: "gemini" | "deterministic_fallback";
    model?: string;
    sceneSummary?: string;
    directorNotes?: string;
    fallbackReason?: string;
    directedAt: string;
  };
  autopilotEvaluation?: {
    requested: boolean;
    approved: boolean;
    minSyncConfidence: number;
    aiSource: "gemini" | "deterministic_fallback" | "skipped";
    holdReason?: string;
    evaluatedAt: string;
  };
  vaultSource?: {
    kind: "broll_vault" | "evergreen_recycle" | "auto_replenish" | "visualizer";
    brollClipIds: string[];
    dropKey?: string;
    recycledFromPostId?: string;
  };
}

// ============================================================================
// 3. Producer Profile, Connected Accounts & Multi-Tenant Catalog
// ============================================================================

export const socialConnections = pgTable("social_connections", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  platform: text("platform").$type<PublishablePlatform>().notNull(),
  accountName: text("account_name").notNull(),
  externalAccountId: text("external_account_id").notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  tokenExpiresAt: timestamp("token_expires_at"),
  scopes: text("scopes"),
  metadata: jsonb("metadata").$type<SocialConnectionMetadata>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const artistProfiles = pgTable("artist_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  stageName: text("stage_name").notNull().default("New Artist"),
  genre: text("genre").notNull().default("Electronic / Pop"),
  tagline: text("tagline").notNull().default(""),
  brandVoice: text("brand_voice").notNull().default(""),
  defaultContentMode: text("default_content_mode").$type<ContentMode>().notNull().default("music"),
  onboardingCompletedAt: timestamp("onboarding_completed_at"),
  primaryLanguage: text("primary_language").notNull().default("en"), // "en" | "fr" | "bilingual"
  defaultBioLink: text("default_bio_link").notNull().default(""),
  weeklyPostTarget: integer("weekly_post_target").notNull().default(5),
  targetPlatforms: jsonb("target_platforms")
    .$type<SocialPlatform[]>()
    .notNull()
    .default(["instagram_reels", "tiktok", "youtube_shorts"]),
  // Autopilot Cadence, Audio/Edit Defaults & Storage Retention
  timezone: text("timezone").notNull().default("UTC"),
  cadenceDays: jsonb("cadence_days").$type<number[]>().notNull().default([1, 3, 5, 0]),
  cadenceTime: text("cadence_time").notNull().default("18:00"),
  avoidConsecutiveTrack: boolean("avoid_consecutive_track").notNull().default(true),
  smartSlotsEnabled: boolean("smart_slots_enabled").notNull().default(false),
  autoReplenishEnabled: boolean("auto_replenish_enabled").notNull().default(false),
  autoReplenishMinRunwayDays: integer("auto_replenish_min_runway_days").notNull().default(5),
  autoReplenishMode: text("auto_replenish_mode")
    .$type<AutoReplenishMode>()
    .notNull()
    .default("review_inbox"),
  lastAnalyticsSyncAt: timestamp("last_analytics_sync_at"),
  fullAutopilot: boolean("full_autopilot").notNull().default(false),
  alwaysPreviewSync: boolean("always_preview_sync").notNull().default(false),
  defaultEditPreset: text("default_edit_preset").$type<EditPreset>().notNull().default("punchy"),
  defaultColorGrade: text("default_color_grade")
    .$type<ColorGradePreset>()
    .notNull()
    .default("clean_natural"),
  burnHookOverlay: boolean("burn_hook_overlay").notNull().default(false),
  autoFirstComment: boolean("auto_first_comment").notNull().default(true),
  audioHeadroomDb: doublePrecision("audio_headroom_db").notNull().default(-1.5),
  rawRetentionDays: integer("raw_retention_days").notNull().default(7),
  renderedRetentionDays: integer("rendered_retention_days").notNull().default(90),
  storageCapGb: integer("storage_cap_gb").notNull().default(2),
  geminiModel: text("gemini_model").notNull().default(""),
  discordWebhookUrl: text("discord_webhook_url").notNull().default(""),
  copyTemplates: jsonb("copy_templates").$type<CopyTemplatesConfig>().notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const artistCatalogItems = pgTable("artist_catalog_items", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  type: text("type").$type<CatalogItemType>().notNull().default("track"),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  albumOrChapter: text("album_or_chapter"),
  releaseDate: timestamp("release_date").notNull(),
  artworkUrl: text("artwork_url"),
  audioPreviewUrl: text("audio_preview_url"),
  masterAudioPath: text("master_audio_path"),
  audioAnalysis: jsonb("audio_analysis").$type<TrackAudioAnalysis | null>(),
  bpm: integer("bpm").default(128),
  keySignature: text("key_signature").default("A Minor"),
  genreTag: text("genre_tag").default("Electronic"),
  description: text("description"),
  artists: jsonb("artists").$type<string[]>().notNull().default([]),
  collaboratorHandles: jsonb("collaborator_handles").$type<string[]>().notNull().default([]),
  isFreeDownload: boolean("is_free_download").notNull().default(false),
  streamingLinks: jsonb("streaming_links").$type<StreamingLinks>().notNull().default({}),
  hookTimestamps: jsonb("hook_timestamps").$type<HookTimestamp[]>().notNull().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ============================================================================
// 4. Release Campaigns & Idea Vault Templates
// ============================================================================

export const releaseCampaigns = pgTable("release_campaigns", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  catalogItemId: text("catalog_item_id").references(() => artistCatalogItems.id, {
    onDelete: "set null",
  }),
  title: text("title").notNull(),
  campaignType: text("campaign_type").$type<CampaignType>().notNull().default("single_release"),
  status: text("status")
    .$type<"planning" | "active" | "completed">()
    .notNull()
    .default("active"),
  startDate: timestamp("start_date").notNull(),
  releaseDate: timestamp("release_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  notes: text("notes"),
  checklist: jsonb("checklist").$type<ReleaseChecklistItem[]>().notNull().default([]),
  storyAssets: jsonb("story_assets").$type<GeneratedStoryAsset[]>().notNull().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const ideaTemplates = pgTable("idea_templates", {
  id: text("id").primaryKey(),
  // null userId = global system template available to all producers; non-null = user's private template
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  isSystem: boolean("is_system").notNull().default(false),
  category: text("category").$type<IdeaCategory>().notNull(),
  pillar: text("pillar").$type<ContentPillar>().notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  difficulty: text("difficulty").$type<IdeaDifficulty>().notNull().default("daw_capture"),
  recommendedPlatforms: jsonb("recommended_platforms")
    .$type<SocialPlatform[]>()
    .notNull()
    .default(["instagram_reels", "tiktok", "youtube_shorts"]),
  hookFormulaEn: text("hook_formula_en").notNull(),
  hookFormulaFr: text("hook_formula_fr").notNull(),
  hookVariantsEn: jsonb("hook_variants_en").$type<HookVariants>().notNull().default({}),
  hookVariantsFr: jsonb("hook_variants_fr").$type<HookVariants>().notNull().default({}),
  captionTemplateEn: text("caption_template_en").notNull(),
  captionTemplateFr: text("caption_template_fr").notNull(),
  defaultCtaEn: text("default_cta_en").notNull(),
  defaultCtaFr: text("default_cta_fr").notNull(),
  defaultShotList: jsonb("default_shot_list").$type<string[]>().notNull().default([]),
  suggestedHashtags: jsonb("suggested_hashtags").$type<string[]>().notNull().default([]),
  whyItWorks: text("why_it_works").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ============================================================================
// 5. Social Posts (Pipeline, Calendar, Direct Auto-Publish & Analytics)
// ============================================================================

export const socialPosts = pgTable("social_posts", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  contentMode: text("content_mode").$type<ContentMode>().notNull().default("music"),
  campaignId: text("campaign_id").references(() => releaseCampaigns.id, {
    onDelete: "set null",
  }),
  catalogItemId: text("catalog_item_id").references(() => artistCatalogItems.id, {
    onDelete: "set null",
  }),
  templateId: text("template_id").references(() => ideaTemplates.id, {
    onDelete: "set null",
  }),
  title: text("title").notNull(),
  status: text("status").$type<PostStatus>().notNull().default("idea"),
  platforms: jsonb("platforms")
    .$type<SocialPlatform[]>()
    .notNull()
    .default(["instagram_reels", "tiktok", "youtube_shorts"]),
  pillar: text("pillar").$type<ContentPillar>().notNull().default("drop_showcase"),
  scheduledFor: timestamp("scheduled_for"),
  postedAt: timestamp("posted_at"),
  sortOrder: integer("sort_order").notNull().default(0),

  // Video Asset & Direct Scheduling
  videoUrl: text("video_url"),
  videoFileName: text("video_file_name"),
  videoSizeBytes: integer("video_size_bytes"),
  thumbnailUrl: text("thumbnail_url"),
  editMode: text("edit_mode").$type<EditMode>().notNull().default("manual"),
  reviewStatus: text("review_status").$type<ReviewStatus>().notNull().default("approved"),
  editRecipe: jsonb("edit_recipe").$type<PostEditRecipe | null>(),
  rawCleanedAt: timestamp("raw_cleaned_at"),
  autoPublish: boolean("auto_publish").notNull().default(false),
  platformDeliveries: jsonb("platform_deliveries")
    .$type<PlatformDeliveries>()
    .notNull()
    .default({}),

  // Creative & Filming Execution
  onScreenHookEn: text("on_screen_hook_en").notNull().default(""),
  onScreenHookFr: text("on_screen_hook_fr").notNull().default(""),
  hookVariantsEn: jsonb("hook_variants_en").$type<HookVariants>().notNull().default({}),
  hookVariantsFr: jsonb("hook_variants_fr").$type<HookVariants>().notNull().default({}),
  shotList: jsonb("shot_list").$type<ShotListItem[]>().notNull().default([]),
  audioTimestamp: text("audio_timestamp").default("0:42 - 0:58 (Main Drop)"),

  // Publishing Copy
  captionEn: text("caption_en").notNull().default(""),
  captionFr: text("caption_fr").notNull().default(""),
  ctaEn: text("cta_en").notNull().default(""),
  ctaFr: text("cta_fr").notNull().default(""),
  hashtags: jsonb("hashtags").$type<string[]>().notNull().default([]),
  platformCopy: jsonb("platform_copy").$type<PlatformCopyVariants>().notNull().default({}),
  autoFirstComment: boolean("auto_first_comment").notNull().default(true),
  firstCommentText: text("first_comment_text").notNull().default(""),
  preFlightChecklist: jsonb("pre_flight_checklist")
    .$type<PreFlightChecklist>()
    .notNull()
    .default({
      highResExport: false,
      coverFrameSelected: false,
      audioSynced: false,
      linkInBioUpdated: false,
    }),

  // Post-Publishing Performance Log
  publishedUrl: text("published_url"),
  views: integer("views").notNull().default(0),
  likes: integer("likes").notNull().default(0),
  saves: integer("saves").notNull().default(0),
  shares: integer("shares").notNull().default(0),
  comments: integer("comments").notNull().default(0),
  performanceRating: text("performance_rating").$type<PerformanceRating>(),
  retrospectiveNotes: text("retrospective_notes"),

  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ============================================================================
// 6. Hashtag Presets
// ============================================================================

export const hashtagPresets = pgTable("hashtag_presets", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  isSystem: boolean("is_system").notNull().default(false),
  name: text("name").notNull(),
  platform: text("platform")
    .$type<"all" | "instagram" | "tiktok" | "youtube_shorts">()
    .notNull()
    .default("all"),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ============================================================================
// 7. Raw Uploaded Clips & Persistent Background Job Queue
// ============================================================================

export const socialRawClips = pgTable("social_raw_clips", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  postId: text("post_id")
    .notNull()
    .references(() => socialPosts.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  fileName: text("file_name").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  durationSec: doublePrecision("duration_sec"),
  width: integer("width"),
  height: integer("height"),
  fps: doublePrecision("fps"),
  detectedOffsetSec: doublePrecision("detected_offset_sec"),
  syncConfidence: doublePrecision("sync_confidence"),
  orderIndex: integer("order_index").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const backgroundJobs = pgTable("background_jobs", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  postId: text("post_id").references(() => socialPosts.id, { onDelete: "cascade" }),
  catalogItemId: text("catalog_item_id").references(() => artistCatalogItems.id, {
    onDelete: "cascade",
  }),
  jobType: text("job_type").$type<BackgroundJobType>().notNull(),
  status: text("status").$type<BackgroundJobStatus>().notNull().default("queued"),
  progress: integer("progress").notNull().default(0),
  stageLabel: text("stage_label").notNull().default("Queued"),
  payload: jsonb("payload").$type<JsonRecord>().notNull().default({}),
  result: jsonb("result").$type<JsonRecord | null>(),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  runAfter: timestamp("run_after").notNull().defaultNow(),
  lockedAt: timestamp("locked_at"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  error: text("error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const socialBrollClips = pgTable("social_broll_clips", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull(),
  thumbnailUrl: text("thumbnail_url"),
  label: text("label").notNull().default(""),
  fileName: text("file_name").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  durationSec: doublePrecision("duration_sec"),
  width: integer("width"),
  height: integer("height"),
  fps: doublePrecision("fps"),
  tags: jsonb("tags").$type<BrollVibeTag[]>().notNull().default([]),
  energyLevel: text("energy_level").$type<BrollEnergyLevel>().notNull().default("high"),
  usageCount: integer("usage_count").notNull().default(0),
  lastUsedAt: timestamp("last_used_at"),
  sourceRawClipId: text("source_raw_clip_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type MediaLifecycleTier = "hot" | "infrequent" | "archive";
export type MediaObjectStatus = "pending" | "ready" | "deleted";

export const mediaObjects = pgTable("media_objects", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull().unique(),
  namespace: text("namespace").notNull(),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type").notNull().default("application/octet-stream"),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
  sha256: text("sha256"),
  s3UploadId: text("s3_upload_id"),
  lifecycleTier: text("lifecycle_tier").$type<MediaLifecycleTier>().notNull().default("hot"),
  status: text("status").$type<MediaObjectStatus>().notNull().default("ready"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type NotificationCategory =
  | "job_done"
  | "job_failed"
  | "published"
  | "publish_failed"
  | "review_comment"
  | "approval"
  | "token_expiring"
  | "referral";

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  category: text("category").$type<NotificationCategory>().notNull().default("job_done"),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  href: text("href"),
  readAt: timestamp("read_at"),
  metadata: jsonb("metadata").$type<JsonRecord>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const reviewLinks = pgTable("review_links", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  postId: text("post_id")
    .notNull()
    .references(() => socialPosts.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Client / Label Review"),
  allowApproval: boolean("allow_approval").notNull().default(true),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type ReviewCommentDecision = "comment" | "approved" | "changes_requested";

export const reviewComments = pgTable("review_comments", {
  id: text("id").primaryKey(),
  postId: text("post_id")
    .notNull()
    .references(() => socialPosts.id, { onDelete: "cascade" }),
  reviewLinkId: text("review_link_id").references(() => reviewLinks.id, { onDelete: "set null" }),
  authorName: text("author_name").notNull(),
  authorRole: text("author_role").notNull().default("reviewer"),
  timestampSec: doublePrecision("timestamp_sec"),
  body: text("body").notNull(),
  decision: text("decision").$type<ReviewCommentDecision>().notNull().default("comment"),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const postMetricsSnapshots = pgTable("post_metrics_snapshots", {
  id: text("id").primaryKey(),
  postId: text("post_id")
    .notNull()
    .references(() => socialPosts.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  platform: text("platform").$type<SocialPlatform>().notNull(),
  views: integer("views").notNull().default(0),
  likes: integer("likes").notNull().default(0),
  comments: integer("comments").notNull().default(0),
  shares: integer("shares").notNull().default(0),
  saves: integer("saves").notNull().default(0),
  downstreamClicks: integer("downstream_clicks").notNull().default(0),
  watchTimeSec: doublePrecision("watch_time_sec"),
  completionRatePct: doublePrecision("completion_rate_pct"),
  capturedAt: timestamp("captured_at").notNull().defaultNow(),
});

export const directorConfigs = pgTable("director_configs", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  exploreRatioPct: integer("explore_ratio_pct").notNull().default(20),
  minSamplePosts: integer("min_sample_posts").notNull().default(5),
  minViewsThreshold: integer("min_views_threshold").notNull().default(1000),
  preferredPreset: text("preferred_preset").$type<EditPreset | null>(),
  preferredContentMode: text("preferred_content_mode").$type<ContentMode | null>(),
  preferredHookStyle: text("preferred_hook_style").$type<HookStyleTag | null>(),
  preferredCtaType: text("preferred_cta_type").$type<CtaTypeTag | null>(),
  retiredVariants: jsonb("retired_variants").$type<RetiredVariantEntry[]>().notNull().default([]),
  directorNotes: text("director_notes").notNull().default(""),
  lastWeeklySyncAt: timestamp("last_weekly_sync_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const weeklyAiDigests = pgTable("weekly_ai_digests", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  weekStartDate: timestamp("week_start_date").notNull(),
  weekEndDate: timestamp("week_end_date").notNull(),
  bottleneckDiagnosis: text("bottleneck_diagnosis").notNull(),
  sampleSizeWarning: text("sample_size_warning"),
  keepFormulaSummary: text("keep_formula_summary").notNull(),
  appliedBias: jsonb("applied_bias").$type<DirectorAppliedBias>().notNull().default({}),
  rawAiResponse: text("raw_ai_response").notNull().default(""),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const growthExperiments = pgTable("growth_experiments", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  hypothesis: text("hypothesis").notNull(),
  variable: text("variable").$type<ExperimentVariable>().notNull(),
  controlValue: text("control_value").notNull(),
  challengerValue: text("challenger_value").notNull(),
  targetPlatform: text("target_platform").$type<SocialPlatform | null>(),
  status: text("status").$type<ExperimentStatus>().notNull().default("queued"),
  targetSamplePosts: integer("target_sample_posts").notNull().default(5),
  targetMinViews: integer("target_min_views").notNull().default(2500),
  source: text("source").$type<ExperimentSource>().notNull().default("manual"),
  weeklyDigestId: text("weekly_digest_id").references(() => weeklyAiDigests.id, {
    onDelete: "set null",
  }),
  resultSummary: text("result_summary"),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const saasFeatureIdeas = pgTable("saas_feature_ideas", {
  id: text("id").primaryKey(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  weeklyDigestId: text("weekly_digest_id").references(() => weeklyAiDigests.id, {
    onDelete: "set null",
  }),
  category: text("category").$type<FeatureIdeaCategory>().notNull(),
  title: text("title").notNull(),
  rationale: text("rationale").notNull(),
  impact: text("impact").$type<FeatureIdeaImpact>().notNull().default("medium"),
  effort: text("effort").$type<FeatureIdeaEffort>().notNull().default("medium"),
  priorityScore: integer("priority_score").notNull().default(50),
  status: text("status").$type<FeatureIdeaStatus>().notNull().default("backlog"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const referralCodes = pgTable("referral_codes", {
  id: text("id").primaryKey(),
  code: text("code").notNull().unique(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  signupsCount: integer("signups_count").notNull().default(0),
  creditsAwarded: integer("credits_awarded").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type ApiKeyScope =
  | "posts:read"
  | "posts:write"
  | "analytics:read"
  | "vault:read"
  | "webhooks:manage";

export const apiKeys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  scopes: jsonb("scopes").$type<ApiKeyScope[]>().notNull().default(["posts:read", "analytics:read"]),
  lastUsedAt: timestamp("last_used_at"),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type OutboundWebhookEvent =
  | "render.completed"
  | "render.failed"
  | "post.published"
  | "post.approved"
  | "review.commented";

export const outboundWebhooks = pgTable("outbound_webhooks", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Webhook"),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: jsonb("events").$type<OutboundWebhookEvent[]>().notNull().default(["post.published", "render.completed"]),
  active: boolean("active").notNull().default(true),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastDeliveredAt: timestamp("last_delivered_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  webhookId: text("webhook_id")
    .notNull()
    .references(() => outboundWebhooks.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  eventType: text("event_type").$type<OutboundWebhookEvent>().notNull(),
  statusCode: integer("status_code"),
  success: boolean("success").notNull().default(false),
  durationMs: integer("duration_ms").notNull().default(0),
  error: text("error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const promoKits = pgTable("promo_kits", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  createdByUserId: text("created_by_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  catalogItemId: text("catalog_item_id")
    .notNull()
    .references(() => artistCatalogItems.id, { onDelete: "cascade" }),
  campaignId: text("campaign_id").references(() => releaseCampaigns.id, {
    onDelete: "set null",
  }),
  title: text("title").notNull(),
  pressNote: text("press_note").notNull().default(""),
  requireFeedbackForDownload: boolean("require_feedback_for_download").notNull().default(true),
  allowMasterDownload: boolean("allow_master_download").notNull().default(true),
  includeTeaserClips: boolean("include_teaser_clips").notNull().default(true),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  viewsCount: integer("views_count").notNull().default(0),
  downloadsCount: integer("downloads_count").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const promoKitFeedback = pgTable("promo_kit_feedback", {
  id: text("id").primaryKey(),
  promoKitId: text("promo_kit_id")
    .notNull()
    .references(() => promoKits.id, { onDelete: "cascade" }),
  recipientName: text("recipient_name").notNull(),
  recipientEmail: text("recipient_email").notNull(),
  affiliation: text("affiliation").notNull().default(""),
  rating: integer("rating").notNull().default(5),
  willSupport: boolean("will_support").notNull().default(true),
  favoriteDropLabel: text("favorite_drop_label"),
  comment: text("comment").notNull().default(""),
  downloadedAt: timestamp("downloaded_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type OrganizationRecord = typeof organizations.$inferSelect;
export type WorkspaceRecord = typeof workspaces.$inferSelect;
export type WorkspaceMembershipRecord = typeof workspaceMemberships.$inferSelect;
export type UsageEventRecord = typeof usageEvents.$inferSelect;
export type AuditLogRecord = typeof auditLogs.$inferSelect;
export type MediaObjectRecord = typeof mediaObjects.$inferSelect;
export type NotificationRecord = typeof notifications.$inferSelect;
export type ReviewLinkRecord = typeof reviewLinks.$inferSelect;
export type ReviewCommentRecord = typeof reviewComments.$inferSelect;
export type PostMetricsSnapshotRecord = typeof postMetricsSnapshots.$inferSelect;
export type DirectorConfigRecord = typeof directorConfigs.$inferSelect;
export type WeeklyAiDigestRecord = typeof weeklyAiDigests.$inferSelect;
export type GrowthExperimentRecord = typeof growthExperiments.$inferSelect;
export type SaasFeatureIdeaRecord = typeof saasFeatureIdeas.$inferSelect;
export type ReferralCodeRecord = typeof referralCodes.$inferSelect;
export type ApiKeyRecord = typeof apiKeys.$inferSelect;
export type OutboundWebhookRecord = typeof outboundWebhooks.$inferSelect;
export type WebhookDeliveryRecord = typeof webhookDeliveries.$inferSelect;
export type PromoKitRecord = typeof promoKits.$inferSelect;
export type PromoKitFeedbackRecord = typeof promoKitFeedback.$inferSelect;
export type ArtistProfileRecord = typeof artistProfiles.$inferSelect;
export type SocialConnectionRecord = typeof socialConnections.$inferSelect;
export type ArtistCatalogItemRecord = typeof artistCatalogItems.$inferSelect;
export type ReleaseCampaignRecord = typeof releaseCampaigns.$inferSelect;
export type IdeaTemplateRecord = typeof ideaTemplates.$inferSelect;
export type SocialPostRecord = typeof socialPosts.$inferSelect;
export type HashtagPresetRecord = typeof hashtagPresets.$inferSelect;
export type SocialRawClipRecord = typeof socialRawClips.$inferSelect;
export type SocialBrollClipRecord = typeof socialBrollClips.$inferSelect;
export type BackgroundJobRecord = typeof backgroundJobs.$inferSelect;

