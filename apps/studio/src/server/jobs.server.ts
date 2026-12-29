import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  type BackgroundJobRecord,
  type BackgroundJobType,
  backgroundJobs,
  type CaptionStylePreset,
  type ColorGradePreset,
  type EditPreset,
  type HookOverlayStyle,
  type JsonRecord,
  type PlatformDeliveries,
  type PublishablePlatform,
  type SilenceCutMode,
  socialPosts,
  socialRawClips,
  type TimedCaptionWord,
  type VisualizerTemplate,
  workspaces,
} from "@lilsbd/db/schema";
import { recordAuditLog, recordUsageEvent } from "./entitlements.server";
import {
  type DirectorSlotAssignment,
  resolveDirectorSlotAssignment,
  resolveSmartPostingWindowsForWorkspace,
  scanAndSyncDueWorkspaceAnalytics,
  syncWorkspaceAnalyticsSnapshots,
} from "./analytics.server";
import { scanAndAutoReplenishWorkspaces } from "./auto-replenish.server";
import { dispatchOutboundWebhookEvent } from "./developer-api.server";
import { createNotification } from "./notifications.server";
import { recordJobMetric } from "./observability.server";
import { captureServerPostHogError, captureServerPostHogEvent } from "./posthog.server";
import { emitWorkspaceEvent } from "./realtime.server";
import {
  analyzeAudioFile,
  analyzeCatalogItemAudio,
  probeMediaFile,
  resolveCatalogAudioFile,
} from "./audio-analysis.server";
import { renderCreatorRetentionVideo } from "./caption-pipeline.server";
import { ensureLocalMediaFile } from "./media-storage.server";
import { syncRawClipFileToMasterFile } from "./audio-sync.server";
import {
  enqueueDueAutopilotPosts,
  evaluateFullAutopilotSafetyNet,
  findNextAvailableSlot,
} from "./autopilot-scheduler.server";
import {
  notifyClipHeldForReview,
  notifyPublishFailed,
  notifyTikTokInboxReady,
  scanAndNotifyExpiringTokens,
  scanAndNotifyLowRunway,
  scanAndSendWeeklyDigest,
} from "./discord-alerts.server";
import { directClipWithGemini } from "./gemini-director.server";
import { acquireMediaReadRef, waitForPendingNormalization } from "./media-upload.server";
import { runMediaLifecycleCleanup } from "./media-cleanup.server";
import {
  buildTrackDownloadLink,
  buildTrackSmartLink,
  isFreeDownloadBootleg,
} from "./release-campaigns.server";
import {
  assemblePostCaption,
  isDirectlyDeliverablePlatform,
  isPublishablePlatform,
  publishSocialPostToPlatforms,
} from "./social-publisher.server";
import {
  buildMultiTakeEditRecipe,
  buildSingleTakeEditRecipe,
  planContentPackWindows,
  renderMultiTakeVideo,
  renderSingleTakeVideo,
} from "./video-editor.server";
import { renderAudioVisualizerVideo } from "./visualizer-editor.server";
import { isRenderJobType, markPendingDeliveriesScheduled } from "./studio-helpers.server";

const WORKSPACE_ORG_CACHE = new Map<string, string>();

async function resolveJobOrgId(workspaceId?: string | null): Promise<string | null> {
  if (!workspaceId) return null;
  const cached = WORKSPACE_ORG_CACHE.get(workspaceId);
  if (cached) return cached;
  const rows = await db
    .select({ organizationId: workspaces.organizationId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const orgId = rows[0]?.organizationId ?? null;
  if (orgId) {
    if (WORKSPACE_ORG_CACHE.size >= 500) WORKSPACE_ORG_CACHE.clear();
    WORKSPACE_ORG_CACHE.set(workspaceId, orgId);
  }
  return orgId;
}

export interface JobContext {
  job: BackgroundJobRecord;
  setProgress: (progress: number, stageLabel: string) => Promise<void>;
}

export type JobHandler = (ctx: JobContext) => Promise<JsonRecord | void>;

const globalForWorker = globalThis as unknown as {
  __lilSbdJobHandlers?: Map<BackgroundJobType, JobHandler>;
  __lilSbdCustomJobHandlers?: Map<BackgroundJobType, JobHandler>;
  __lilSbdWorkerStarted?: boolean;
  __lilSbdWorkerTimerV2?: ReturnType<typeof setInterval>;
  __lilSbdWorkerBusy?: boolean;
  __lilSbdWorkerTick?: () => Promise<void>;
};

// Module-scoped default handlers so Vite HMR always uses the latest freshly imported closures
const defaultJobHandlers = new Map<BackgroundJobType, JobHandler>();
let moduleDefaultsInitialized = false;

function getCustomHandlerMap(): Map<BackgroundJobType, JobHandler> {
  if (!globalForWorker.__lilSbdCustomJobHandlers) {
    globalForWorker.__lilSbdCustomJobHandlers = new Map();
  }
  return globalForWorker.__lilSbdCustomJobHandlers;
}

function syncLegacyHandlerMap(): void {
  if (!globalForWorker.__lilSbdJobHandlers) {
    globalForWorker.__lilSbdJobHandlers = new Map();
  }
  const custom = getCustomHandlerMap();
  for (const [k, v] of defaultJobHandlers.entries()) {
    globalForWorker.__lilSbdJobHandlers.set(k, custom.get(k) ?? v);
  }
  for (const [k, v] of custom.entries()) {
    globalForWorker.__lilSbdJobHandlers.set(k, v);
  }
}

function resolveJobHandler(jobType: BackgroundJobType): JobHandler | undefined {
  ensureDefaultJobHandlersRegistered();
  return getCustomHandlerMap().get(jobType) ?? defaultJobHandlers.get(jobType);
}

export function registerJobHandler(jobType: BackgroundJobType, handler: JobHandler): void {
  ensureDefaultJobHandlersRegistered();
  getCustomHandlerMap().set(jobType, handler);
  syncLegacyHandlerMap();
}

/**
 * Registers built-in background job handlers across all studio pipelines.
 * Stored module-locally so HMR reloads never retain stale handler closures.
 */
export function ensureDefaultJobHandlersRegistered(): void {
  if (moduleDefaultsInitialized) return;
  moduleDefaultsInitialized = true;

  defaultJobHandlers.set("analyze_track", async ({ job, setProgress }) => {
    const catalogItemId =
      job.catalogItemId || (job.payload?.catalogItemId as string | undefined);
    if (!catalogItemId) {
      throw new Error("Missing catalogItemId for analyze_track job");
    }

    await setProgress(15, "Loading track audio...");
    const rows = await db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, catalogItemId),
          eq(artistCatalogItems.userId, job.userId),
        ),
      )
      .limit(1);

    const item = rows[0];
    if (!item) {
      throw new Error(`Catalog track not found: ${catalogItemId}`);
    }

    await setProgress(45, "Detecting BPM, LUFS drops, pre-drops & kick switches...");
    const analysis = await analyzeCatalogItemAudio(item);
    const analyzeOrgId = await resolveJobOrgId(job.workspaceId ?? item.workspaceId);
    await recordUsageEvent({
      organizationId: analyzeOrgId,
      workspaceId: job.workspaceId ?? item.workspaceId,
      userId: job.userId,
      eventType: "audio_analyze",
      quantity: 1,
      unit: "tracks",
      metadata: { catalogItemId: item.id, bpm: analysis.bpm },
    });

    // Preserve any user-created/promoted manual markers when re-analyzing
    const manualMarkers = (item.audioAnalysis?.drops ?? []).filter((d) => d.isManual);
    if (manualMarkers.length > 0) {
      const merged = [...analysis.drops];
      for (const m of manualMarkers) {
        if (!merged.some((d) => Math.abs(d.dropImpactSec - m.dropImpactSec) < 0.75)) {
          merged.push(m);
        }
      }
      merged.sort((a, b) => a.dropImpactSec - b.dropImpactSec);
      analysis.drops = merged;

      // Remove any auto-classified pre-drop that overlaps a manually promoted Drop marker
      if (analysis.preDrops && analysis.preDrops.length > 0) {
        const manualDrops = manualMarkers.filter((m) => (m.kind ?? "drop") === "drop");
        analysis.preDrops = analysis.preDrops.filter(
          (p) => !manualDrops.some((m) => Math.abs(m.dropImpactSec - p.dropImpactSec) < 2.5),
        );
      }
    }

    await setProgress(85, "Saving cached audio analysis...");
    const hookTimestamps = analysis.drops.map((d) => ({
      label: d.label,
      startSec: Math.round(d.startSec),
      endSec: Math.round(d.endSec),
    }));

    await db
      .update(artistCatalogItems)
      .set({
        bpm: item.audioAnalysis?.bpmLocked && item.bpm ? item.bpm : Math.round(analysis.bpm),
        audioAnalysis: analysis,
        hookTimestamps: hookTimestamps.length > 0 ? hookTimestamps : item.hookTimestamps,
        updatedAt: new Date(),
      })
      .where(eq(artistCatalogItems.id, item.id));

    await setProgress(100, "Track analysis complete");
    return {
      catalogItemId: item.id,
      bpm: analysis.bpm,
      durationSec: analysis.durationSec,
      dropCount: analysis.drops.length,
      beatCount: analysis.beatsSec.length,
    };
  });

  defaultJobHandlers.set("publish_post", async ({ job, setProgress }) => {
    const postId = job.postId || (job.payload?.postId as string | undefined);
    if (!postId) {
      throw new Error("Missing postId for publish_post job");
    }

    await setProgress(15, "Loading post & platform connections...");
    const postRows = await db
      .select()
      .from(socialPosts)
      .where(and(eq(socialPosts.id, postId), eq(socialPosts.userId, job.userId)))
      .limit(1);

    const post = postRows[0];
    if (!post) {
      throw new Error(`Post not found: ${postId}`);
    }

    const rawRequested = Array.isArray(job.payload?.platforms)
      ? (job.payload.platforms as string[]).filter((p): p is PublishablePlatform | "instagram_story" =>
          isDirectlyDeliverablePlatform(p as PublishablePlatform | "instagram_story"),
        )
      : (post.platforms ?? []).filter(isDirectlyDeliverablePlatform);

    // Only attempt platforms not already published/inbox_ready/in-flight so retries never double-post
    const pendingPlatforms = rawRequested.filter((p) => {
      const st = post.platformDeliveries?.[p]?.status;
      return st !== "published" && st !== "inbox_ready" && st !== "publishing";
    });

    if (pendingPlatforms.length === 0) {
      await setProgress(100, "Already published to all target platforms");
      return { postId, allSucceeded: true, anySucceeded: true, skipped: true };
    }

    // Ensure any non-blocking background normalization for a direct upload finishes before publishing
    if (post.videoUrl) {
      const normalizedVideoUrl = await waitForPendingNormalization(post.videoUrl);
      if (normalizedVideoUrl !== post.videoUrl) {
        await db
          .update(socialPosts)
          .set({ videoUrl: normalizedVideoUrl, updatedAt: new Date() })
          .where(eq(socialPosts.id, post.id));
      }
    }

    await setProgress(45, `Uploading to ${pendingPlatforms.join(", ")}...`);
    const result = await publishSocialPostToPlatforms(post.id, job.userId, pendingPlatforms);

    if (result.anySucceeded) {
      const pubOrgId = await resolveJobOrgId(job.workspaceId ?? post.workspaceId);
      await recordUsageEvent({
        organizationId: pubOrgId,
        workspaceId: job.workspaceId ?? post.workspaceId,
        userId: job.userId,
        eventType: "publish_post",
        quantity: 1,
        unit: "posts",
        metadata: { postId: post.id, platforms: pendingPlatforms },
      });
      await recordAuditLog({
        organizationId: pubOrgId,
        workspaceId: job.workspaceId ?? post.workspaceId,
        actorUserId: job.userId,
        action: "post.published",
        resourceType: "social_post",
        resourceId: post.id,
        metadata: { platforms: pendingPlatforms, allSucceeded: result.allSucceeded },
      });
    }

    if (
      pendingPlatforms.includes("tiktok") &&
      result.deliveries.tiktok?.status === "inbox_ready"
    ) {
      await notifyTikTokInboxReady({
        userId: job.userId,
        postTitle: post.title,
        captionPreview: assemblePostCaption(post),
      });
    }

    if (!result.allSucceeded) {
      const errors = pendingPlatforms
        .map((p) =>
          result.deliveries[p]?.error ? `${p}: ${result.deliveries[p]?.error}` : null,
        )
        .filter(Boolean);
      throw new Error(errors.join(" | ") || "One or more platforms failed to publish");
    }

    await setProgress(100, "Published to all target platforms");
    return {
      postId: post.id,
      allSucceeded: result.allSucceeded,
      anySucceeded: result.anySucceeded,
      skipped: false,
    };
  });

  defaultJobHandlers.set("render_video", async ({ job, setProgress }) => {
    const postId = job.postId || (job.payload?.postId as string | undefined);
    if (!postId) {
      throw new Error("Missing postId for render_video job");
    }

    await setProgress(8, "Loading clip & track metadata...");
    const [postRows, profileRows, rawClips] = await Promise.all([
      db
        .select()
        .from(socialPosts)
        .where(and(eq(socialPosts.id, postId), eq(socialPosts.userId, job.userId)))
        .limit(1),
      db
        .select()
        .from(artistProfiles)
        .where(
          job.workspaceId
            ? eq(artistProfiles.workspaceId, job.workspaceId)
            : eq(artistProfiles.userId, job.userId),
        )
        .limit(1),
      db
        .select()
        .from(socialRawClips)
        .where(eq(socialRawClips.postId, postId))
        .orderBy(asc(socialRawClips.orderIndex)),
    ]);

    const post = postRows[0];
    if (!post) throw new Error(`Post not found: ${postId}`);
    const primaryClip = rawClips[0];
    if (!primaryClip) throw new Error("No raw clip found for auto-editing.");
    if (!post.catalogItemId) {
      throw new Error("Select a track before running beat-synced auto-editing.");
    }

    const trackRows = await db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, post.catalogItemId),
          eq(artistCatalogItems.userId, job.userId),
        ),
      )
      .limit(1);
    const track = trackRows[0];
    if (!track) throw new Error("Linked catalog track not found.");

    const profile = profileRows[0];
    const masterFile = await resolveCatalogAudioFile(track);

    // Resolve any already-completed background normalization immediately (0ms wait) and wait
    // only if an HDR 10-bit raw clip is mid-tonemap; acquire read refs atomically on resolved keys
    // so background normalization can never reclaim a file while FFmpeg is reading it.
    const releaseReadRefs: Array<() => void> = [];
    for (const clip of rawClips) {
      // Acquire read ref BEFORE awaiting so background normalization cannot delete clip.storageKey mid-check
      let releaseRef = acquireMediaReadRef(clip.storageKey);
      const resolvedKey = await waitForPendingNormalization(clip.storageKey, { hdrOnly: true });
      if (resolvedKey !== clip.storageKey) {
        releaseRef();
        clip.storageKey = resolvedKey;
        releaseRef = acquireMediaReadRef(clip.storageKey);
        await db
          .update(socialRawClips)
          .set({ storageKey: resolvedKey })
          .where(eq(socialRawClips.id, clip.id))
          .catch(() => {});
      }
      releaseReadRefs.push(releaseRef);
    }

    try {
      // 1. Ensure track audio analysis exists (cached once per track)
      let trackAnalysis = track.audioAnalysis;
      if (!trackAnalysis) {
        await setProgress(20, `Analyzing beats & drops for ${track.title}...`);
        trackAnalysis = await analyzeAudioFile(masterFile.localPath, track.bpm, {
          genreTag: track.genreTag || profile?.genre,
        });
        await db
          .update(artistCatalogItems)
          .set({
            bpm: Math.round(trackAnalysis.bpm),
            audioAnalysis: trackAnalysis,
            updatedAt: new Date(),
          })
          .where(eq(artistCatalogItems.id, track.id));
      }

      // 2. Acoustic auto-sync for EVERY raw clip (single-take or 2–5 take mashup)
      const forceResync = Boolean(job.payload?.forceResync);
      const overrideOffsetSec =
        typeof job.payload?.overrideOffsetSec === "number"
          ? job.payload.overrideOffsetSec
          : undefined;
      const overrideClipOffsets =
        job.payload?.overrideClipOffsets &&
        typeof job.payload.overrideClipOffsets === "object" &&
        !Array.isArray(job.payload.overrideClipOffsets)
          ? (job.payload.overrideClipOffsets as Record<string, number>)
          : undefined;

      const syncedClips: Array<{
        id: string;
        storageKey: string;
        durationSec: number;
        detectedOffsetSec: number;
        syncConfidence: number;
      }> = [];

      for (let i = 0; i < rawClips.length; i++) {
        const clip = rawClips[i]!;
        let detectedOffsetSec = clip.detectedOffsetSec;
        let syncConfidence = clip.syncConfidence;
        const explicitClipOffset =
          typeof overrideClipOffsets?.[clip.id] === "number" &&
          Number.isFinite(overrideClipOffsets[clip.id])
            ? overrideClipOffsets[clip.id]
            : i === 0 && overrideOffsetSec !== undefined
              ? overrideOffsetSec
              : undefined;

        if (explicitClipOffset !== undefined) {
          detectedOffsetSec = explicitClipOffset;
          syncConfidence = 1;
          await db
            .update(socialRawClips)
            .set({ detectedOffsetSec, syncConfidence })
            .where(eq(socialRawClips.id, clip.id));
        } else if (detectedOffsetSec === null || detectedOffsetSec === undefined || forceResync) {
          const syncPct = Math.round(28 + ((i + 1) / Math.max(1, rawClips.length)) * 16);
          await setProgress(
            syncPct,
            rawClips.length > 1
              ? `Auto-syncing take ${i + 1}/${rawClips.length} to master track...`
              : "Auto-syncing phone audio to master track...",
          );
          const sync = await syncRawClipFileToMasterFile({
            rawClipStorageKeyOrPath: clip.storageKey,
            masterAudioLocalPath: masterFile.localPath,
            trackAnalysis,
          });
          detectedOffsetSec = sync.offsetSec;
          syncConfidence = sync.confidence;
          await db
            .update(socialRawClips)
            .set({ detectedOffsetSec, syncConfidence })
            .where(eq(socialRawClips.id, clip.id));

          // Propagate synced offset to sibling posts in the same Content Pack sharing this raw file
          if (!forceResync) {
            await db
              .update(socialRawClips)
              .set({ detectedOffsetSec, syncConfidence })
              .where(
                and(
                  eq(socialRawClips.userId, job.userId),
                  eq(socialRawClips.storageKey, clip.storageKey),
                  isNull(socialRawClips.detectedOffsetSec),
                ),
              );
          }
        }

        syncedClips.push({
          id: clip.id,
          storageKey: clip.storageKey,
          durationSec: clip.durationSec ?? 18,
          detectedOffsetSec: detectedOffsetSec ?? 0,
          syncConfidence: syncConfidence ?? 0,
        });
      }

      const primarySynced = syncedClips[0]!;
      const isMultiTake = syncedClips.length > 1;

      // If this post belongs to a Content Pack and didn't have pre-computed window bounds yet
      // (e.g. uploaded clips whose offsets were just discovered via acoustic sync), plan its exact slice now!
      const packPlanIndex =
        typeof job.payload?.packPlanIndex === "number" ? job.payload.packPlanIndex : undefined;
      const packTotalCount =
        typeof job.payload?.packTotalCount === "number" ? job.payload.packTotalCount : undefined;
      let plannedPackMasterStart =
        typeof job.payload?.overrideMasterStartSec === "number"
          ? job.payload.overrideMasterStartSec
          : undefined;
      let plannedPackDuration =
        typeof job.payload?.overrideDurationSec === "number"
          ? job.payload.overrideDurationSec
          : undefined;
      let plannedPackLabel =
        typeof job.payload?.packSectionLabel === "string"
          ? job.payload.packSectionLabel
          : undefined;
      let plannedTakeOrder = Array.isArray(job.payload?.preferredTakeOrder)
        ? (job.payload.preferredTakeOrder as number[]).filter((n) => typeof n === "number")
        : undefined;

      if (
        packPlanIndex !== undefined &&
        (plannedPackMasterStart === undefined || plannedPackDuration === undefined)
      ) {
        const packWindows = planContentPackWindows({
          takes: syncedClips.map((c) => ({
            detectedOffsetSec: c.detectedOffsetSec,
            durationSec: c.durationSec,
          })),
          trackAnalysis,
          requestedCount: packTotalCount ?? "auto",
        });
        const slot = packWindows[packPlanIndex % Math.max(1, packWindows.length)];
        if (slot) {
          plannedPackMasterStart = slot.masterStartSec;
          plannedPackDuration = slot.durationSec;
          plannedPackLabel = plannedPackLabel || slot.label;
          if (!plannedTakeOrder || plannedTakeOrder.length === 0) {
            plannedTakeOrder = slot.preferredTakeOrder;
          }
        }
      }

      // 3. Token-Efficient Gemini AI Director (360p @ 2fps proxy + DSP JSON -> trim, FX & copy)
      const skipAiDirector = Boolean(job.payload?.skipAiDirector);
      const variationSeed =
        typeof job.payload?.variationSeed === "number" ? job.payload.variationSeed : undefined;

      let aiDirectionResult: Awaited<ReturnType<typeof directClipWithGemini>> | null = null;
      const directorSlot: DirectorSlotAssignment | null = job.workspaceId
        ? await resolveDirectorSlotAssignment(job.userId, job.workspaceId).catch(() => null)
        : null;

      if (!skipAiDirector) {
        await setProgress(48, "AI Director analyzing clip framing & cuts...");
        const closedLoopHint = directorSlot?.closedLoopPromptHint ?? null;
        aiDirectionResult = await directClipWithGemini({
          rawClipStorageKeyOrPath: primarySynced.storageKey,
          clipDurationSec: primarySynced.durationSec,
          detectedOffsetSec: primarySynced.detectedOffsetSec,
          syncConfidence: primarySynced.syncConfidence,
          trackAnalysis,
          trackContext: {
            title: track.title,
            slug: track.slug,
            bpm: Math.round(trackAnalysis.bpm || track.bpm || 200),
            albumOrChapter: track.albumOrChapter,
            releaseDate: track.releaseDate,
            scheduledFor: post.scheduledFor,
            stageName: profile?.stageName || "Artist",
            genre: track.genreTag || profile?.genre || "Electronic / Pop",
            tagline: profile?.tagline || "",
            brandVoice: profile?.brandVoice || "",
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
          },
          preferredPreset:
            (job.payload?.preset as EditPreset | undefined) ||
            directorSlot?.presetOverride ||
            profile?.defaultEditPreset ||
            "punchy",
          profileGeminiModel: profile?.geminiModel,
          variationSeed,
          previousTitle: post.title,
          takeCount: syncedClips.length,
          packSectionHint: plannedPackLabel,
          targetMasterStartSec: plannedPackMasterStart,
          targetDurationSec: plannedPackDuration,
          closedLoopPerformanceHint: closedLoopHint,
          telemetryContext: {
            userId: job.userId,
            workspaceId: job.workspaceId,
            postId: post.id,
            sessionId: job.id,
          },
        });
      }

      // 4. Build beat-synced single-take OR multi-take beat-cut edit recipe
      await setProgress(
        58,
        isMultiTake
          ? `Planning multi-take beat cuts across ${syncedClips.length} angles...`
          : "Planning beat-synced zooms & drop FX...",
      );
      const preset =
        (job.payload?.preset as EditPreset | undefined) ||
        (directorSlot?.arm === "explore" && directorSlot.presetOverride
          ? directorSlot.presetOverride
          : undefined) ||
        aiDirectionResult?.direction.recommendedPreset ||
        directorSlot?.presetOverride ||
        post.editRecipe?.preset ||
        profile?.defaultEditPreset ||
        "punchy";

      const colorGrade =
        (job.payload?.colorGrade as ColorGradePreset | undefined) ||
        post.editRecipe?.colorGrade ||
        profile?.defaultColorGrade ||
        "clean_natural";

      const headroomDb =
        typeof job.payload?.audioHeadroomDb === "number"
          ? job.payload.audioHeadroomDb
          : (post.editRecipe?.audioHeadroomDb ?? profile?.audioHeadroomDb ?? -1.5);

      const burnHookOverlay =
        typeof job.payload?.burnHookOverlay === "boolean"
          ? job.payload.burnHookOverlay
          : (post.editRecipe?.burnHookOverlay ?? profile?.burnHookOverlay ?? false);

      const hookOverlayText =
        typeof job.payload?.hookOverlayText === "string" && job.payload.hookOverlayText.trim()
          ? job.payload.hookOverlayText
          : (aiDirectionResult?.direction.hookOverlayText ||
            post.editRecipe?.hookOverlayText ||
            post.onScreenHookEn ||
            "");

      const overrideMasterStartSec =
        plannedPackMasterStart !== undefined
          ? plannedPackMasterStart
          : aiDirectionResult?.direction.recommendedMasterStartSec;
      const overrideDurationSec =
        plannedPackDuration !== undefined
          ? plannedPackDuration
          : aiDirectionResult?.direction.recommendedDurationSec;

      const rawHookStyle =
        typeof job.payload?.hookOverlayStyle === "string"
          ? job.payload.hookOverlayStyle
          : post.editRecipe?.hookOverlayStyle;
      const hookOverlayStyle: HookOverlayStyle | undefined =
        rawHookStyle === "kinetic_pop" ||
        rawHookStyle === "bold_headline" ||
        rawHookStyle === "clean_pill"
          ? rawHookStyle
          : undefined;

      const recipe = isMultiTake
        ? buildMultiTakeEditRecipe({
            takes: syncedClips.map((c) => ({
              clipId: c.id,
              durationSec: c.durationSec,
              detectedOffsetSec: c.detectedOffsetSec,
              syncConfidence: c.syncConfidence,
            })),
            trackAnalysis,
            preset,
            colorGrade,
            audioHeadroomDb: headroomDb,
            burnHookOverlay,
            hookOverlayText,
            hookOverlayStyle,
            overrideMasterStartSec,
            overrideDurationSec,
            preferredTakeOrder:
              plannedTakeOrder && plannedTakeOrder.length > 0
                ? plannedTakeOrder
                : aiDirectionResult?.direction.preferredTakeOrder,
            variationSeed: variationSeed ?? 0,
          })
        : buildSingleTakeEditRecipe({
            clipId: primarySynced.id,
            clipDurationSec: primarySynced.durationSec,
            detectedOffsetSec: primarySynced.detectedOffsetSec,
            trackAnalysis,
            preset,
            colorGrade,
            audioHeadroomDb: headroomDb,
            burnHookOverlay,
            hookOverlayText,
            hookOverlayStyle,
            overrideMasterStartSec,
            overrideDurationSec,
          });

      if (aiDirectionResult) {
        recipe.aiDirector = {
          source: aiDirectionResult.source,
          model: aiDirectionResult.model,
          sceneSummary: aiDirectionResult.direction.sceneSummary,
          directorNotes: aiDirectionResult.direction.directorNotes,
          fallbackReason: aiDirectionResult.fallbackReason,
          directedAt: new Date().toISOString(),
        };
      } else if (post.editRecipe?.aiDirector) {
        recipe.aiDirector = post.editRecipe.aiDirector;
      }

      if (post.editRecipe?.experimentMeta) {
        recipe.experimentMeta = post.editRecipe.experimentMeta;
      } else if (directorSlot) {
        recipe.experimentMeta = {
          arm: directorSlot.arm,
          ...(directorSlot.experimentId ? { experimentId: directorSlot.experimentId } : {}),
          ...(directorSlot.variable ? { variable: directorSlot.variable } : {}),
          ...(directorSlot.variantValue ? { variantValue: directorSlot.variantValue } : {}),
        };
      }

      const rawVaultSource = job.payload?.vaultSource as
        | {
            kind?: "broll_vault" | "evergreen_recycle" | "auto_replenish";
            brollClipIds?: string[];
            dropKey?: string;
            recycledFromPostId?: string;
          }
        | undefined;
      if (
        rawVaultSource?.kind === "broll_vault" ||
        rawVaultSource?.kind === "evergreen_recycle" ||
        rawVaultSource?.kind === "auto_replenish"
      ) {
        recipe.vaultSource = {
          kind: rawVaultSource.kind,
          brollClipIds: Array.isArray(rawVaultSource.brollClipIds)
            ? rawVaultSource.brollClipIds.filter((x): x is string => typeof x === "string")
            : [],
          ...(typeof rawVaultSource.dropKey === "string"
            ? { dropKey: rawVaultSource.dropKey }
            : {}),
          ...(typeof rawVaultSource.recycledFromPostId === "string"
            ? { recycledFromPostId: rawVaultSource.recycledFromPostId }
            : {}),
        };
      } else if (post.editRecipe?.vaultSource) {
        recipe.vaultSource = post.editRecipe.vaultSource;
      }

      // 5. Native FFmpeg vertical render + thumbnail
      await setProgress(
        72,
        isMultiTake
          ? `Rendering ${syncedClips.length}-angle beat-cut mashup (${recipe.segments.length} cuts)...`
          : `Rendering ${preset} 1080×1920 edit via FFmpeg...`,
      );
      const renderWidth =
        typeof job.payload?.renderWidth === "number" ? job.payload.renderWidth : 1080;
      const renderHeight =
        typeof job.payload?.renderHeight === "number" ? job.payload.renderHeight : 1920;
      const renderFps =
        typeof job.payload?.renderFps === "number" ? job.payload.renderFps : 30;

      const clipsById = new Map(syncedClips.map((c) => [c.id, c.storageKey]));
      const rendered = isMultiTake
        ? await renderMultiTakeVideo({
            clipsById,
            masterAudioLocalPath: masterFile.localPath,
            recipe,
            outputTitleSlug: `${track.slug || track.title}-${post.id.slice(-5)}`,
            width: renderWidth,
            height: renderHeight,
            fps: renderFps,
          })
        : await renderSingleTakeVideo({
            rawClipStorageKeyOrPath: primarySynced.storageKey,
            masterAudioLocalPath: masterFile.localPath,
            recipe,
            outputTitleSlug: `${track.slug || track.title}-${post.id.slice(-5)}`,
            width: renderWidth,
            height: renderHeight,
            fps: renderFps,
          });

      recipe.coverOffsetSec = rendered.coverOffsetSec;
      recipe.coverCandidates = rendered.coverCandidates;

      const renderOrgId = await resolveJobOrgId(job.workspaceId ?? post.workspaceId);
      await recordUsageEvent({
        organizationId: renderOrgId,
        workspaceId: job.workspaceId ?? post.workspaceId,
        userId: job.userId,
        eventType: "render_video",
        quantity: 1,
        unit: "renders",
        metadata: {
          postId: post.id,
          durationSec: recipe.masterEndSec - recipe.masterStartSec,
          isMultiTake,
        },
      });
      if (aiDirectionResult && aiDirectionResult.source === "gemini") {
        await recordUsageEvent({
          organizationId: renderOrgId,
          workspaceId: job.workspaceId ?? post.workspaceId,
          userId: job.userId,
          eventType: "ai_direct",
          quantity: 1,
          unit: "calls",
          metadata: {
            postId: post.id,
            model: aiDirectionResult.model,
            promptTokens: aiDirectionResult.tokenUsage?.promptTokens ?? 0,
            outputTokens: aiDirectionResult.tokenUsage?.outputTokens ?? 0,
            totalTokens: aiDirectionResult.tokenUsage?.totalTokens ?? 0,
          },
        });
      }

      await setProgress(94, "Evaluating Autopilot safety net & finalizing...");
      const nextTitle = aiDirectionResult?.direction.title || post.title;
      const nextCaption = aiDirectionResult?.direction.caption || post.captionEn;
      const nextHashtags =
        aiDirectionResult?.direction.hashtags?.length
          ? aiDirectionResult.direction.hashtags
          : post.hashtags;
      const nextPlatformCopy =
        aiDirectionResult?.direction.platformCopy ?? post.platformCopy ?? {};

      const fullAutopilotRequested =
        !skipAiDirector &&
        (typeof job.payload?.fullAutopilot === "boolean"
          ? job.payload.fullAutopilot
          : Boolean(profile?.fullAutopilot));

      const autopilotEval = evaluateFullAutopilotSafetyNet({
        fullAutopilotRequested,
        syncConfidences: syncedClips.map((c) => c.syncConfidence),
        aiSource: aiDirectionResult?.source ?? "skipped",
        aiFallbackReason: aiDirectionResult?.fallbackReason,
      });

      recipe.autopilotEvaluation = {
        ...autopilotEval,
        evaluatedAt: new Date().toISOString(),
      };

      let nextScheduledFor = post.scheduledFor;
      let nextDeliveries: PlatformDeliveries = { ...(post.platformDeliveries ?? {}) };

      if (autopilotEval.approved) {
        const effectiveWorkspaceId = job.workspaceId ?? post.workspaceId;
        if (
          !nextScheduledFor ||
          Number.isNaN(new Date(nextScheduledFor).getTime()) ||
          new Date(nextScheduledFor).getTime() < Date.now() + 60_000
        ) {
          const [allUserPosts, preferredWindows] = await Promise.all([
            db
              .select({
                id: socialPosts.id,
                status: socialPosts.status,
                scheduledFor: socialPosts.scheduledFor,
                catalogItemId: socialPosts.catalogItemId,
                reviewStatus: socialPosts.reviewStatus,
              })
              .from(socialPosts)
              .where(
                effectiveWorkspaceId
                  ? and(
                      eq(socialPosts.userId, job.userId),
                      eq(socialPosts.workspaceId, effectiveWorkspaceId),
                    )
                  : eq(socialPosts.userId, job.userId),
              ),
            resolveSmartPostingWindowsForWorkspace({
              userId: job.userId,
              workspaceId: effectiveWorkspaceId,
              profile,
            }),
          ]);
          nextScheduledFor = findNextAvailableSlot({
            profile,
            existingPosts: allUserPosts,
            catalogItemId: post.catalogItemId,
            excludePostId: post.id,
            preferredWindows,
          });
        }
        nextDeliveries = markPendingDeliveriesScheduled(nextDeliveries, post.platforms);
      }

      await db
        .update(socialPosts)
        .set({
          title: nextTitle,
          captionEn: nextCaption,
          captionFr: nextCaption,
          hashtags: nextHashtags,
          platformCopy: nextPlatformCopy,
          autoFirstComment: post.autoFirstComment ?? profile?.autoFirstComment ?? true,
          videoUrl: rendered.videoUrl,
          videoFileName: rendered.videoFileName,
          videoSizeBytes: rendered.videoSizeBytes,
          thumbnailUrl: rendered.thumbnailUrl,
          editMode: isMultiTake ? "multi_take" : "single_take",
          editRecipe: recipe,
          reviewStatus: autopilotEval.approved ? "approved" : "needs_review",
          autoPublish: autopilotEval.approved,
          scheduledFor: nextScheduledFor,
          platformDeliveries: nextDeliveries,
          status: "ready",
          onScreenHookEn: hookOverlayText || post.onScreenHookEn,
          onScreenHookFr: hookOverlayText || post.onScreenHookFr,
          updatedAt: new Date(),
        })
        .where(eq(socialPosts.id, post.id));

      await setProgress(
        100,
        autopilotEval.approved
          ? "Auto-approved & queued for Autopilot!"
          : autopilotEval.holdReason
            ? "Held in Review Inbox (safety check)"
            : "Ready for 1-tap review!",
      );

      if (autopilotEval.requested && !autopilotEval.approved && autopilotEval.holdReason) {
        await notifyClipHeldForReview({
          userId: job.userId,
          postTitle: nextTitle,
          trackTitle: track.title,
          reason: autopilotEval.holdReason,
        });
      }

      return {
        postId: post.id,
        videoUrl: rendered.videoUrl,
        thumbnailUrl: rendered.thumbnailUrl,
        detectedOffsetSec: primarySynced.detectedOffsetSec,
        syncConfidence: primarySynced.syncConfidence,
        durationSec: rendered.durationSec,
        takeCount: syncedClips.length,
        cutCount: recipe.segments.length,
        aiSource: aiDirectionResult?.source ?? "skipped",
        autoApproved: autopilotEval.approved,
        holdReason: autopilotEval.holdReason ?? null,
      };
    } finally {
      for (const release of releaseReadRefs) release();
      if (masterFile.isTemporary && existsSync(masterFile.localPath)) {
        try {
          unlinkSync(masterFile.localPath);
        } catch {
          // Ignore scratch cleanup errors
        }
      }
    }
  });

  defaultJobHandlers.set("render_visualizer", async ({ job, setProgress }): Promise<JsonRecord> => {
    const postId = job.postId || (job.payload?.postId as string | undefined);
    if (!postId) {
      throw new Error("Missing postId for render_visualizer job");
    }

    await setProgress(10, "Loading track audio & artwork...");
    const [postRows, profileRows] = await Promise.all([
      db
        .select()
        .from(socialPosts)
        .where(and(eq(socialPosts.id, postId), eq(socialPosts.userId, job.userId)))
        .limit(1),
      db
        .select()
        .from(artistProfiles)
        .where(
          job.workspaceId
            ? eq(artistProfiles.workspaceId, job.workspaceId)
            : eq(artistProfiles.userId, job.userId),
        )
        .limit(1),
    ]);

    const post = postRows[0];
    if (!post) throw new Error(`Post not found: ${postId}`);
    if (!post.catalogItemId) {
      throw new Error("Select a catalog track with master audio to render an Audio Visualizer.");
    }

    const trackRows = await db
      .select()
      .from(artistCatalogItems)
      .where(
        and(
          eq(artistCatalogItems.id, post.catalogItemId),
          eq(artistCatalogItems.userId, job.userId),
        ),
      )
      .limit(1);
    const track = trackRows[0];
    if (!track) throw new Error("Linked catalog track not found.");

    const profile = profileRows[0];
    const masterFile = await resolveCatalogAudioFile(track);

    try {
      let trackAnalysis = track.audioAnalysis;
      if (!trackAnalysis) {
        await setProgress(25, `Analyzing beats & drops for ${track.title}...`);
        trackAnalysis = await analyzeAudioFile(masterFile.localPath, track.bpm, {
          genreTag: track.genreTag || profile?.genre,
        });
        await db
          .update(artistCatalogItems)
          .set({
            bpm: Math.round(trackAnalysis.bpm),
            audioAnalysis: trackAnalysis,
            updatedAt: new Date(),
          })
          .where(eq(artistCatalogItems.id, track.id));
      }

      const rawTemplate = String(job.payload?.visualizerTemplate ?? "pulse_cover");
      const template: VisualizerTemplate =
        rawTemplate === "vinyl_spin" || rawTemplate === "kinetic_drop_card"
          ? rawTemplate
          : "pulse_cover";
      const preset: EditPreset =
        job.payload?.preset === "subtle" || job.payload?.preset === "hard"
          ? job.payload.preset
          : profile?.defaultEditPreset ?? "punchy";
      const overrideMasterStartSec =
        typeof job.payload?.overrideMasterStartSec === "number" &&
        Number.isFinite(job.payload.overrideMasterStartSec)
          ? job.payload.overrideMasterStartSec
          : undefined;
      const overrideDurationSec =
        typeof job.payload?.overrideDurationSec === "number" &&
        Number.isFinite(job.payload.overrideDurationSec)
          ? job.payload.overrideDurationSec
          : undefined;
      const hookOverlayText =
        typeof job.payload?.hookOverlayText === "string"
          ? job.payload.hookOverlayText
          : post.onScreenHookEn || "";
      const badgeText =
        typeof job.payload?.badgeText === "string" ? job.payload.badgeText : "OUT NOW";

      await setProgress(55, `Rendering 9:16 ${template.replace(/_/g, " ")} audio visualizer...`);
      const stageName = profile?.stageName?.trim() || "Artist";
      const artistLine =
        track.artists && track.artists.length > 0 ? track.artists.join(" & ") : stageName;

      const rendered = await renderAudioVisualizerVideo({
        masterAudioLocalPath: masterFile.localPath,
        trackAnalysis,
        title: track.title,
        artistLine,
        genreLabel: track.genreTag || profile?.genre || "",
        bpm: track.audioAnalysis?.bpm ? Math.round(track.audioAnalysis.bpm) : track.bpm,
        badgeText,
        hookOverlayText,
        artworkUrl: track.artworkUrl,
        template,
        preset,
        audioHeadroomDb: profile?.audioHeadroomDb ?? -1.5,
        overrideMasterStartSec,
        overrideDurationSec,
        outputSlug: `${track.slug || track.title}-${post.id.slice(-6)}`,
      });

      const renderOrgId = await resolveJobOrgId(job.workspaceId ?? post.workspaceId);
      await recordUsageEvent({
        organizationId: renderOrgId,
        workspaceId: job.workspaceId ?? post.workspaceId,
        userId: job.userId,
        eventType: "render_video",
        quantity: 1,
        unit: "videos",
        metadata: {
          postId: post.id,
          mode: "visualizer",
          template,
          durationSec: rendered.durationSec,
        },
      });

      const autoApprove = Boolean(job.payload?.fullAutopilot);
      const nextDeliveries: PlatformDeliveries = { ...(post.platformDeliveries ?? {}) };
      if (autoApprove) {
        for (const p of (post.platforms ?? []).filter(isPublishablePlatform)) {
          const cur = nextDeliveries[p]?.status;
          if (!cur || cur === "idle" || cur === "failed") {
            nextDeliveries[p] = { status: "scheduled", updatedAt: new Date().toISOString() };
          }
        }
      }

      await db
        .update(socialPosts)
        .set({
          videoUrl: rendered.videoUrl,
          videoFileName: rendered.videoFileName,
          videoSizeBytes: rendered.videoSizeBytes,
          thumbnailUrl: rendered.thumbnailUrl,
          editMode: "single_take",
          editRecipe: rendered.recipe,
          reviewStatus: autoApprove ? "approved" : "needs_review",
          autoPublish: autoApprove,
          platformDeliveries: nextDeliveries,
          status: "ready",
          updatedAt: new Date(),
        })
        .where(eq(socialPosts.id, post.id));

      await setProgress(100, "Audio Visualizer ready for review!");
      return {
        postId: post.id,
        videoUrl: rendered.videoUrl,
        thumbnailUrl: rendered.thumbnailUrl ?? "",
        durationSec: rendered.durationSec,
        template,
      };
    } finally {
      if (masterFile.isTemporary && existsSync(masterFile.localPath)) {
        try {
          unlinkSync(masterFile.localPath);
        } catch {
          // ignore
        }
      }
    }
  });

  defaultJobHandlers.set("render_creator_video", async ({ job, setProgress }): Promise<JsonRecord> => {
    const postId = job.postId || (job.payload?.postId as string | undefined);
    if (!postId) {
      throw new Error("Missing postId for render_creator_video job");
    }

    await setProgress(10, "Loading source clip & creator edit settings...");
    const [postRows, profileRows, rawClips] = await Promise.all([
      db
        .select()
        .from(socialPosts)
        .where(and(eq(socialPosts.id, postId), eq(socialPosts.userId, job.userId)))
        .limit(1),
      db
        .select()
        .from(artistProfiles)
        .where(
          job.workspaceId
            ? eq(artistProfiles.workspaceId, job.workspaceId)
            : eq(artistProfiles.userId, job.userId),
        )
        .limit(1),
      db
        .select()
        .from(socialRawClips)
        .where(eq(socialRawClips.postId, postId))
        .orderBy(asc(socialRawClips.orderIndex))
        .limit(1),
    ]);

    const post = postRows[0];
    if (!post) throw new Error(`Post not found: ${postId}`);
    const profile = profileRows[0];

    const sourceKey =
      (typeof job.payload?.sourceStorageKey === "string" && job.payload.sourceStorageKey.trim()) ||
      rawClips[0]?.storageKey ||
      post.videoUrl;
    if (!sourceKey) {
      throw new Error("No video attached to this Creator post.");
    }

    const sourceLocal = await ensureLocalMediaFile(sourceKey);
    let bgMasterFile: { localPath: string; isTemporary: boolean } | null = null;

    try {
      const probed = await probeMediaFile(sourceLocal.localPath);
      const sourceDurationSec = Math.max(0.5, probed.durationSec || 15);

      const rawSilenceMode = String(job.payload?.silenceCutMode ?? "natural");
      const silenceCutMode: SilenceCutMode =
        rawSilenceMode === "off" || rawSilenceMode === "tight" ? rawSilenceMode : "natural";
      const captionsEnabled =
        typeof job.payload?.captionsEnabled === "boolean" ? job.payload.captionsEnabled : true;
      const rawCapStyle = String(job.payload?.captionStyle ?? "studio_clean");
      const captionStyle: CaptionStylePreset =
        rawCapStyle === "kinetic_pop" || rawCapStyle === "minimal_mono"
          ? rawCapStyle
          : "studio_clean";
      const backgroundTrackId =
        typeof job.payload?.backgroundTrackId === "string" && job.payload.backgroundTrackId.trim()
          ? job.payload.backgroundTrackId.trim()
          : null;
      const backgroundTrackStartSec =
        typeof job.payload?.backgroundTrackStartSec === "number" &&
        Number.isFinite(job.payload.backgroundTrackStartSec)
          ? Math.max(0, job.payload.backgroundTrackStartSec)
          : 0;
      const musicVolumeDb =
        typeof job.payload?.musicVolumeDb === "number" && Number.isFinite(job.payload.musicVolumeDb)
          ? Math.max(-30, Math.min(-6, job.payload.musicVolumeDb))
          : -18;
      const overrideTranscript = Array.isArray(job.payload?.transcript)
        ? (job.payload.transcript as unknown as TimedCaptionWord[])
        : undefined;

      if (backgroundTrackId) {
        const [bgTrack] = await db
          .select()
          .from(artistCatalogItems)
          .where(
            and(
              eq(artistCatalogItems.id, backgroundTrackId),
              eq(artistCatalogItems.userId, job.userId),
            ),
          )
          .limit(1);
        if (bgTrack && (bgTrack.masterAudioPath || bgTrack.audioPreviewUrl)) {
          bgMasterFile = await resolveCatalogAudioFile(bgTrack);
        }
      }

      await setProgress(45, "Cutting dead air, generating captions & mixing audio...");
      const rendered = await renderCreatorRetentionVideo({
        sourceVideoLocalPath: sourceLocal.localPath,
        sourceDurationSec,
        config: {
          silenceCutMode,
          captionsEnabled,
          captionStyle,
          transcript: overrideTranscript,
          backgroundTrackId,
          backgroundTrackStartSec,
          musicVolumeDb,
        },
        backgroundTrackLocalPath: bgMasterFile?.localPath ?? null,
        profileModelOverride: profile?.geminiModel,
        outputSlug: `${post.title.slice(0, 28)}-${post.id.slice(-6)}`,
        telemetryContext: {
          userId: job.userId,
          workspaceId: job.workspaceId ?? post.workspaceId ?? undefined,
          postId: post.id,
        },
      });

      const renderOrgId = await resolveJobOrgId(job.workspaceId ?? post.workspaceId);
      await recordUsageEvent({
        organizationId: renderOrgId,
        workspaceId: job.workspaceId ?? post.workspaceId,
        userId: job.userId,
        eventType: "render_video",
        quantity: 1,
        unit: "videos",
        metadata: {
          postId: post.id,
          mode: "creator_retention",
          silenceCutMode,
          captionsEnabled,
          segmentsKept: rendered.segmentsKept,
          wordCount: rendered.transcript.length,
        },
      });

      const nextRecipe = {
        ...rendered.recipe,
        ...(post.editRecipe?.experimentMeta
          ? { experimentMeta: post.editRecipe.experimentMeta }
          : {}),
      };

      await db
        .update(socialPosts)
        .set({
          videoUrl: rendered.videoUrl,
          videoFileName: rendered.videoFileName,
          videoSizeBytes: rendered.videoSizeBytes,
          thumbnailUrl: rendered.thumbnailUrl ?? post.thumbnailUrl,
          editRecipe: nextRecipe,
          reviewStatus: "needs_review",
          status: "ready",
          updatedAt: new Date(),
        })
        .where(eq(socialPosts.id, post.id));

      await setProgress(100, "Creator retention edit ready for review!");
      return {
        postId: post.id,
        videoUrl: rendered.videoUrl,
        durationSec: rendered.durationSec,
        segmentsKept: rendered.segmentsKept,
        wordsCaptioned: rendered.transcript.length,
      };
    } finally {
      if (sourceLocal.isTemporary && existsSync(sourceLocal.localPath)) {
        try {
          unlinkSync(sourceLocal.localPath);
        } catch {
          // ignore
        }
      }
      if (bgMasterFile?.isTemporary && existsSync(bgMasterFile.localPath)) {
        try {
          unlinkSync(bgMasterFile.localPath);
        } catch {
          // ignore
        }
      }
    }
  });

  defaultJobHandlers.set("cleanup_media", async ({ job, setProgress }) => {
    await setProgress(25, "Scanning expired raw takes, renders & scratch...");
    const result = await runMediaLifecycleCleanup({
      userId: job.payload?.allUsers ? undefined : job.userId,
    });
    await setProgress(100, "Media lifecycle cleanup complete");
    return {
      scratchFilesDeleted: result.scratchFilesDeleted,
      rawClipsDeleted: result.rawClipsDeleted,
      renderedVideosDeleted: result.renderedVideosDeleted,
      bytesFreed: result.bytesFreed,
    };
  });

  defaultJobHandlers.set("sync_analytics", async ({ job, setProgress }): Promise<JsonRecord> => {
    await setProgress(20, "Fetching live channel metrics...");
    if (job.workspaceId) {
      const res = await syncWorkspaceAnalyticsSnapshots(job.userId, job.workspaceId);
      await setProgress(100, `Synced ${res.syncedCount} channel snapshot(s)`);
      return {
        syncedCount: res.syncedCount,
        checkedCount: res.checkedCount,
        errorCount: res.errors.length,
      };
    }
    const summary = await scanAndSyncDueWorkspaceAnalytics(new Date(), { force: true });
    await setProgress(100, `Synced ${summary.workspacesSynced} workspace(s)`);
    return {
      workspacesChecked: summary.workspacesChecked,
      workspacesSynced: summary.workspacesSynced,
      snapshotsCreated: summary.snapshotsCreated,
    };
  });

  defaultJobHandlers.set("auto_replenish", async ({ job, setProgress }) => {
    await setProgress(25, "Checking queue runway & planning fresh Vault edits...");
    const summary = await scanAndAutoReplenishWorkspaces(new Date(), {
      workspaceId: job.workspaceId ?? undefined,
      force: Boolean(job.payload?.force),
    });
    await setProgress(100, `Queued ${summary.postsCreated} auto-replenish post(s)`);
    return {
      workspacesChecked: summary.workspacesChecked,
      workspacesReplenished: summary.workspacesReplenished,
      postsCreated: summary.postsCreated,
    };
  });

  // Immediately overwrite legacy globalThis handler map so any pre-HMR dev interval uses fresh v2 code
  syncLegacyHandlerMap();
}

export async function enqueueJob(params: {
  userId: string;
  workspaceId?: string | null;
  jobType: BackgroundJobType;
  postId?: string | null;
  catalogItemId?: string | null;
  payload?: JsonRecord;
  runAfter?: Date;
  maxAttempts?: number;
  stageLabel?: string;
}): Promise<BackgroundJobRecord> {
  await ensureSchemaInitialized();
  const id = `job-${randomUUID()}`;
  const now = new Date();

  const [created] = await db
    .insert(backgroundJobs)
    .values({
      id,
      userId: params.userId,
      workspaceId: params.workspaceId ?? null,
      postId: params.postId ?? null,
      catalogItemId: params.catalogItemId ?? null,
      jobType: params.jobType,
      status: "queued",
      progress: 0,
      stageLabel: params.stageLabel ?? "Queued",
      payload: params.payload ?? {},
      attempts: 0,
      maxAttempts: params.maxAttempts ?? 3,
      runAfter: params.runAfter ?? now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created!;
}

export async function updateJobProgress(
  jobId: string,
  progress: number,
  stageLabel: string,
): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  const now = new Date();
  await db
    .update(backgroundJobs)
    .set({
      progress: clamped,
      stageLabel,
      lockedAt: now,
      updatedAt: now,
    })
    .where(eq(backgroundJobs.id, jobId));
}

export type WorkerMode = "embedded" | "web_only" | "worker_all" | "worker_media" | "worker_io";

export function resolveWorkerMode(): WorkerMode {
  const raw = (process.env.STUDIO_WORKER_MODE ?? "embedded").trim().toLowerCase();
  if (
    raw === "web_only" ||
    raw === "worker_all" ||
    raw === "worker_media" ||
    raw === "worker_io"
  ) {
    return raw;
  }
  return "embedded";
}

export function resolveAllowedJobTypesForMode(mode: WorkerMode): BackgroundJobType[] | null {
  if (mode === "worker_media") {
    return ["render_video", "render_visualizer", "render_creator_video", "analyze_track"];
  }
  if (mode === "worker_io") {
    return ["publish_post", "sync_and_direct", "cleanup_media", "sync_analytics", "auto_replenish"];
  }
  return null;
}

const JOB_TYPE_PRIORITY: Record<BackgroundJobType, number> = {
  publish_post: 0,
  sync_and_direct: 1,
  analyze_track: 2,
  render_video: 3,
  render_visualizer: 3,
  render_creator_video: 3,
  sync_analytics: 4,
  auto_replenish: 5,
  cleanup_media: 6,
};

const tenantLastServedAt = new Map<string, number>();

export function resetFairShareSchedulerState(): void {
  tenantLastServedAt.clear();
}

/**
 * Fair-share per-workspace selector:
 * 1. Always serves time-critical publishing before heavy batch renders.
 * 2. Among jobs of the same priority band, serves the least-recently-served tenant
 *    (workspaceId || userId) so a label batching 50 clips never starves another artist.
 */
export function pickFairShareJob(candidates: BackgroundJobRecord[]): BackgroundJobRecord | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  const sorted = [...candidates].sort((a, b) => {
    const prioDiff = (JOB_TYPE_PRIORITY[a.jobType] ?? 5) - (JOB_TYPE_PRIORITY[b.jobType] ?? 5);
    if (prioDiff !== 0) return prioDiff;

    const tenantA = a.workspaceId || a.userId;
    const tenantB = b.workspaceId || b.userId;
    const servedA = tenantLastServedAt.get(tenantA) ?? 0;
    const servedB = tenantLastServedAt.get(tenantB) ?? 0;
    if (servedA !== servedB) return servedA - servedB;

    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  return sorted[0] ?? null;
}

/**
 * Reclaims jobs stuck in "running" for > 15 minutes (e.g. after a Coolify redeploy/crash),
 * dead-letters poison pills that already exhausted maxAttempts, and atomically claims the next
 * fair-share due job (optionally filtered by worker role job types).
 */
let lastStaleReclaimMs = 0;

export async function claimNextJob(
  now = new Date(),
  options?: { allowedJobTypes?: BackgroundJobType[] | null; forceStaleReclaim?: boolean },
): Promise<BackgroundJobRecord | null> {
  await ensureSchemaInitialized();
  const nowMs = now.getTime();
  // Reclaim stale running jobs at most once per 60s in production (eliminates ~2,400 idle DB writes/hr);
  // always run under Vitest so deterministic stale-reclaim unit tests remain exact.
  if (process.env.VITEST || options?.forceStaleReclaim || nowMs - lastStaleReclaimMs >= 60_000) {
    lastStaleReclaimMs = nowMs;
    const staleCutoff = new Date(nowMs - 15 * 60_000);

    await Promise.all([
      // Dead-letter stale running jobs that already hit maxAttempts (prevents infinite OOM crash loops)
      db
        .update(backgroundJobs)
        .set({
          status: "failed",
          lockedAt: null,
          stageLabel: "Failed (max attempts exceeded after worker timeout)",
          error: "Worker terminated or timed out after exhausting maxAttempts.",
          completedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(backgroundJobs.status, "running"),
            lte(backgroundJobs.lockedAt, staleCutoff),
            gte(backgroundJobs.attempts, backgroundJobs.maxAttempts),
          ),
        ),
      // Reclaim stale running jobs that still have retry attempts remaining
      db
        .update(backgroundJobs)
        .set({
          status: "queued",
          lockedAt: null,
          stageLabel: "Retrying after restart",
          updatedAt: now,
        })
        .where(
          and(
            eq(backgroundJobs.status, "running"),
            lte(backgroundJobs.lockedAt, staleCutoff),
            lt(backgroundJobs.attempts, backgroundJobs.maxAttempts),
          ),
        ),
    ]);
  }

  const allowedTypes = options?.allowedJobTypes ?? null;
  const candidates = await db
    .select()
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.status, "queued"),
        lte(backgroundJobs.runAfter, now),
        lt(backgroundJobs.attempts, backgroundJobs.maxAttempts),
        ...(allowedTypes && allowedTypes.length > 0
          ? [inArray(backgroundJobs.jobType, allowedTypes)]
          : []),
      ),
    )
    .orderBy(asc(backgroundJobs.runAfter), asc(backgroundJobs.createdAt))
    .limit(24);

  const remaining = [...candidates];
  while (remaining.length > 0) {
    const next = pickFairShareJob(remaining);
    if (!next) return null;

    // Optimistic atomic claim (only succeeds if still queued)
    const claimed = await db
      .update(backgroundJobs)
      .set({
        status: "running",
        attempts: next.attempts + 1,
        lockedAt: now,
        startedAt: next.startedAt ?? now,
        stageLabel: "Starting...",
        updatedAt: now,
      })
      .where(and(eq(backgroundJobs.id, next.id), eq(backgroundJobs.status, "queued")))
      .returning();

    if (claimed[0]) {
      const tenantKey = claimed[0].workspaceId || claimed[0].userId;
      tenantLastServedAt.set(tenantKey, Date.now());
      if (tenantLastServedAt.size > 5000) {
        const oldestKey = tenantLastServedAt.keys().next().value;
        if (oldestKey) tenantLastServedAt.delete(oldestKey);
      }
      return claimed[0];
    }

    const idx = remaining.findIndex((c) => c.id === next.id);
    if (idx >= 0) remaining.splice(idx, 1);
    else break;
  }

  return null;
}

async function executeClaimedJob(job: BackgroundJobRecord): Promise<BackgroundJobRecord> {
  const handler = resolveJobHandler(job.jobType);
  if (!handler) {
    const [failed] = await db
      .update(backgroundJobs)
      .set({
        status: "failed",
        error: `No handler registered for jobType "${job.jobType}"`,
        stageLabel: "Failed",
        lockedAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, job.id))
      .returning();
    return failed ?? job;
  }

  try {
    const result = await handler({
      job,
      setProgress: async (progress, stageLabel) => {
        await updateJobProgress(job.id, progress, stageLabel);
        emitWorkspaceEvent({
          type: "job.progress",
          userId: job.userId,
          workspaceId: job.workspaceId,
          payload: {
            jobId: job.id,
            jobType: job.jobType,
            postId: job.postId,
            progress,
            stageLabel,
          },
        });
      },
    });

    const [done] = await db
      .update(backgroundJobs)
      .set({
        status: "succeeded",
        progress: 100,
        stageLabel: "Done",
        result: result ?? { ok: true },
        error: null,
        lockedAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, job.id))
      .returning();

    emitWorkspaceEvent({
      type: "job.completed",
      userId: job.userId,
      workspaceId: job.workspaceId,
      payload: {
        jobId: job.id,
        jobType: job.jobType,
        postId: job.postId,
        catalogItemId: job.catalogItemId,
      },
    });

    recordJobMetric(job.jobType, "succeeded");
    const startedMs = job.startedAt ? new Date(job.startedAt).getTime() : null;
    captureServerPostHogEvent({
      distinctId: job.userId,
      workspaceId: job.workspaceId,
      event: "studio_server_job_completed",
      properties: {
        job_id: job.id,
        job_type: job.jobType,
        post_id: job.postId ?? undefined,
        catalog_item_id: job.catalogItemId ?? undefined,
        attempts: job.attempts,
        duration_ms: startedMs ? Math.max(0, Date.now() - startedMs) : undefined,
        preset: typeof job.payload?.preset === "string" ? job.payload.preset : undefined,
        pack_total_count:
          typeof job.payload?.packTotalCount === "number" ? job.payload.packTotalCount : undefined,
      },
    });
    if (isRenderJobType(job.jobType)) {
      await createNotification({
        userId: job.userId,
        workspaceId: job.workspaceId,
        category: "job_done",
        title:
          job.jobType === "render_visualizer"
            ? "Audio Visualizer ready for review"
            : job.jobType === "render_creator_video"
              ? "Creator retention edit ready for review"
              : "Auto-edit ready for review",
        body: job.stageLabel || "Your vertical video finished rendering.",
        href: "/socials",
        metadata: { jobId: job.id, postId: job.postId },
      }).catch(() => {});
      void dispatchOutboundWebhookEvent({
        workspaceId: job.workspaceId,
        eventType: "render.completed",
        data: { jobId: job.id, postId: job.postId },
      }).catch(() => {});
    } else if (job.jobType === "publish_post") {
      await createNotification({
        userId: job.userId,
        workspaceId: job.workspaceId,
        category: "published",
        title: "Post published to channels",
        body: "Autopilot finished delivering your scheduled post.",
        href: "/socials/queue",
        metadata: { jobId: job.id, postId: job.postId },
      }).catch(() => {});
      void dispatchOutboundWebhookEvent({
        workspaceId: job.workspaceId,
        eventType: "post.published",
        data: { jobId: job.id, postId: job.postId },
      }).catch(() => {});
    }

    return done ?? job;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const shouldRetry = job.attempts < job.maxAttempts;
    // Exponential retry backoff: 30s -> 120s -> 480s
    const backoffMs = 30_000 * 4 ** Math.max(0, job.attempts - 1);
    const nextRunAfter = new Date(Date.now() + backoffMs);

    const [updated] = await db
      .update(backgroundJobs)
      .set({
        status: shouldRetry ? "queued" : "failed",
        error: message,
        stageLabel: shouldRetry
          ? `Retry ${job.attempts}/${job.maxAttempts} scheduled`
          : "Failed",
        runAfter: shouldRetry ? nextRunAfter : job.runAfter,
        lockedAt: null,
        completedAt: shouldRetry ? null : new Date(),
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, job.id))
      .returning();

    // If a render job exhausts retries, flip post reviewStatus to "failed" and ping Discord
    if (!shouldRetry && isRenderJobType(job.jobType) && job.postId) {
      const [failedPost] = await db
        .update(socialPosts)
        .set({ reviewStatus: "failed", updatedAt: new Date() })
        .where(eq(socialPosts.id, job.postId))
        .returning({ title: socialPosts.title });

      await notifyClipHeldForReview({
        userId: job.userId,
        postTitle: failedPost?.title || job.stageLabel || "Auto-edit clip",
        reason: `Auto-edit failed after ${job.maxAttempts} attempt(s): ${message}`,
      });
    }

    // If a publish_post job exhausts retries, alert Discord so the user can retry or reconnect
    if (!shouldRetry && job.jobType === "publish_post" && job.postId) {
      const [failedPost] = await db
        .select({ title: socialPosts.title, platforms: socialPosts.platforms })
        .from(socialPosts)
        .where(eq(socialPosts.id, job.postId))
        .limit(1);

      const platforms = Array.isArray(job.payload?.platforms)
        ? (job.payload.platforms as string[]).filter((p): p is PublishablePlatform =>
            isPublishablePlatform(p as PublishablePlatform),
          )
        : (failedPost?.platforms ?? []).filter(isPublishablePlatform);

      await notifyPublishFailed({
        userId: job.userId,
        postTitle: failedPost?.title || "Scheduled post",
        errorSummary: message,
        platforms,
      });
    }

    emitWorkspaceEvent({
      type: "job.failed",
      userId: job.userId,
      workspaceId: job.workspaceId,
      payload: {
        jobId: job.id,
        jobType: job.jobType,
        postId: job.postId,
        retrying: shouldRetry,
        error: message,
      },
    });

    captureServerPostHogError({
      distinctId: job.userId,
      workspaceId: job.workspaceId,
      source: `job:${job.jobType}`,
      error: err,
      properties: {
        job_id: job.id,
        job_type: job.jobType,
        post_id: job.postId ?? undefined,
        attempts: job.attempts,
        max_attempts: job.maxAttempts,
        retrying: shouldRetry,
      },
    });

    if (!shouldRetry) {
      recordJobMetric(job.jobType, "failed");
      await createNotification({
        userId: job.userId,
        workspaceId: job.workspaceId,
        category: job.jobType === "publish_post" ? "publish_failed" : "job_failed",
        title:
          job.jobType === "publish_post"
            ? "Scheduled publish failed"
            : `${job.jobType.replaceAll("_", " ")} failed`,
        body: message.slice(0, 240),
        href: job.jobType === "publish_post" ? "/socials/queue" : "/socials",
        metadata: { jobId: job.id, postId: job.postId },
      }).catch(() => {});
      if (isRenderJobType(job.jobType)) {
        void dispatchOutboundWebhookEvent({
          workspaceId: job.workspaceId,
          eventType: "render.failed",
          data: { jobId: job.id, postId: job.postId, error: message.slice(0, 240) },
        }).catch(() => {});
      }
    }

    return updated ?? job;
  }
}

export async function processJobById(jobId: string): Promise<BackgroundJobRecord | null> {
  await ensureSchemaInitialized();
  ensureDefaultJobHandlersRegistered();
  const now = new Date();

  // Single atomic claim query (avoids redundant SELECT + UPDATE round-trip)
  const claimed = await db
    .update(backgroundJobs)
    .set({
      status: "running",
      attempts: sql`${backgroundJobs.attempts} + 1`,
      lockedAt: now,
      startedAt: sql`COALESCE(${backgroundJobs.startedAt}, ${now})`,
      stageLabel: "Starting...",
      updatedAt: now,
    })
    .where(and(eq(backgroundJobs.id, jobId), eq(backgroundJobs.status, "queued")))
    .returning();

  const job = claimed[0];
  if (!job) return null;
  return executeClaimedJob(job);
}

export async function processNextJob(
  now = new Date(),
  options?: { allowedJobTypes?: BackgroundJobType[] | null },
): Promise<BackgroundJobRecord | null> {
  ensureDefaultJobHandlersRegistered();
  const job = await claimNextJob(now, options);
  if (!job) return null;
  return executeClaimedJob(job);
}

export async function listUserJobs(
  userId: string,
  limit = 25,
  workspaceId?: string | null,
): Promise<BackgroundJobRecord[]> {
  await ensureSchemaInitialized();
  return db
    .select()
    .from(backgroundJobs)
    .where(
      workspaceId
        ? and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.workspaceId, workspaceId))
        : eq(backgroundJobs.userId, userId),
    )
    .orderBy(desc(backgroundJobs.createdAt))
    .limit(limit);
}

export async function listActiveJobsForUser(
  userId: string,
  workspaceId?: string | null,
): Promise<BackgroundJobRecord[]> {
  await ensureSchemaInitialized();
  return db
    .select()
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.userId, userId),
        ...(workspaceId ? [eq(backgroundJobs.workspaceId, workspaceId)] : []),
        or(eq(backgroundJobs.status, "queued"), eq(backgroundJobs.status, "running")),
      ),
    )
    .orderBy(asc(backgroundJobs.createdAt));
}

let lastAutopilotScanMs = 0;
let lastMediaCleanupMs = 0;
let lastTokenHealthScanMs = 0;
let lastRunwayCheckMs = 0;
let lastDigestCheckMs = 0;
let lastAnalyticsSyncScanMs = 0;
let lastAutoReplenishScanMs = 0;

export interface WorkerTickSummary {
  enqueuedAutopilotPosts: number;
  jobsProcessed: number;
  tokenAlertsSent: number;
  runwayAlertsSent: number;
  weeklyDigestsSent: number;
  analyticsWorkspacesSynced: number;
  autoReplenishedPosts: number;
  skippedBusy: boolean;
}

export async function runWorkerTickNow(options?: {
  forceAutopilotScan?: boolean;
  forceTokenCheck?: boolean;
  forceRunwayCheck?: boolean;
  forceWeeklyDigest?: boolean;
  forceAnalyticsSync?: boolean;
  forceAutoReplenish?: boolean;
  maxJobs?: number;
}): Promise<WorkerTickSummary> {
  if (globalForWorker.__lilSbdWorkerBusy) {
    return {
      enqueuedAutopilotPosts: 0,
      jobsProcessed: 0,
      tokenAlertsSent: 0,
      runwayAlertsSent: 0,
      weeklyDigestsSent: 0,
      analyticsWorkspacesSynced: 0,
      autoReplenishedPosts: 0,
      skippedBusy: true,
    };
  }
  globalForWorker.__lilSbdWorkerBusy = true;
  let enqueuedAutopilotPosts = 0;
  let jobsProcessed = 0;
  let tokenAlertsSent = 0;
  let runwayAlertsSent = 0;
  let weeklyDigestsSent = 0;
  let analyticsWorkspacesSynced = 0;
  let autoReplenishedPosts = 0;

  try {
    const nowMs = Date.now();
    const nowDate = new Date(nowMs);
    const workerMode = resolveWorkerMode();
    const runIoScanners = workerMode !== "worker_media";

    // Check due autopilot posts every 30s (or immediately when triggered by /api/socials/cron)
    if (options?.forceAutopilotScan || (runIoScanners && nowMs - lastAutopilotScanMs >= 30_000)) {
      lastAutopilotScanMs = nowMs;
      enqueuedAutopilotPosts = await enqueueDueAutopilotPosts(nowDate);
    }

    // Scan expiring/expired platform tokens every 6h (deduplicated per-token every 24h)
    if (options?.forceTokenCheck || (runIoScanners && nowMs - lastTokenHealthScanMs >= 6 * 3600_000)) {
      lastTokenHealthScanMs = nowMs;
      tokenAlertsSent = await scanAndNotifyExpiringTokens(nowDate);
    }

    // Auto-sync connected channel analytics every 6h so AI Director & Best Times stay fresh
    if (options?.forceAnalyticsSync || (runIoScanners && nowMs - lastAnalyticsSyncScanMs >= 6 * 3600_000)) {
      lastAnalyticsSyncScanMs = nowMs;
      const syncSummary = await scanAndSyncDueWorkspaceAnalytics(nowDate, {
        force: Boolean(options?.forceAnalyticsSync),
      });
      analyticsWorkspacesSynced = syncSummary.workspacesSynced;
    }

    // Opt-in Auto-Replenish runway scanner every 12h (deduplicated 48h per workspace)
    if (options?.forceAutoReplenish || (runIoScanners && nowMs - lastAutoReplenishScanMs >= 12 * 3600_000)) {
      lastAutoReplenishScanMs = nowMs;
      const replenishSummary = await scanAndAutoReplenishWorkspaces(nowDate, {
        force: Boolean(options?.forceAutoReplenish),
      });
      autoReplenishedPosts = replenishSummary.postsCreated;
    }

    // Scan low queue runway every 12h (deduplicated per-user every 48h)
    if (
      options?.forceRunwayCheck ||
      options?.forceTokenCheck ||
      (runIoScanners && nowMs - lastRunwayCheckMs >= 12 * 3600_000)
    ) {
      lastRunwayCheckMs = nowMs;
      runwayAlertsSent = await scanAndNotifyLowRunway(nowDate);
    }

    // Check weekly digest every 1h (fires once per week on Sunday evening UTC, or when forced)
    if (options?.forceWeeklyDigest || (runIoScanners && nowMs - lastDigestCheckMs >= 3600_000)) {
      lastDigestCheckMs = nowMs;
      weeklyDigestsSent = await scanAndSendWeeklyDigest(nowDate, {
        force: Boolean(options?.forceWeeklyDigest),
      });
    }

    // Run conveyor-belt media lifecycle cleanup every 12 hours
    if (runIoScanners && nowMs - lastMediaCleanupMs >= 12 * 3600_000) {
      lastMediaCleanupMs = nowMs;
      await runMediaLifecycleCleanup({ now: nowDate });
    }

    // Process up to maxJobs (default 3) per tick so queue drains smoothly
    const allowedJobTypes = resolveAllowedJobTypesForMode(workerMode);
    const maxJobs = Math.max(1, Math.min(10, options?.maxJobs ?? 3));
    for (let i = 0; i < maxJobs; i++) {
      const processed = await processNextJob(new Date(), { allowedJobTypes });
      if (!processed) break;
      jobsProcessed++;
    }
  } catch (err) {
    console.error("[BackgroundWorker] Tick error:", err);
  } finally {
    globalForWorker.__lilSbdWorkerBusy = false;
  }

  return {
    enqueuedAutopilotPosts,
    jobsProcessed,
    tokenAlertsSent,
    runwayAlertsSent,
    weeklyDigestsSent,
    analyticsWorkspacesSynced,
    autoReplenishedPosts,
    skippedBusy: false,
  };
}

async function workerTick(): Promise<void> {
  await runWorkerTickNow();
}

// Always point globalThis.__lilSbdWorkerTick and legacy handler map to this module's latest code (HMR-safe!)
ensureDefaultJobHandlersRegistered();
globalForWorker.__lilSbdWorkerTick = workerTick;

export function triggerWorkerTickSoon(): void {
  if (process.env.VITEST) return;
  if (resolveWorkerMode() === "web_only") return;
  setTimeout(() => {
    void globalForWorker.__lilSbdWorkerTick?.();
  }, 50);
}

export function ensureBackgroundWorkerRunning(): void {
  ensureDefaultJobHandlersRegistered();
  globalForWorker.__lilSbdWorkerTick = workerTick;
  if (process.env.VITEST) return;
  if (resolveWorkerMode() === "web_only") return;
  if (globalForWorker.__lilSbdWorkerTimerV2) return;

  globalForWorker.__lilSbdWorkerStarted = true;
  const timer = setInterval(() => {
    void globalForWorker.__lilSbdWorkerTick?.();
  }, 3_000);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
  globalForWorker.__lilSbdWorkerTimerV2 = timer;
}

export function stopBackgroundWorker(): void {
  if (globalForWorker.__lilSbdWorkerTimerV2) {
    clearInterval(globalForWorker.__lilSbdWorkerTimerV2);
    globalForWorker.__lilSbdWorkerTimerV2 = undefined;
  }
  globalForWorker.__lilSbdWorkerStarted = false;
}

export async function waitForWorkerDrain(timeoutMs = 25_000): Promise<void> {
  stopBackgroundWorker();
  const deadline = Date.now() + timeoutMs;
  while (globalForWorker.__lilSbdWorkerBusy && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
}
