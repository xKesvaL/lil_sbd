import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { type ContentMode, type SocialPlatform, socialPosts } from "@lilsbd/db/schema";
import { authenticateApiKeyRequest } from "#/server/developer-api.server";
import { createCorrelationId, recordHttpMetric } from "#/server/observability.server";

export async function handleV1PostsGet(request: Request): Promise<Response> {
  const correlationId = createCorrelationId(request);
  const authResult = await authenticateApiKeyRequest(request, "posts:read");
  if (!authResult.ok) {
    recordHttpMetric("/api/v1/posts", "GET", authResult.response.status);
    return authResult.response;
  }

  await ensureSchemaInitialized();
  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 25));

  const rows = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.workspaceId, authResult.ctx.workspaceId))
    .orderBy(desc(socialPosts.createdAt))
    .limit(limit);

  recordHttpMetric("/api/v1/posts", "GET", 200);
  return Response.json(
    {
      data: rows.map((p) => ({
        id: p.id,
        title: p.title,
        contentMode: p.contentMode,
        status: p.status,
        reviewStatus: p.reviewStatus,
        platforms: p.platforms,
        caption: p.captionEn,
        hashtags: p.hashtags,
        scheduledFor: p.scheduledFor,
        postedAt: p.postedAt,
        publishedUrl: p.publishedUrl,
        createdAt: p.createdAt,
      })),
      meta: { count: rows.length, workspaceId: authResult.ctx.workspaceId },
    },
    {
      status: 200,
      headers: {
        "X-Request-Id": correlationId,
        "X-RateLimit-Limit": String(authResult.ctx.rateLimit.limit),
        "X-RateLimit-Remaining": String(authResult.ctx.rateLimit.remaining),
      },
    },
  );
}

export async function handleV1PostsPost(request: Request): Promise<Response> {
  const correlationId = createCorrelationId(request);
  const authResult = await authenticateApiKeyRequest(request, "posts:write");
  if (!authResult.ok) {
    recordHttpMetric("/api/v1/posts", "POST", authResult.response.status);
    return authResult.response;
  }

  let body: {
    title?: unknown;
    caption?: unknown;
    hashtags?: unknown;
    platforms?: unknown;
    contentMode?: unknown;
    scheduledFor?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    recordHttpMetric("/api/v1/posts", "POST", 400);
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 140) : "";
  if (!title) {
    recordHttpMetric("/api/v1/posts", "POST", 400);
    return Response.json({ error: "Field 'title' is required." }, { status: 400 });
  }

  const allowedPlatforms: SocialPlatform[] = [
    "instagram_reels",
    "instagram_carousel",
    "instagram_story",
    "tiktok",
    "youtube_shorts",
  ];
  const platforms: SocialPlatform[] = Array.isArray(body.platforms)
    ? body.platforms.filter((p): p is SocialPlatform =>
        allowedPlatforms.includes(p as SocialPlatform),
      )
    : ["instagram_reels", "tiktok", "youtube_shorts"];

  const hashtags = Array.isArray(body.hashtags)
    ? body.hashtags
        .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
        .slice(0, 20)
    : [];

  const contentMode: ContentMode =
    body.contentMode === "creator_brand" ? "creator_brand" : "music";
  const scheduledFor =
    typeof body.scheduledFor === "string" && !Number.isNaN(Date.parse(body.scheduledFor))
      ? new Date(body.scheduledFor)
      : null;

  await ensureSchemaInitialized();
  const [created] = await db
    .insert(socialPosts)
    .values({
      id: randomUUID(),
      userId: authResult.ctx.userId,
      workspaceId: authResult.ctx.workspaceId,
      title,
      contentMode,
      captionEn: typeof body.caption === "string" ? body.caption.trim().slice(0, 2200) : "",
      hashtags,
      platforms: platforms.length > 0 ? platforms : ["instagram_reels"],
      scheduledFor,
      status: "idea",
      reviewStatus: "needs_review",
    })
    .returning();

  // Verify tenant-bound readback
  const [verified] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, created!.id), eq(socialPosts.workspaceId, authResult.ctx.workspaceId)))
    .limit(1);

  recordHttpMetric("/api/v1/posts", "POST", 201);
  return Response.json(
    { data: verified },
    {
      status: 201,
      headers: {
        "X-Request-Id": correlationId,
        "X-RateLimit-Limit": String(authResult.ctx.rateLimit.limit),
        "X-RateLimit-Remaining": String(authResult.ctx.rateLimit.remaining),
      },
    },
  );
}

export const Route = createFileRoute("/api/v1/posts")({
  server: {
    handlers: {
      GET: async ({ request }) => handleV1PostsGet(request),
      POST: async ({ request }) => handleV1PostsPost(request),
    },
  },
});
