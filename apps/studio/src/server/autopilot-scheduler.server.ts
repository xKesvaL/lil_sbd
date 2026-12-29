import { and, asc, eq, inArray, lte, ne, or } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ArtistProfileRecord,
  backgroundJobs,
  type SocialPostRecord,
  socialPosts,
} from "@lilsbd/db/schema";
import { enqueueJob } from "./jobs.server";
import { isDirectlyDeliverablePlatform } from "./social-publisher.server";

export interface CadenceConfig {
  timezone: string;
  cadenceDays: number[]; // 0 = Sun .. 6 = Sat
  cadenceTime: string; // "HH:MM"
  avoidConsecutiveTrack: boolean;
}

export interface SmartPostingWindow {
  weekday: number; // 0 = Sun .. 6 = Sat
  hour: number; // 0..23
  minute?: number;
  score?: number;
}

const DEFAULT_CADENCE: CadenceConfig = {
  timezone: "Europe/Paris",
  cadenceDays: [1, 3, 5, 0],
  cadenceTime: "18:00",
  avoidConsecutiveTrack: true,
};

export function parseCadenceTime(timeStr?: string | null): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec((timeStr || "").trim());
  if (!match) return { hour: 18, minute: 0 };
  const hour = Math.max(0, Math.min(23, Number.parseInt(match[1]!, 10)));
  const minute = Math.max(0, Math.min(59, Number.parseInt(match[2]!, 10)));
  return { hour, minute };
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const ZONED_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getZonedPartsFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone || "Europe/Paris";
  const cached = ZONED_PARTS_FORMATTER_CACHE.get(key);
  if (cached) return cached;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: key,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    const utcCached = ZONED_PARTS_FORMATTER_CACHE.get("UTC");
    if (utcCached) {
      if (ZONED_PARTS_FORMATTER_CACHE.size < 128) {
        ZONED_PARTS_FORMATTER_CACHE.set(key, utcCached);
      }
      return utcCached;
    }
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    ZONED_PARTS_FORMATTER_CACHE.set("UTC", formatter);
  }

  if (ZONED_PARTS_FORMATTER_CACHE.size >= 128) {
    ZONED_PARTS_FORMATTER_CACHE.clear();
  }
  ZONED_PARTS_FORMATTER_CACHE.set(key, formatter);
  return formatter;
}

export function getZonedDateParts(date: Date, timezone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
} {
  const formatter = getZonedPartsFormatter(timezone);
  const parts = formatter.formatToParts(date);
  let year = 0;
  let month = 1;
  let day = 1;
  let weekday = date.getUTCDay();
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number.parseInt(part.value, 10);
        break;
      case "month":
        month = Number.parseInt(part.value, 10);
        break;
      case "day":
        day = Number.parseInt(part.value, 10);
        break;
      case "weekday":
        weekday = WEEKDAY_MAP[part.value] ?? weekday;
        break;
      case "hour": {
        const parsedHour = Number.parseInt(part.value, 10);
        hour = parsedHour === 24 ? 0 : parsedHour;
        break;
      }
      case "minute":
        minute = Number.parseInt(part.value, 10);
        break;
    }
  }

  return { year, month, day, weekday, hour, minute };
}

/**
 * Converts a local wall-clock timestamp (year-month-day hour:minute) in `timezone`
 * to an exact UTC `Date`, accurately handling DST offsets.
 */
export function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  // Start with a UTC guess matching the requested wall-clock components
  const targetMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = new Date(targetMs);

  // Two refinement passes converge even across DST boundaries
  for (let i = 0; i < 2; i++) {
    const actual = getZonedDateParts(guess, timezone);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      0,
      0,
    );
    const diffMs = targetMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guess = new Date(guess.getTime() + diffMs);
  }

  return guess;
}

export function extractCadenceConfig(profile?: Partial<ArtistProfileRecord> | null): CadenceConfig {
  const days =
    profile?.cadenceDays && profile.cadenceDays.length > 0
      ? Array.from(new Set(profile.cadenceDays.filter((d) => d >= 0 && d <= 6)))
      : DEFAULT_CADENCE.cadenceDays;

  return {
    timezone: profile?.timezone?.trim() || DEFAULT_CADENCE.timezone,
    cadenceDays: days.length > 0 ? days : DEFAULT_CADENCE.cadenceDays,
    cadenceTime: profile?.cadenceTime?.trim() || DEFAULT_CADENCE.cadenceTime,
    avoidConsecutiveTrack: profile?.avoidConsecutiveTrack ?? DEFAULT_CADENCE.avoidConsecutiveTrack,
  };
}

/**
 * Generates the next `count` cadence slots strictly after `fromDate + 5 minutes`.
 */
export function generateCadenceSlots(params: {
  cadence: CadenceConfig;
  fromDate?: Date;
  count?: number;
}): Date[] {
  const { cadence } = params;
  const fromDate = params.fromDate ?? new Date();
  const count = Math.max(1, params.count ?? 20);
  const { hour, minute } = parseCadenceTime(cadence.cadenceTime);
  const allowedDays = new Set(cadence.cadenceDays.length > 0 ? cadence.cadenceDays : [1, 3, 5, 0]);
  const minEpoch = fromDate.getTime() + 5 * 60_000;

  const startParts = getZonedDateParts(fromDate, cadence.timezone);
  const slots: Date[] = [];

  for (let dayOffset = 0; dayOffset < 365 && slots.length < count; dayOffset++) {
    // O(1) weekday check skips non-matching days without invoking Intl/DST conversion
    const weekday = (startParts.weekday + dayOffset) % 7;
    if (!allowedDays.has(weekday)) continue;

    const calendarDate = new Date(
      Date.UTC(startParts.year, startParts.month - 1, startParts.day + dayOffset, 12, 0, 0),
    );
    const candidate = zonedWallClockToUtc(
      calendarDate.getUTCFullYear(),
      calendarDate.getUTCMonth() + 1,
      calendarDate.getUTCDate(),
      hour,
      minute,
      cadence.timezone,
    );

    if (candidate.getTime() >= minEpoch) {
      slots.push(candidate);
    }
  }

  return slots;
}

/**
 * Generates upcoming candidate slots prioritized from data-proven peak `(weekday, hour)`
 * posting windows in the artist's studio timezone.
 */
export function generateSmartCadenceSlots(params: {
  timezone: string;
  preferredWindows: SmartPostingWindow[];
  fromDate?: Date;
  count?: number;
}): Date[] {
  const fromDate = params.fromDate ?? new Date();
  const count = Math.max(1, params.count ?? 20);
  const minEpoch = fromDate.getTime() + 5 * 60_000;
  const timezone = params.timezone || DEFAULT_CADENCE.timezone;

  const validWindows = params.preferredWindows.filter(
    (w) =>
      Number.isInteger(w.weekday) &&
      w.weekday >= 0 &&
      w.weekday <= 6 &&
      Number.isInteger(w.hour) &&
      w.hour >= 0 &&
      w.hour <= 23,
  );
  if (validWindows.length === 0) return [];

  const windowsByDay = new Map<number, SmartPostingWindow[]>();
  for (const w of validWindows) {
    const list = windowsByDay.get(w.weekday) ?? [];
    if (!list.some((existing) => existing.hour === w.hour && (existing.minute ?? 0) === (w.minute ?? 0))) {
      list.push(w);
    }
    windowsByDay.set(w.weekday, list);
  }
  for (const list of windowsByDay.values()) {
    list.sort((a, b) => a.hour - b.hour || (a.minute ?? 0) - (b.minute ?? 0));
  }

  const startParts = getZonedDateParts(fromDate, timezone);
  const slots: Date[] = [];

  for (let dayOffset = 0; dayOffset < 365 && slots.length < count; dayOffset++) {
    const weekday = (startParts.weekday + dayOffset) % 7;
    const dayWindows = windowsByDay.get(weekday);
    if (!dayWindows || dayWindows.length === 0) continue;

    const calendarDate = new Date(
      Date.UTC(startParts.year, startParts.month - 1, startParts.day + dayOffset, 12, 0, 0),
    );
    const y = calendarDate.getUTCFullYear();
    const m = calendarDate.getUTCMonth() + 1;
    const d = calendarDate.getUTCDate();

    for (const w of dayWindows) {
      const candidate = zonedWallClockToUtc(y, m, d, w.hour, w.minute ?? 0, timezone);
      if (candidate.getTime() >= minEpoch) {
        slots.push(candidate);
        if (slots.length >= count) break;
      }
    }
  }

  return slots;
}

/**
 * Computes remaining scheduled runway in days for upcoming unposted posts.
 */
export function computeWorkspaceRunwayDays(
  posts: Array<Pick<SocialPostRecord, "status" | "reviewStatus" | "autoPublish" | "scheduledFor">>,
  now = new Date(),
  options?: { includeReviewInbox?: boolean },
): { upcomingCount: number; runwayDays: number; lastScheduledAt: Date | null } {
  const nowMs = now.getTime();
  const includeReviewInbox = options?.includeReviewInbox ?? false;

  let upcomingCount = 0;
  let maxScheduledMs = -1;

  for (const p of posts) {
    if (p.status === "posted" || !p.scheduledFor) continue;
    const ts = new Date(p.scheduledFor).getTime();
    if (Number.isNaN(ts) || ts <= nowMs) continue;
    const eligible = includeReviewInbox
      ? p.reviewStatus === "approved" ||
        p.reviewStatus === "needs_review" ||
        p.reviewStatus === "processing"
      : p.reviewStatus === "approved" && Boolean(p.autoPublish);
    if (!eligible) continue;

    upcomingCount++;
    if (ts > maxScheduledMs) {
      maxScheduledMs = ts;
    }
  }

  if (upcomingCount === 0 || maxScheduledMs < 0) {
    return { upcomingCount: 0, runwayDays: 0, lastScheduledAt: null };
  }

  const lastScheduledAt = new Date(maxScheduledMs);
  const runwayDays = Math.max(0, Math.round((maxScheduledMs - nowMs) / 86_400_000));
  return { upcomingCount, runwayDays, lastScheduledAt };
}

/**
 * Picks the earliest open cadence slot that doesn't collide (within ±6h) with any
 * existing unposted post. If `smartSlotsEnabled` is active and `preferredWindows`
 * are supplied, prioritizes data-proven peak posting windows first. If
 * `avoidConsecutiveTrack` is enabled, prefers a slot whose immediate predecessor
 * isn't the same track when choosing among near-term slots.
 */
export function findNextAvailableSlot(params: {
  profile?: Partial<ArtistProfileRecord> | null;
  existingPosts: Array<
    Pick<SocialPostRecord, "id" | "status" | "scheduledFor" | "catalogItemId" | "reviewStatus">
  >;
  catalogItemId?: string | null;
  excludePostId?: string;
  preferredWindows?: SmartPostingWindow[];
  now?: Date;
}): Date {
  const cadence = extractCadenceConfig(params.profile);
  const now = params.now ?? new Date();
  const collisionWindowMs = 6 * 3600_000;
  const minActiveMs = now.getTime() - collisionWindowMs;

  const activePosts: Array<{ ms: number; catalogItemId: string | null }> = [];
  for (const p of params.existingPosts) {
    if (p.id === params.excludePostId || p.status === "posted" || !p.scheduledFor) continue;
    const ms = new Date(p.scheduledFor).getTime();
    if (!Number.isNaN(ms) && ms >= minActiveMs) {
      activePosts.push({ ms, catalogItemId: p.catalogItemId ?? null });
    }
  }
  activePosts.sort((a, b) => a.ms - b.ms);

  const smartSlots =
    params.profile?.smartSlotsEnabled && params.preferredWindows && params.preferredWindows.length > 0
      ? generateSmartCadenceSlots({
          timezone: cadence.timezone,
          preferredWindows: params.preferredWindows,
          fromDate: now,
          count: Math.max(24, activePosts.length + 12),
        })
      : [];

  const candidateSlots =
    smartSlots.length > 0
      ? smartSlots
      : generateCadenceSlots({
          cadence,
          fromDate: now,
          count: Math.max(24, activePosts.length + 12),
        });

  // O(S + P) two-pointer collision scan across sorted slots and sorted active posts
  const openSlots: Date[] = [];
  let pIdx = 0;
  for (const slot of candidateSlots) {
    const slotMs = slot.getTime();
    while (pIdx < activePosts.length && activePosts[pIdx]!.ms <= slotMs - collisionWindowMs) {
      pIdx++;
    }
    const collides =
      pIdx < activePosts.length && Math.abs(activePosts[pIdx]!.ms - slotMs) < collisionWindowMs;
    if (!collides) {
      openSlots.push(slot);
    }
  }

  if (openSlots.length === 0) {
    return candidateSlots[0] ?? new Date(now.getTime() + 24 * 3600_000);
  }

  // Respect track rotation if the immediately preceding post uses the exact same track
  if (cadence.avoidConsecutiveTrack && params.catalogItemId && openSlots.length > 1) {
    const firstSlotMs = openSlots[0]!.getTime();
    let prevPost: { ms: number; catalogItemId: string | null } | undefined;
    let nextPost: { ms: number; catalogItemId: string | null } | undefined;
    for (const p of activePosts) {
      if (p.ms < firstSlotMs) prevPost = p;
      else if (p.ms > firstSlotMs && !nextPost) nextPost = p;
    }
    if (
      prevPost?.catalogItemId === params.catalogItemId &&
      nextPost &&
      nextPost.catalogItemId !== params.catalogItemId
    ) {
      return openSlots[1]!;
    }
  }

  return openSlots[0]!;
}

/**
 * Re-packs all queued/approved posts cleanly onto upcoming cadence slots while
 * interleaving tracks when `avoidConsecutiveTrack` is true.
 */
export function computeRebalancedQueue(params: {
  profile?: Partial<ArtistProfileRecord> | null;
  posts: Array<
    Pick<SocialPostRecord, "id" | "catalogItemId" | "scheduledFor" | "createdAt">
  >;
  lastPublishedTrackId?: string | null;
  now?: Date;
}): Array<{ postId: string; scheduledFor: Date }> {
  const { posts } = params;
  if (posts.length === 0) return [];

  const cadence = extractCadenceConfig(params.profile);
  const slots = generateCadenceSlots({
    cadence,
    fromDate: params.now ?? new Date(),
    count: posts.length + 4,
  });

  // Sort initially by existing scheduled date (or createdAt) to preserve relative intent
  const pool = [...posts].sort((a, b) => {
    const da = a.scheduledFor
      ? new Date(a.scheduledFor).getTime()
      : new Date(a.createdAt).getTime();
    const dbTime = b.scheduledFor
      ? new Date(b.scheduledFor).getTime()
      : new Date(b.createdAt).getTime();
    return da - dbTime;
  });

  const ordered: typeof pool = [];
  let prevTrackId: string | null = params.lastPublishedTrackId ?? null;

  while (pool.length > 0) {
    let pickIdx = 0;
    if (cadence.avoidConsecutiveTrack && prevTrackId) {
      const differentTrackIdx = pool.findIndex(
        (p) => !p.catalogItemId || p.catalogItemId !== prevTrackId,
      );
      if (differentTrackIdx !== -1) {
        pickIdx = differentTrackIdx;
      }
    }
    const [picked] = pool.splice(pickIdx, 1);
    if (picked) {
      ordered.push(picked);
      prevTrackId = picked.catalogItemId ?? null;
    }
  }

  return ordered.map((post, idx) => ({
    postId: post.id,
    scheduledFor: slots[idx] ?? new Date(Date.now() + (idx + 1) * 86_400_000),
  }));
}

export const FULL_AUTOPILOT_MIN_SYNC_CONFIDENCE = 0.35;

export interface FullAutopilotEvaluation {
  requested: boolean;
  approved: boolean;
  minSyncConfidence: number;
  aiSource: "gemini" | "deterministic_fallback" | "skipped";
  holdReason?: string;
}

/**
 * Smart safety net for Full Autopilot mode:
 * Auto-approves and queues a rendered clip ONLY when every take achieved solid acoustic
 * sync (>= 35% confidence) AND Gemini AI direction succeeded (no fallback template copy).
 * Otherwise holds the clip in the Review Inbox with an explicit reason.
 */
export function evaluateFullAutopilotSafetyNet(params: {
  fullAutopilotRequested: boolean;
  syncConfidences: number[];
  aiSource: "gemini" | "deterministic_fallback" | "skipped";
  aiFallbackReason?: string;
  minSyncConfidenceThreshold?: number;
}): FullAutopilotEvaluation {
  const threshold = params.minSyncConfidenceThreshold ?? FULL_AUTOPILOT_MIN_SYNC_CONFIDENCE;
  const minSyncConfidence =
    params.syncConfidences.length > 0
      ? Number(Math.min(...params.syncConfidences).toFixed(3))
      : 0;

  if (!params.fullAutopilotRequested) {
    return {
      requested: false,
      approved: false,
      minSyncConfidence,
      aiSource: params.aiSource,
    };
  }

  const syncOk = params.syncConfidences.length > 0 && minSyncConfidence >= threshold;
  const aiOk = params.aiSource === "gemini";

  if (syncOk && aiOk) {
    return {
      requested: true,
      approved: true,
      minSyncConfidence,
      aiSource: params.aiSource,
    };
  }

  const syncPct = Math.round(minSyncConfidence * 100);
  const thresholdPct = Math.round(threshold * 100);
  const aiDetail = params.aiFallbackReason?.trim()
    ? ` (${params.aiFallbackReason.trim().slice(0, 90)})`
    : "";

  const reasons: string[] = [];
  if (!syncOk) {
    reasons.push(`Low audio sync (${syncPct}% < ${thresholdPct}% threshold)`);
  }
  if (!aiOk) {
    reasons.push(
      params.aiSource === "skipped"
        ? "AI Director was skipped"
        : `Gemini AI fell back to template copy${aiDetail}`,
    );
  }

  return {
    requested: true,
    approved: false,
    minSyncConfidence,
    aiSource: params.aiSource,
    holdReason: reasons.join(" • "),
  };
}

/**
 * Scans for approved, auto-publish posts whose scheduledFor <= now and enqueues
 * a persistent `publish_post` background job (deduplicated so a post is never double-enqueued).
 */
export async function enqueueDueAutopilotPosts(now = new Date()): Promise<number> {
  await ensureSchemaInitialized();

  const duePosts = await db
    .select()
    .from(socialPosts)
    .where(
      and(
        eq(socialPosts.autoPublish, true),
        eq(socialPosts.reviewStatus, "approved"),
        ne(socialPosts.status, "posted"),
        lte(socialPosts.scheduledFor, now),
      ),
    )
    .orderBy(asc(socialPosts.scheduledFor));

  const eligibleCandidates: Array<{
    post: (typeof duePosts)[number];
    pendingPlatforms: Array<"instagram_reels" | "tiktok" | "youtube_shorts" | "instagram_story">;
  }> = [];

  for (const post of duePosts) {
    const isStoryOnly =
      (post.platforms ?? []).includes("instagram_story") &&
      (post.platforms ?? []).every((p) => p === "instagram_story");
    if (!post.videoUrl && !(isStoryOnly && post.thumbnailUrl)) continue;

    const pendingPlatforms = (post.platforms ?? [])
      .filter(isDirectlyDeliverablePlatform)
      .filter((p) => {
        if (p === "instagram_story") {
          if (!post.thumbnailUrl && !post.videoUrl) return false;
        } else if (!post.videoUrl) {
          return false;
        }
        const st = post.platformDeliveries?.[p]?.status;
        return st !== "published" && st !== "inbox_ready" && st !== "failed";
      });

    if (pendingPlatforms.length === 0) continue;
    eligibleCandidates.push({ post, pendingPlatforms });
  }

  if (eligibleCandidates.length === 0) return 0;

  // Single batched dedup query instead of 1 query per due post
  const existingJobs = await db
    .select({ postId: backgroundJobs.postId })
    .from(backgroundJobs)
    .where(
      and(
        inArray(
          backgroundJobs.postId,
          eligibleCandidates.map((c) => c.post.id),
        ),
        eq(backgroundJobs.jobType, "publish_post"),
        or(eq(backgroundJobs.status, "queued"), eq(backgroundJobs.status, "running")),
      ),
    );
  const alreadyQueuedPostIds = new Set(existingJobs.map((j) => j.postId).filter(Boolean));

  let enqueued = 0;
  for (const { post, pendingPlatforms } of eligibleCandidates) {
    if (alreadyQueuedPostIds.has(post.id)) continue;

    await enqueueJob({
      userId: post.userId,
      workspaceId: post.workspaceId,
      postId: post.id,
      jobType: "publish_post",
      stageLabel: `Queued auto-publish for "${post.title}"`,
      payload: {
        postId: post.id,
        platforms: pendingPlatforms,
      },
      maxAttempts: 3,
    });
    enqueued++;
  }

  return enqueued;
}
