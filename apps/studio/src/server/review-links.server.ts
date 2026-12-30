import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ReviewCommentDecision,
  type ReviewCommentRecord,
  type ReviewLinkRecord,
  reviewComments,
  reviewLinks,
  socialPosts,
  workspaces,
} from "@lilsbd/db/schema";
import { dispatchOutboundWebhookEvent } from "./developer-api.server";
import { createNotification } from "./notifications.server";
import { emitWorkspaceEvent } from "./realtime.server";
import { signMediaUrl } from "./security.server";

function signReviewMediaUrl(url: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/socials/media/")) {
    const key = trimmed.slice("/api/socials/media/".length);
    return signMediaUrl(key, 6 * 3600);
  }
  return trimmed;
}

export async function createReviewLink(params: {
  userId: string;
  workspaceId: string;
  postId: string;
  label?: string;
  allowApproval?: boolean;
  expiresInDays?: number;
}): Promise<ReviewLinkRecord> {
  await ensureSchemaInitialized();
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(and(eq(socialPosts.id, params.postId), eq(socialPosts.userId, params.userId)))
    .limit(1);
  if (!post) {
    throw new Error("Post not found");
  }

  const token = randomBytes(18).toString("base64url");
  const expiresInDays = Math.max(1, Math.min(90, Math.round(params.expiresInDays ?? 14)));
  const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000);

  const [created] = await db
    .insert(reviewLinks)
    .values({
      id: randomUUID(),
      token,
      postId: post.id,
      workspaceId: post.workspaceId ?? params.workspaceId,
      createdByUserId: params.userId,
      label: (params.label?.trim() || "Client / Label Review").slice(0, 120),
      allowApproval: params.allowApproval ?? true,
      expiresAt,
    })
    .returning();

  return created!;
}

export async function listWorkspaceReviewLinks(
  userId: string,
  workspaceId: string,
): Promise<Array<ReviewLinkRecord & { postTitle: string; commentCount: number }>> {
  await ensureSchemaInitialized();
  const links = await db
    .select()
    .from(reviewLinks)
    .where(
      and(
        eq(reviewLinks.createdByUserId, userId),
        eq(reviewLinks.workspaceId, workspaceId),
        isNull(reviewLinks.revokedAt),
      ),
    )
    .orderBy(desc(reviewLinks.createdAt))
    .limit(50);

  if (links.length === 0) return [];

  const posts = await db
    .select({ id: socialPosts.id, title: socialPosts.title })
    .from(socialPosts)
    .where(eq(socialPosts.userId, userId));
  const titleByPost = new Map(posts.map((p) => [p.id, p.title]));

  const comments = await db
    .select({ postId: reviewComments.postId })
    .from(reviewComments);
  const countByPost = new Map<string, number>();
  for (const c of comments) {
    countByPost.set(c.postId, (countByPost.get(c.postId) ?? 0) + 1);
  }

  return links.map((link) => ({
    ...link,
    postTitle: titleByPost.get(link.postId) || "Untitled Post",
    commentCount: countByPost.get(link.postId) ?? 0,
  }));
}

export async function revokeReviewLink(userId: string, linkId: string): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .update(reviewLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(reviewLinks.id, linkId), eq(reviewLinks.createdByUserId, userId)));
  return { ok: true };
}

export interface PublicReviewPayload {
  link: {
    id: string;
    label: string;
    allowApproval: boolean;
    expiresAt: string | null;
  };
  workspaceName: string;
  post: {
    id: string;
    title: string;
    caption: string;
    hashtags: string[];
    platforms: string[];
    reviewStatus: string;
    scheduledFor: string | null;
    videoUrl: string | null;
    thumbnailUrl: string | null;
    contentMode: string;
  };
  comments: ReviewCommentRecord[];
}

export async function getPublicReviewByToken(token: string): Promise<PublicReviewPayload | null> {
  await ensureSchemaInitialized();
  const cleanToken = token.trim();
  if (!cleanToken) return null;

  const [link] = await db
    .select()
    .from(reviewLinks)
    .where(eq(reviewLinks.token, cleanToken))
    .limit(1);

  if (!link || link.revokedAt) return null;
  if (link.expiresAt && new Date(link.expiresAt).getTime() < Date.now()) {
    return null;
  }

  const [post] = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.id, link.postId))
    .limit(1);
  if (!post) return null;

  const [ws] = link.workspaceId
    ? await db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, link.workspaceId))
        .limit(1)
    : [];

  const comments = await db
    .select()
    .from(reviewComments)
    .where(eq(reviewComments.postId, post.id))
    .orderBy(desc(reviewComments.createdAt))
    .limit(100);

  return {
    link: {
      id: link.id,
      label: link.label,
      allowApproval: link.allowApproval,
      expiresAt: link.expiresAt ? new Date(link.expiresAt).toISOString() : null,
    },
    workspaceName: ws?.name || "Artist Studio",
    post: {
      id: post.id,
      title: post.title,
      caption: post.captionEn || "",
      hashtags: post.hashtags ?? [],
      platforms: post.platforms ?? [],
      reviewStatus: post.reviewStatus,
      scheduledFor: post.scheduledFor ? new Date(post.scheduledFor).toISOString() : null,
      videoUrl: signReviewMediaUrl(post.videoUrl),
      thumbnailUrl: signReviewMediaUrl(post.thumbnailUrl),
      contentMode: post.contentMode ?? "music",
    },
    comments,
  };
}

export async function submitPublicReviewComment(params: {
  token: string;
  authorName: string;
  body: string;
  timestampSec?: number | null;
  decision?: ReviewCommentDecision;
}): Promise<{ comment: ReviewCommentRecord; reviewStatus: string }> {
  await ensureSchemaInitialized();
  const [link] = await db
    .select()
    .from(reviewLinks)
    .where(eq(reviewLinks.token, params.token.trim()))
    .limit(1);

  if (!link || link.revokedAt) {
    throw new Error("This review link is no longer active.");
  }
  if (link.expiresAt && new Date(link.expiresAt).getTime() < Date.now()) {
    throw new Error("This review link has expired.");
  }

  const [post] = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.id, link.postId))
    .limit(1);
  if (!post) {
    throw new Error("Post not found.");
  }

  const authorName = params.authorName.trim().slice(0, 80) || "Guest Reviewer";
  const body = params.body.trim().slice(0, 1200);
  const decision: ReviewCommentDecision =
    params.decision && (params.decision === "approved" || params.decision === "changes_requested")
      ? link.allowApproval
        ? params.decision
        : "comment"
      : "comment";

  if (!body && decision === "comment") {
    throw new Error("Write a note before submitting feedback.");
  }

  const safeTimestamp =
    typeof params.timestampSec === "number" &&
    Number.isFinite(params.timestampSec) &&
    params.timestampSec >= 0
      ? Number(params.timestampSec.toFixed(2))
      : null;

  const [comment] = await db
    .insert(reviewComments)
    .values({
      id: randomUUID(),
      postId: post.id,
      reviewLinkId: link.id,
      authorName,
      authorRole: "external_reviewer",
      timestampSec: safeTimestamp,
      body:
        body ||
        (decision === "approved" ? "Approved for publishing." : "Requested edits before publishing."),
      decision,
    })
    .returning();

  let nextReviewStatus = post.reviewStatus;
  if (decision === "approved" && post.status !== "posted") {
    nextReviewStatus = "approved";
    await db
      .update(socialPosts)
      .set({ reviewStatus: "approved", updatedAt: new Date() })
      .where(eq(socialPosts.id, post.id));
  } else if (decision === "changes_requested" && post.status !== "posted") {
    nextReviewStatus = "needs_review";
    await db
      .update(socialPosts)
      .set({ reviewStatus: "needs_review", autoPublish: false, updatedAt: new Date() })
      .where(eq(socialPosts.id, post.id));
  }

  emitWorkspaceEvent({
    type: "post.updated",
    userId: post.userId,
    workspaceId: post.workspaceId,
    payload: { postId: post.id, reviewStatus: nextReviewStatus, decision },
  });

  const tsTag =
    safeTimestamp !== null
      ? ` @${Math.floor(safeTimestamp / 60)}:${String(Math.floor(safeTimestamp % 60)).padStart(2, "0")}`
      : "";
  await createNotification({
    userId: post.userId,
    workspaceId: post.workspaceId,
    category: decision === "approved" ? "approval" : "review_comment",
    title:
      decision === "approved"
        ? `${authorName} approved "${post.title}"`
        : decision === "changes_requested"
          ? `${authorName} requested edits on "${post.title}"`
          : `${authorName} commented on "${post.title}"${tsTag}`,
    body: comment!.body.slice(0, 220),
    href:
      decision === "approved"
        ? `/socials/queue?postId=${encodeURIComponent(post.id)}`
        : `/socials?postId=${encodeURIComponent(post.id)}`,
    metadata: { postId: post.id, commentId: comment!.id, timestampSec: safeTimestamp },
  }).catch(() => {});

  void dispatchOutboundWebhookEvent({
    workspaceId: post.workspaceId,
    eventType: decision === "approved" ? "post.approved" : "review.commented",
    data: {
      postId: post.id,
      commentId: comment!.id,
      authorName,
      decision,
      timestampSec: safeTimestamp,
    },
  }).catch(() => {});

  return { comment: comment!, reviewStatus: nextReviewStatus };
}
