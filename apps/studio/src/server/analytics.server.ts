import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ContentMode,
  type CtaTypeTag,
  type DirectorAppliedBias,
  type DirectorConfigRecord,
  directorConfigs,
  type EditPreset,
  type ExperimentSource,
  type ExperimentStatus,
  type ExperimentVariable,
  type FeatureIdeaCategory,
  type FeatureIdeaEffort,
  type FeatureIdeaImpact,
  type FeatureIdeaStatus,
  type GrowthExperimentRecord,
  growthExperiments,
  type HookStyleTag,
  type PlatformDeliveries,
  type PostMetricsSnapshotRecord,
  postMetricsSnapshots,
  type RetiredVariantEntry,
  type SaasFeatureIdeaRecord,
  saasFeatureIdeas,
  type SocialConnectionRecord,
  type SocialPlatform,
  type SocialPostRecord,
  socialConnections,
  socialPosts,
  weeklyAiDigests,
  workspaces,
} from "@lilsbd/db/schema";
import {
  classifyCtaType,
  classifyHookStyle,
  computeFeaturePriorityScore,
  CTA_TYPE_LABELS,
  HOOK_STYLE_LABELS,
  type WeeklyTelemetryExport,
  type WeeklyTelemetryPostSample,
} from "../lib/weekly-ai-sync";
import type { WeeklyAiSyncPayload } from "./socials.schemas";
import {
  assemblePlatformPostCopy,
  ensureFreshMetaToken,
  ensureFreshTikTokToken,
  ensureFreshYouTubeToken,
} from "./social-publisher.server";

export const DIRECTOR_DEFAULT_MIN_SAMPLE_POSTS = 5;
export const DIRECTOR_DEFAULT_MIN_VARIANT_POSTS = 3;
export const DIRECTOR_DEFAULT_MIN_VIEWS_THRESHOLD = 1000;
export const DIRECTOR_DEFAULT_EXPLORE_RATIO_PCT = 20;
export const GUARDRAIL_MIN_POSTS = 3;
export const GUARDRAIL_BASELINE_DROP_RATIO = 0.55; // Flag/retire if avg views < 55% of rolling baseline (-45%+)
export const GUARDRAIL_COMPLETION_DROP_PTS = 15; // Or completion drops >= 15 pts below rolling baseline

export interface PlatformAnalyticsBreakdown {
  platform: SocialPlatform;
  postsTracked: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  downstreamClicks: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
}

export interface ContentModeComparison {
  mode: ContentMode;
  postsTracked: number;
  totalViews: number;
  avgViewsPerPost: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  downstreamClicks: number;
  shareOfViewsPct: number;
}

export interface TopPerformingPost {
  postId: string;
  title: string;
  contentMode: ContentMode;
  editPreset: EditPreset | null;
  hookStyle: HookStyleTag;
  ctaType: CtaTypeTag;
  hookText: string | null;
  totalViews: number;
  downstreamClicks: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  platforms: SocialPlatform[];
  experimentArm: "exploit" | "explore" | null;
}

export interface BuildingBlockStat {
  variable: ExperimentVariable;
  value: string;
  label: string;
  postsTracked: number;
  totalViews: number;
  avgViews: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  downstreamClicks: number;
  ctrPct: number | null;
  baselineDeltaPct: number | null;
  guardrailStatus: "healthy" | "insufficient_sample" | "warning" | "retired";
  guardrailReason: string | null;
}

export interface GuardrailAlert {
  variable: ExperimentVariable;
  value: string;
  label: string;
  severity: "warning" | "retired";
  reason: string;
  avgViews: number;
  baselineAvgViews: number;
  deltaPct: number;
  postsTracked: number;
}

export interface AutoSuggestedExperiment {
  title: string;
  hypothesis: string;
  variable: ExperimentVariable;
  controlValue: string;
  challengerValue: string;
  targetPlatform: SocialPlatform | null;
  targetSamplePosts: number;
  targetMinViews: number;
}

export interface GrowthExperimentView {
  id: string;
  title: string;
  hypothesis: string;
  variable: ExperimentVariable;
  controlValue: string;
  challengerValue: string;
  targetPlatform: SocialPlatform | null;
  status: ExperimentStatus;
  source: ExperimentSource;
  targetSamplePosts: number;
  targetMinViews: number;
  currentPosts: number;
  currentViews: number;
  avgViews: number;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  downstreamClicks: number;
  baselineDeltaPct: number | null;
  postsProgressPct: number;
  viewsProgressPct: number;
  overallProgressPct: number;
  isReadyToCall: boolean;
  guardrailTriggered: boolean;
  guardrailReason: string | null;
  resultSummary: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface WeeklyAiDigestView {
  id: string;
  weekStartDate: string;
  weekEndDate: string;
  bottleneckDiagnosis: string;
  sampleSizeWarning: string | null;
  keepFormulaSummary: string;
  appliedBias: DirectorAppliedBias;
  createdAt: string;
}

export interface SaasFeatureIdeaView {
  id: string;
  weeklyDigestId: string | null;
  category: FeatureIdeaCategory;
  title: string;
  rationale: string;
  impact: FeatureIdeaImpact;
  effort: FeatureIdeaEffort;
  priorityScore: number;
  status: FeatureIdeaStatus;
  createdAt: string;
}

export interface DirectorIntelligenceState {
  status: "gathering_baseline" | "active_loop";
  sampleGate: {
    minTrackedPosts: number;
    minVariantPosts: number;
    minViewsThreshold: number;
    currentTrackedPosts: number;
    currentTotalViews: number;
    postsRemaining: number;
    progressPct: number;
    isMet: boolean;
  };
  rollingBaseline: {
    postsInWindow: number;
    avgViewsPerPost: number;
    avgEngagementRatePct: number;
    avgCompletionRatePct: number | null;
    avgCtrPct: number | null;
  };
  winningPreset: EditPreset | null;
  leadingPresetCandidate: {
    preset: EditPreset;
    avgViews: number;
    postsTracked: number;
  } | null;
  exploitRatioPct: number;
  exploreRatioPct: number;
  nextSlotArm: "exploit" | "explore";
  nextSlotSummary: string;
  config: {
    exploreRatioPct: number;
    minSamplePosts: number;
    minViewsThreshold: number;
    preferredPreset: EditPreset | null;
    preferredContentMode: ContentMode | null;
    preferredHookStyle: HookStyleTag | null;
    preferredCtaType: CtaTypeTag | null;
    directorNotes: string;
    lastWeeklySyncAt: string | null;
    retiredVariants: RetiredVariantEntry[];
  };
  guardrailAlerts: GuardrailAlert[];
  autoSuggestedExperiment: AutoSuggestedExperiment | null;
}

export interface WorkspaceAnalyticsSummary {
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalSaves: number;
  totalDownstreamClicks: number;
  clickThroughRatePct: number | null;
  engagementRatePct: number;
  avgCompletionRatePct: number | null;
  trackedPostsCount: number;
  publishedPostsCount: number;
  platformBreakdown: PlatformAnalyticsBreakdown[];
  modeComparison: ContentModeComparison[];
  topPosts: TopPerformingPost[];
  winningPreset: EditPreset | null;
  closedLoopPromptHint: string | null;
  directorState: DirectorIntelligenceState;
  buildingBlocks: {
    presets: BuildingBlockStat[];
    modes: BuildingBlockStat[];
    hookStyles: BuildingBlockStat[];
    ctaTypes: BuildingBlockStat[];
  };
  experiments: GrowthExperimentView[];
  latestWeeklyDigest: WeeklyAiDigestView | null;
  weeklyDigestsCount: number;
  featureIdeas: SaasFeatureIdeaView[];
  weeklyTelemetry7d: WeeklyTelemetryExport;
}

export interface DirectorSlotAssignment {
  arm: "exploit" | "explore";
  presetOverride: EditPreset | null;
  experimentId: string | null;
  variable: ExperimentVariable | null;
  variantValue: string | null;
  closedLoopPromptHint: string | null;
}

export async function getOrCreateDirectorConfig(
  userId: string,
  workspaceId: string,
): Promise<DirectorConfigRecord> {
  await ensureSchemaInitialized();
  const [existing] = await db
    .select()
    .from(directorConfigs)
    .where(eq(directorConfigs.workspaceId, workspaceId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(directorConfigs)
    .values({
      id: randomUUID(),
      workspaceId,
      userId,
      exploreRatioPct: DIRECTOR_DEFAULT_EXPLORE_RATIO_PCT,
      minSamplePosts: DIRECTOR_DEFAULT_MIN_SAMPLE_POSTS,
      minViewsThreshold: DIRECTOR_DEFAULT_MIN_VIEWS_THRESHOLD,
      retiredVariants: [],
      directorNotes: "",
    })
    .onConflictDoNothing({ target: directorConfigs.workspaceId })
    .returning();

  if (created) return created;
  const [refetched] = await db
    .select()
    .from(directorConfigs)
    .where(eq(directorConfigs.workspaceId, workspaceId))
    .limit(1);
  return refetched!;
}

export async function recordPostMetricsSnapshot(input: {
  userId: string;
  workspaceId: string;
  postId: string;
  platform: SocialPlatform;
  views: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  downstreamClicks?: number;
  watchTimeSec?: number | null;
  completionRatePct?: number | null;
}): Promise<PostMetricsSnapshotRecord> {
  await ensureSchemaInitialized();
  const [created] = await db
    .insert(postMetricsSnapshots)
    .values({
      id: randomUUID(),
      postId: input.postId,
      workspaceId: input.workspaceId,
      userId: input.userId,
      platform: input.platform,
      views: Math.max(0, Math.round(input.views)),
      likes: Math.max(0, Math.round(input.likes ?? 0)),
      comments: Math.max(0, Math.round(input.comments ?? 0)),
      shares: Math.max(0, Math.round(input.shares ?? 0)),
      saves: Math.max(0, Math.round(input.saves ?? 0)),
      downstreamClicks: Math.max(0, Math.round(input.downstreamClicks ?? 0)),
      watchTimeSec: input.watchTimeSec ?? null,
      completionRatePct: input.completionRatePct ?? null,
    })
    .returning();
  return created!;
}

function formatBlockLabel(variable: ExperimentVariable, value: string): string {
  if (variable === "pacing_preset") {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }
  if (variable === "content_mode") {
    return value === "creator_brand" ? "Creator Brand" : "Music Mode";
  }
  if (variable === "hook_style") {
    return HOOK_STYLE_LABELS[value as HookStyleTag] ?? value;
  }
  if (variable === "cta_type") {
    return CTA_TYPE_LABELS[value as CtaTypeTag] ?? value;
  }
  return value;
}

function isValidEditPreset(value: string | null | undefined): value is EditPreset {
  return value === "subtle" || value === "punchy" || value === "hard";
}

/**
 * Aggregates the latest metrics snapshot per (postId, platform) in a workspace,
 * computes sample-size gated Director intelligence, modular building-block attribution,
 * 80/20 Explore vs. Exploit policy, safety guardrails, active experiment progress,
 * and a 7-day telemetry bundle for the BYO-AI Weekly Sync loop.
 */
export async function getWorkspaceAnalyticsSummary(
  userId: string,
  workspaceId: string,
): Promise<WorkspaceAnalyticsSummary> {
  await ensureSchemaInitialized();
  const [
    posts,
    snapshots,
    config,
    experimentsRows,
    digestsRows,
    featureIdeaRows,
    workspaceRows,
  ] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId))),
    db
      .select()
      .from(postMetricsSnapshots)
      .where(
        and(
          eq(postMetricsSnapshots.userId, userId),
          eq(postMetricsSnapshots.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(postMetricsSnapshots.capturedAt))
      .limit(500),
    getOrCreateDirectorConfig(userId, workspaceId),
    db
      .select()
      .from(growthExperiments)
      .where(
        and(
          eq(growthExperiments.userId, userId),
          eq(growthExperiments.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(growthExperiments.createdAt))
      .limit(40),
    db
      .select()
      .from(weeklyAiDigests)
      .where(
        and(
          eq(weeklyAiDigests.userId, userId),
          eq(weeklyAiDigests.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(weeklyAiDigests.createdAt))
      .limit(12),
    db
      .select()
      .from(saasFeatureIdeas)
      .where(
        and(
          eq(saasFeatureIdeas.userId, userId),
          eq(saasFeatureIdeas.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(saasFeatureIdeas.priorityScore), desc(saasFeatureIdeas.createdAt))
      .limit(40),
    db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
  ]);

  const workspaceName = workspaceRows[0]?.name || "Studio Workspace";
  const postById = new Map(posts.map((p) => [p.id, p]));
  const publishedPostsCount = posts.filter(
    (p) => p.status === "posted" || p.reviewStatus === "published",
  ).length;

  // Keep only the latest snapshot per (postId, platform)
  const latestByPair = new Map<string, PostMetricsSnapshotRecord>();
  for (const snap of snapshots) {
    const pairKey = `${snap.postId}:${snap.platform}`;
    if (!latestByPair.has(pairKey)) {
      latestByPair.set(pairKey, snap);
    }
  }
  const latestSnapshots = Array.from(latestByPair.values());

  let totalViews = 0;
  let totalLikes = 0;
  let totalComments = 0;
  let totalShares = 0;
  let totalSaves = 0;
  let totalDownstreamClicks = 0;
  const completionSamples: number[] = [];

  const byPlatform = new Map<
    SocialPlatform,
    {
      posts: Set<string>;
      views: number;
      likes: number;
      comments: number;
      shares: number;
      saves: number;
      downstreamClicks: number;
      completions: number[];
    }
  >();

  interface PostMetricAgg {
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    engagements: number;
    downstreamClicks: number;
    completions: number[];
    platforms: Set<SocialPlatform>;
    latestCapturedAt: Date;
    viewsByPlatform: Map<SocialPlatform, number>;
  }

  const byPost = new Map<string, PostMetricAgg>();

  for (const snap of latestSnapshots) {
    const clicks = Math.max(0, snap.downstreamClicks ?? 0);
    totalViews += snap.views;
    totalLikes += snap.likes;
    totalComments += snap.comments;
    totalShares += snap.shares;
    totalSaves += snap.saves;
    totalDownstreamClicks += clicks;
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      completionSamples.push(snap.completionRatePct);
    }

    const pEntry = byPlatform.get(snap.platform) ?? {
      posts: new Set<string>(),
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      downstreamClicks: 0,
      completions: [],
    };
    pEntry.posts.add(snap.postId);
    pEntry.views += snap.views;
    pEntry.likes += snap.likes;
    pEntry.comments += snap.comments;
    pEntry.shares += snap.shares;
    pEntry.saves += snap.saves;
    pEntry.downstreamClicks += clicks;
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      pEntry.completions.push(snap.completionRatePct);
    }
    byPlatform.set(snap.platform, pEntry);

    const postAgg = byPost.get(snap.postId) ?? {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      engagements: 0,
      downstreamClicks: 0,
      completions: [],
      platforms: new Set<SocialPlatform>(),
      latestCapturedAt: new Date(snap.capturedAt),
      viewsByPlatform: new Map<SocialPlatform, number>(),
    };
    postAgg.views += snap.views;
    postAgg.likes += snap.likes;
    postAgg.comments += snap.comments;
    postAgg.shares += snap.shares;
    postAgg.saves += snap.saves;
    postAgg.engagements += snap.likes + snap.comments + snap.shares + snap.saves;
    postAgg.downstreamClicks += clicks;
    postAgg.platforms.add(snap.platform);
    postAgg.viewsByPlatform.set(
      snap.platform,
      (postAgg.viewsByPlatform.get(snap.platform) ?? 0) + snap.views,
    );
    const snapDate = new Date(snap.capturedAt);
    if (snapDate > postAgg.latestCapturedAt) {
      postAgg.latestCapturedAt = snapDate;
    }
    if (typeof snap.completionRatePct === "number" && Number.isFinite(snap.completionRatePct)) {
      postAgg.completions.push(snap.completionRatePct);
    }
    byPost.set(snap.postId, postAgg);
  }

  const totalEngagements = totalLikes + totalComments + totalShares + totalSaves;
  const engagementRatePct =
    totalViews > 0 ? Number(((totalEngagements / totalViews) * 100).toFixed(2)) : 0;
  const avgCompletionRatePct =
    completionSamples.length > 0
      ? Number(
          (
            completionSamples.reduce((acc, v) => acc + v, 0) / completionSamples.length
          ).toFixed(1),
        )
      : null;
  const clickThroughRatePct =
    totalViews > 0 && totalDownstreamClicks > 0
      ? Number(((totalDownstreamClicks / totalViews) * 100).toFixed(2))
      : null;

  const platformBreakdown: PlatformAnalyticsBreakdown[] = Array.from(byPlatform.entries())
    .map(([platform, agg]) => {
      const eng = agg.likes + agg.comments + agg.shares + agg.saves;
      return {
        platform,
        postsTracked: agg.posts.size,
        views: agg.views,
        likes: agg.likes,
        comments: agg.comments,
        shares: agg.shares,
        saves: agg.saves,
        downstreamClicks: agg.downstreamClicks,
        engagementRatePct: agg.views > 0 ? Number(((eng / agg.views) * 100).toFixed(2)) : 0,
        avgCompletionRatePct:
          agg.completions.length > 0
            ? Number(
                (agg.completions.reduce((a, b) => a + b, 0) / agg.completions.length).toFixed(1),
              )
            : null,
      };
    })
    .sort((a, b) => b.views - a.views);

  // Enrich each tracked post with modular building-block attributes
  interface TrackedPostEnriched {
    post: SocialPostRecord;
    agg: PostMetricAgg;
    contentMode: ContentMode;
    editPreset: EditPreset | null;
    hookStyle: HookStyleTag;
    ctaType: CtaTypeTag;
    hookText: string | null;
    avgCompletionRatePct: number | null;
    engagementRatePct: number;
    referenceDate: Date;
  }

  const trackedEnriched: TrackedPostEnriched[] = [];
  for (const [postId, agg] of byPost.entries()) {
    const post = postById.get(postId);
    if (!post) continue;
    const contentMode: ContentMode =
      post.contentMode === "creator_brand" ? "creator_brand" : "music";
    const editPreset = isValidEditPreset(post.editRecipe?.preset) ? post.editRecipe.preset : null;
    const hookText = post.editRecipe?.hookOverlayText?.trim() || post.onScreenHookEn?.trim() || null;
    const hookStyle = classifyHookStyle({
      explicitHookStyle: post.editRecipe?.experimentMeta?.hookStyle ?? null,
      hookText,
      hookVariants: post.hookVariantsEn,
      pillar: post.pillar,
    });
    const ctaType = classifyCtaType({
      explicitCtaType: post.editRecipe?.experimentMeta?.ctaType ?? null,
      ctaText: post.ctaEn,
      caption: post.captionEn,
      firstComment: post.firstCommentText,
    });
    const postAvgComp =
      agg.completions.length > 0
        ? Number((agg.completions.reduce((a, b) => a + b, 0) / agg.completions.length).toFixed(1))
        : null;
    const postEngRate = agg.views > 0 ? Number(((agg.engagements / agg.views) * 100).toFixed(2)) : 0;
    const referenceDate = post.postedAt
      ? new Date(post.postedAt)
      : agg.latestCapturedAt;

    trackedEnriched.push({
      post,
      agg,
      contentMode,
      editPreset,
      hookStyle,
      ctaType,
      hookText,
      avgCompletionRatePct: postAvgComp,
      engagementRatePct: postEngRate,
      referenceDate,
    });
  }

  // Rolling baseline (last 30 days, falling back to all tracked posts when fewer than 3 are in the 30d window)
  const nowMs = Date.now();
  const thirtyDaysAgoMs = nowMs - 30 * 86_400_000;
  const recent30d = trackedEnriched.filter((item) => item.referenceDate.getTime() >= thirtyDaysAgoMs);
  const baselinePool = recent30d.length >= 3 ? recent30d : trackedEnriched;
  const baselineViews = baselinePool.reduce((s, item) => s + item.agg.views, 0);
  const baselineEngagements = baselinePool.reduce((s, item) => s + item.agg.engagements, 0);
  const baselineClicks = baselinePool.reduce((s, item) => s + item.agg.downstreamClicks, 0);
  const baselineCompletions = baselinePool
    .map((item) => item.avgCompletionRatePct)
    .filter((v): v is number => v !== null);

  const rollingBaseline = {
    postsInWindow: baselinePool.length,
    avgViewsPerPost: baselinePool.length > 0 ? Math.round(baselineViews / baselinePool.length) : 0,
    avgEngagementRatePct:
      baselineViews > 0 ? Number(((baselineEngagements / baselineViews) * 100).toFixed(2)) : 0,
    avgCompletionRatePct:
      baselineCompletions.length > 0
        ? Number(
            (
              baselineCompletions.reduce((a, b) => a + b, 0) / baselineCompletions.length
            ).toFixed(1),
          )
        : null,
    avgCtrPct:
      baselineViews > 0 && baselineClicks > 0
        ? Number(((baselineClicks / baselineViews) * 100).toFixed(2))
        : null,
  };

  // Helper to aggregate modular building blocks & evaluate safety guardrails
  const existingRetired: RetiredVariantEntry[] = Array.isArray(config.retiredVariants)
    ? [...config.retiredVariants]
    : [];
  const retiredKeySet = new Set(existingRetired.map((r) => `${r.variable}:${r.value}`));
  const newlyRetired: RetiredVariantEntry[] = [];
  const guardrailAlerts: GuardrailAlert[] = [];

  function buildBlockStats(
    variable: ExperimentVariable,
    entries: Array<{ value: string; item: TrackedPostEnriched }>,
    ensureValues: string[] = [],
  ): BuildingBlockStat[] {
    const buckets = new Map<
      string,
      {
        count: number;
        views: number;
        engagements: number;
        clicks: number;
        completions: number[];
      }
    >();
    for (const v of ensureValues) {
      buckets.set(v, { count: 0, views: 0, engagements: 0, clicks: 0, completions: [] });
    }
    for (const { value, item } of entries) {
      const bucket = buckets.get(value) ?? {
        count: 0,
        views: 0,
        engagements: 0,
        clicks: 0,
        completions: [],
      };
      bucket.count += 1;
      bucket.views += item.agg.views;
      bucket.engagements += item.agg.engagements;
      bucket.clicks += item.agg.downstreamClicks;
      if (item.avgCompletionRatePct !== null) {
        bucket.completions.push(item.avgCompletionRatePct);
      }
      buckets.set(value, bucket);
    }

    const canEvaluateGuardrail =
      rollingBaseline.postsInWindow >= GUARDRAIL_MIN_POSTS && rollingBaseline.avgViewsPerPost > 0;

    return Array.from(buckets.entries())
      .map(([value, b]) => {
        const avgViews = b.count > 0 ? Math.round(b.views / b.count) : 0;
        const engPct = b.views > 0 ? Number(((b.engagements / b.views) * 100).toFixed(2)) : 0;
        const avgComp =
          b.completions.length > 0
            ? Number((b.completions.reduce((x, y) => x + y, 0) / b.completions.length).toFixed(1))
            : null;
        const ctr =
          b.views > 0 && b.clicks > 0 ? Number(((b.clicks / b.views) * 100).toFixed(2)) : null;
        const baselineDeltaPct =
          b.count > 0 && rollingBaseline.avgViewsPerPost > 0
            ? Math.round(((avgViews - rollingBaseline.avgViewsPerPost) / rollingBaseline.avgViewsPerPost) * 100)
            : null;

        const key = `${variable}:${value}`;
        let guardrailStatus: BuildingBlockStat["guardrailStatus"] =
          b.count < GUARDRAIL_MIN_POSTS ? "insufficient_sample" : "healthy";
        let guardrailReason: string | null = null;

        const persistedRetire = existingRetired.find(
          (r) => r.variable === variable && r.value === value,
        );
        if (persistedRetire) {
          guardrailStatus = "retired";
          guardrailReason = persistedRetire.reason;
        } else if (canEvaluateGuardrail && b.count >= 2) {
          const viewsTanked = avgViews < rollingBaseline.avgViewsPerPost * GUARDRAIL_BASELINE_DROP_RATIO;
          const compTanked =
            avgComp !== null &&
            rollingBaseline.avgCompletionRatePct !== null &&
            avgComp <= rollingBaseline.avgCompletionRatePct - GUARDRAIL_COMPLETION_DROP_PTS;

          if (viewsTanked || compTanked) {
            const reason = viewsTanked
              ? `Avg views (${avgViews.toLocaleString()}) dropped ${Math.abs(baselineDeltaPct ?? 45)}% below rolling baseline (${rollingBaseline.avgViewsPerPost.toLocaleString()}) across ${b.count} posts.`
              : `Completion rate (${avgComp}%) dropped >${GUARDRAIL_COMPLETION_DROP_PTS} pts below baseline (${rollingBaseline.avgCompletionRatePct}%).`;

            if (b.count >= GUARDRAIL_MIN_POSTS) {
              guardrailStatus = "retired";
              guardrailReason = reason;
              if (variable === "pacing_preset" && !retiredKeySet.has(key)) {
                retiredKeySet.add(key);
                newlyRetired.push({
                  variable,
                  value,
                  reason,
                  retiredAt: new Date().toISOString(),
                });
              }
            } else {
              guardrailStatus = "warning";
              guardrailReason = `Early drop signal (${b.count}/${GUARDRAIL_MIN_POSTS} posts before auto-retire): ${reason}`;
            }
          }
        }

        if (guardrailStatus === "retired" || guardrailStatus === "warning") {
          guardrailAlerts.push({
            variable,
            value,
            label: formatBlockLabel(variable, value),
            severity: guardrailStatus,
            reason: guardrailReason ?? "Performance significantly below rolling baseline.",
            avgViews,
            baselineAvgViews: rollingBaseline.avgViewsPerPost,
            deltaPct: baselineDeltaPct ?? 0,
            postsTracked: b.count,
          });
        }

        return {
          variable,
          value,
          label: formatBlockLabel(variable, value),
          postsTracked: b.count,
          totalViews: b.views,
          avgViews,
          engagementRatePct: engPct,
          avgCompletionRatePct: avgComp,
          downstreamClicks: b.clicks,
          ctrPct: ctr,
          baselineDeltaPct,
          guardrailStatus,
          guardrailReason,
        };
      })
      .sort((a, b) => b.avgViews - a.avgViews || b.postsTracked - a.postsTracked);
  }

  const presetBlocks = buildBlockStats(
    "pacing_preset",
    trackedEnriched
      .filter((i): i is TrackedPostEnriched & { editPreset: EditPreset } => i.editPreset !== null)
      .map((item) => ({ value: item.editPreset, item })),
    ["subtle", "punchy", "hard"],
  );
  const modeBlocks = buildBlockStats(
    "content_mode",
    trackedEnriched.map((item) => ({ value: item.contentMode, item })),
    ["music", "creator_brand"],
  );
  const hookBlocks = buildBlockStats(
    "hook_style",
    trackedEnriched.map((item) => ({ value: item.hookStyle, item })),
  );
  const ctaBlocks = buildBlockStats(
    "cta_type",
    trackedEnriched.map((item) => ({ value: item.ctaType, item })),
  );

  // Persist any newly auto-retired preset guardrails onto director_configs
  const mergedRetiredVariants = [...existingRetired, ...newlyRetired];
  if (newlyRetired.length > 0) {
    await db
      .update(directorConfigs)
      .set({
        retiredVariants: mergedRetiredVariants,
        updatedAt: new Date(),
      })
      .where(eq(directorConfigs.id, config.id));
  }

  // Mode comparison (with exact share of views — no fake 50/50 when views === 0)
  const musicBlock = modeBlocks.find((b) => b.value === "music");
  const creatorBlock = modeBlocks.find((b) => b.value === "creator_brand");
  const totalModeViews = (musicBlock?.totalViews ?? 0) + (creatorBlock?.totalViews ?? 0);
  const modeComparison: ContentModeComparison[] = (["music", "creator_brand"] as const).map(
    (mode) => {
      const b = mode === "music" ? musicBlock : creatorBlock;
      const views = b?.totalViews ?? 0;
      const shareOfViewsPct =
        totalModeViews > 0 ? Math.round((views / totalModeViews) * 100) : 0;
      return {
        mode,
        postsTracked: b?.postsTracked ?? 0,
        totalViews: views,
        avgViewsPerPost: b?.avgViews ?? 0,
        engagementRatePct: b?.engagementRatePct ?? 0,
        avgCompletionRatePct: b?.avgCompletionRatePct ?? null,
        downstreamClicks: b?.downstreamClicks ?? 0,
        shareOfViewsPct,
      };
    },
  );

  // Sample-Size Gate for Winning Preset & Director Loop
  const minTrackedPosts = Math.max(3, config.minSamplePosts || DIRECTOR_DEFAULT_MIN_SAMPLE_POSTS);
  const minViewsThreshold = Math.max(
    200,
    config.minViewsThreshold || DIRECTOR_DEFAULT_MIN_VIEWS_THRESHOLD,
  );
  const minVariantPosts = Math.min(DIRECTOR_DEFAULT_MIN_VARIANT_POSTS, minTrackedPosts);

  const trackedPostsCount = byPost.size;
  const workspaceGateMet =
    trackedPostsCount >= minTrackedPosts && totalViews >= minViewsThreshold;

  const nonRetiredPresetsWithData = presetBlocks.filter(
    (p) => p.postsTracked > 0 && p.guardrailStatus !== "retired",
  );
  const leadingPresetBlock = nonRetiredPresetsWithData[0] ?? null;

  const leadingPresetCandidate =
    leadingPresetBlock && isValidEditPreset(leadingPresetBlock.value)
      ? {
          preset: leadingPresetBlock.value,
          avgViews: leadingPresetBlock.avgViews,
          postsTracked: leadingPresetBlock.postsTracked,
        }
      : null;

  // Winning preset is ONLY declared once the sample-size gate passes AND the leading preset has enough posts + views
  const presetWinnerEligible =
    workspaceGateMet &&
    leadingPresetBlock !== null &&
    isValidEditPreset(leadingPresetBlock.value) &&
    leadingPresetBlock.postsTracked >= minVariantPosts &&
    leadingPresetBlock.totalViews >= minViewsThreshold;

  const winningPreset: EditPreset | null = presetWinnerEligible
    ? (leadingPresetBlock.value as EditPreset)
    : null;

  // Evaluate Growth Experiments against live tracked posts & safety guardrails
  const experimentViews: GrowthExperimentView[] = [];
  for (const exp of experimentsRows) {
    const startedMs = exp.startedAt ? new Date(exp.startedAt).getTime() : new Date(exp.createdAt).getTime();

    const matchingPosts = trackedEnriched.filter((item) => {
      // Direct experiment tag match always counts
      if (item.post.editRecipe?.experimentMeta?.experimentId === exp.id) {
        return true;
      }
      // For queued experiments, don't count historical posts yet
      if (exp.status === "queued") return false;
      // Only attribute posts from/after experiment start (with small 24h tolerance for same-day logs)
      if (item.referenceDate.getTime() < startedMs - 86_400_000) return false;
      if (exp.targetPlatform && !item.agg.platforms.has(exp.targetPlatform)) return false;

      if (exp.variable === "pacing_preset") return item.editPreset === exp.challengerValue;
      if (exp.variable === "content_mode") return item.contentMode === exp.challengerValue;
      if (exp.variable === "hook_style") return item.hookStyle === exp.challengerValue;
      if (exp.variable === "cta_type") return item.ctaType === exp.challengerValue;
      if (exp.variable === "platform_focus") {
        return item.agg.platforms.has(exp.challengerValue as SocialPlatform);
      }
      return false;
    });

    const currentPosts = matchingPosts.length;
    const currentViews = matchingPosts.reduce((s, i) => s + i.agg.views, 0);
    const currentEngagements = matchingPosts.reduce((s, i) => s + i.agg.engagements, 0);
    const currentClicks = matchingPosts.reduce((s, i) => s + i.agg.downstreamClicks, 0);
    const comps = matchingPosts
      .map((i) => i.avgCompletionRatePct)
      .filter((v): v is number => v !== null);

    const avgViews = currentPosts > 0 ? Math.round(currentViews / currentPosts) : 0;
    const engPct =
      currentViews > 0 ? Number(((currentEngagements / currentViews) * 100).toFixed(2)) : 0;
    const avgComp =
      comps.length > 0 ? Number((comps.reduce((a, b) => a + b, 0) / comps.length).toFixed(1)) : null;

    const baselineDeltaPct =
      currentPosts > 0 && rollingBaseline.avgViewsPerPost > 0
        ? Math.round(
            ((avgViews - rollingBaseline.avgViewsPerPost) / rollingBaseline.avgViewsPerPost) * 100,
          )
        : null;

    const targetPosts = Math.max(1, exp.targetSamplePosts || DIRECTOR_DEFAULT_MIN_SAMPLE_POSTS);
    const targetViews = Math.max(100, exp.targetMinViews || 2500);
    const postsProgressPct = Math.min(100, Math.round((currentPosts / targetPosts) * 100));
    const viewsProgressPct = Math.min(100, Math.round((currentViews / targetViews) * 100));
    const overallProgressPct = Math.round((postsProgressPct + viewsProgressPct) / 2);
    const isReadyToCall = currentPosts >= targetPosts && currentViews >= targetViews;

    let effectiveStatus: ExperimentStatus = exp.status;
    let guardrailTriggered = exp.status === "retired_guardrail";
    let guardrailReason: string | null =
      exp.status === "retired_guardrail" ? exp.resultSummary : null;
    let effectiveResultSummary = exp.resultSummary;

    // Auto-retire active experiment if it tanks performance across >= 3 posts
    if (
      exp.status === "active" &&
      currentPosts >= GUARDRAIL_MIN_POSTS &&
      rollingBaseline.postsInWindow >= GUARDRAIL_MIN_POSTS &&
      rollingBaseline.avgViewsPerPost > 0 &&
      avgViews < rollingBaseline.avgViewsPerPost * GUARDRAIL_BASELINE_DROP_RATIO
    ) {
      guardrailTriggered = true;
      guardrailReason = `Auto-retired by safety guardrail: challenger averaged ${avgViews.toLocaleString()} views (${baselineDeltaPct ?? -45}% vs rolling baseline ${rollingBaseline.avgViewsPerPost.toLocaleString()}) across ${currentPosts} posts.`;
      effectiveStatus = "retired_guardrail";
      effectiveResultSummary = guardrailReason;
      await db
        .update(growthExperiments)
        .set({
          status: "retired_guardrail",
          resultSummary: guardrailReason,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(growthExperiments.id, exp.id));
    }

    experimentViews.push({
      id: exp.id,
      title: exp.title,
      hypothesis: exp.hypothesis,
      variable: exp.variable,
      controlValue: exp.controlValue,
      challengerValue: exp.challengerValue,
      targetPlatform: exp.targetPlatform,
      status: effectiveStatus,
      source: exp.source,
      targetSamplePosts: targetPosts,
      targetMinViews: targetViews,
      currentPosts,
      currentViews,
      avgViews,
      engagementRatePct: engPct,
      avgCompletionRatePct: avgComp,
      downstreamClicks: currentClicks,
      baselineDeltaPct,
      postsProgressPct,
      viewsProgressPct,
      overallProgressPct,
      isReadyToCall,
      guardrailTriggered,
      guardrailReason,
      resultSummary: effectiveResultSummary,
      startedAt: exp.startedAt ? new Date(exp.startedAt).toISOString() : null,
      completedAt: exp.completedAt ? new Date(exp.completedAt).toISOString() : null,
      createdAt: new Date(exp.createdAt).toISOString(),
    });
  }

  // Auto-suggest a smart single-variable challenger experiment when no active experiment exists
  const activeExperiment = experimentViews.find((e) => e.status === "active") ?? null;
  const queuedExperiments = experimentViews.filter((e) => e.status === "queued");

  let autoSuggestedExperiment: AutoSuggestedExperiment | null = null;
  if (!activeExperiment && queuedExperiments.length === 0) {
    const musicCount = musicBlock?.postsTracked ?? 0;
    const creatorCount = creatorBlock?.postsTracked ?? 0;

    if (creatorCount === 0 && musicCount > 0) {
      autoSuggestedExperiment = {
        title: "Test Creator Brand Mode (0% baseline)",
        hypothesis:
          "Creator Brand Mode is sitting at 0% of tracked output. Dedicating 20% of slots to direct artist/studio clips tests whether personality-led hooks lift saves and profile clicks.",
        variable: "content_mode",
        controlValue: "music",
        challengerValue: "creator_brand",
        targetPlatform: null,
        targetSamplePosts: 5,
        targetMinViews: Math.max(1500, rollingBaseline.avgViewsPerPost * 3),
      };
    } else if (platformBreakdown.length >= 2) {
      const weakestPlatform = platformBreakdown[platformBreakdown.length - 1]!;
      const strongestPlatform = platformBreakdown[0]!;
      if (weakestPlatform.views < strongestPlatform.views * 0.6) {
        const leadingHook = hookBlocks[0]?.value ?? "showcase";
        const challengerHook = leadingHook === "curiosity" ? "contrarian" : "curiosity";
        autoSuggestedExperiment = {
          title: `Test ${HOOK_STYLE_LABELS[challengerHook]} hooks on ${weakestPlatform.platform.replace("_", " ")}`,
          hypothesis: `Reach on ${weakestPlatform.platform.replace("_", " ")} trails your top channel. Testing ${HOOK_STYLE_LABELS[challengerHook]} openers isolates whether stronger 0–2s hooks fix early drop-off.`,
          variable: "hook_style",
          controlValue: leadingHook,
          challengerValue: challengerHook,
          targetPlatform: weakestPlatform.platform,
          targetSamplePosts: 5,
          targetMinViews: Math.max(1500, weakestPlatform.views),
        };
      }
    }

    if (!autoSuggestedExperiment) {
      const untestedPreset = (["punchy", "hard", "subtle"] as const).find((preset) => {
        const stat = presetBlocks.find((b) => b.value === preset);
        return (stat?.postsTracked ?? 0) < 2 && stat?.guardrailStatus !== "retired";
      });
      if (untestedPreset) {
        const controlPreset =
          config.preferredPreset ?? winningPreset ?? leadingPresetCandidate?.preset ?? "punchy";
        if (controlPreset !== untestedPreset) {
          autoSuggestedExperiment = {
            title: `Test "${untestedPreset}" pacing preset vs "${controlPreset}"`,
            hypothesis: `Isolate "${untestedPreset}" beat FX intensity on 20% of upcoming clips to test completion rate against "${controlPreset}".`,
            variable: "pacing_preset",
            controlValue: controlPreset,
            challengerValue: untestedPreset,
            targetPlatform: null,
            targetSamplePosts: 5,
            targetMinViews: Math.max(2000, rollingBaseline.avgViewsPerPost * 3),
          };
        }
      }
    }
  }

  // 80/20 Explore vs. Exploit next slot calculation
  const exploreRatioPct = Math.max(
    0,
    Math.min(50, config.exploreRatioPct ?? DIRECTOR_DEFAULT_EXPLORE_RATIO_PCT),
  );
  const exploitRatioPct = 100 - exploreRatioPct;
  const exploreCadence = exploreRatioPct > 0 ? Math.max(2, Math.round(100 / exploreRatioPct)) : 0;
  const totalWorkspacePosts = posts.length;
  const nextIsExplore =
    Boolean(activeExperiment) &&
    exploreCadence > 0 &&
    (totalWorkspacePosts + 1) % exploreCadence === 0;

  const effectiveExploitPreset =
    config.preferredPreset ?? winningPreset ?? null;

  const nextSlotSummary = nextIsExplore && activeExperiment
    ? `Explore slot (${exploreRatioPct}%): test "${activeExperiment.challengerValue}" for "${activeExperiment.title}".`
    : effectiveExploitPreset
      ? `Exploit slot (${exploitRatioPct}%): run "${effectiveExploitPreset}" pacing${config.preferredHookStyle ? ` + ${HOOK_STYLE_LABELS[config.preferredHookStyle]} hooks` : ""}.`
      : `Baseline gathering (${trackedPostsCount}/${minTrackedPosts} tracked posts): collecting unbiased metrics before locking a preset.`;

  const directorState: DirectorIntelligenceState = {
    status: workspaceGateMet || Boolean(config.preferredPreset) ? "active_loop" : "gathering_baseline",
    sampleGate: {
      minTrackedPosts,
      minVariantPosts,
      minViewsThreshold,
      currentTrackedPosts: trackedPostsCount,
      currentTotalViews: totalViews,
      postsRemaining: Math.max(0, minTrackedPosts - trackedPostsCount),
      progressPct: Math.min(100, Math.round((trackedPostsCount / minTrackedPosts) * 100)),
      isMet: workspaceGateMet,
    },
    rollingBaseline,
    winningPreset,
    leadingPresetCandidate,
    exploitRatioPct,
    exploreRatioPct,
    nextSlotArm: nextIsExplore ? "explore" : "exploit",
    nextSlotSummary,
    config: {
      exploreRatioPct,
      minSamplePosts: minTrackedPosts,
      minViewsThreshold,
      preferredPreset: config.preferredPreset ?? null,
      preferredContentMode: config.preferredContentMode ?? null,
      preferredHookStyle: config.preferredHookStyle ?? null,
      preferredCtaType: config.preferredCtaType ?? null,
      directorNotes: config.directorNotes ?? "",
      lastWeeklySyncAt: config.lastWeeklySyncAt
        ? new Date(config.lastWeeklySyncAt).toISOString()
        : null,
      retiredVariants: mergedRetiredVariants,
    },
    guardrailAlerts,
    autoSuggestedExperiment,
  };

  // Top posts leaderboard
  const topPosts: TopPerformingPost[] = trackedEnriched
    .map((item) => ({
      postId: item.post.id,
      title: item.post.title,
      contentMode: item.contentMode,
      editPreset: item.editPreset,
      hookStyle: item.hookStyle,
      ctaType: item.ctaType,
      hookText: item.hookText,
      totalViews: item.agg.views,
      downstreamClicks: item.agg.downstreamClicks,
      engagementRatePct: item.engagementRatePct,
      avgCompletionRatePct: item.avgCompletionRatePct,
      platforms: Array.from(item.agg.platforms),
      experimentArm: item.post.editRecipe?.experimentMeta?.arm ?? null,
    }))
    .sort((a, b) => b.totalViews - a.totalViews);

  // Build smart, sample-gated closedLoopPromptHint for AI Director
  const topHooks = topPosts
    .slice(0, 3)
    .map((p) => p.hookText || p.title)
    .filter(Boolean);

  const retiredPresetNames = mergedRetiredVariants
    .filter((r) => r.variable === "pacing_preset")
    .map((r) => r.value);

  const hintParts: string[] = [];
  if (trackedPostsCount > 0) {
    if (workspaceGateMet) {
      hintParts.push(
        `Historical performance (${trackedPostsCount} tracked posts, ${engagementRatePct}% avg eng, ${rollingBaseline.avgViewsPerPost} avg views/post):`,
      );
      if (effectiveExploitPreset) {
        hintParts.push(`Exploit formula (${exploitRatioPct}%): favor "${effectiveExploitPreset}" pacing preset.`);
      }
    } else {
      hintParts.push(
        `Gathering baseline (${trackedPostsCount}/${minTrackedPosts} tracked posts — sample size not yet statistically significant; do NOT lock into a single preset yet).`,
      );
    }

    if (retiredPresetNames.length > 0) {
      hintParts.push(
        `Guardrail-retired presets to AVOID: ${retiredPresetNames.map((p) => `"${p}"`).join(", ")}.`,
      );
    }

    if (activeExperiment) {
      hintParts.push(
        `Active ${exploreRatioPct}% experiment "${activeExperiment.title}": testing ${activeExperiment.variable}="${activeExperiment.challengerValue}" vs "${activeExperiment.controlValue}" (${activeExperiment.currentPosts}/${activeExperiment.targetSamplePosts} posts).`,
      );
    }

    if (config.directorNotes.trim()) {
      hintParts.push(`Weekly AI Sync directive: ${config.directorNotes.trim()}`);
    }

    if (topHooks.length > 0) {
      hintParts.push(
        `Top-performing hooks for inspiration (do not copy verbatim): ${topHooks.map((h) => `"${h}"`).join("; ")}.`,
      );
    }
  } else if (config.directorNotes.trim() || activeExperiment) {
    if (activeExperiment) {
      hintParts.push(
        `Active experiment "${activeExperiment.title}": test ${activeExperiment.variable}="${activeExperiment.challengerValue}".`,
      );
    }
    if (config.directorNotes.trim()) {
      hintParts.push(`Director directive: ${config.directorNotes.trim()}`);
    }
  }

  const closedLoopPromptHint = hintParts.length > 0 ? hintParts.join(" ") : null;

  // Build 7-day telemetry export for BYO-AI Weekly Sync
  const windowEnd = new Date(nowMs);
  const windowStart = new Date(nowMs - 7 * 86_400_000);
  const recent7dItems = trackedEnriched.filter(
    (item) =>
      item.referenceDate.getTime() >= windowStart.getTime() ||
      item.agg.latestCapturedAt.getTime() >= windowStart.getTime(),
  );

  const w7Views = recent7dItems.reduce((s, i) => s + i.agg.views, 0);
  const w7Likes = recent7dItems.reduce((s, i) => s + i.agg.likes, 0);
  const w7Comments = recent7dItems.reduce((s, i) => s + i.agg.comments, 0);
  const w7Shares = recent7dItems.reduce((s, i) => s + i.agg.shares, 0);
  const w7Saves = recent7dItems.reduce((s, i) => s + i.agg.saves, 0);
  const w7Clicks = recent7dItems.reduce((s, i) => s + i.agg.downstreamClicks, 0);
  const w7Engagements = w7Likes + w7Comments + w7Shares + w7Saves;
  const w7Comps = recent7dItems
    .map((i) => i.avgCompletionRatePct)
    .filter((v): v is number => v !== null);

  const recentPosts7d: WeeklyTelemetryPostSample[] = (
    recent7dItems.length > 0 ? recent7dItems : trackedEnriched
  )
    .slice()
    .sort((a, b) => b.agg.views - a.agg.views)
    .slice(0, 15)
    .map((item) => ({
      title: item.post.title,
      postedAt: item.post.postedAt ? new Date(item.post.postedAt).toISOString() : null,
      contentMode: item.contentMode,
      editPreset: item.editPreset,
      hookStyle: item.hookStyle,
      ctaType: item.ctaType,
      hookText: item.hookText,
      platforms: Array.from(item.agg.platforms),
      views: item.agg.views,
      likes: item.agg.likes,
      comments: item.agg.comments,
      shares: item.agg.shares,
      saves: item.agg.saves,
      downstreamClicks: item.agg.downstreamClicks,
      engagementRatePct: item.engagementRatePct,
      completionRatePct: item.avgCompletionRatePct,
    }));

  const weeklyTelemetry7d: WeeklyTelemetryExport = {
    workspaceName,
    windowStartIso: windowStart.toISOString(),
    windowEndIso: windowEnd.toISOString(),
    sampleGate: {
      minTrackedPosts,
      minViewsThreshold,
      trackedPostsTotal: trackedPostsCount,
      trackedPosts7d: recent7dItems.length,
      totalViewsTotal: totalViews,
      totalViews7d: w7Views,
      isSampleSufficient: workspaceGateMet,
    },
    overallTotals: {
      views: totalViews,
      engagementRatePct,
      avgCompletionRatePct,
      downstreamClicks: totalDownstreamClicks,
      publishedPostsCount,
      trackedPostsCount,
    },
    window7dTotals: {
      views: w7Views,
      likes: w7Likes,
      comments: w7Comments,
      shares: w7Shares,
      saves: w7Saves,
      downstreamClicks: w7Clicks,
      engagementRatePct:
        w7Views > 0 ? Number(((w7Engagements / w7Views) * 100).toFixed(2)) : 0,
      avgCompletionRatePct:
        w7Comps.length > 0
          ? Number((w7Comps.reduce((a, b) => a + b, 0) / w7Comps.length).toFixed(1))
          : null,
      trackedPostsCount: recent7dItems.length,
    },
    directorPolicy: {
      status: directorState.status,
      exploreRatioPct,
      exploitRatioPct,
      winningPreset,
      leadingPresetCandidate: leadingPresetCandidate?.preset ?? null,
      preferredPreset: config.preferredPreset ?? null,
      preferredContentMode: config.preferredContentMode ?? null,
      preferredHookStyle: config.preferredHookStyle ?? null,
      preferredCtaType: config.preferredCtaType ?? null,
      retiredVariants: mergedRetiredVariants.map((r) => ({
        variable: r.variable,
        value: r.value,
        reason: r.reason,
      })),
    },
    platformBreakdown: platformBreakdown.map((p) => ({
      platform: p.platform,
      postsTracked: p.postsTracked,
      views: p.views,
      engagementRatePct: p.engagementRatePct,
      avgCompletionRatePct: p.avgCompletionRatePct,
      downstreamClicks: p.downstreamClicks,
    })),
    modeComparison: modeComparison.map((m) => ({
      mode: m.mode,
      postsTracked: m.postsTracked,
      totalViews: m.totalViews,
      avgViewsPerPost: m.avgViewsPerPost,
      engagementRatePct: m.engagementRatePct,
      shareOfViewsPct: m.shareOfViewsPct,
    })),
    buildingBlocks: {
      presets: presetBlocks.map((b) => ({
        value: b.value,
        postsTracked: b.postsTracked,
        avgViews: b.avgViews,
        engagementRatePct: b.engagementRatePct,
        avgCompletionRatePct: b.avgCompletionRatePct,
        downstreamClicks: b.downstreamClicks,
        baselineDeltaPct: b.baselineDeltaPct,
        guardrailStatus: b.guardrailStatus,
      })),
      hookStyles: hookBlocks.map((b) => ({
        value: b.value,
        postsTracked: b.postsTracked,
        avgViews: b.avgViews,
        engagementRatePct: b.engagementRatePct,
        avgCompletionRatePct: b.avgCompletionRatePct,
      })),
      ctaTypes: ctaBlocks.map((b) => ({
        value: b.value,
        postsTracked: b.postsTracked,
        avgViews: b.avgViews,
        downstreamClicks: b.downstreamClicks,
        ctrPct: b.ctrPct,
      })),
    },
    activeExperiments: experimentViews
      .filter((e) => e.status === "active" || e.status === "queued")
      .map((e) => ({
        title: e.title,
        variable: e.variable,
        controlValue: e.controlValue,
        challengerValue: e.challengerValue,
        hypothesis: e.hypothesis,
        targetPlatform: e.targetPlatform,
        currentPosts: e.currentPosts,
        targetSamplePosts: e.targetSamplePosts,
        currentViews: e.currentViews,
        targetMinViews: e.targetMinViews,
        status: e.status,
      })),
    recentPosts7d,
  };

  const latestDigestRow = digestsRows[0] ?? null;
  const latestWeeklyDigest: WeeklyAiDigestView | null = latestDigestRow
    ? {
        id: latestDigestRow.id,
        weekStartDate: new Date(latestDigestRow.weekStartDate).toISOString(),
        weekEndDate: new Date(latestDigestRow.weekEndDate).toISOString(),
        bottleneckDiagnosis: latestDigestRow.bottleneckDiagnosis,
        sampleSizeWarning: latestDigestRow.sampleSizeWarning ?? null,
        keepFormulaSummary: latestDigestRow.keepFormulaSummary,
        appliedBias: latestDigestRow.appliedBias ?? {},
        createdAt: new Date(latestDigestRow.createdAt).toISOString(),
      }
    : null;

  const featureIdeas: SaasFeatureIdeaView[] = featureIdeaRows.map((idea) => ({
    id: idea.id,
    weeklyDigestId: idea.weeklyDigestId ?? null,
    category: idea.category,
    title: idea.title,
    rationale: idea.rationale,
    impact: idea.impact,
    effort: idea.effort,
    priorityScore: idea.priorityScore,
    status: idea.status,
    createdAt: new Date(idea.createdAt).toISOString(),
  }));

  return {
    totalViews,
    totalLikes,
    totalComments,
    totalShares,
    totalSaves,
    totalDownstreamClicks,
    clickThroughRatePct,
    engagementRatePct,
    avgCompletionRatePct,
    trackedPostsCount,
    publishedPostsCount,
    platformBreakdown,
    modeComparison,
    topPosts: topPosts.slice(0, 8),
    winningPreset,
    closedLoopPromptHint,
    directorState,
    buildingBlocks: {
      presets: presetBlocks,
      modes: modeBlocks,
      hookStyles: hookBlocks,
      ctaTypes: ctaBlocks,
    },
    experiments: experimentViews,
    latestWeeklyDigest,
    weeklyDigestsCount: digestsRows.length,
    featureIdeas,
    weeklyTelemetry7d,
  };
}

/**
 * Resolves the 80/20 Explore vs. Exploit assignment for an incoming video edit job,
 * respecting the sample-size gate, active experiments, and guardrail-retired presets.
 */
export async function resolveDirectorSlotAssignment(
  userId: string,
  workspaceId: string,
): Promise<DirectorSlotAssignment> {
  const summary = await getWorkspaceAnalyticsSummary(userId, workspaceId);
  const { directorState, experiments, closedLoopPromptHint } = summary;
  const activeExperiment = experiments.find((e) => e.status === "active") ?? null;
  const retiredPresets = new Set(
    directorState.config.retiredVariants
      .filter((r) => r.variable === "pacing_preset")
      .map((r) => r.value),
  );

  if (directorState.nextSlotArm === "explore" && activeExperiment) {
    const presetOverride =
      activeExperiment.variable === "pacing_preset" &&
      isValidEditPreset(activeExperiment.challengerValue) &&
      !retiredPresets.has(activeExperiment.challengerValue)
        ? activeExperiment.challengerValue
        : null;

    const exploreDirective = `EXPLORE SLOT (${directorState.exploreRatioPct}%): Actively testing experiment "${activeExperiment.title}" — isolate ${activeExperiment.variable}="${activeExperiment.challengerValue}" (vs control "${activeExperiment.controlValue}"). Hypothesis: ${activeExperiment.hypothesis}`;

    return {
      arm: "explore",
      presetOverride,
      experimentId: activeExperiment.id,
      variable: activeExperiment.variable,
      variantValue: activeExperiment.challengerValue,
      closedLoopPromptHint: closedLoopPromptHint
        ? `${exploreDirective} | ${closedLoopPromptHint}`
        : exploreDirective,
    };
  }

  const candidateExploitPreset =
    directorState.config.preferredPreset ?? directorState.winningPreset ?? null;
  const safeExploitPreset =
    candidateExploitPreset && !retiredPresets.has(candidateExploitPreset)
      ? candidateExploitPreset
      : null;

  return {
    arm: "exploit",
    presetOverride: safeExploitPreset,
    experimentId: null,
    variable: safeExploitPreset ? "pacing_preset" : null,
    variantValue: safeExploitPreset,
    closedLoopPromptHint,
  };
}

export async function createGrowthExperiment(input: {
  userId: string;
  workspaceId: string;
  title: string;
  hypothesis: string;
  variable: ExperimentVariable;
  controlValue: string;
  challengerValue: string;
  targetPlatform?: SocialPlatform | null;
  targetSamplePosts?: number;
  targetMinViews?: number;
  activateImmediately?: boolean;
  source?: ExperimentSource;
  weeklyDigestId?: string | null;
}): Promise<GrowthExperimentRecord> {
  await ensureSchemaInitialized();

  const existingActive = await db
    .select({ id: growthExperiments.id })
    .from(growthExperiments)
    .where(
      and(
        eq(growthExperiments.userId, input.userId),
        eq(growthExperiments.workspaceId, input.workspaceId),
        eq(growthExperiments.status, "active"),
      ),
    )
    .limit(1);

  const shouldActivate = Boolean(input.activateImmediately) && existingActive.length === 0;
  const now = new Date();
  const [created] = await db
    .insert(growthExperiments)
    .values({
      id: randomUUID(),
      userId: input.userId,
      workspaceId: input.workspaceId,
      title: input.title.trim(),
      hypothesis: input.hypothesis.trim(),
      variable: input.variable,
      controlValue: input.controlValue.trim(),
      challengerValue: input.challengerValue.trim(),
      targetPlatform: input.targetPlatform ?? null,
      status: shouldActivate ? "active" : "queued",
      targetSamplePosts: Math.max(3, Math.min(30, input.targetSamplePosts ?? 5)),
      targetMinViews: Math.max(100, Math.min(1_000_000, input.targetMinViews ?? 2500)),
      source: input.source ?? "manual",
      weeklyDigestId: input.weeklyDigestId ?? null,
      startedAt: shouldActivate ? now : null,
    })
    .returning();

  return created!;
}

export async function updateGrowthExperimentStatus(input: {
  userId: string;
  workspaceId: string;
  experimentId: string;
  status: ExperimentStatus;
  resultSummary?: string;
}): Promise<GrowthExperimentRecord> {
  await ensureSchemaInitialized();
  const [existing] = await db
    .select()
    .from(growthExperiments)
    .where(
      and(
        eq(growthExperiments.id, input.experimentId),
        eq(growthExperiments.userId, input.userId),
        eq(growthExperiments.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!existing) {
    throw new Error("Experiment not found");
  }

  const now = new Date();

  // Keep at most 1 active experiment per workspace so single-variable isolation holds
  if (input.status === "active") {
    await db
      .update(growthExperiments)
      .set({ status: "queued", updatedAt: now })
      .where(
        and(
          eq(growthExperiments.userId, input.userId),
          eq(growthExperiments.workspaceId, input.workspaceId),
          eq(growthExperiments.status, "active"),
        ),
      );
  }

  const isTerminal =
    input.status === "completed_winner" ||
    input.status === "completed_inconclusive" ||
    input.status === "retired_guardrail" ||
    input.status === "archived";

  const [updated] = await db
    .update(growthExperiments)
    .set({
      status: input.status,
      resultSummary: input.resultSummary?.trim() || existing.resultSummary,
      startedAt: input.status === "active" ? (existing.startedAt ?? now) : existing.startedAt,
      completedAt: isTerminal ? now : null,
      updatedAt: now,
    })
    .where(eq(growthExperiments.id, existing.id))
    .returning();

  // If marked winner on a pacing preset or content mode, update Director config bias automatically
  if (input.status === "completed_winner") {
    const config = await getOrCreateDirectorConfig(input.userId, input.workspaceId);
    if (existing.variable === "pacing_preset" && isValidEditPreset(existing.challengerValue)) {
      await db
        .update(directorConfigs)
        .set({ preferredPreset: existing.challengerValue, updatedAt: now })
        .where(eq(directorConfigs.id, config.id));
    } else if (
      existing.variable === "content_mode" &&
      (existing.challengerValue === "music" || existing.challengerValue === "creator_brand")
    ) {
      await db
        .update(directorConfigs)
        .set({ preferredContentMode: existing.challengerValue, updatedAt: now })
        .where(eq(directorConfigs.id, config.id));
    }
  }

  return updated!;
}

export async function updateFeatureIdeaStatus(input: {
  userId: string;
  workspaceId: string;
  ideaId: string;
  status: FeatureIdeaStatus;
}): Promise<SaasFeatureIdeaRecord> {
  await ensureSchemaInitialized();
  const [updated] = await db
    .update(saasFeatureIdeas)
    .set({ status: input.status, updatedAt: new Date() })
    .where(
      and(
        eq(saasFeatureIdeas.id, input.ideaId),
        eq(saasFeatureIdeas.userId, input.userId),
        eq(saasFeatureIdeas.workspaceId, input.workspaceId),
      ),
    )
    .returning();
  if (!updated) {
    throw new Error("Feature idea not found");
  }
  return updated;
}

export async function updateDirectorConfig(input: {
  userId: string;
  workspaceId: string;
  exploreRatioPct?: number;
  minSamplePosts?: number;
  minViewsThreshold?: number;
  preferredPreset?: EditPreset | null;
  preferredContentMode?: ContentMode | null;
  preferredHookStyle?: HookStyleTag | null;
  preferredCtaType?: CtaTypeTag | null;
  directorNotes?: string;
  unretireVariant?: { variable: ExperimentVariable; value: string };
}): Promise<DirectorConfigRecord> {
  const config = await getOrCreateDirectorConfig(input.userId, input.workspaceId);
  const nextRetired = input.unretireVariant
    ? (config.retiredVariants ?? []).filter(
        (r) =>
          !(
            r.variable === input.unretireVariant!.variable &&
            r.value === input.unretireVariant!.value
          ),
      )
    : config.retiredVariants ?? [];

  const [updated] = await db
    .update(directorConfigs)
    .set({
      exploreRatioPct:
        input.exploreRatioPct !== undefined ? input.exploreRatioPct : config.exploreRatioPct,
      minSamplePosts:
        input.minSamplePosts !== undefined ? input.minSamplePosts : config.minSamplePosts,
      minViewsThreshold:
        input.minViewsThreshold !== undefined
          ? input.minViewsThreshold
          : config.minViewsThreshold,
      preferredPreset:
        input.preferredPreset !== undefined ? input.preferredPreset : config.preferredPreset,
      preferredContentMode:
        input.preferredContentMode !== undefined
          ? input.preferredContentMode
          : config.preferredContentMode,
      preferredHookStyle:
        input.preferredHookStyle !== undefined
          ? input.preferredHookStyle
          : config.preferredHookStyle,
      preferredCtaType:
        input.preferredCtaType !== undefined ? input.preferredCtaType : config.preferredCtaType,
      directorNotes:
        input.directorNotes !== undefined ? input.directorNotes : config.directorNotes,
      retiredVariants: nextRetired,
      updatedAt: new Date(),
    })
    .where(eq(directorConfigs.id, config.id))
    .returning();
  return updated!;
}

/**
 * Applies a validated BYO-AI Weekly Sync payload:
 * 1. Saves the Weekly Digest (bottleneck diagnosis, sample warning, 80% keep formula).
 * 2. Updates the workspace's AI Director bias & explore/exploit ratio.
 * 3. Queues (and optionally activates the first) single-variable experiment(s).
 * 4. Logs the ranked Editing & Marketing/Growth SaaS feature ideas to the backlog.
 */
export async function applyWeeklyAiSyncImport(input: {
  userId: string;
  workspaceId: string;
  rawAiResponse: string;
  payload: WeeklyAiSyncPayload;
  activateFirstExperiment?: boolean;
}): Promise<{
  digestId: string;
  experimentsQueued: number;
  ideasLogged: number;
}> {
  await ensureSchemaInitialized();
  const now = new Date();
  const weekStart = new Date(now.getTime() - 7 * 86_400_000);
  const config = await getOrCreateDirectorConfig(input.userId, input.workspaceId);

  const bias: DirectorAppliedBias = {
    preferredPreset:
      input.payload.directorBias.preferredPreset !== undefined
        ? input.payload.directorBias.preferredPreset
        : config.preferredPreset,
    preferredContentMode:
      input.payload.directorBias.preferredContentMode !== undefined
        ? input.payload.directorBias.preferredContentMode
        : config.preferredContentMode,
    preferredHookStyle:
      input.payload.directorBias.preferredHookStyle !== undefined
        ? input.payload.directorBias.preferredHookStyle
        : config.preferredHookStyle,
    preferredCtaType:
      input.payload.directorBias.preferredCtaType !== undefined
        ? input.payload.directorBias.preferredCtaType
        : config.preferredCtaType,
    exploreRatioPct:
      input.payload.directorBias.exploreRatioPct ?? config.exploreRatioPct,
    directorNotes:
      input.payload.directorBias.directorNotes !== undefined
        ? input.payload.directorBias.directorNotes
        : config.directorNotes,
  };

  const digestId = randomUUID();
  await db.insert(weeklyAiDigests).values({
    id: digestId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    weekStartDate: weekStart,
    weekEndDate: now,
    bottleneckDiagnosis: input.payload.bottleneckDiagnosis.trim(),
    sampleSizeWarning: input.payload.sampleSizeWarning?.trim() || null,
    keepFormulaSummary: input.payload.keepFormulaSummary.trim(),
    appliedBias: bias,
    rawAiResponse: input.rawAiResponse,
  });

  await db
    .update(directorConfigs)
    .set({
      preferredPreset: bias.preferredPreset ?? null,
      preferredContentMode: bias.preferredContentMode ?? null,
      preferredHookStyle: bias.preferredHookStyle ?? null,
      preferredCtaType: bias.preferredCtaType ?? null,
      exploreRatioPct: bias.exploreRatioPct ?? config.exploreRatioPct,
      directorNotes: bias.directorNotes ?? config.directorNotes,
      lastWeeklySyncAt: now,
      updatedAt: now,
    })
    .where(eq(directorConfigs.id, config.id));

  let experimentsQueued = 0;
  for (let i = 0; i < input.payload.experiments.length; i++) {
    const exp = input.payload.experiments[i]!;
    await createGrowthExperiment({
      userId: input.userId,
      workspaceId: input.workspaceId,
      title: exp.title,
      hypothesis: exp.hypothesis,
      variable: exp.variable,
      controlValue: exp.controlValue,
      challengerValue: exp.challengerValue,
      targetPlatform: exp.targetPlatform ?? null,
      targetSamplePosts: exp.targetSamplePosts,
      targetMinViews: exp.targetMinViews,
      activateImmediately: i === 0 && (input.activateFirstExperiment ?? true),
      source: "weekly_ai_sync",
      weeklyDigestId: digestId,
    });
    experimentsQueued++;
  }

  let ideasLogged = 0;
  if (input.payload.featureIdeas.length > 0) {
    await db.insert(saasFeatureIdeas).values(
      input.payload.featureIdeas.map((idea) => ({
        id: randomUUID(),
        workspaceId: input.workspaceId,
        userId: input.userId,
        weeklyDigestId: digestId,
        category: idea.category,
        title: idea.title.trim(),
        rationale: idea.rationale.trim(),
        impact: idea.impact,
        effort: idea.effort,
        priorityScore: computeFeaturePriorityScore(idea.impact, idea.effort),
        status: "backlog" as const,
      })),
    );
    ideasLogged = input.payload.featureIdeas.length;
  }

  return { digestId, experimentsQueued, ideasLogged };
}

export interface SyncWorkspaceAnalyticsResult {
  syncedCount: number;
  checkedCount: number;
  errors: string[];
}

function pushUniqueError(errors: string[], message: string) {
  if (!errors.includes(message)) {
    errors.push(message);
  }
}

async function readApiErrorDetail(res: Response): Promise<{
  message: string;
  code?: number | string;
}> {
  try {
    const json = (await res.json()) as {
      error?: {
        message?: string;
        code?: number | string;
        status?: string;
      };
      message?: string;
    };
    const message =
      json.error?.message ||
      json.message ||
      `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`;
    return { message, code: json.error?.code };
  } catch {
    return { message: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}` };
  }
}

interface TikTokListedVideo {
  id: string;
  title?: string;
  video_description?: string;
  create_time?: number;
  share_url?: string;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  share_count?: number;
}

function tokenizeForMatch(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/#[a-z0-9_]+/gi, " ")
      .replace(/[^a-z0-9\s]+/gi, " ")
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3),
  );
}

function matchInboxPostToTikTokVideo(params: {
  post: SocialPostRecord;
  candidates: TikTokListedVideo[];
  unmatchedInboxCount: number;
}): TikTokListedVideo | null {
  const { post, candidates, unmatchedInboxCount } = params;
  if (candidates.length === 0) return null;

  const deliveryUpdatedMs = post.platformDeliveries?.tiktok?.updatedAt
    ? Date.parse(post.platformDeliveries.tiktok.updatedAt)
    : Number.NaN;
  const fallbackMs = post.postedAt
    ? new Date(post.postedAt).getTime()
    : new Date(post.updatedAt).getTime();
  const refMs = Number.isFinite(deliveryUpdatedMs) ? deliveryUpdatedMs : fallbackMs;

  const ONE_HOUR_MS = 60 * 60_000;
  const FOURTEEN_DAYS_MS = 14 * 86_400_000;
  const ONE_DAY_MS = 86_400_000;

  const withinWindow = candidates.filter((v) => {
    if (typeof v.create_time !== "number" || !Number.isFinite(v.create_time)) return true;
    const createdMs = v.create_time * 1000;
    return createdMs >= refMs - ONE_HOUR_MS && createdMs <= refMs + FOURTEEN_DAYS_MS;
  });

  if (withinWindow.length === 0) return null;

  const postCopy = assemblePlatformPostCopy(post, "tiktok");
  const postText = [post.title, postCopy.caption, post.captionEn ?? "", post.onScreenHookEn ?? ""]
    .join(" ")
    .trim();
  const postTokens = tokenizeForMatch(postText);
  const normalizedTitle = post.title.trim().toLowerCase();

  let best: { video: TikTokListedVideo; score: number } | null = null;
  for (const video of withinWindow) {
    const videoText = `${video.title ?? ""} ${video.video_description ?? ""}`.trim();
    const videoLower = videoText.toLowerCase();
    const videoTokens = tokenizeForMatch(videoText);

    let overlap = 0;
    for (const tok of postTokens) {
      if (videoTokens.has(tok)) overlap++;
    }
    const denom = Math.max(1, Math.min(postTokens.size, videoTokens.size));
    let score = postTokens.size > 0 && videoTokens.size > 0 ? overlap / denom : 0;

    if (normalizedTitle.length >= 4 && videoLower.includes(normalizedTitle)) {
      score = Math.max(score, 0.9);
    }

    if (score >= 0.45 || overlap >= 2) {
      if (!best || score > best.score) {
        best = { video, score };
      }
    }
  }

  if (best) return best.video;

  // Fallback: single unambiguous inbox post + single recent TikTok video within 24 hours
  if (unmatchedInboxCount === 1 && withinWindow.length === 1) {
    const single = withinWindow[0]!;
    if (typeof single.create_time !== "number") return single;
    const deltaMs = Math.abs(single.create_time * 1000 - refMs);
    if (deltaMs <= ONE_DAY_MS) {
      return single;
    }
  }

  return null;
}

/**
 * Fetches live view/like/comment/share/save counts from connected YouTube Data API v3,
 * Instagram Graph API (v22.0), and TikTok Display API (`video.list` scope — both Direct Post
 * and Inbox Draft auto-matching) for published posts in a workspace and writes fresh snapshots.
 */
export async function syncWorkspaceAnalyticsSnapshots(
  userId: string,
  workspaceId: string,
): Promise<SyncWorkspaceAnalyticsResult> {
  await ensureSchemaInitialized();
  const [posts, userConnections] = await Promise.all([
    db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.userId, userId), eq(socialPosts.workspaceId, workspaceId)))
      .orderBy(desc(socialPosts.postedAt), desc(socialPosts.updatedAt)),
    db.select().from(socialConnections).where(eq(socialConnections.userId, userId)),
  ]);

  const connByPlatform = new Map<SocialPlatform, SocialConnectionRecord>();
  for (const conn of userConnections) {
    if (conn.workspaceId === workspaceId || !connByPlatform.has(conn.platform)) {
      connByPlatform.set(conn.platform, conn);
    }
  }

  const syncablePosts = posts
    .filter((post) => {
      const deliveries = post.platformDeliveries ?? {};
      return (
        (deliveries.youtube_shorts?.status === "published" &&
          Boolean(deliveries.youtube_shorts.externalPostId)) ||
        (deliveries.instagram_reels?.status === "published" &&
          Boolean(deliveries.instagram_reels.externalPostId)) ||
        (deliveries.tiktok?.status === "published" && Boolean(deliveries.tiktok.externalPostId)) ||
        deliveries.tiktok?.status === "inbox_ready"
      );
    })
    .slice(0, 50);

  // Track already-linked TikTok video IDs across workspace posts so inbox matching never double-links
  const claimedTikTokVideoIds = new Set<string>();
  for (const post of posts) {
    const tt = post.platformDeliveries?.tiktok;
    if (tt?.status === "published" && tt.externalPostId) {
      claimedTikTokVideoIds.add(tt.externalPostId);
    }
  }

  const ttConnGlobal = connByPlatform.get("tiktok");
  const ttDeclaredScopes = ttConnGlobal?.scopes
    ? ttConnGlobal.scopes
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const ttExplicitlyMissingVideoList = Boolean(
    ttDeclaredScopes && ttDeclaredScopes.length > 0 && !ttDeclaredScopes.includes("video.list"),
  );

  // Lazily fetch TikTok's recent video list at most once per sync for inbox_ready matching
  let cachedTikTokList: TikTokListedVideo[] | null = null;
  let tikTokListAttempted = false;
  const unmatchedInboxPostsCount = syncablePosts.filter(
    (p) => p.platformDeliveries?.tiktok?.status === "inbox_ready",
  ).length;

  let syncedCount = 0;
  let checkedCount = 0;
  const errors: string[] = [];

  for (const post of syncablePosts) {
    const deliveries = post.platformDeliveries ?? {};

    // YouTube Shorts stats (YouTube Data API v3 — requires youtube.readonly + fresh token)
    const ytDelivery = deliveries.youtube_shorts;
    const ytConn = connByPlatform.get("youtube_shorts");
    if (ytDelivery?.status === "published" && ytDelivery.externalPostId && ytConn) {
      checkedCount++;
      try {
        let token = await ensureFreshYouTubeToken(ytConn);
        const ytUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(ytDelivery.externalPostId)}`;
        let res = await fetch(ytUrl, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401 && ytConn.refreshToken?.trim()) {
          token = await ensureFreshYouTubeToken(ytConn, { forceRefresh: true });
          res = await fetch(ytUrl, {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
        if (res.ok) {
          const json = (await res.json()) as {
            items?: Array<{
              statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
            }>;
          };
          const stats = json.items?.[0]?.statistics;
          if (stats) {
            await recordPostMetricsSnapshot({
              userId,
              workspaceId,
              postId: post.id,
              platform: "youtube_shorts",
              views: Number(stats.viewCount ?? 0) || 0,
              likes: Number(stats.likeCount ?? 0) || 0,
              comments: Number(stats.commentCount ?? 0) || 0,
            });
            syncedCount++;
          } else {
            pushUniqueError(
              errors,
              `YouTube video "${post.title}" (${ytDelivery.externalPostId}) returned no statistics — it may have been removed or is not accessible by the connected channel.`,
            );
          }
        } else {
          const detail = await readApiErrorDetail(res);
          if (res.status === 401) {
            pushUniqueError(
              errors,
              `YouTube authentication expired (401). Reconnect YouTube Shorts in Settings → Channels.`,
            );
          } else if (res.status === 403) {
            pushUniqueError(
              errors,
              `YouTube API access denied (403): ${detail.message}. Reconnect YouTube Shorts in Settings → Channels and confirm youtube.readonly is granted.`,
            );
          } else {
            pushUniqueError(errors, `YouTube sync failed (${res.status}): ${detail.message}`);
          }
        }
      } catch (err) {
        pushUniqueError(
          errors,
          `YouTube sync failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Instagram Reels stats (Meta Graph API v22.0 — uses unified `views` metric + requires `instagram_manage_insights`)
    const igDelivery = deliveries.instagram_reels;
    const igConn = connByPlatform.get("instagram_reels");
    if (igDelivery?.status === "published" && igDelivery.externalPostId && igConn) {
      checkedCount++;
      try {
        const token = await ensureFreshMetaToken(igConn);
        const res = await fetch(
          `https://graph.facebook.com/v22.0/${encodeURIComponent(igDelivery.externalPostId)}/insights?metric=views,likes,comments,shares,saved`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (res.ok) {
          const json = (await res.json()) as {
            data?: Array<{ name?: string; values?: Array<{ value?: number }> }>;
          };
          const metricVal = (name: string) =>
            json.data?.find((d) => d.name === name)?.values?.[0]?.value ?? 0;
          await recordPostMetricsSnapshot({
            userId,
            workspaceId,
            postId: post.id,
            platform: "instagram_reels",
            views: metricVal("views") || metricVal("plays"),
            likes: metricVal("likes"),
            comments: metricVal("comments"),
            shares: metricVal("shares"),
            saves: metricVal("saved"),
          });
          syncedCount++;
        } else {
          const detail = await readApiErrorDetail(res);
          const lowerMsg = detail.message.toLowerCase();
          if (
            detail.code === 10 ||
            lowerMsg.includes("instagram_manage_insights") ||
            lowerMsg.includes("does not have permission") ||
            lowerMsg.includes("requires instagram_manage_insights")
          ) {
            pushUniqueError(
              errors,
              "Instagram insights permission missing (instagram_manage_insights). Enable it in your Meta App Dashboard and reconnect Instagram in Settings → Channels.",
            );
          } else if (detail.code === 190 || res.status === 401) {
            pushUniqueError(
              errors,
              "Instagram access token expired. Reconnect Instagram in Settings → Channels.",
            );
          } else {
            pushUniqueError(errors, `Instagram sync failed (${res.status}): ${detail.message}`);
          }
        }
      } catch (err) {
        pushUniqueError(
          errors,
          `Instagram sync failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // TikTok stats (Display API `video.list` scope — Direct Post via /v2/video/query/ & Inbox Draft auto-match via /v2/video/list/)
    const ttDelivery = deliveries.tiktok;
    const ttConn = ttConnGlobal;
    const isTikTokPublished =
      ttDelivery?.status === "published" && Boolean(ttDelivery.externalPostId);
    const isTikTokInbox = ttDelivery?.status === "inbox_ready";

    if ((isTikTokPublished || isTikTokInbox) && ttConn) {
      checkedCount++;
      if (ttExplicitlyMissingVideoList) {
        pushUniqueError(
          errors,
          "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
        );
        continue;
      }

      if (isTikTokPublished && ttDelivery?.externalPostId) {
        try {
          let token = await ensureFreshTikTokToken(ttConn);
          const ttUrl =
            "https://open.tiktokapis.com/v2/video/query/?fields=id,view_count,like_count,comment_count,share_count";
          const body = JSON.stringify({
            filters: { video_ids: [ttDelivery.externalPostId] },
          });
          let res = await fetch(ttUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json; charset=UTF-8",
            },
            body,
          });
          if (res.status === 401 && ttConn.refreshToken?.trim()) {
            token = await ensureFreshTikTokToken(ttConn, { forceRefresh: true });
            res = await fetch(ttUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=UTF-8",
              },
              body,
            });
          }
          if (res.ok) {
            const json = (await res.json()) as {
              data?: {
                videos?: TikTokListedVideo[];
              };
              error?: { code?: string; message?: string };
            };
            const video = json.data?.videos?.[0];
            if (video) {
              await recordPostMetricsSnapshot({
                userId,
                workspaceId,
                postId: post.id,
                platform: "tiktok",
                views: Number(video.view_count ?? 0) || 0,
                likes: Number(video.like_count ?? 0) || 0,
                comments: Number(video.comment_count ?? 0) || 0,
                shares: Number(video.share_count ?? 0) || 0,
              });
              syncedCount++;
            } else if (json.error?.code && json.error.code !== "ok") {
              if (json.error.code === "scope_not_authorized") {
                pushUniqueError(
                  errors,
                  "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                );
              } else {
                pushUniqueError(
                  errors,
                  `TikTok sync failed: ${json.error.message || json.error.code}`,
                );
              }
            }
          } else {
            const detail = await readApiErrorDetail(res);
            if (
              detail.code === "scope_not_authorized" ||
              detail.message.toLowerCase().includes("scope_not_authorized")
            ) {
              pushUniqueError(
                errors,
                "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
              );
            } else {
              pushUniqueError(errors, `TikTok sync failed (${res.status}): ${detail.message}`);
            }
          }
        } catch (err) {
          pushUniqueError(
            errors,
            `TikTok sync failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else if (isTikTokInbox) {
        try {
          if (!tikTokListAttempted) {
            tikTokListAttempted = true;
            let token = await ensureFreshTikTokToken(ttConn);
            const listUrl =
              "https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url,view_count,like_count,comment_count,share_count";
            const listBody = JSON.stringify({ max_count: 20 });
            let res = await fetch(listUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json; charset=UTF-8",
              },
              body: listBody,
            });
            if (res.status === 401 && ttConn.refreshToken?.trim()) {
              token = await ensureFreshTikTokToken(ttConn, { forceRefresh: true });
              res = await fetch(listUrl, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${token}`,
                  "Content-Type": "application/json; charset=UTF-8",
                },
                body: listBody,
              });
            }
            if (res.ok) {
              const json = (await res.json()) as {
                data?: { videos?: TikTokListedVideo[] };
                error?: { code?: string; message?: string };
              };
              if (json.error?.code && json.error.code !== "ok") {
                if (json.error.code === "scope_not_authorized") {
                  pushUniqueError(
                    errors,
                    "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                  );
                } else {
                  pushUniqueError(
                    errors,
                    `TikTok video list failed: ${json.error.message || json.error.code}`,
                  );
                }
              } else {
                cachedTikTokList = (json.data?.videos ?? []).filter((v) => Boolean(v.id));
              }
            } else {
              const detail = await readApiErrorDetail(res);
              if (
                detail.code === "scope_not_authorized" ||
                detail.message.toLowerCase().includes("scope_not_authorized")
              ) {
                pushUniqueError(
                  errors,
                  "TikTok analytics scope missing (video.list). Enable Display API in TikTok for Developers and reconnect TikTok in Settings → Channels.",
                );
              } else {
                pushUniqueError(
                  errors,
                  `TikTok video list failed (${res.status}): ${detail.message}`,
                );
              }
            }
          }

          if (cachedTikTokList && cachedTikTokList.length > 0) {
            const unclaimed = cachedTikTokList.filter((v) => !claimedTikTokVideoIds.has(v.id));
            const matched = matchInboxPostToTikTokVideo({
              post,
              candidates: unclaimed,
              unmatchedInboxCount: unmatchedInboxPostsCount,
            });
            if (matched) {
              claimedTikTokVideoIds.add(matched.id);
              const nextDeliveries: PlatformDeliveries = {
                ...(post.platformDeliveries ?? {}),
                tiktok: {
                  ...(post.platformDeliveries?.tiktok ?? {}),
                  status: "published",
                  externalPostId: matched.id,
                  externalUrl:
                    matched.share_url ||
                    post.platformDeliveries?.tiktok?.externalUrl ||
                    "https://www.tiktok.com/tiktokstudio/content",
                  updatedAt: new Date().toISOString(),
                },
              };
              await db
                .update(socialPosts)
                .set({
                  platformDeliveries: nextDeliveries,
                  updatedAt: new Date(),
                })
                .where(eq(socialPosts.id, post.id));

              await recordPostMetricsSnapshot({
                userId,
                workspaceId,
                postId: post.id,
                platform: "tiktok",
                views: Number(matched.view_count ?? 0) || 0,
                likes: Number(matched.like_count ?? 0) || 0,
                comments: Number(matched.comment_count ?? 0) || 0,
                shares: Number(matched.share_count ?? 0) || 0,
              });
              syncedCount++;
            }
          }
        } catch (err) {
          pushUniqueError(
            errors,
            `TikTok sync failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  return { syncedCount, checkedCount, errors };
}
