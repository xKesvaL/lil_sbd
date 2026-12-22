import { existsSync, statSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  type GeneratedStoryAsset,
  type PostEditRecipe,
  type PostStatus,
  releaseCampaigns,
  socialBrollClips,
  socialPosts,
  socialRawClips,
} from "@lilsbd/db/schema";
import {
  buildStorageStatsFromObjects,
  deleteMediaObject,
  listMediaObjects,
  normalizeStorageKey,
  resolveLocalMediaPath,
  type StorageMode,
  type StorageNamespace,
  type StoredMediaObject,
  tryNormalizeStorageKey,
} from "./media-storage.server";

export type StorageMediaKind = "video" | "audio" | "image" | "other";

export type StorageMediaReferenceKind =
  | "post_video"
  | "post_thumbnail"
  | "post_cover_candidate"
  | "raw_clip"
  | "broll_clip"
  | "broll_thumbnail"
  | "track_master"
  | "track_preview"
  | "track_artwork"
  | "release_story";

export interface StorageMediaReference {
  kind: StorageMediaReferenceKind;
  entityId: string;
  label: string;
  detail: string;
}

export interface StorageMediaInventoryItem {
  key: string;
  namespace: StorageNamespace;
  fileName: string;
  displayName: string;
  sizeBytes: number;
  lastModifiedAt: string;
  contentType: string;
  mediaKind: StorageMediaKind;
  publicUrl: string;
  thumbnailUrl: string | null;
  references: StorageMediaReference[];
  isOrphaned: boolean;
}

export interface StoredMediaInventoryResponse {
  items: StorageMediaInventoryItem[];
  stats: {
    storageMode: StorageMode;
    dataDir: string;
    totalBytes: number;
    byNamespace: Record<string, { files: number; bytes: number }>;
  };
  orphanedCount: number;
  orphanedBytes: number;
}

export interface DeleteStoredMediaResponse {
  ok: true;
  deletedKeys: string[];
  bytesFreed: number;
  unlinkedCount: number;
  stats: {
    storageMode: StorageMode;
    dataDir: string;
    totalBytes: number;
    byNamespace: Record<string, { files: number; bytes: number }>;
  };
}

const POST_STATUS_LABELS: Record<PostStatus, string> = {
  idea: "Idea",
  filming: "Filming",
  editing: "Editing",
  ready: "Ready / Scheduled",
  posted: "Posted",
};

function getMediaKind(contentType: string): StorageMediaKind {
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType.startsWith("image/")) return "image";
  return "other";
}

function stripGeneratedKeyPrefix(fileName: string): string {
  const cleaned = fileName.replace(/^\d{10,15}-[a-z0-9]{4,16}-/, "");
  return cleaned || fileName;
}

interface ReferenceIndex {
  userRefsByKey: Map<string, StorageMediaReference[]>;
  otherUserKeys: Set<string>;
  preferredDisplayNameByKey: Map<string, string>;
  preferredThumbByKey: Map<string, string>;
}

async function buildReferenceIndex(userId: string): Promise<ReferenceIndex> {
  await ensureSchemaInitialized();

  const [posts, rawClips, brollClips, catalogItems, campaigns] = await Promise.all([
    db
      .select({
        id: socialPosts.id,
        userId: socialPosts.userId,
        title: socialPosts.title,
        status: socialPosts.status,
        videoUrl: socialPosts.videoUrl,
        videoFileName: socialPosts.videoFileName,
        thumbnailUrl: socialPosts.thumbnailUrl,
        editRecipe: socialPosts.editRecipe,
      })
      .from(socialPosts),
    db
      .select({
        id: socialRawClips.id,
        userId: socialRawClips.userId,
        postId: socialRawClips.postId,
        storageKey: socialRawClips.storageKey,
        fileName: socialRawClips.fileName,
      })
      .from(socialRawClips),
    db
      .select({
        id: socialBrollClips.id,
        userId: socialBrollClips.userId,
        storageKey: socialBrollClips.storageKey,
        thumbnailUrl: socialBrollClips.thumbnailUrl,
        label: socialBrollClips.label,
        fileName: socialBrollClips.fileName,
      })
      .from(socialBrollClips),
    db
      .select({
        id: artistCatalogItems.id,
        userId: artistCatalogItems.userId,
        title: artistCatalogItems.title,
        masterAudioPath: artistCatalogItems.masterAudioPath,
        audioPreviewUrl: artistCatalogItems.audioPreviewUrl,
        artworkUrl: artistCatalogItems.artworkUrl,
      })
      .from(artistCatalogItems),
    db
      .select({
        id: releaseCampaigns.id,
        userId: releaseCampaigns.userId,
        title: releaseCampaigns.title,
        storyAssets: releaseCampaigns.storyAssets,
      })
      .from(releaseCampaigns),
  ]);

  const userRefsByKey = new Map<string, StorageMediaReference[]>();
  const otherUserKeys = new Set<string>();
  const preferredDisplayNameByKey = new Map<string, string>();
  const preferredThumbByKey = new Map<string, string>();

  const addRef = (ownerId: string, rawKeyOrUrl: string | null | undefined, ref: StorageMediaReference) => {
    const key = tryNormalizeStorageKey(rawKeyOrUrl);
    if (!key) return;
    if (ownerId !== userId) {
      otherUserKeys.add(key);
      return;
    }
    const list = userRefsByKey.get(key) ?? [];
    if (!list.some((existing) => existing.kind === ref.kind && existing.entityId === ref.entityId)) {
      list.push(ref);
      userRefsByKey.set(key, list);
    }
  };

  const postsById = new Map(posts.map((p) => [p.id, p]));

  for (const post of posts) {
    const statusLabel = POST_STATUS_LABELS[post.status] ?? post.status;
    const videoKey = tryNormalizeStorageKey(post.videoUrl);
    if (videoKey) {
      addRef(post.userId, videoKey, {
        kind: "post_video",
        entityId: post.id,
        label: post.title,
        detail: `Post Video · ${statusLabel}`,
      });
      if (post.userId === userId) {
        if (post.videoFileName && !preferredDisplayNameByKey.has(videoKey)) {
          preferredDisplayNameByKey.set(videoKey, post.videoFileName);
        }
        if (post.thumbnailUrl && !preferredThumbByKey.has(videoKey)) {
          preferredThumbByKey.set(videoKey, post.thumbnailUrl);
        }
      }
    }

    const thumbKey = tryNormalizeStorageKey(post.thumbnailUrl);
    if (thumbKey) {
      addRef(post.userId, thumbKey, {
        kind: "post_thumbnail",
        entityId: post.id,
        label: post.title,
        detail: `Post Cover · ${statusLabel}`,
      });
    }

    const candidates = post.editRecipe?.coverCandidates ?? [];
    for (const candidate of candidates) {
      const candKey = tryNormalizeStorageKey(candidate.url);
      if (candKey && candKey !== thumbKey) {
        addRef(post.userId, candKey, {
          kind: "post_cover_candidate",
          entityId: post.id,
          label: post.title,
          detail: `Cover Candidate · ${statusLabel}`,
        });
      }
    }
  }

  for (const clip of rawClips) {
    const key = tryNormalizeStorageKey(clip.storageKey);
    if (!key) continue;
    const parentPost = postsById.get(clip.postId);
    const statusLabel = parentPost
      ? (POST_STATUS_LABELS[parentPost.status] ?? parentPost.status)
      : "Post";
    addRef(clip.userId, key, {
      kind: "raw_clip",
      entityId: clip.postId,
      label: parentPost?.title ?? clip.fileName,
      detail: `Raw Take · ${statusLabel}`,
    });
    if (clip.userId === userId) {
      if (clip.fileName && !preferredDisplayNameByKey.has(key)) {
        preferredDisplayNameByKey.set(key, clip.fileName);
      }
      if (parentPost?.thumbnailUrl && !preferredThumbByKey.has(key)) {
        preferredThumbByKey.set(key, parentPost.thumbnailUrl);
      }
    }
  }

  for (const clip of brollClips) {
    const key = tryNormalizeStorageKey(clip.storageKey);
    if (key) {
      addRef(clip.userId, key, {
        kind: "broll_clip",
        entityId: clip.id,
        label: clip.label || clip.fileName,
        detail: "B-Roll Vault",
      });
      if (clip.userId === userId) {
        preferredDisplayNameByKey.set(key, clip.label || clip.fileName);
        if (clip.thumbnailUrl) {
          preferredThumbByKey.set(key, clip.thumbnailUrl);
        }
      }
    }

    const thumbKey = tryNormalizeStorageKey(clip.thumbnailUrl);
    if (thumbKey) {
      addRef(clip.userId, thumbKey, {
        kind: "broll_thumbnail",
        entityId: clip.id,
        label: clip.label || clip.fileName,
        detail: "B-Roll Vault Thumbnail",
      });
    }
  }

  for (const item of catalogItems) {
    const masterKey = tryNormalizeStorageKey(item.masterAudioPath);
    if (masterKey) {
      addRef(item.userId, masterKey, {
        kind: "track_master",
        entityId: item.id,
        label: item.title,
        detail: "Track Master Audio",
      });
      if (item.userId === userId && !preferredDisplayNameByKey.has(masterKey)) {
        preferredDisplayNameByKey.set(masterKey, item.title);
      }
    }

    const previewKey = tryNormalizeStorageKey(item.audioPreviewUrl);
    if (previewKey && previewKey !== masterKey) {
      addRef(item.userId, previewKey, {
        kind: "track_preview",
        entityId: item.id,
        label: item.title,
        detail: "Track Audio Preview",
      });
    }

    const artworkKey = tryNormalizeStorageKey(item.artworkUrl);
    if (artworkKey) {
      addRef(item.userId, artworkKey, {
        kind: "track_artwork",
        entityId: item.id,
        label: item.title,
        detail: "Track Artwork",
      });
    }
  }

  for (const campaign of campaigns) {
    for (const story of campaign.storyAssets ?? []) {
      const storyKey = tryNormalizeStorageKey(story.storageKey || story.url);
      if (storyKey) {
        addRef(campaign.userId, storyKey, {
          kind: "release_story",
          entityId: campaign.id,
          label: campaign.title,
          detail: `Promo Story (${story.badgeText || "Story"})`,
        });
      }
    }
  }

  return {
    userRefsByKey,
    otherUserKeys,
    preferredDisplayNameByKey,
    preferredThumbByKey,
  };
}

function isVisibleToUser(obj: StoredMediaObject, index: ReferenceIndex): boolean {
  if (index.userRefsByKey.has(obj.key)) return true;
  return !index.otherUserKeys.has(obj.key);
}

export async function listUserStoredMedia(userId: string): Promise<StoredMediaInventoryResponse> {
  const [allObjects, index] = await Promise.all([listMediaObjects(), buildReferenceIndex(userId)]);

  const visibleObjects = allObjects.filter((obj) => isVisibleToUser(obj, index));
  const items: StorageMediaInventoryItem[] = visibleObjects.map((obj) => {
    const references = index.userRefsByKey.get(obj.key) ?? [];
    const mediaKind = getMediaKind(obj.contentType);
    const displayName =
      index.preferredDisplayNameByKey.get(obj.key) ?? stripGeneratedKeyPrefix(obj.fileName);
    const thumbnailUrl =
      mediaKind === "image" ? obj.publicUrl : (index.preferredThumbByKey.get(obj.key) ?? null);

    return {
      key: obj.key,
      namespace: obj.namespace,
      fileName: obj.fileName,
      displayName,
      sizeBytes: obj.sizeBytes,
      lastModifiedAt: obj.lastModifiedAt,
      contentType: obj.contentType,
      mediaKind,
      publicUrl: obj.publicUrl,
      thumbnailUrl,
      references,
      isOrphaned: references.length === 0,
    };
  });

  let orphanedCount = 0;
  let orphanedBytes = 0;
  for (const item of items) {
    if (item.isOrphaned) {
      orphanedCount++;
      orphanedBytes += item.sizeBytes;
    }
  }

  return {
    items,
    stats: buildStorageStatsFromObjects(visibleObjects),
    orphanedCount,
    orphanedBytes,
  };
}

function getLocalSizeIfPresent(key: string): number {
  try {
    const fullPath = resolveLocalMediaPath(key);
    if (existsSync(fullPath)) {
      return statSync(fullPath).size;
    }
  } catch {
    // Ignore
  }
  return 0;
}

export async function deleteUserStoredMedia(
  userId: string,
  rawStorageKeys: string[],
): Promise<DeleteStoredMediaResponse> {
  await ensureSchemaInitialized();

  const normalizedKeys = Array.from(
    new Set(rawStorageKeys.map((rawKey) => normalizeStorageKey(rawKey))),
  );
  if (normalizedKeys.length === 0) {
    throw new Error("No valid media files selected for deletion.");
  }

  const [allObjects, index] = await Promise.all([listMediaObjects(), buildReferenceIndex(userId)]);
  const objectSizeByKey = new Map(allObjects.map((o) => [o.key, o.sizeBytes]));

  for (const key of normalizedKeys) {
    if (index.otherUserKeys.has(key)) {
      throw new Error(`Cannot delete "${key}" because it is referenced by another account.`);
    }
  }

  const keySet = new Set(normalizedKeys);
  const now = new Date();
  let unlinkedCount = 0;

  // 1. Delete matching socialRawClips for this user
  const userRawClips = await db
    .select()
    .from(socialRawClips)
    .where(eq(socialRawClips.userId, userId));
  for (const clip of userRawClips) {
    const norm = tryNormalizeStorageKey(clip.storageKey);
    if (norm && keySet.has(norm)) {
      await db
        .delete(socialRawClips)
        .where(and(eq(socialRawClips.id, clip.id), eq(socialRawClips.userId, userId)));
      unlinkedCount++;
    }
  }

  // 2. Delete or unlink matching socialBrollClips for this user
  const userBrollClips = await db
    .select()
    .from(socialBrollClips)
    .where(eq(socialBrollClips.userId, userId));
  for (const clip of userBrollClips) {
    const clipKey = tryNormalizeStorageKey(clip.storageKey);
    const thumbKey = tryNormalizeStorageKey(clip.thumbnailUrl);
    if (clipKey && keySet.has(clipKey)) {
      await db
        .delete(socialBrollClips)
        .where(and(eq(socialBrollClips.id, clip.id), eq(socialBrollClips.userId, userId)));
      unlinkedCount++;
    } else if (thumbKey && keySet.has(thumbKey)) {
      await db
        .update(socialBrollClips)
        .set({ thumbnailUrl: null, updatedAt: now })
        .where(and(eq(socialBrollClips.id, clip.id), eq(socialBrollClips.userId, userId)));
      unlinkedCount++;
    }
  }

  // 3. Unlink matching socialPosts video/thumbnail/coverCandidates for this user
  const userPosts = await db.select().from(socialPosts).where(eq(socialPosts.userId, userId));
  for (const post of userPosts) {
    const videoKey = tryNormalizeStorageKey(post.videoUrl);
    const thumbKey = tryNormalizeStorageKey(post.thumbnailUrl);
    const clearVideo = Boolean(videoKey && keySet.has(videoKey));
    const clearThumb = Boolean(thumbKey && keySet.has(thumbKey));

    let nextRecipe: PostEditRecipe | null | undefined = undefined;
    if (post.editRecipe?.coverCandidates?.length) {
      const filtered = post.editRecipe.coverCandidates.filter((cand) => {
        const k = tryNormalizeStorageKey(cand.url);
        return !k || !keySet.has(k);
      });
      if (filtered.length !== post.editRecipe.coverCandidates.length) {
        nextRecipe = { ...post.editRecipe, coverCandidates: filtered };
      }
    }

    if (clearVideo || clearThumb || nextRecipe !== undefined) {
      await db
        .update(socialPosts)
        .set({
          ...(clearVideo ? { videoUrl: null, videoFileName: null, videoSizeBytes: null } : {}),
          ...(clearThumb ? { thumbnailUrl: null } : {}),
          ...(nextRecipe !== undefined ? { editRecipe: nextRecipe } : {}),
          updatedAt: now,
        })
        .where(and(eq(socialPosts.id, post.id), eq(socialPosts.userId, userId)));
      unlinkedCount++;
    }
  }

  // 4. Unlink matching artistCatalogItems masterAudioPath/audioPreviewUrl/artworkUrl
  const userCatalog = await db
    .select()
    .from(artistCatalogItems)
    .where(eq(artistCatalogItems.userId, userId));
  for (const item of userCatalog) {
    const masterKey = tryNormalizeStorageKey(item.masterAudioPath);
    const previewKey = tryNormalizeStorageKey(item.audioPreviewUrl);
    const artworkKey = tryNormalizeStorageKey(item.artworkUrl);
    const clearMaster = Boolean(masterKey && keySet.has(masterKey));
    const clearPreview = Boolean(previewKey && keySet.has(previewKey));
    const clearArtwork = Boolean(artworkKey && keySet.has(artworkKey));

    if (clearMaster || clearPreview || clearArtwork) {
      await db
        .update(artistCatalogItems)
        .set({
          ...(clearMaster ? { masterAudioPath: null } : {}),
          ...(clearPreview ? { audioPreviewUrl: null } : {}),
          ...(clearArtwork ? { artworkUrl: null } : {}),
          updatedAt: now,
        })
        .where(and(eq(artistCatalogItems.id, item.id), eq(artistCatalogItems.userId, userId)));
      unlinkedCount++;
    }
  }

  // 5. Remove matching storyAssets from releaseCampaigns
  const userCampaigns = await db
    .select()
    .from(releaseCampaigns)
    .where(eq(releaseCampaigns.userId, userId));
  for (const campaign of userCampaigns) {
    const existingAssets = campaign.storyAssets ?? [];
    const filteredAssets: GeneratedStoryAsset[] = existingAssets.filter((asset) => {
      const k = tryNormalizeStorageKey(asset.storageKey || asset.url);
      return !k || !keySet.has(k);
    });
    if (filteredAssets.length !== existingAssets.length) {
      await db
        .update(releaseCampaigns)
        .set({ storyAssets: filteredAssets, updatedAt: now })
        .where(and(eq(releaseCampaigns.id, campaign.id), eq(releaseCampaigns.userId, userId)));
      unlinkedCount++;
    }
  }

  // 6. Delete actual stored files
  let bytesFreed = 0;
  for (const key of normalizedKeys) {
    bytesFreed += objectSizeByKey.get(key) ?? getLocalSizeIfPresent(key);
    await deleteMediaObject(key);
  }

  const remainingObjects = (await listMediaObjects()).filter((obj) => isVisibleToUser(obj, index));

  return {
    ok: true,
    deletedKeys: normalizedKeys,
    bytesFreed,
    unlinkedCount,
    stats: buildStorageStatsFromObjects(remainingObjects),
  };
}
