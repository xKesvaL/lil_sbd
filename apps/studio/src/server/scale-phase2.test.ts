import { createHmac, randomUUID } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type BackgroundJobRecord,
  mediaObjects,
  type SocialConnectionRecord,
  socialConnections,
  socialPosts,
  user,
} from "@lilsbd/db/schema";
import { getVideoNormalizationReasons } from "#/lib/upload-policy";
import { handleHealthzGet } from "#/routes/api/healthz";
import { handleReadyzGet } from "#/routes/api/readyz";
import {
  abortDirectMultipartUpload,
  completeDirectMultipartUpload,
  computeMultipartPartSize,
  initDirectMultipartUpload,
} from "./direct-upload.server";
import {
  pickFairShareJob,
  resetFairShareSchedulerState,
  resolveAllowedJobTypesForMode,
  resolveWorkerMode,
} from "./jobs.server";
import {
  buildStorageKey,
  computeFileSha256,
  createPresignedS3Url,
  putMediaObject,
} from "./media-storage.server";
import { buildNormalizeArgs, isHdrVideoStream } from "./media-upload.server";
import {
  handleMetaDataDeletionWebhook,
  handleMetaDeauthWebhook,
  parseMetaSignedRequest,
} from "./meta-webhooks.server";
import { buildDateAtCadenceTime } from "./release-campaigns.server";
import { encryptSecret } from "./security.server";
import {
  ensureFreshMetaToken,
  parseRateLimitAdvice,
  publishCarouselToInstagram,
  publishSocialPostToPlatforms,
  publishVideoToInstagramStory,
} from "./social-publisher.server";
import { ensureWorkspaceContext } from "./workspaces.server";

function signMetaPayload(payload: Record<string, unknown>, secret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const encodedSig = createHmac("sha256", secret).update(encodedPayload).digest("base64url");
  return `${encodedSig}.${encodedPayload}`;
}

function makeFakeJob(
  overrides: Partial<BackgroundJobRecord> & {
    id: string;
    jobType: BackgroundJobRecord["jobType"];
    userId: string;
  },
): BackgroundJobRecord {
  const now = new Date();
  return {
    workspaceId: null,
    status: "queued",
    progress: 0,
    stageLabel: "Queued",
    catalogItemId: null,
    postId: null,
    payload: {},
    result: null,
    error: null,
    attempts: 0,
    maxAttempts: 3,
    runAfter: now,
    lockedAt: null,
    startedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Phase 2 — Cloud-Native Media, Worker Scaling & Publishing Compliance", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeAll(async () => {
    await ensureSchemaInitialized();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    resetFairShareSchedulerState();
  });

  it("generates AWS SigV4 presigned URLs, falls back to proxy_chunked without S3, and persists media_objects for direct_s3", async () => {
    // 1. Part-size calculation & streaming SHA-256
    const small = computeMultipartPartSize(20 * 1024 * 1024);
    expect(small.partSize).toBe(8 * 1024 * 1024);
    expect(small.partCount).toBe(3);

    const huge = computeMultipartPartSize(10 * 1024 * 1024 * 1024);
    expect(huge.partCount).toBeLessThanOrEqual(1000);

    const tmpFile = join(tmpdir(), `phase2-sha-${randomUUID()}.bin`);
    writeFileSync(tmpFile, "hello-r2-direct");
    try {
      const sha = await computeFileSha256(tmpFile);
      expect(sha).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      unlinkSync(tmpFile);
    }

    // 2. Fallback to proxy_chunked when S3 is unconfigured
    const userId = `u-p2-upload-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Direct Upload Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    setEnv("S3_ENDPOINT", undefined);
    setEnv("S3_BUCKET", undefined);
    setEnv("S3_ACCESS_KEY_ID", undefined);
    setEnv("S3_SECRET_ACCESS_KEY", undefined);

    const fallback = await initDirectMultipartUpload({
      userId,
      workspaceId: ctx.workspace.id,
      purpose: "raw",
      fileName: "take-1.mp4",
      totalSize: 12 * 1024 * 1024,
      mimeType: "video/mp4",
      clientDurationSec: 22,
    });
    expect(fallback).toEqual({ strategy: "proxy_chunked" });

    // 3. Direct-to-R2 presigned SigV4 URL + multipart lifecycle
    setEnv("S3_ENDPOINT", "https://r2.example.cloudflarestorage.com");
    setEnv("S3_BUCKET", "studio-media");
    setEnv("S3_REGION", "auto");
    setEnv("S3_ACCESS_KEY_ID", "AKIA_TEST_KEY");
    setEnv("S3_SECRET_ACCESS_KEY", "SECRET_TEST_KEY");
    setEnv("STUDIO_DIRECT_S3_UPLOADS", "true");

    const presigned = createPresignedS3Url(
      {
        endpoint: "https://r2.example.cloudflarestorage.com",
        bucket: "studio-media",
        region: "auto",
        accessKeyId: "AKIA_TEST_KEY",
        secretAccessKey: "SECRET_TEST_KEY",
      },
      {
        method: "PUT",
        key: "raw/test-clip.mp4",
        queryParams: { partNumber: "1", uploadId: "up-123" },
        expiresInSec: 900,
      },
    );
    const parsedUrl = new URL(presigned);
    expect(parsedUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsedUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[a-f0-9]{64}$/);
    expect(parsedUrl.searchParams.get("partNumber")).toBe("1");
    expect(parsedUrl.searchParams.get("uploadId")).toBe("up-123");

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("uploads=")) {
        return new Response(
          `<InitiateMultipartUploadResult><UploadId>r2-up-xyz</UploadId></InitiateMultipartUploadResult>`,
          { status: 200 },
        );
      }
      if (method === "POST" && url.includes("uploadId=r2-up-xyz")) {
        return new Response(`<CompleteMultipartUploadResult><ETag>"final-etag"</ETag></CompleteMultipartUploadResult>`, {
          status: 200,
        });
      }
      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(12 * 1024 * 1024), "content-type": "video/mp4" },
        });
      }
      if (method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("unexpected", { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const init = await initDirectMultipartUpload({
      userId,
      workspaceId: ctx.workspace.id,
      purpose: "raw",
      fileName: "drop-take.mp4",
      totalSize: 12 * 1024 * 1024,
      mimeType: "video/mp4",
      clientDurationSec: 18,
    });
    expect(init.strategy).toBe("direct_s3");
    if (init.strategy !== "direct_s3") throw new Error("Expected direct_s3");
    expect(init.uploadId).toBe("r2-up-xyz");
    expect(init.parts).toHaveLength(2);
    expect(init.parts[0]!.url).toContain("X-Amz-Signature=");

    const completed = await completeDirectMultipartUpload({
      userId,
      workspaceId: ctx.workspace.id,
      objectId: init.objectId,
      purpose: "raw",
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
      ],
      clientDurationSec: 18,
    });
    expect("storageKey" in completed && completed.storageKey).toBe(init.storageKey);

    const [storedRow] = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.id, init.objectId))
      .limit(1);
    expect(storedRow?.status).toBe("ready");
    expect(storedRow?.workspaceId).toBe(ctx.workspace.id);

    // Abort path marks another session aborted cleanly
    const init2 = await initDirectMultipartUpload({
      userId,
      workspaceId: ctx.workspace.id,
      purpose: "direct",
      fileName: "cancel-me.mp4",
      totalSize: 6 * 1024 * 1024,
    });
    if (init2.strategy !== "direct_s3") throw new Error("Expected direct_s3");
    await abortDirectMultipartUpload({ userId, objectId: init2.objectId });
    const [abortedRow] = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.id, init2.objectId))
      .limit(1);
    expect(abortedRow?.status).toBe("deleted");
  });

  it("enforces worker role isolation, fair-share per-workspace job scheduling, and /api/healthz + /api/readyz", async () => {
    setEnv("STUDIO_WORKER_MODE", "worker_media");
    expect(resolveWorkerMode()).toBe("worker_media");
    expect(resolveAllowedJobTypesForMode("worker_media")).toEqual([
      "render_video",
      "render_visualizer",
      "render_creator_video",
      "analyze_track",
    ]);
    expect(resolveAllowedJobTypesForMode("worker_io")).toEqual([
      "publish_post",
      "sync_and_direct",
      "cleanup_media",
      "sync_analytics",
      "auto_replenish",
    ]);

    // Priority: publish_post beats older render_video from another tenant
    const t0 = new Date("2026-05-01T12:00:00Z");
    const t1 = new Date("2026-05-01T12:00:05Z");
    const renderJob = makeFakeJob({
      id: "j-render-1",
      jobType: "render_video",
      userId: "u-a",
      workspaceId: "ws-a",
      createdAt: t0,
    });
    const publishJob = makeFakeJob({
      id: "j-publish-1",
      jobType: "publish_post",
      userId: "u-b",
      workspaceId: "ws-b",
      createdAt: t1,
    });
    expect(pickFairShareJob([renderJob, publishJob])?.id).toBe("j-publish-1");

    // Healthz + Readyz endpoints
    const healthRes = handleHealthzGet();
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean; workerMode: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.workerMode).toBe("worker_media");

    const readyRes = await handleReadyzGet();
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as {
      ok: boolean;
      queue: { queued: number; running: number };
    };
    expect(readyJson.ok).toBe(true);
    expect(typeof readyJson.queue.queued).toBe("number");
  });

  it("detects 10-bit/PQ/HLG HDR footage, builds BT.709 tone-mapping FFmpeg args, and schedules rollouts in artist local timezone", () => {
    expect(
      isHdrVideoStream({
        pix_fmt: "yuv420p10le",
        color_transfer: "arib-std-b67",
        color_primaries: "bt2020",
      }),
    ).toBe(true);
    expect(
      isHdrVideoStream({
        pix_fmt: "yuv420p",
        color_transfer: "bt709",
        color_primaries: "bt709",
      }),
    ).toBe(false);

    const hdrReasons = getVideoNormalizationReasons(
      {
        durationSec: 15,
        width: 1080,
        height: 1920,
        fps: 30,
        codec: "h264",
        isHdr: true,
      },
      10 * 1024 * 1024,
      "raw",
    );
    expect(hdrReasons).toContain("hdr_tonemap");

    const args = buildNormalizeArgs(
      "/tmp/hdr-in.mov",
      "/tmp/sdr-out.mp4",
      {
        durationSec: 15,
        width: 1080,
        height: 1920,
        fps: 60,
        videoCodec: "hevc",
        audioCodec: "aac",
        pixFmt: "yuv420p10le",
        colorTransfer: "smpte2084",
        colorPrimaries: "bt2020",
        isHdr: true,
        hasVideo: true,
        hasAudio: true,
      },
      "raw",
    );
    expect(args).toContain("-protocol_whitelist");
    expect(args).toContain("file,pipe");
    expect(args).toContain("-colorspace");
    expect(args).toContain("bt709");
    expect(args).toContain("-vsync");
    expect(args).toContain("cfr");
    const vfIdx = args.indexOf("-vf");
    expect(vfIdx).toBeGreaterThan(-1);
    expect(args[vfIdx + 1]).toContain("tonemap=tonemap=hable");
    expect(args[vfIdx + 1]).toContain("zscale=t=bt709");

    // Timezone-aware rollout scheduling: July 10 2026 at 18:00 local
    // New York (EDT, UTC-4) -> 22:00 UTC; Paris (CEST, UTC+2) -> 16:00 UTC
    const releaseDate = new Date("2026-07-10T12:00:00Z");
    const nySlot = buildDateAtCadenceTime(releaseDate, 0, "18:00", "America/New_York");
    const parisSlot = buildDateAtCadenceTime(releaseDate, 0, "18:00", "Europe/Paris");
    expect(nySlot.getUTCHours()).toBe(22);
    expect(parisSlot.getUTCHours()).toBe(16);
    expect(nySlot.getTime() - parisSlot.getTime()).toBe(6 * 3_600_000);
  });

  it("verifies Meta webhooks, rate-limit headers, Meta token refresh, IG Video Story/Carousel, and TikTok Direct Post compliance", async () => {
    const appSecret = "meta-test-secret-xyz";
    setEnv("META_APP_ID", "meta-app-123");
    setEnv("META_APP_SECRET", appSecret);
    setEnv("PUBLIC_APP_URL", "https://studio.example.com");

    // 1. Rate-limit header parser
    const throttledHeaders = new Headers({
      "Retry-After": "120",
      "x-app-usage": JSON.stringify({ call_count: 92, total_cputime: 40, total_time: 50 }),
    });
    const advice = parseRateLimitAdvice(throttledHeaders, 429);
    expect(advice.throttled).toBe(true);
    expect(advice.retryAfterMs).toBe(120_000);
    expect(advice.utilizationPercent).toBe(92);

    // 2. Meta signed_request verification + Deauth & Data Deletion webhooks
    const badSigned = signMetaPayload({ user_id: "ig-999", algorithm: "HMAC-SHA256" }, "wrong-secret");
    expect(parseMetaSignedRequest(badSigned, appSecret)).toBeNull();

    const userId = `u-p2-pub-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Publisher Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId);

    const igConnId = randomUUID();
    const expiringSoon = new Date(Date.now() + 3 * 86_400_000);
    const [igConn] = await db
      .insert(socialConnections)
      .values({
        id: igConnId,
        userId,
        workspaceId: ctx.workspace.id,
        platform: "instagram_reels",
        accountName: "@phase2artist",
        externalAccountId: "ig-user-777",
        accessToken: encryptSecret("old-meta-token"),
        tokenExpiresAt: expiringSoon,
      })
      .returning();

    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);

      if (url.includes("/oauth/access_token")) {
        return Response.json({ access_token: "fresh-meta-token", expires_in: 5184000 });
      }
      if (url.includes("/ig-user-777/media") && !url.includes("media_publish")) {
        return Response.json({ id: `container-${calls.length}` });
      }
      if (url.includes("fields=status_code")) {
        return Response.json({ status_code: "FINISHED" });
      }
      if (url.includes("/ig-user-777/media_publish")) {
        return Response.json({ id: "ig-pub-101" });
      }
      if (url.includes("fields=permalink")) {
        return Response.json({ permalink: "https://www.instagram.com/p/carousel-101/" });
      }
      if (url.includes("creator_info/query")) {
        return Response.json({
          data: {
            creator_nickname: "phase2artist",
            privacy_level_options: ["SELF_ONLY", "MUTUAL_FOLLOW_FRIENDS"],
            comment_disabled: false,
            duet_disabled: true,
            stitch_disabled: false,
          },
          error: { code: "ok" },
        });
      }
      if (url.includes("post/publish/video/init")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          post_info?: { privacy_level?: string; disable_duet?: boolean };
        };
        // Creator info only allowed SELF_ONLY/MUTUAL_FOLLOW_FRIENDS & forced duet disabled
        expect(body.post_info?.privacy_level).toBe("SELF_ONLY");
        expect(body.post_info?.disable_duet).toBe(true);
        return Response.json({
          data: { publish_id: "tt-direct-1", upload_url: "https://upload.tiktok.example/bin" },
          error: { code: "ok" },
        });
      }
      if (url === "https://upload.tiktok.example/bin") {
        return new Response(null, { status: 201 });
      }
      if (url.includes("post/publish/status/fetch")) {
        return Response.json({
          data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["777888999"] },
          error: { code: "ok" },
        });
      }
      if (url === "https://cdn.example.com/reel.mp4") {
        return new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), { status: 200 });
      }
      return new Response("not mocked: " + url, { status: 500 });
    }) as typeof fetch;

    // 3. Proactive Meta token refresh
    const refreshed = await ensureFreshMetaToken(igConn as SocialConnectionRecord);
    expect(refreshed).toBe("fresh-meta-token");

    // 4. IG Video Story & Carousel
    const storyRes = await publishVideoToInstagramStory(
      "https://cdn.example.com/story.mp4",
      igConn as SocialConnectionRecord,
      { pollIntervalMs: 0, maxAttempts: 2 },
    );
    expect(storyRes.status).toBe("published");
    expect(storyRes.externalPostId).toBe("ig-pub-101");

    const carouselRes = await publishCarouselToInstagram(
      {
        items: [
          { kind: "image", url: "https://cdn.example.com/slide1.jpg" },
          { kind: "video", url: "https://cdn.example.com/slide2.mp4" },
        ],
        caption: "Studio dump",
        connection: igConn as SocialConnectionRecord,
      },
      { pollIntervalMs: 0, maxAttempts: 2 },
    );
    expect(carouselRes.status).toBe("published");
    expect(carouselRes.externalUrl).toBe("https://www.instagram.com/p/carousel-101/");

    // 5. TikTok Direct Post compliance (creator_info/query + status/fetch polling)
    const storageKey = buildStorageKey("socials", "tiktok-direct-test.mp4");
    const storedVideo = await putMediaObject(
      storageKey,
      Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]),
      "video/mp4",
    );
    const localMediaUrl = storedVideo.publicUrl;

    const ttConnId = randomUUID();
    await db.insert(socialConnections).values({
      id: ttConnId,
      userId,
      workspaceId: ctx.workspace.id,
      platform: "tiktok",
      accountName: "@phase2tt",
      externalAccountId: "tt-open-id-1",
      accessToken: encryptSecret("tt-access-token"),
      tokenExpiresAt: new Date(Date.now() + 86_400_000),
      metadata: {
        tiktokPostMode: "direct",
        tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
      },
    });

    const postId = randomUUID();
    await db.insert(socialPosts).values({
      id: postId,
      userId,
      workspaceId: ctx.workspace.id,
      title: "Direct Post Compliance Test",
      captionEn: "Testing TikTok Direct Post",
      platforms: ["tiktok"],
      videoUrl: localMediaUrl,
      contentMode: "creator_brand",
    });

    const pubResult = await publishSocialPostToPlatforms(postId, userId, ["tiktok"]);
    expect(pubResult.deliveries.tiktok?.error).toBeUndefined();
    expect(pubResult.allSucceeded).toBe(true);
    expect(pubResult.deliveries.tiktok?.status).toBe("published");
    expect(pubResult.deliveries.tiktok?.externalPostId).toBe("777888999");

    // 6. Meta Data Deletion + Deauth webhooks remove the IG connection & return confirmation_code
    const signed = signMetaPayload({ user_id: "ig-user-777", algorithm: "HMAC-SHA256" }, appSecret);
    const delRes = await handleMetaDataDeletionWebhook(
      new Request("https://studio.example.com/api/socials/webhooks/meta-data-deletion", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ signed_request: signed }).toString(),
      }),
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { url: string; confirmation_code: string };
    expect(delJson.confirmation_code).toMatch(/^del-[a-f0-9]{12}$/);
    expect(delJson.url).toContain(delJson.confirmation_code);

    const remainingIg = await db
      .select()
      .from(socialConnections)
      .where(eq(socialConnections.id, igConnId));
    expect(remainingIg).toHaveLength(0);

    const deauthRes = await handleMetaDeauthWebhook(
      new Request("https://studio.example.com/api/socials/webhooks/meta-deauth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signed_request: signed }),
      }),
    );
    expect(deauthRes.status).toBe(200);
  });
});
