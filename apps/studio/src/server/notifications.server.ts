import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type JsonRecord,
  type NotificationCategory,
  type NotificationRecord,
  notifications,
} from "@lilsbd/db/schema";
import { emitWorkspaceEvent } from "./realtime.server";

export async function createNotification(input: {
  userId: string;
  workspaceId?: string | null;
  category: NotificationCategory;
  title: string;
  body?: string;
  href?: string | null;
  metadata?: JsonRecord | null;
}): Promise<NotificationRecord> {
  await ensureSchemaInitialized();
  const [created] = await db
    .insert(notifications)
    .values({
      id: randomUUID(),
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
      category: input.category,
      title: input.title.trim().slice(0, 180),
      body: (input.body ?? "").trim().slice(0, 500),
      href: input.href ?? null,
      metadata: input.metadata ?? null,
    })
    .returning();

  const record = created!;
  emitWorkspaceEvent({
    type: "notification.new",
    userId: input.userId,
    workspaceId: input.workspaceId ?? null,
    payload: {
      id: record.id,
      category: record.category,
      title: record.title,
      body: record.body,
      href: record.href,
    },
  });
  return record;
}

export async function listWorkspaceNotifications(
  userId: string,
  workspaceId?: string | null,
  limit = 25,
): Promise<{ items: NotificationRecord[]; unreadCount: number }> {
  await ensureSchemaInitialized();
  const items = await db
    .select()
    .from(notifications)
    .where(
      workspaceId
        ? and(eq(notifications.userId, userId), eq(notifications.workspaceId, workspaceId))
        : eq(notifications.userId, userId),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(limit);

  const unreadCount = items.filter((n) => !n.readAt).length;
  return { items, unreadCount };
}

export async function markNotificationRead(
  userId: string,
  notificationId: string,
): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)));
  return { ok: true };
}

export async function markAllNotificationsRead(
  userId: string,
  workspaceId?: string | null,
): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.userId, userId),
        ...(workspaceId ? [eq(notifications.workspaceId, workspaceId)] : []),
        isNull(notifications.readAt),
      ),
    );
  return { ok: true };
}
