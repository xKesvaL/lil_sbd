import { desc, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  type AuditLogRecord,
  auditLogs,
  organizations,
  socialBrollClips,
  socialConnections,
  socialPosts,
  usageEvents,
  workspaces,
} from "@lilsbd/db/schema";
import { recordAuditLog } from "./entitlements.server";

export async function listWorkspaceAuditLogs(
  workspaceId: string,
  limit = 100,
): Promise<AuditLogRecord[]> {
  await ensureSchemaInitialized();
  return db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.workspaceId, workspaceId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);
}

/**
 * Generates a GDPR Article 20 / SOC 2 compliant workspace data & audit export bundle.
 * Strictly strips all OAuth tokens, webhook secrets, and API key hashes.
 */
export async function exportWorkspaceComplianceBundle(params: {
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
}) {
  await ensureSchemaInitialized();
  const [orgRows, wsRows, profileRows, posts, catalog, vault, connections, usage, audits] =
    await Promise.all([
      db.select().from(organizations).where(eq(organizations.id, params.organizationId)).limit(1),
      db.select().from(workspaces).where(eq(workspaces.id, params.workspaceId)).limit(1),
      db.select().from(artistProfiles).where(eq(artistProfiles.workspaceId, params.workspaceId)).limit(1),
      db.select().from(socialPosts).where(eq(socialPosts.workspaceId, params.workspaceId)).limit(500),
      db
        .select()
        .from(artistCatalogItems)
        .where(eq(artistCatalogItems.workspaceId, params.workspaceId))
        .limit(200),
      db
        .select()
        .from(socialBrollClips)
        .where(eq(socialBrollClips.workspaceId, params.workspaceId))
        .limit(500),
      db
        .select({
          id: socialConnections.id,
          platform: socialConnections.platform,
          accountName: socialConnections.accountName,
          externalAccountId: socialConnections.externalAccountId,
          tokenExpiresAt: socialConnections.tokenExpiresAt,
          createdAt: socialConnections.createdAt,
        })
        .from(socialConnections)
        .where(eq(socialConnections.workspaceId, params.workspaceId)),
      db
        .select()
        .from(usageEvents)
        .where(eq(usageEvents.workspaceId, params.workspaceId))
        .orderBy(desc(usageEvents.createdAt))
        .limit(500),
      listWorkspaceAuditLogs(params.workspaceId, 250),
    ]);

  await recordAuditLog({
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    actorUserId: params.actorUserId,
    action: "compliance.bundle_exported",
    resourceType: "workspace",
    resourceId: params.workspaceId,
    metadata: {
      postsCount: posts.length,
      catalogCount: catalog.length,
      auditLogsCount: audits.length,
    },
  });

  const org = orgRows[0];
  const profile = profileRows[0];
  return {
    schemaVersion: "1.0",
    exportedAt: new Date().toISOString(),
    organization: org
      ? {
          id: org.id,
          name: org.name,
          slug: org.slug,
          kind: org.kind,
          planTier: org.planTier,
          subscriptionStatus: org.subscriptionStatus,
          createdAt: org.createdAt,
        }
      : null,
    workspace: wsRows[0] ?? null,
    profile: profile
      ? {
          stageName: profile.stageName,
          genre: profile.genre,
          tagline: profile.tagline,
          brandVoice: profile.brandVoice,
          defaultContentMode: profile.defaultContentMode,
          timezone: profile.timezone,
          cadenceDays: profile.cadenceDays,
          cadenceTime: profile.cadenceTime,
        }
      : null,
    connectedAccounts: connections,
    catalogItems: catalog,
    posts,
    vaultClips: vault,
    usageEvents: usage,
    auditTrail: audits,
  };
}
