import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistCatalogItems,
  artistProfiles,
  backgroundJobs,
  type ContentMode,
  type OrganizationKind,
  type OrganizationRecord,
  organizations,
  type PlanTier,
  releaseCampaigns,
  socialBrollClips,
  socialConnections,
  socialPosts,
  socialRawClips,
  type WorkspaceKind,
  type WorkspaceMembershipRecord,
  workspaceMemberships,
  type WorkspaceRecord,
  workspaces,
} from "@lilsbd/db/schema";
import {
  getMonthlyUsageSummary,
  getPlanEntitlements,
  isPlatformAdminEmail,
  type MonthlyUsageSummary,
  type PlanEntitlements,
  recordAuditLog,
  resolveDefaultPlanForUser,
} from "./entitlements.server";

export const WORKSPACE_COOKIE_NAME = "studio_workspace_id";

function slugifyWorkspaceName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return base || "artist";
}

export function readActiveWorkspaceCookie(headers: Headers | Record<string, string | undefined>): string | null {
  const cookieHeader =
    headers instanceof Headers
      ? headers.get("cookie")
      : headers.cookie ?? headers.Cookie ?? null;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key !== WORKSPACE_COOKIE_NAME) continue;
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (/^[a-zA-Z0-9_-]{4,80}$/.test(val)) {
      return val;
    }
  }
  return null;
}

export function buildWorkspaceCookieHeader(workspaceId: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${WORKSPACE_COOKIE_NAME}=${encodeURIComponent(workspaceId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}${secure}`;
}

export interface WorkspaceSummaryItem {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  kind: WorkspaceKind;
  primaryGenre: string;
  defaultContentMode: ContentMode;
  role: WorkspaceMembershipRecord["role"];
  isPersonalDefault: boolean;
}

export interface ActiveWorkspaceContext {
  organization: OrganizationRecord;
  workspace: WorkspaceRecord;
  membership: WorkspaceMembershipRecord;
  allWorkspaces: WorkspaceSummaryItem[];
  entitlements: PlanEntitlements;
  usage: MonthlyUsageSummary;
  isPlatformAdmin: boolean;
}

async function backfillLegacyRowsToWorkspace(userId: string, workspaceId: string): Promise<void> {
  await Promise.all([
    db
      .update(artistProfiles)
      .set({ workspaceId })
      .where(and(eq(artistProfiles.userId, userId), isNull(artistProfiles.workspaceId))),
    db
      .update(socialConnections)
      .set({ workspaceId })
      .where(and(eq(socialConnections.userId, userId), isNull(socialConnections.workspaceId))),
    db
      .update(artistCatalogItems)
      .set({ workspaceId })
      .where(and(eq(artistCatalogItems.userId, userId), isNull(artistCatalogItems.workspaceId))),
    db
      .update(releaseCampaigns)
      .set({ workspaceId })
      .where(and(eq(releaseCampaigns.userId, userId), isNull(releaseCampaigns.workspaceId))),
    db
      .update(socialPosts)
      .set({ workspaceId })
      .where(and(eq(socialPosts.userId, userId), isNull(socialPosts.workspaceId))),
    db
      .update(socialRawClips)
      .set({ workspaceId })
      .where(and(eq(socialRawClips.userId, userId), isNull(socialRawClips.workspaceId))),
    db
      .update(socialBrollClips)
      .set({ workspaceId })
      .where(and(eq(socialBrollClips.userId, userId), isNull(socialBrollClips.workspaceId))),
    db
      .update(backgroundJobs)
      .set({ workspaceId })
      .where(and(eq(backgroundJobs.userId, userId), isNull(backgroundJobs.workspaceId))),
  ]);
}

/**
 * Ensures the user has an organization, a personal default workspace, a membership,
 * and an artist profile for the active workspace. Also seamlessly backfills legacy
 * single-user rows into the personal default workspace on first load.
 */
export async function ensureWorkspaceContext(
  userId: string,
  userInfo?: { name?: string | null; email?: string | null },
  requestedWorkspaceId?: string | null,
): Promise<ActiveWorkspaceContext> {
  await ensureSchemaInitialized();

  const existingMemberships = await db
    .select({
      membership: workspaceMemberships,
      workspace: workspaces,
    })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.id))
    .where(eq(workspaceMemberships.userId, userId))
    .orderBy(asc(workspaces.createdAt));

  let activeWorkspace: WorkspaceRecord;
  let activeMembership: WorkspaceMembershipRecord;
  let membershipsList = existingMemberships;

  if (existingMemberships.length === 0) {
    // Check if user already had a legacy profile so we preserve their stageName/genre
    const legacyProfileRows = await db
      .select()
      .from(artistProfiles)
      .where(eq(artistProfiles.userId, userId))
      .limit(1);
    const legacyProfile = legacyProfileRows[0];

    const displayName =
      legacyProfile?.stageName?.trim() || userInfo?.name?.trim() || "New Artist";
    const defaultPlan = resolveDefaultPlanForUser(userInfo?.email);
    const orgId = `org-${userId}`;
    const wsId = `ws-${userId}`;
    const memId = `mem-${wsId}-${userId}`;
    const userSlugHash = createHash("sha256").update(userId).digest("hex").slice(0, 10);
    const orgSlug = `${slugifyWorkspaceName(displayName)}-${userSlugHash}`;

    const existingOrg = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);

    if (existingOrg.length === 0) {
      await db
        .insert(organizations)
        .values({
          id: orgId,
          name: displayName,
          slug: orgSlug,
          kind: "solo_artist",
          ownerUserId: userId,
          planTier: defaultPlan,
          subscriptionStatus: "active",
        })
        .onConflictDoNothing();
    }

    const existingWs = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, wsId))
      .limit(1);

    if (existingWs.length === 0) {
      await db
        .insert(workspaces)
        .values({
          id: wsId,
          organizationId: orgId,
          ownerUserId: userId,
          name: displayName,
          slug: slugifyWorkspaceName(displayName),
          kind: "artist",
          primaryGenre: legacyProfile?.genre?.trim() || "Electronic / Pop",
          brandVoice: legacyProfile?.brandVoice ?? "",
          defaultContentMode: legacyProfile?.defaultContentMode ?? "music",
          isPersonalDefault: true,
        })
        .onConflictDoNothing();
    }

    await db
      .insert(workspaceMemberships)
      .values({
        id: memId,
        workspaceId: wsId,
        userId,
        role: "owner",
      })
      .onConflictDoNothing();

    // Ensure a profile exists for this default workspace
    const entitlements = getPlanEntitlements(defaultPlan);
    if (!legacyProfile) {
      await db
        .insert(artistProfiles)
        .values({
          id: `profile-${wsId}`,
          userId,
          workspaceId: wsId,
          stageName: displayName,
          genre: "Electronic / Pop",
          tagline: "",
          brandVoice: "",
          defaultContentMode: "music",
          primaryLanguage: "en",
          defaultBioLink: "",
          weeklyPostTarget: 5,
          targetPlatforms: ["instagram_reels", "tiktok", "youtube_shorts"],
          timezone: "UTC",
          storageCapGb: Math.min(8, entitlements.maxStorageCapGb),
        })
        .onConflictDoNothing();
    }

    // Backfill all legacy rows belonging to this user into their default workspace
    await backfillLegacyRowsToWorkspace(userId, wsId);

    membershipsList = await db
      .select({
        membership: workspaceMemberships,
        workspace: workspaces,
      })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaceMemberships.workspaceId, workspaces.id))
      .where(eq(workspaceMemberships.userId, userId))
      .orderBy(asc(workspaces.createdAt));
  }

  const chosen =
    (requestedWorkspaceId
      ? membershipsList.find((m) => m.workspace.id === requestedWorkspaceId)
      : undefined) ??
    membershipsList.find((m) => m.workspace.isPersonalDefault) ??
    membershipsList[0]!;

  activeWorkspace = chosen.workspace;
  activeMembership = chosen.membership;

  // Ensure the active workspace has an artist_profiles row
  const activeProfileRows = await db
    .select({ id: artistProfiles.id })
    .from(artistProfiles)
    .where(eq(artistProfiles.workspaceId, activeWorkspace.id))
    .limit(1);

  const orgRows = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, activeWorkspace.organizationId))
    .limit(1);

  const organization = orgRows[0]!;
  const entitlements = getPlanEntitlements(organization.planTier);

  if (activeProfileRows.length === 0) {
    await db
      .insert(artistProfiles)
      .values({
        id: `profile-${activeWorkspace.id}`,
        userId,
        workspaceId: activeWorkspace.id,
        stageName: activeWorkspace.name,
        genre: activeWorkspace.primaryGenre || "Electronic / Pop",
        tagline: "",
        brandVoice: activeWorkspace.brandVoice || "",
        defaultContentMode: activeWorkspace.defaultContentMode || "music",
        primaryLanguage: "en",
        defaultBioLink: "",
        weeklyPostTarget: 5,
        targetPlatforms: ["instagram_reels", "tiktok", "youtube_shorts"],
        timezone: "UTC",
        storageCapGb: Math.min(8, entitlements.maxStorageCapGb),
      })
      .onConflictDoNothing();
  }

  // If this is the personal default workspace, also catch any late-arriving legacy null rows
  if (activeWorkspace.isPersonalDefault) {
    await backfillLegacyRowsToWorkspace(userId, activeWorkspace.id);
  }

  const usage = await getMonthlyUsageSummary(organization.id);

  return {
    organization,
    workspace: activeWorkspace,
    membership: activeMembership,
    allWorkspaces: membershipsList.map((m) => ({
      id: m.workspace.id,
      organizationId: m.workspace.organizationId,
      name: m.workspace.name,
      slug: m.workspace.slug,
      kind: m.workspace.kind,
      primaryGenre: m.workspace.primaryGenre,
      defaultContentMode: m.workspace.defaultContentMode,
      role: m.membership.role,
      isPersonalDefault: m.workspace.isPersonalDefault,
    })),
    entitlements,
    usage,
    isPlatformAdmin: isPlatformAdminEmail(userInfo?.email),
  };
}

export async function createWorkspaceForUser(params: {
  userId: string;
  userInfo?: { name?: string | null; email?: string | null };
  name: string;
  kind?: WorkspaceKind;
  primaryGenre?: string;
  brandVoice?: string;
  defaultContentMode?: ContentMode;
  defaultBioLink?: string;
  organizationKind?: OrganizationKind;
}): Promise<{ workspace: WorkspaceRecord; organization: OrganizationRecord }> {
  const ctx = await ensureWorkspaceContext(params.userId, params.userInfo);
  const existingOrgWorkspaces = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.organizationId, ctx.organization.id));

  if (existingOrgWorkspaces.length >= ctx.entitlements.maxWorkspaces) {
    throw new Error(
      `QUOTA_EXCEEDED: Your ${ctx.entitlements.label} plan allows up to ${ctx.entitlements.maxWorkspaces} artist workspace${ctx.entitlements.maxWorkspaces === 1 ? "" : "s"}. Upgrade to Label & Roster to manage multiple artists.`,
    );
  }

  const trimmedName = params.name.trim();
  if (!trimmedName) {
    throw new Error("Workspace name is required.");
  }

  const wsId = `ws-${randomUUID().slice(0, 12)}`;
  const slug = `${slugifyWorkspaceName(trimmedName)}-${wsId.slice(-4)}`;
  const kind: WorkspaceKind = params.kind ?? "artist";
  const primaryGenre = params.primaryGenre?.trim() || "Electronic / Pop";
  const brandVoice = params.brandVoice?.trim() || "";
  const defaultContentMode: ContentMode = params.defaultContentMode ?? "music";

  await db.insert(workspaces).values({
    id: wsId,
    organizationId: ctx.organization.id,
    ownerUserId: params.userId,
    name: trimmedName,
    slug,
    kind,
    primaryGenre,
    brandVoice,
    defaultContentMode,
    isPersonalDefault: false,
  });

  await db.insert(workspaceMemberships).values({
    id: `mem-${wsId}-${params.userId}`,
    workspaceId: wsId,
    userId: params.userId,
    role: "owner",
  });

  await db.insert(artistProfiles).values({
    id: `profile-${wsId}`,
    userId: params.userId,
    workspaceId: wsId,
    stageName: trimmedName,
    genre: primaryGenre,
    tagline: "",
    brandVoice,
    defaultContentMode,
    primaryLanguage: "en",
    defaultBioLink: params.defaultBioLink?.trim() || "",
    weeklyPostTarget: 5,
    targetPlatforms: ["instagram_reels", "tiktok", "youtube_shorts"],
    timezone: "UTC",
    storageCapGb: Math.min(8, ctx.entitlements.maxStorageCapGb),
  });

  // Automatically upgrade solo_artist org to label when a 2nd workspace is created
  const nextOrgKind =
    params.organizationKind ??
    (ctx.organization.kind === "solo_artist" ? "label" : ctx.organization.kind);
  if (nextOrgKind !== ctx.organization.kind) {
    await db
      .update(organizations)
      .set({ kind: nextOrgKind, updatedAt: new Date() })
      .where(eq(organizations.id, ctx.organization.id));
  }

  await recordAuditLog({
    organizationId: ctx.organization.id,
    workspaceId: wsId,
    actorUserId: params.userId,
    action: "workspace.created",
    resourceType: "workspace",
    resourceId: wsId,
    metadata: { name: trimmedName, kind, primaryGenre },
  });

  const [createdWs, updatedOrg] = await Promise.all([
    db.select().from(workspaces).where(eq(workspaces.id, wsId)).limit(1),
    db.select().from(organizations).where(eq(organizations.id, ctx.organization.id)).limit(1),
  ]);

  return {
    workspace: createdWs[0]!,
    organization: updatedOrg[0]!,
  };
}

export async function updateOrganizationPlanForTestingOrBilling(params: {
  organizationId: string;
  planTier: PlanTier;
  actorUserId?: string | null;
}): Promise<void> {
  await ensureSchemaInitialized();
  await db
    .update(organizations)
    .set({
      planTier: params.planTier,
      updatedAt: new Date(),
    })
    .where(eq(organizations.id, params.organizationId));

  await recordAuditLog({
    organizationId: params.organizationId,
    actorUserId: params.actorUserId ?? null,
    action: "organization.plan_updated",
    resourceType: "organization",
    resourceId: params.organizationId,
    metadata: { planTier: params.planTier },
  });
}
