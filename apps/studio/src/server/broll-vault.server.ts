import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type {
  ArtistCatalogItemRecord,
  ArtistProfileRecord,
  BrollEnergyLevel,
  BrollVibeTag,
  EditPreset,
  SocialBrollClipRecord,
  SocialPostRecord,
  SocialRawClipRecord,
  TrackDropSection,
} from "@lilsbd/db/schema";
import { extractCadenceConfig, generateCadenceSlots } from "./autopilot-scheduler.server";
import { planMusicalDropWindow } from "./video-editor.server";
import {
  buildStorageKey,
  getScratchDir,
  putMediaObject,
} from "./media-storage.server";

export const ALL_BROLL_VIBE_TAGS: BrollVibeTag[] = [
  "rave",
  "studio",
  "dark_night",
  "performance",
  "crowd",
  "behind_the_scenes",
];

export const VALID_BROLL_VIBE_TAG_SET = new Set<string>(ALL_BROLL_VIBE_TAGS);

export function sanitizeBrollTags(raw: unknown): BrollVibeTag[] {
  if (!Array.isArray(raw)) return [];
  const cleaned = raw
    .map((t) => (typeof t === "string" ? t.trim().toLowerCase() : ""))
    .filter((t): t is BrollVibeTag => VALID_BROLL_VIBE_TAG_SET.has(t));
  return Array.from(new Set(cleaned));
}

export function sanitizeEnergyLevel(raw: unknown): BrollEnergyLevel {
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  return "high";
}

function runFfmpegThumb(args: string[]): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 8_000) stderr += chunk.toString("utf8");
    });
    proc.on("error", (err) => rejectPromise(err));
    proc.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`FFmpeg thumbnail failed (${code}): ${stderr.slice(-200)}`));
        return;
      }
      resolvePromise();
    });
  });
}

/**
 * Extracts a crisp JPEG preview thumbnail from a local video file and uploads it
 * to the `thumbs/` storage namespace. Returns null if FFmpeg is unavailable.
 */
export async function extractVaultThumbnail(
  localVideoPath: string,
  durationSec: number,
  baseName: string,
): Promise<string | null> {
  const scratch = getScratchDir();
  const thumbLocalPath = join(
    scratch,
    `vault-thumb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`,
  );
  const seekSec = Math.max(0, Math.min(1.5, durationSec > 0 ? durationSec * 0.25 : 0.4));

  try {
    await runFfmpegThumb([
      "-y",
      "-v",
      "error",
      "-ss",
      seekSec.toFixed(2),
      "-i",
      localVideoPath,
      "-frames:v",
      "1",
      "-vf",
      "scale=360:-2:flags=lanczos",
      "-q:v",
      "4",
      thumbLocalPath,
    ]);

    if (!existsSync(thumbLocalPath)) return null;
    const thumbKey = buildStorageKey("thumbs", `${baseName.replace(/\.[^/.]+$/, "")}-vault.jpg`);
    const stored = await putMediaObject(thumbKey, thumbLocalPath, "image/jpeg");
    return stored.publicUrl;
  } catch {
    return null;
  } finally {
    if (existsSync(thumbLocalPath)) {
      try {
        unlinkSync(thumbLocalPath);
      } catch {
        // Ignore scratch cleanup error
      }
    }
  }
}

/**
 * Finds open cadence slots within the next `horizonDays` (default 14 days) that do not
 * collide within ±6h of any unposted post's scheduled time.
 */
export function findOpenCadenceSlots(params: {
  profile?: Partial<ArtistProfileRecord> | null;
  existingPosts: Array<Pick<SocialPostRecord, "id" | "status" | "scheduledFor">>;
  horizonDays?: number;
  maxSlots?: number;
  now?: Date;
}): Date[] {
  const cadence = extractCadenceConfig(params.profile);
  const now = params.now ?? new Date();
  const horizonDays = Math.max(1, Math.min(90, params.horizonDays ?? 14));
  const horizonMs = now.getTime() + horizonDays * 86_400_000;
  const maxSlots = Math.max(1, Math.min(20, params.maxSlots ?? 12));
  const collisionWindowMs = 6 * 3600_000;

  const activePosts = params.existingPosts.filter(
    (p) =>
      p.status !== "posted" &&
      p.scheduledFor &&
      new Date(p.scheduledFor).getTime() >= now.getTime() - collisionWindowMs,
  );

  const candidateSlots = generateCadenceSlots({
    cadence,
    fromDate: now,
    count: Math.max(30, maxSlots * 3 + activePosts.length),
  });

  const openSlots: Date[] = [];
  for (const slot of candidateSlots) {
    if (slot.getTime() > horizonMs && openSlots.length > 0) break;
    if (slot.getTime() > horizonMs && params.maxSlots === undefined) break;

    const collides = activePosts.some(
      (p) => Math.abs(new Date(p.scheduledFor!).getTime() - slot.getTime()) < collisionWindowMs,
    );
    if (!collides) {
      openSlots.push(slot);
      if (openSlots.length >= maxSlots) break;
    }
  }

  return openSlots;
}

export interface PlannedVaultClipPlacement {
  brollClipId: string;
  storageKey: string;
  fileName: string;
  sizeBytes: number;
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  detectedOffsetSec: number;
  syncConfidence: number;
}

export interface PlannedVaultSlotItem {
  scheduledFor: Date;
  catalogItemId: string;
  trackTitle: string;
  dropKey: string;
  dropLabel: string;
  masterStartSec: number;
  durationSec: number;
  preset: EditPreset;
  clips: PlannedVaultClipPlacement[];
  variationSeed: number;
}

interface DropCandidate {
  dropKey: string;
  label: string;
  masterStartSec: number;
  dropImpactSec: number;
  durationSec: number;
}

export function buildTrackDropCandidates(
  track: Pick<ArtistCatalogItemRecord, "id" | "title" | "audioAnalysis">,
): DropCandidate[] {
  const analysis = track.audioAnalysis;
  const trackDur = analysis?.durationSec ?? 180;
  const drops: TrackDropSection[] = analysis?.drops ?? [];

  if (drops.length > 0 && analysis) {
    return drops.map((d, idx) => {
      const planned = planMusicalDropWindow({
        drop: d,
        trackAnalysis: analysis,
        windowMin: 0,
        windowMax: trackDur,
        maxDurationSec: 36,
        minDurationSec: 12,
      });
      return {
        dropKey: d.id || `drop-${idx}-${Math.round(d.dropImpactSec)}`,
        label: d.label || `Drop ${idx + 1}`,
        masterStartSec: planned.masterStartSec,
        dropImpactSec: d.dropImpactSec,
        durationSec: planned.durationSec,
      };
    });
  }

  // Fallback synthetic drop points if track has audio but hasn't been analyzed yet
  const fallbackPoints = [
    { label: "Main Drop", impact: Math.min(45, Math.max(12, trackDur * 0.28)) },
    { label: "Second Drop", impact: Math.min(105, Math.max(24, trackDur * 0.62)) },
  ];
  return fallbackPoints.map((pt, idx) => {
    const start = Math.max(0, Number((pt.impact - 3.5).toFixed(2)));
    const available = Math.max(8, Math.min(16, trackDur - start));
    return {
      dropKey: `synthetic-${idx}-${Math.round(pt.impact)}`,
      label: pt.label,
      masterStartSec: start,
      dropImpactSec: pt.impact,
      durationSec: Number(available.toFixed(2)),
    };
  });
}

function buildClipPlacementsForWindow(params: {
  selectedClips: SocialBrollClipRecord[];
  masterStartSec: number;
  targetDurationSec: number;
  slotIndex: number;
}): { placements: PlannedVaultClipPlacement[]; effectiveDurationSec: number } {
  const { selectedClips, masterStartSec, targetDurationSec, slotIndex } = params;
  if (selectedClips.length === 0) {
    return { placements: [], effectiveDurationSec: targetDurationSec };
  }

  const normalizedClips = selectedClips.map((c) => ({
    clip: c,
    dur: Math.max(4, Number(c.durationSec || 15)),
  }));

  if (normalizedClips.length === 1) {
    const only = normalizedClips[0]!;
    const effectiveDurationSec = Number(Math.max(4, Math.min(targetDurationSec, only.dur)).toFixed(2));
    const maxInPoint = Math.max(0, only.dur - effectiveDurationSec);
    // Vary the in-point slightly on long clips so reused footage shows a fresh segment
    const desiredInPoint =
      maxInPoint > 1.5
        ? ((slotIndex * 3.7 + (only.clip.usageCount ?? 0) * 5.3) % Math.max(1, maxInPoint - 0.5))
        : 0;
    const clampedInPoint = Math.min(desiredInPoint, masterStartSec);
    const detectedOffsetSec = Number(Math.max(0, masterStartSec - clampedInPoint).toFixed(2));

    return {
      effectiveDurationSec,
      placements: [
        {
          brollClipId: only.clip.id,
          storageKey: only.clip.storageKey,
          fileName: only.clip.fileName,
          sizeBytes: only.clip.sizeBytes,
          durationSec: only.dur,
          width: only.clip.width ?? null,
          height: only.clip.height ?? null,
          fps: only.clip.fps ?? null,
          detectedOffsetSec,
          syncConfidence: 1,
        },
      ],
    };
  }

  // Multi-clip beat-cut mashup:
  // If every clip can cover the full window, align all clips over [masterStartSec, masterStartSec + targetDurationSec]
  // with staggered in-points so multi-take beat cuts rotate cleanly across the whole drop.
  // If clips are shorter than targetDurationSec, stagger them smoothly across the target window.
  const minDur = Math.min(...normalizedClips.map((c) => c.dur));
  const sumDur = normalizedClips.reduce((acc, c) => acc + c.dur, 0);
  const effectiveDurationSec = Number(
    Math.max(4, Math.min(targetDurationSec, sumDur * 0.85)).toFixed(2),
  );

  if (minDur >= effectiveDurationSec) {
    const placements: PlannedVaultClipPlacement[] = normalizedClips.map(({ clip, dur }, idx) => {
      const maxInPoint = Math.max(0, dur - effectiveDurationSec);
      const desiredInPoint =
        maxInPoint > 1.0
          ? (((slotIndex + idx) * 2.9 + (clip.usageCount ?? 0) * 4.1) % maxInPoint)
          : 0;
      const clampedInPoint = Math.min(desiredInPoint, masterStartSec);
      return {
        brollClipId: clip.id,
        storageKey: clip.storageKey,
        fileName: clip.fileName,
        sizeBytes: clip.sizeBytes,
        durationSec: dur,
        width: clip.width ?? null,
        height: clip.height ?? null,
        fps: clip.fps ?? null,
        detectedOffsetSec: Number(Math.max(0, masterStartSec - clampedInPoint).toFixed(2)),
        syncConfidence: 1,
      };
    });
    return { placements, effectiveDurationSec };
  }

  // Stagger shorter clips across [masterStartSec, masterStartSec + effectiveDurationSec]
  const count = normalizedClips.length;
  const placements: PlannedVaultClipPlacement[] = normalizedClips.map(({ clip, dur }, idx) => {
    const progress = count > 1 ? idx / (count - 1) : 0;
    const maxOffset = Math.max(0, effectiveDurationSec - dur);
    const offsetWithinWindow = progress * maxOffset;
    const detectedOffsetSec = Number(Math.max(0, masterStartSec + offsetWithinWindow).toFixed(2));
    return {
      brollClipId: clip.id,
      storageKey: clip.storageKey,
      fileName: clip.fileName,
      sizeBytes: clip.sizeBytes,
      durationSec: dur,
      width: clip.width ?? null,
      height: clip.height ?? null,
      fps: clip.fps ?? null,
      detectedOffsetSec,
      syncConfidence: 1,
    };
  });

  return { placements, effectiveDurationSec };
}

/**
 * Pure, deterministic smart anti-repeat planner for "Fill Next 2 Weeks".
 * - Honors cadence days/time and `avoidConsecutiveTrack`
 * - Rotates across eligible tracks & least-used drops
 * - Avoids reusing the same `(track, drop, brollClip)` combo and avoids repeating
 *   the same B-roll clip on consecutive slots whenever other clips exist
 */
export function planVaultFillBatch(params: {
  profile?: Partial<ArtistProfileRecord> | null;
  tracks: ArtistCatalogItemRecord[];
  brollClips: SocialBrollClipRecord[];
  existingPosts: SocialPostRecord[];
  slotCount?: number;
  horizonDays?: number;
  vibeTags?: BrollVibeTag[];
  clipStyle?: "auto" | "single" | "mashup";
  preset?: EditPreset;
  now?: Date;
}): PlannedVaultSlotItem[] {
  const eligibleTracks = params.tracks.filter((t) =>
    Boolean(t.masterAudioPath || t.audioPreviewUrl),
  );
  if (eligibleTracks.length === 0 || params.brollClips.length === 0) {
    return [];
  }

  const requestedTags = sanitizeBrollTags(params.vibeTags ?? []);
  const matchingClips =
    requestedTags.length > 0
      ? params.brollClips.filter((c) =>
          (c.tags ?? []).some((tag) => requestedTags.includes(tag)),
        )
      : params.brollClips;

  const clipPool = matchingClips.length > 0 ? matchingClips : params.brollClips;

  const now = params.now ?? new Date();
  const targetSlots = findOpenCadenceSlots({
    profile: params.profile,
    existingPosts: params.existingPosts,
    horizonDays: params.horizonDays ?? 14,
    maxSlots: params.slotCount ?? 8,
    now,
  });

  if (targetSlots.length === 0) {
    return [];
  }

  const cadence = extractCadenceConfig(params.profile);
  const preset: EditPreset = params.preset ?? params.profile?.defaultEditPreset ?? "punchy";
  const clipStyle = params.clipStyle ?? "auto";

  // Build historical anti-repeat memory from existing posts
  const usedComboKeys = new Set<string>();
  const usedTrackDropCounts = new Map<string, number>();
  const trackTotalCounts = new Map<string, number>();

  for (const post of params.existingPosts) {
    if (post.catalogItemId) {
      trackTotalCounts.set(post.catalogItemId, (trackTotalCounts.get(post.catalogItemId) ?? 0) + 1);
    }
    const vs = post.editRecipe?.vaultSource;
    if (post.catalogItemId && vs?.dropKey) {
      const tdKey = `${post.catalogItemId}::${vs.dropKey}`;
      usedTrackDropCounts.set(tdKey, (usedTrackDropCounts.get(tdKey) ?? 0) + 1);
      for (const brollId of vs.brollClipIds ?? []) {
        usedComboKeys.add(`${tdKey}::${brollId}`);
      }
    }
  }

  // Track the most recently scheduled track before the first open slot
  const activeSorted = params.existingPosts
    .filter((p) => p.scheduledFor)
    .sort((a, b) => new Date(a.scheduledFor!).getTime() - new Date(b.scheduledFor!).getTime());

  // Simulated clip usage state across the planned batch
  const clipSimUsage = new Map<string, { count: number; lastUsedSlotIdx: number; lastUsedMs: number }>();
  for (const clip of clipPool) {
    clipSimUsage.set(clip.id, {
      count: clip.usageCount ?? 0,
      lastUsedSlotIdx: -10,
      lastUsedMs: clip.lastUsedAt ? new Date(clip.lastUsedAt).getTime() : 0,
    });
  }

  const planned: PlannedVaultSlotItem[] = [];
  let prevTrackId: string | null = (() => {
    const firstSlotTime = targetSlots[0]!.getTime();
    const prev = [...activeSorted]
      .reverse()
      .find((p) => new Date(p.scheduledFor!).getTime() < firstSlotTime);
    return prev?.catalogItemId ?? null;
  })();

  for (let slotIdx = 0; slotIdx < targetSlots.length; slotIdx++) {
    const slotDate = targetSlots[slotIdx]!;

    // 1. Pick track (honoring avoidConsecutiveTrack & preferring least-promoted tracks)
    const sortedTracks = [...eligibleTracks].sort((a, b) => {
      const aRepeatPenalty = cadence.avoidConsecutiveTrack && a.id === prevTrackId ? 1000 : 0;
      const bRepeatPenalty = cadence.avoidConsecutiveTrack && b.id === prevTrackId ? 1000 : 0;
      const aScore = aRepeatPenalty + (trackTotalCounts.get(a.id) ?? 0);
      const bScore = bRepeatPenalty + (trackTotalCounts.get(b.id) ?? 0);
      if (aScore !== bScore) return aScore - bScore;
      return new Date(b.releaseDate).getTime() - new Date(a.releaseDate).getTime();
    });
    const chosenTrack = sortedTracks[0]!;
    prevTrackId = chosenTrack.id;
    trackTotalCounts.set(chosenTrack.id, (trackTotalCounts.get(chosenTrack.id) ?? 0) + 1);

    // 2. Pick least-used drop/highlight on this track
    const dropCandidates = buildTrackDropCandidates(chosenTrack);
    const sortedDrops = [...dropCandidates].sort((a, b) => {
      const aUsed = usedTrackDropCounts.get(`${chosenTrack.id}::${a.dropKey}`) ?? 0;
      const bUsed = usedTrackDropCounts.get(`${chosenTrack.id}::${b.dropKey}`) ?? 0;
      if (aUsed !== bUsed) return aUsed - bUsed;
      return a.dropImpactSec - b.dropImpactSec;
    });
    const chosenDrop = sortedDrops[0]!;
    const tdKey = `${chosenTrack.id}::${chosenDrop.dropKey}`;
    usedTrackDropCounts.set(tdKey, (usedTrackDropCounts.get(tdKey) ?? 0) + 1);

    // 3. Determine how many clips to pair for this slot
    const wantClipCount =
      clipStyle === "single"
        ? 1
        : clipStyle === "mashup"
          ? Math.min(3, Math.max(1, clipPool.length))
          : clipPool.length >= 3
            ? slotIdx % 3 === 2
              ? 1
              : 2
            : clipPool.length === 2
              ? 2
              : 1;

    // 4. Score & select B-roll clips with strict anti-repeat preferences
    const scoredClips = [...clipPool].sort((a, b) => {
      const simA = clipSimUsage.get(a.id)!;
      const simB = clipSimUsage.get(b.id)!;

      const comboPenaltyA = usedComboKeys.has(`${tdKey}::${a.id}`) ? 10_000 : 0;
      const comboPenaltyB = usedComboKeys.has(`${tdKey}::${b.id}`) ? 10_000 : 0;

      const consecutivePenaltyA = slotIdx - simA.lastUsedSlotIdx <= 1 ? 500 : 0;
      const consecutivePenaltyB = slotIdx - simB.lastUsedSlotIdx <= 1 ? 500 : 0;

      const energyBonusA = preset === "hard" && a.energyLevel === "high" ? -0.4 : 0;
      const energyBonusB = preset === "hard" && b.energyLevel === "high" ? -0.4 : 0;

      const scoreA = comboPenaltyA + consecutivePenaltyA + simA.count * 10 + energyBonusA;
      const scoreB = comboPenaltyB + consecutivePenaltyB + simB.count * 10 + energyBonusB;
      if (scoreA !== scoreB) return scoreA - scoreB;
      return simA.lastUsedMs - simB.lastUsedMs;
    });

    const selectedClips = scoredClips.slice(0, wantClipCount);
    for (const c of selectedClips) {
      usedComboKeys.add(`${tdKey}::${c.id}`);
      const prevSim = clipSimUsage.get(c.id)!;
      clipSimUsage.set(c.id, {
        count: prevSim.count + 1,
        lastUsedSlotIdx: slotIdx,
        lastUsedMs: slotDate.getTime(),
      });
    }

    const { placements, effectiveDurationSec } = buildClipPlacementsForWindow({
      selectedClips,
      masterStartSec: chosenDrop.masterStartSec,
      targetDurationSec: chosenDrop.durationSec,
      slotIndex: slotIdx,
    });

    planned.push({
      scheduledFor: slotDate,
      catalogItemId: chosenTrack.id,
      trackTitle: chosenTrack.title,
      dropKey: chosenDrop.dropKey,
      dropLabel: chosenDrop.label,
      masterStartSec: chosenDrop.masterStartSec,
      durationSec: effectiveDurationSec,
      preset,
      clips: placements,
      variationSeed: slotIdx + 1 + Math.floor((slotDate.getTime() / 3600_000) % 97),
    });
  }

  return planned;
}

export interface EvergreenRecycleCandidate {
  kind: "published_post" | "dormant_track";
  id: string;
  catalogItemId: string;
  trackTitle: string;
  bpm: number;
  artworkUrl: string | null;
  sourcePostId?: string;
  sourcePostTitle?: string;
  sourceThumbnailUrl?: string | null;
  daysSinceLastPost: number;
  hasSurvivingRawClips: boolean;
  recommendedDropLabel: string;
  recommendedDropKey: string;
  recommendedMasterStartSec: number;
  recommendedDurationSec: number;
  recommendedPreset: EditPreset;
  reason: string;
}

/**
 * Identifies published posts and dormant back-catalog tracks older than `minAgeDays`
 * that are prime candidates for a fresh re-cut & re-hook.
 */
export function findEvergreenRecycleCandidates(params: {
  posts: SocialPostRecord[];
  catalog: ArtistCatalogItemRecord[];
  rawClips: SocialRawClipRecord[];
  minAgeDays?: number;
  now?: Date;
}): EvergreenRecycleCandidate[] {
  const now = params.now ?? new Date();
  const minAgeDays = Math.max(7, Math.min(365, params.minAgeDays ?? 30));
  const cutoffMs = now.getTime() - minAgeDays * 86_400_000;

  const trackById = new Map(params.catalog.map((t) => [t.id, t]));
  const rawClipPostIds = new Set(params.rawClips.map((c) => c.postId));

  // Track the latest post date (scheduled or posted) for every catalog item
  const latestActivityByTrack = new Map<string, number>();
  for (const post of params.posts) {
    if (!post.catalogItemId) continue;
    const ts = Math.max(
      post.postedAt ? new Date(post.postedAt).getTime() : 0,
      post.scheduledFor ? new Date(post.scheduledFor).getTime() : 0,
      new Date(post.createdAt).getTime(),
    );
    const prev = latestActivityByTrack.get(post.catalogItemId) ?? 0;
    if (ts > prev) latestActivityByTrack.set(post.catalogItemId, ts);
  }

  const candidates: EvergreenRecycleCandidate[] = [];
  const includedTrackIds = new Set<string>();

  // 1. Published posts older than minAgeDays whose track has master audio and isn't already queued recently
  const oldPublished = params.posts
    .filter((p) => {
      if (p.status !== "posted" || !p.catalogItemId) return false;
      const postedMs = p.postedAt ? new Date(p.postedAt).getTime() : new Date(p.updatedAt).getTime();
      if (postedMs > cutoffMs) return false;
      const track = trackById.get(p.catalogItemId);
      if (!track || !(track.masterAudioPath || track.audioPreviewUrl)) return false;
      // Skip if this track already has a newer draft/scheduled post within the last minAgeDays
      const latestTrackTs = latestActivityByTrack.get(p.catalogItemId) ?? 0;
      return latestTrackTs <= cutoffMs;
    })
    .sort((a, b) => {
      const da = a.postedAt ? new Date(a.postedAt).getTime() : 0;
      const db = b.postedAt ? new Date(b.postedAt).getTime() : 0;
      return da - db; // oldest first
    });

  for (const post of oldPublished) {
    if (!post.catalogItemId || includedTrackIds.has(post.catalogItemId)) continue;
    const track = trackById.get(post.catalogItemId)!;
    const postedMs = post.postedAt
      ? new Date(post.postedAt).getTime()
      : new Date(post.updatedAt).getTime();
    const daysSince = Math.max(1, Math.round((now.getTime() - postedMs) / 86_400_000));

    const drops = buildTrackDropCandidates(track);
    const prevStart = post.editRecipe?.masterStartSec;
    // Prefer an alternate drop away from the original post's start timestamp
    const altDrop =
      prevStart !== undefined
        ? (drops.find((d) => Math.abs(d.masterStartSec - prevStart) >= 8) ?? drops[0]!)
        : drops[0]!;

    const prevPreset = post.editRecipe?.preset;
    const nextPreset: EditPreset =
      prevPreset === "punchy" ? "hard" : prevPreset === "hard" ? "punchy" : "punchy";

    candidates.push({
      kind: "published_post",
      id: `recycle-post-${post.id}`,
      catalogItemId: track.id,
      trackTitle: track.title,
      bpm: track.bpm ?? Math.round(track.audioAnalysis?.bpm ?? 200),
      artworkUrl: track.artworkUrl ?? null,
      sourcePostId: post.id,
      sourcePostTitle: post.title,
      sourceThumbnailUrl: post.thumbnailUrl ?? null,
      daysSinceLastPost: daysSince,
      hasSurvivingRawClips: rawClipPostIds.has(post.id) && !post.rawCleanedAt,
      recommendedDropLabel: altDrop.label,
      recommendedDropKey: altDrop.dropKey,
      recommendedMasterStartSec: altDrop.masterStartSec,
      recommendedDurationSec: altDrop.durationSec,
      recommendedPreset: nextPreset,
      reason: `Last posted ${daysSince}d ago — fresh cut on ${altDrop.label}`,
    });
    includedTrackIds.add(track.id);
  }

  // 2. Dormant tracks in catalog (have audio, never promoted or untouched for >= minAgeDays)
  for (const track of params.catalog) {
    if (includedTrackIds.has(track.id)) continue;
    if (!(track.masterAudioPath || track.audioPreviewUrl)) continue;
    const lastTs = latestActivityByTrack.get(track.id) ?? 0;
    if (lastTs > cutoffMs) continue;

    const daysSince =
      lastTs > 0 ? Math.max(1, Math.round((now.getTime() - lastTs) / 86_400_000)) : 999;
    const drops = buildTrackDropCandidates(track);
    const firstDrop = drops[0]!;

    candidates.push({
      kind: "dormant_track",
      id: `recycle-track-${track.id}`,
      catalogItemId: track.id,
      trackTitle: track.title,
      bpm: track.bpm ?? Math.round(track.audioAnalysis?.bpm ?? 200),
      artworkUrl: track.artworkUrl ?? null,
      daysSinceLastPost: daysSince,
      hasSurvivingRawClips: false,
      recommendedDropLabel: firstDrop.label,
      recommendedDropKey: firstDrop.dropKey,
      recommendedMasterStartSec: firstDrop.masterStartSec,
      recommendedDurationSec: firstDrop.durationSec,
      recommendedPreset: "punchy",
      reason:
        lastTs === 0
          ? `Never promoted yet — start with ${firstDrop.label}`
          : `Quiet for ${daysSince}d — revive with ${firstDrop.label}`,
    });
    includedTrackIds.add(track.id);
  }

  return candidates;
}
