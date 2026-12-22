// @vitest-environment node
import { afterEach, describe, expect, it } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ArtistCatalogItemRecord,
  artistProfiles,
  type SocialBrollClipRecord,
  type SocialPostRecord,
  socialBrollClips,
  socialPosts,
  socialRawClips,
  user,
} from "@lilsbd/db/schema";
import {
  findEvergreenRecycleCandidates,
  findOpenCadenceSlots,
  planVaultFillBatch,
} from "./broll-vault.server";
import { runMediaLifecycleCleanup } from "./media-cleanup.server";
import {
  buildStorageKey,
  deleteMediaObject,
  mediaObjectExists,
  putMediaObject,
} from "./media-storage.server";
import { buildMultiTakeEditRecipe } from "./video-editor.server";

function makeTrack(id: string, title: string, dropTimes: number[]): ArtistCatalogItemRecord {
  const now = new Date("2026-10-01T12:00:00Z");
  return {
    id,
    userId: "u-test",
    workspaceId: "ws-u-test",
    type: "track",
    slug: id,
    title,
    albumOrChapter: null,
    releaseDate: now,
    artworkUrl: null,
    audioPreviewUrl: `/songs/${id}.mp3`,
    masterAudioPath: `/songs/${id}.wav`,
    audioAnalysis: {
      version: 2,
      durationSec: 180,
      sampleRate: 22050,
      bpm: 200,
      beatConfidence: 0.9,
      firstBeatSec: 0,
      beatsSec: Array.from({ length: 600 }, (_, i) => Number((i * 0.3).toFixed(3))),
      barsSec: Array.from({ length: 150 }, (_, i) => Number((i * 1.2).toFixed(3))),
      drops: dropTimes.map((t, idx) => ({
        id: `${id}-drop-${idx}`,
        kind: idx === 0 ? "drop" : "kick_switch",
        label: idx === 0 ? "Main Drop" : `Kick Switch ${idx}`,
        startSec: Math.max(0, t - 3.5),
        endSec: Math.min(180, t + 16),
        dropImpactSec: t,
        peakEnergy: 0.95,
      })),
      energyEnvelope: [0.5, 0.9, 1.0],
      envelopeStepSec: 1,
      analyzedAt: now.toISOString(),
    },
    bpm: 200,
    keySignature: "F Minor",
    genreTag: "Uptempo Hardcore",
    description: null,
    artists: ["LIL SBD"],
    collaboratorHandles: [],
    isFreeDownload: false,
    streamingLinks: {},
    hookTimestamps: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makeVaultClip(
  id: string,
  tags: SocialBrollClipRecord["tags"],
  durationSec = 18,
  usageCount = 0,
): SocialBrollClipRecord {
  const now = new Date("2026-10-01T12:00:00Z");
  return {
    id,
    userId: "u-test",
    workspaceId: "ws-u-test",
    storageKey: `vault/${id}.mp4`,
    thumbnailUrl: null,
    label: id,
    fileName: `${id}.mp4`,
    sizeBytes: 1024 * 1024,
    durationSec,
    width: 1080,
    height: 1920,
    fps: 30,
    tags,
    energyLevel: "high",
    usageCount,
    lastUsedAt: null,
    sourceRawClipId: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makePost(overrides: Partial<SocialPostRecord> & { id: string }): SocialPostRecord {
  const now = new Date("2026-10-01T12:00:00Z");
  return {
    userId: "u-test",
    workspaceId: "ws-u-test",
    contentMode: "music",
    campaignId: null,
    catalogItemId: null,
    templateId: null,
    title: "Test Post",
    status: "posted",
    platforms: ["instagram_reels", "tiktok", "youtube_shorts"],
    pillar: "drop_showcase",
    scheduledFor: now,
    postedAt: now,
    sortOrder: 0,
    videoUrl: null,
    videoFileName: null,
    videoSizeBytes: null,
    thumbnailUrl: null,
    editMode: "single_take",
    reviewStatus: "published",
    editRecipe: null,
    rawCleanedAt: null,
    autoPublish: false,
    platformDeliveries: {},
    onScreenHookEn: "",
    onScreenHookFr: "",
    hookVariantsEn: {},
    hookVariantsFr: {},
    shotList: [],
    audioTimestamp: null,
    captionEn: "",
    captionFr: "",
    ctaEn: "",
    ctaFr: "",
    hashtags: [],
    platformCopy: {},
    autoFirstComment: true,
    firstCommentText: "",
    preFlightChecklist: {
      highResExport: false,
      coverFrameSelected: false,
      audioSynced: false,
      linkInBioUpdated: false,
    },
    publishedUrl: null,
    views: 0,
    likes: 0,
    saves: 0,
    shares: 0,
    comments: 0,
    performanceRating: null,
    retrospectiveNotes: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("B-Roll Vault, Fill Next 2 Weeks & Evergreen Recycle Engine", () => {
  const tempKeysToClean: string[] = [];

  afterEach(async () => {
    while (tempKeysToClean.length > 0) {
      const k = tempKeysToClean.pop()!;
      await deleteMediaObject(k).catch(() => {});
    }
  });

  it("rotates tracks, avoids consecutive clip repeats, and filters by vibe tag", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const tracks = [
      makeTrack("track-a", "PHONKYZAAG", [42, 108]),
      makeTrack("track-b", "INDUZAAG", [36, 98]),
    ];
    const clips = [
      makeVaultClip("clip-rave-1", ["rave"], 20, 0),
      makeVaultClip("clip-rave-2", ["rave"], 20, 0),
      makeVaultClip("clip-rave-3", ["rave"], 20, 0),
      makeVaultClip("clip-studio-1", ["studio"], 20, 0),
    ];

    const plan = planVaultFillBatch({
      profile: {
        timezone: "Europe/Paris",
        cadenceDays: [1, 3, 5, 0],
        cadenceTime: "18:00",
        avoidConsecutiveTrack: true,
        defaultEditPreset: "punchy",
      },
      tracks,
      brollClips: clips,
      existingPosts: [],
      slotCount: 4,
      horizonDays: 14,
      vibeTags: ["rave"],
      clipStyle: "single",
      now,
    });

    expect(plan).toHaveLength(4);
    // Track rotation: no two consecutive slots share the same track
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i]!.catalogItemId).not.toBe(plan[i - 1]!.catalogItemId);
    }
    // Vibe tag filter: only rave clips chosen
    for (const item of plan) {
      expect(item.clips[0]!.brollClipId.startsWith("clip-rave-")).toBe(true);
    }
    // Anti-repeat: no two consecutive slots reuse the exact same B-roll clip
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i]!.clips[0]!.brollClipId).not.toBe(plan[i - 1]!.clips[0]!.brollClipId);
    }
  });

  it("staggers short B-roll clips cleanly into a multi-take beat-cut edit recipe", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const track = makeTrack("track-short", "HARDCORE POWER", [45]);
    const shortClips = [
      makeVaultClip("short-1", ["rave"], 7, 0),
      makeVaultClip("short-2", ["rave"], 7, 0),
      makeVaultClip("short-3", ["rave"], 7, 0),
    ];

    const plan = planVaultFillBatch({
      profile: {
        timezone: "Europe/Paris",
        cadenceDays: [1, 3, 5, 0],
        cadenceTime: "18:00",
      },
      tracks: [track],
      brollClips: shortClips,
      existingPosts: [],
      slotCount: 1,
      clipStyle: "mashup",
      now,
    });

    expect(plan).toHaveLength(1);
    const first = plan[0]!;
    expect(first.clips).toHaveLength(3);
    expect(first.durationSec).toBeGreaterThanOrEqual(14);

    const recipe = buildMultiTakeEditRecipe({
      takes: first.clips.map((c) => ({
        clipId: c.brollClipId,
        durationSec: c.durationSec,
        detectedOffsetSec: c.detectedOffsetSec,
        syncConfidence: 1,
      })),
      trackAnalysis: track.audioAnalysis!,
      preset: "punchy",
      audioHeadroomDb: -1.5,
      overrideMasterStartSec: first.masterStartSec,
      overrideDurationSec: first.durationSec,
    });

    expect(recipe.mode).toBe("multi_take");
    expect(recipe.masterEndSec - recipe.masterStartSec).toBeGreaterThanOrEqual(12);
    expect(recipe.segments.length).toBeGreaterThan(2);
  });

  it("skips colliding occupied slots when finding open cadence slots", () => {
    const now = new Date("2026-12-07T10:00:00Z"); // Monday
    const firstOpen = findOpenCadenceSlots({
      profile: { timezone: "UTC", cadenceDays: [1, 3, 5], cadenceTime: "18:00" },
      existingPosts: [],
      horizonDays: 14,
      maxSlots: 3,
      now,
    });
    expect(firstOpen).toHaveLength(3);

    const occupied = makePost({
      id: "occupied-1",
      status: "ready",
      reviewStatus: "approved",
      scheduledFor: firstOpen[0]!,
    });

    const afterOccupied = findOpenCadenceSlots({
      profile: { timezone: "UTC", cadenceDays: [1, 3, 5], cadenceTime: "18:00" },
      existingPosts: [occupied],
      horizonDays: 14,
      maxSlots: 2,
      now,
    });

    expect(afterOccupied[0]!.getTime()).toBe(firstOpen[1]!.getTime());
  });

  it("finds evergreen recycle candidates with alternate drops and skips recently active tracks", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const oldDate = new Date("2026-10-15T18:00:00Z"); // > 50d ago
    const recentDate = new Date("2026-12-02T18:00:00Z"); // 5d ago

    const oldTrack = makeTrack("track-old", "PHONKYZAAG", [42, 110]);
    const recentTrack = makeTrack("track-recent", "FUCK BOUNCY", [38, 100]);
    const dormantTrack = makeTrack("track-dormant", "ASCENSION", [50, 120]);

    const posts: SocialPostRecord[] = [
      makePost({
        id: "post-old-1",
        catalogItemId: oldTrack.id,
        status: "posted",
        postedAt: oldDate,
        scheduledFor: oldDate,
        createdAt: oldDate,
        editRecipe: {
          mode: "single_take",
          preset: "punchy",
          masterStartSec: 38.5,
          masterEndSec: 54.5,
          audioHeadroomDb: -1.5,
          burnHookOverlay: false,
          segments: [],
          fxEvents: [],
        },
      }),
      makePost({
        id: "post-recent-1",
        catalogItemId: recentTrack.id,
        status: "posted",
        postedAt: recentDate,
        scheduledFor: recentDate,
        createdAt: recentDate,
      }),
    ];

    const candidates = findEvergreenRecycleCandidates({
      posts,
      catalog: [oldTrack, recentTrack, dormantTrack],
      rawClips: [],
      minAgeDays: 30,
      now,
    });

    const ids = candidates.map((c) => c.catalogItemId);
    expect(ids).toContain(oldTrack.id);
    expect(ids).toContain(dormantTrack.id);
    expect(ids).not.toContain(recentTrack.id);

    const oldCandidate = candidates.find((c) => c.catalogItemId === oldTrack.id)!;
    // Should pick Kick Switch 1 (110s) instead of repeating Main Drop (42s -> 38.5s)
    expect(oldCandidate.recommendedDropLabel).toBe("Kick Switch 1");
    expect(oldCandidate.recommendedPreset).toBe("hard");
  });

  it("exempts Vault-saved raw clips from rawRetentionDays media cleanup while deleting un-vaulted clips", async () => {
    await ensureSchemaInitialized();
    const uid = `vault-cleanup-user-${Date.now()}`;
    const oldPostedAt = new Date(Date.now() - 20 * 86_400_000);

    await db.insert(user).values({
      id: uid,
      name: "Vault Test",
      email: `${uid}@test.local`,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${uid}`,
      userId: uid,
      rawRetentionDays: 7,
      renderedRetentionDays: 90,
      storageCapGb: 8,
    });

    const protectedKey = buildStorageKey("raw", "protected-take.mp4");
    const disposableKey = buildStorageKey("raw", "disposable-take.mp4");
    tempKeysToClean.push(protectedKey, disposableKey);

    await putMediaObject(protectedKey, new Uint8Array([1, 2, 3, 4]));
    await putMediaObject(disposableKey, new Uint8Array([5, 6, 7, 8]));

    const postId = `post-cleanup-${Date.now()}`;
    await db.insert(socialPosts).values({
      id: postId,
      userId: uid,
      title: "Old Published Post",
      status: "posted",
      reviewStatus: "published",
      postedAt: oldPostedAt,
      scheduledFor: oldPostedAt,
    });

    await db.insert(socialRawClips).values([
      {
        id: `raw-prot-${Date.now()}`,
        userId: uid,
        postId,
        storageKey: protectedKey,
        fileName: "protected-take.mp4",
        sizeBytes: 4,
        orderIndex: 0,
      },
      {
        id: `raw-disp-${Date.now()}`,
        userId: uid,
        postId,
        storageKey: disposableKey,
        fileName: "disposable-take.mp4",
        sizeBytes: 4,
        orderIndex: 1,
      },
    ]);

    // Register protectedKey in socialBrollClips
    await db.insert(socialBrollClips).values({
      id: `broll-prot-${Date.now()}`,
      userId: uid,
      storageKey: protectedKey,
      label: "Protected Rave Take",
      fileName: "protected-take.mp4",
      sizeBytes: 4,
      tags: ["rave"],
      energyLevel: "high",
    });

    await runMediaLifecycleCleanup({ userId: uid });

    // Protected Vault media MUST survive; disposable raw clip MUST be deleted
    expect(await mediaObjectExists(protectedKey)).toBe(true);
    expect(await mediaObjectExists(disposableKey)).toBe(false);
  });
});
