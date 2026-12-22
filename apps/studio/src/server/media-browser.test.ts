// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  releaseCampaigns,
  socialBrollClips,
  socialPosts,
  socialRawClips,
  user,
} from "@lilsbd/db/schema";
import { deleteUserStoredMedia, listUserStoredMedia } from "./media-browser.server";
import {
  buildStorageKey,
  deleteMediaObject,
  mediaObjectExists,
  putMediaObject,
} from "./media-storage.server";

describe("Media Storage Browser & Individual Deletion", () => {
  it("lists stored media with DB references, flags unused uploads, and deletes files individually with clean DB unlinking", async () => {
    await ensureSchemaInitialized();

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const userA = `test-mb-a-${suffix}`;
    const userB = `test-mb-b-${suffix}`;

    await db.insert(user).values([
      {
        id: userA,
        name: "Artist A",
        email: `${userA}@lilsbd.com`,
        emailVerified: true,
      },
      {
        id: userB,
        name: "Artist B",
        email: `${userB}@lilsbd.com`,
        emailVerified: true,
      },
    ]);

    const wrongRawKey = buildStorageKey("raw", "wrong-upload-today.mp4");
    const linkedRawKey = buildStorageKey("raw", "good-take.mp4");
    const renderedKey = buildStorageKey("rendered", "final-drop.mp4");
    const thumbKey = buildStorageKey("thumbs", "final-drop.jpg");
    const vaultKey = buildStorageKey("vault", "club-strobe.mp4");
    const masterKey = buildStorageKey("masters", "demo-zaag.wav");
    const storyKey = buildStorageKey("stories", "drop-story.png");
    const otherUserKey = buildStorageKey("raw", "other-user-private.mp4");

    const allKeys = [
      wrongRawKey,
      linkedRawKey,
      renderedKey,
      thumbKey,
      vaultKey,
      masterKey,
      storyKey,
      otherUserKey,
    ];

    try {
      const [
        sWrongRaw,
        sLinkedRaw,
        sRendered,
        sThumb,
        sVault,
        sMaster,
        sStory,
        sOther,
      ] = await Promise.all([
        putMediaObject(wrongRawKey, new Uint8Array(3072), "video/mp4"),
        putMediaObject(linkedRawKey, new Uint8Array(2048), "video/mp4"),
        putMediaObject(renderedKey, new Uint8Array(4096), "video/mp4"),
        putMediaObject(thumbKey, new Uint8Array(512), "image/jpeg"),
        putMediaObject(vaultKey, new Uint8Array(5120), "video/mp4"),
        putMediaObject(masterKey, new Uint8Array(6144), "audio/wav"),
        putMediaObject(storyKey, new Uint8Array(1024), "image/png"),
        putMediaObject(otherUserKey, new Uint8Array(2048), "video/mp4"),
      ]);

      const postIdA = `post-mb-a-${suffix}`;
      const postIdB = `post-mb-b-${suffix}`;
      const brollIdA = `broll-mb-a-${suffix}`;
      const trackIdA = `track-mb-a-${suffix}`;
      const campaignIdA = `camp-mb-a-${suffix}`;

      await db.insert(socialPosts).values([
        {
          id: postIdA,
          userId: userA,
          title: "PHONKYZAAG Studio Teaser",
          status: "ready",
          videoUrl: sRendered.publicUrl,
          videoFileName: "final-drop.mp4",
          videoSizeBytes: sRendered.sizeBytes,
          thumbnailUrl: sThumb.publicUrl,
        },
        {
          id: postIdB,
          userId: userB,
          title: "Other User Post",
          status: "ready",
        },
      ]);

      await db.insert(socialRawClips).values([
        {
          id: `raw-a-${suffix}`,
          userId: userA,
          postId: postIdA,
          storageKey: sLinkedRaw.key,
          fileName: "good-take.mp4",
          sizeBytes: sLinkedRaw.sizeBytes,
        },
        {
          id: `raw-b-${suffix}`,
          userId: userB,
          postId: postIdB,
          storageKey: sOther.key,
          fileName: "other-user-private.mp4",
          sizeBytes: sOther.sizeBytes,
        },
      ]);

      await db.insert(socialBrollClips).values({
        id: brollIdA,
        userId: userA,
        storageKey: sVault.key,
        label: "Club Strobe Clip",
        fileName: "club-strobe.mp4",
        sizeBytes: sVault.sizeBytes,
      });

      await db.insert(artistCatalogItems).values({
        id: trackIdA,
        userId: userA,
        slug: `demo-zaag-${suffix}`,
        title: "DEMO ZAAG",
        releaseDate: new Date(),
        masterAudioPath: sMaster.key,
        audioPreviewUrl: sMaster.publicUrl,
      });

      await db.insert(releaseCampaigns).values({
        id: campaignIdA,
        userId: userA,
        catalogItemId: trackIdA,
        title: "DEMO ZAAG Rollout",
        startDate: new Date(),
        releaseDate: new Date(),
        endDate: new Date(),
        storyAssets: [
          {
            id: `story-${suffix}`,
            url: sStory.publicUrl,
            storageKey: sStory.key,
            badgeText: "OUT NOW",
            themeVariant: "dark_purple",
            createdAt: new Date().toISOString(),
          },
        ],
      });

      // 1. Listing for User A shows all of User A's files + unused file, and hides User B's referenced file
      const inv = await listUserStoredMedia(userA);
      const byKey = new Map(inv.items.map((item) => [item.key, item]));

      expect(byKey.has(sWrongRaw.key)).toBe(true);
      expect(byKey.get(sWrongRaw.key)?.isOrphaned).toBe(true);
      expect(byKey.get(sWrongRaw.key)?.displayName).toBe("wrong-upload-today.mp4");

      expect(byKey.get(sLinkedRaw.key)?.isOrphaned).toBe(false);
      expect(byKey.get(sLinkedRaw.key)?.references[0]?.kind).toBe("raw_clip");
      expect(byKey.get(sLinkedRaw.key)?.references[0]?.label).toBe("PHONKYZAAG Studio Teaser");

      expect(byKey.get(sRendered.key)?.isOrphaned).toBe(false);
      expect(byKey.get(sRendered.key)?.references[0]?.kind).toBe("post_video");
      expect(byKey.get(sRendered.key)?.thumbnailUrl).toBe(sThumb.publicUrl);

      expect(byKey.get(sVault.key)?.references[0]?.kind).toBe("broll_clip");
      expect(byKey.get(sVault.key)?.displayName).toBe("Club Strobe Clip");

      expect(byKey.get(sMaster.key)?.references[0]?.kind).toBe("track_master");
      expect(byKey.get(sStory.key)?.references[0]?.kind).toBe("release_story");

      // Multi-tenant isolation: User B's file must not appear in User A's inventory
      expect(byKey.has(sOther.key)).toBe(false);

      // 2. User A cannot delete User B's referenced file or pass traversal paths
      await expect(deleteUserStoredMedia(userA, [sOther.key])).rejects.toThrow(
        /referenced by another account/i,
      );
      await expect(deleteUserStoredMedia(userA, ["../secret.txt"])).rejects.toThrow();
      expect(await mediaObjectExists(sOther.key)).toBe(true);

      // 3. Delete the individual unused wrong video immediately
      const delWrong = await deleteUserStoredMedia(userA, [sWrongRaw.key]);
      expect(delWrong.deletedKeys).toEqual([sWrongRaw.key]);
      expect(delWrong.bytesFreed).toBe(3072);
      expect(delWrong.unlinkedCount).toBe(0);
      expect(await mediaObjectExists(sWrongRaw.key)).toBe(false);

      // 4. Delete linked media files individually and verify DB references are cleanly updated
      const delLinked = await deleteUserStoredMedia(userA, [
        sLinkedRaw.key,
        sRendered.key,
        sVault.key,
        sMaster.key,
        sStory.key,
      ]);
      expect(delLinked.deletedKeys).toHaveLength(5);
      expect(delLinked.unlinkedCount).toBeGreaterThanOrEqual(5);

      for (const key of [sLinkedRaw.key, sRendered.key, sVault.key, sMaster.key, sStory.key]) {
        expect(await mediaObjectExists(key)).toBe(false);
      }

      // Verify DB rows were unlinked/removed cleanly without leaving dangling references
      const [postRow] = await db
        .select()
        .from(socialPosts)
        .where(eq(socialPosts.id, postIdA))
        .limit(1);
      expect(postRow?.videoUrl).toBeNull();
      expect(postRow?.videoFileName).toBeNull();
      expect(postRow?.thumbnailUrl).toBe(sThumb.publicUrl); // thumbnail was NOT deleted

      const remainingRaw = await db
        .select()
        .from(socialRawClips)
        .where(eq(socialRawClips.postId, postIdA));
      expect(remainingRaw).toHaveLength(0);

      const remainingVault = await db
        .select()
        .from(socialBrollClips)
        .where(eq(socialBrollClips.id, brollIdA));
      expect(remainingVault).toHaveLength(0);

      const [trackRow] = await db
        .select()
        .from(artistCatalogItems)
        .where(eq(artistCatalogItems.id, trackIdA))
        .limit(1);
      expect(trackRow?.masterAudioPath).toBeNull();
      expect(trackRow?.audioPreviewUrl).toBeNull();

      const [campaignRow] = await db
        .select()
        .from(releaseCampaigns)
        .where(eq(releaseCampaigns.id, campaignIdA))
        .limit(1);
      expect(campaignRow?.storyAssets).toHaveLength(0);
    } finally {
      for (const k of allKeys) {
        await deleteMediaObject(k).catch(() => {});
      }
      await db.delete(user).where(eq(user.id, userA));
      await db.delete(user).where(eq(user.id, userB));
    }
  }, 15_000);
});
