import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  backgroundJobs,
  organizations,
  socialBrollClips,
  socialPosts,
  socialRawClips,
  workspaces,
} from "@lilsbd/db/schema";
import { computeWorkspaceRunwayDays } from "./autopilot-scheduler.server";
import { planVaultFillBatch } from "./broll-vault.server";
import { getMonthlyUsageSummary, getPlanEntitlements } from "./entitlements.server";
import { buildTemplatePostCopy } from "./gemini-director.server";
import { createNotification } from "./notifications.server";
import { buildDirectorTrackContext, resolveTargetPlatforms } from "./studio-helpers.server";

const globalForReplenish = globalThis as unknown as {
  __lilSbdAutoReplenishDedupe?: Map<string, number>;
};

function getReplenishDedupeMap(): Map<string, number> {
  if (!globalForReplenish.__lilSbdAutoReplenishDedupe) {
    globalForReplenish.__lilSbdAutoReplenishDedupe = new Map();
  }
  return globalForReplenish.__lilSbdAutoReplenishDedupe;
}

export function resetAutoReplenishDedupeForTests(): void {
  getReplenishDedupeMap().clear();
}

export interface AutoReplenishSummary {
  workspacesChecked: number;
  workspacesReplenished: number;
  postsCreated: number;
  skippedReasons: string[];
}

/**
 * Opt-in background runway replenisher:
 * Scans workspaces with `autoReplenishEnabled = true`. When scheduled runway drops
 * below `autoReplenishMinRunwayDays` (counting both approved and pending Review Inbox
 * drafts so an artist is never flooded), automatically plans up to `maxSlotsPerWorkspace`
 * fresh anti-repeat B-Roll Vault edits and stages them in Review Inbox (default) or
 * Autopilot Queue (if opted in & allowed by plan).
 */
export async function scanAndAutoReplenishWorkspaces(
  now = new Date(),
  options?: {
    cooldownHours?: number;
    maxWorkspaces?: number;
    maxSlotsPerWorkspace?: number;
    workspaceId?: string;
    force?: boolean;
  },
): Promise<AutoReplenishSummary> {
  await ensureSchemaInitialized();
  const cooldownMs = Math.max(1, options?.cooldownHours ?? 48) * 3600_000;
  const maxWorkspaces = Math.max(1, Math.min(20, options?.maxWorkspaces ?? 5));
  const maxSlotsPerWorkspace = Math.max(1, Math.min(6, options?.maxSlotsPerWorkspace ?? 3));
  const nowMs = now.getTime();
  const dedupe = getReplenishDedupeMap();

  const profiles = await db
    .select()
    .from(artistProfiles)
    .where(
      options?.workspaceId
        ? and(
            eq(artistProfiles.workspaceId, options.workspaceId),
            eq(artistProfiles.autoReplenishEnabled, true),
          )
        : eq(artistProfiles.autoReplenishEnabled, true),
    );

  let workspacesChecked = 0;
  let workspacesReplenished = 0;
  let postsCreated = 0;
  const skippedReasons: string[] = [];

  for (const profile of profiles.slice(0, maxWorkspaces)) {
    const workspaceId = profile.workspaceId;
    if (!workspaceId) continue;
    workspacesChecked++;

    const lastRunMs = dedupe.get(workspaceId) ?? 0;
    if (!options?.force && nowMs - lastRunMs < cooldownMs) {
      skippedReasons.push(`${workspaceId}: cooldown active`);
      continue;
    }

    const [wsOrgRows, existingPosts, catalog, brollClips] = await Promise.all([
      db
        .select({
          workspace: workspaces,
          organization: organizations,
        })
        .from(workspaces)
        .innerJoin(organizations, eq(workspaces.organizationId, organizations.id))
        .where(eq(workspaces.id, workspaceId))
        .limit(1),
      db
        .select()
        .from(socialPosts)
        .where(and(eq(socialPosts.userId, profile.userId), eq(socialPosts.workspaceId, workspaceId))),
      db
        .select()
        .from(artistCatalogItems)
        .where(
          and(
            eq(artistCatalogItems.userId, profile.userId),
            eq(artistCatalogItems.workspaceId, workspaceId),
          ),
        )
        .orderBy(desc(artistCatalogItems.releaseDate)),
      db
        .select()
        .from(socialBrollClips)
        .where(
          and(
            eq(socialBrollClips.userId, profile.userId),
            eq(socialBrollClips.workspaceId, workspaceId),
          ),
        )
        .orderBy(desc(socialBrollClips.createdAt)),
    ]);

    const workspace = wsOrgRows[0]?.workspace;
    const orgRow = wsOrgRows[0]?.organization;
    if (!workspace) continue;

    // Count upcoming approved AND pending review/processing posts so we never flood an unreviewed inbox
    const runway = computeWorkspaceRunwayDays(existingPosts, now, { includeReviewInbox: true });
    const minRunwayDays = Math.max(1, Math.min(30, profile.autoReplenishMinRunwayDays ?? 5));
    if (runway.runwayDays >= minRunwayDays && runway.upcomingCount >= 2) {
      skippedReasons.push(`${workspaceId}: runway healthy (${runway.runwayDays}d)`);
      continue;
    }

    const tracksWithAudio = catalog.filter((t) => Boolean(t.masterAudioPath || t.audioPreviewUrl));
    if (tracksWithAudio.length === 0 || brollClips.length === 0) {
      skippedReasons.push(`${workspaceId}: missing audio tracks or B-roll vault clips`);
      continue;
    }

    // Check monthly render quota silently so background replenishment never exceeds plan caps
    const entitlements = getPlanEntitlements(orgRow?.planTier);
    const usage = orgRow ? await getMonthlyUsageSummary(orgRow.id, now) : null;
    const remainingRenders = usage
      ? Math.max(0, entitlements.monthlyRenders - usage.rendersUsed)
      : maxSlotsPerWorkspace;
    if (remainingRenders <= 0) {
      skippedReasons.push(`${workspaceId}: monthly render quota exhausted`);
      continue;
    }

    const targetCount = Math.min(maxSlotsPerWorkspace, remainingRenders);
    const planned = planVaultFillBatch({
      profile,
      tracks: tracksWithAudio,
      brollClips,
      existingPosts,
      slotCount: targetCount,
      horizonDays: Math.max(14, minRunwayDays + 7),
      clipStyle: "auto",
      preset: profile.defaultEditPreset ?? "punchy",
      now,
    });

    if (planned.length === 0) {
      skippedReasons.push(`${workspaceId}: no open cadence slots`);
      continue;
    }

    const finalPlatforms = resolveTargetPlatforms(null, profile);
    const shouldAutoApprove =
      profile.autoReplenishMode === "autopilot_queue" && entitlements.allowFullAutopilot;

    const trackMap = new Map(tracksWithAudio.map((t) => [t.id, t]));
    const clipUsageIncrements = new Map<string, number>();
    const baseStamp = nowMs;

    const postRowsToInsert: Array<typeof socialPosts.$inferInsert> = [];
    const rawClipRowsToInsert: Array<typeof socialRawClips.$inferInsert> = [];
    const jobRowsToInsert: Array<typeof backgroundJobs.$inferInsert> = [];

    for (let i = 0; i < planned.length; i++) {
      const item = planned[i]!;
      const track = trackMap.get(item.catalogItemId)!;
      const isMultiTake = item.clips.length > 1;
      const postId = `post-${profile.userId}-${baseStamp}-replenish-${i}-${randomUUID().slice(0, 5)}`;

      const copy = buildTemplatePostCopy(
        buildDirectorTrackContext({
          track,
          profile,
          workspace,
          scheduledFor: item.scheduledFor,
        }),
      );

      postRowsToInsert.push({
        id: postId,
        userId: profile.userId,
        workspaceId,
        contentMode: "music",
        catalogItemId: track.id,
        title: copy.title,
        status: "editing",
        reviewStatus: "processing",
        editMode: isMultiTake ? "multi_take" : "single_take",
        platforms: finalPlatforms,
        pillar: "drop_showcase",
        scheduledFor: item.scheduledFor,
        autoPublish: false,
        platformDeliveries: {},
        onScreenHookEn: copy.hookOverlayText,
        onScreenHookFr: copy.hookOverlayText,
        captionEn: copy.caption,
        captionFr: copy.caption,
        platformCopy: copy.platformCopy ?? {},
        ctaEn: "",
        ctaFr: "",
        hashtags: copy.hashtags,
        shotList: [],
      });

      for (let cIdx = 0; cIdx < item.clips.length; cIdx++) {
        const placement = item.clips[cIdx]!;
        rawClipRowsToInsert.push({
          id: `raw-${profile.userId}-${baseStamp}-${i}-${cIdx}-${randomUUID().slice(0, 5)}`,
          userId: profile.userId,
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

      jobRowsToInsert.push({
        id: `job-${randomUUID()}`,
        userId: profile.userId,
        workspaceId,
        postId,
        catalogItemId: track.id,
        jobType: "render_video",
        status: "queued",
        progress: 0,
        stageLabel: `Auto-Replenish ${i + 1}/${planned.length}: ${track.title} (${item.dropLabel})`,
        payload: {
          postId,
          preset: item.preset,
          burnHookOverlay: profile.burnHookOverlay ?? false,
          fullAutopilot: shouldAutoApprove,
          overrideMasterStartSec: item.masterStartSec,
          overrideDurationSec: item.durationSec,
          packSectionLabel: item.dropLabel,
          variationSeed: item.variationSeed,
          vaultSource: {
            kind: "auto_replenish",
            brollClipIds: item.clips.map((c) => c.brollClipId),
            dropKey: item.dropKey,
          },
        },
        attempts: 0,
        maxAttempts: 2,
        runAfter: now,
        createdAt: now,
        updatedAt: now,
      });

      postsCreated++;
    }

    // Batch-insert posts first (FK parent), then raw clips, jobs, and atomic usageCount increments in parallel
    if (postRowsToInsert.length > 0) {
      await db.insert(socialPosts).values(postRowsToInsert);
      await Promise.all([
        rawClipRowsToInsert.length > 0
          ? db.insert(socialRawClips).values(rawClipRowsToInsert)
          : Promise.resolve(),
        jobRowsToInsert.length > 0
          ? db.insert(backgroundJobs).values(jobRowsToInsert)
          : Promise.resolve(),
        ...Array.from(clipUsageIncrements.entries()).map(([clipId, delta]) =>
          db
            .update(socialBrollClips)
            .set({
              usageCount: sql`COALESCE(${socialBrollClips.usageCount}, 0) + ${delta}`,
              lastUsedAt: now,
              updatedAt: now,
            })
            .where(eq(socialBrollClips.id, clipId)),
        ),
      ]);
    }

    dedupe.set(workspaceId, nowMs);
    workspacesReplenished++;

    await createNotification({
      userId: profile.userId,
      workspaceId,
      category: "job_done",
      title: `Auto-Replenish queued ${planned.length} fresh edit${planned.length === 1 ? "" : "s"}`,
      body: shouldAutoApprove
        ? "Low runway detected — rendering fresh Vault cuts directly to your Autopilot Queue."
        : "Low runway detected — rendering fresh Vault cuts into your Review Inbox for 1-tap approval.",
      href: shouldAutoApprove ? "/socials/queue" : "/socials",
      metadata: {
        postsCreated: planned.length,
        mode: shouldAutoApprove ? "autopilot_queue" : "review_inbox",
      },
    }).catch(() => {});
  }

  return {
    workspacesChecked,
    workspacesReplenished,
    postsCreated,
    skippedReasons,
  };
}
