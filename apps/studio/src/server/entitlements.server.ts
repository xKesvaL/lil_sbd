import { randomUUID } from "node:crypto";
import { and, eq, gte, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  auditLogs,
  type JsonRecord,
  type PlanTier,
  usageEvents,
  type UsageEventType,
} from "@lilsbd/db/schema";
import { normalizeGeminiModelId } from "./ai-provider.server";

export interface PlanEntitlements {
  tier: PlanTier;
  label: string;
  tagline: string;
  monthlyPriceUsd: number;
  maxWorkspaces: number;
  maxSocialConnections: number;
  maxStorageCapGb: number;
  monthlyRenders: number;
  monthlyAiDirections: number;
  allowFullAutopilot: boolean;
  allowCustomAiModel: boolean;
  watermarkFree: boolean;
  allowedGeminiModels: string[];
}

export const PLAN_CATALOG: Record<PlanTier, PlanEntitlements> = {
  free: {
    tier: "free",
    label: "Starter Free",
    tagline: "1 artist workspace · 2 social channels · 10 renders/mo",
    monthlyPriceUsd: 0,
    maxWorkspaces: 1,
    maxSocialConnections: 2,
    maxStorageCapGb: 2,
    monthlyRenders: 10,
    monthlyAiDirections: 25,
    allowFullAutopilot: false,
    allowCustomAiModel: false,
    watermarkFree: false,
    allowedGeminiModels: [
      "gemini-helium",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-2.0-flash",
    ],
  },
  creator_pro: {
    tier: "creator_pro",
    label: "Creator Pro",
    tagline: "2 workspaces · 6 channels · Full Autopilot · 50 GB",
    monthlyPriceUsd: 29,
    maxWorkspaces: 2,
    maxSocialConnections: 6,
    maxStorageCapGb: 50,
    monthlyRenders: 100,
    monthlyAiDirections: 250,
    allowFullAutopilot: true,
    allowCustomAiModel: true,
    watermarkFree: true,
    allowedGeminiModels: [
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-4-neon",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-2.5-pro",
      "gemini-2.0-flash",
    ],
  },
  label_studio: {
    tier: "label_studio",
    label: "Label & Roster",
    tagline: "15 artist workspaces · 500 GB · 1,000 renders/mo · Team roles",
    monthlyPriceUsd: 99,
    maxWorkspaces: 15,
    maxSocialConnections: 50,
    maxStorageCapGb: 500,
    monthlyRenders: 1000,
    monthlyAiDirections: 2500,
    allowFullAutopilot: true,
    allowCustomAiModel: true,
    watermarkFree: true,
    allowedGeminiModels: ["*"],
  },
  enterprise: {
    tier: "enterprise",
    label: "Enterprise",
    tagline: "100 artist workspaces · 2 TB · Dedicated render capacity",
    monthlyPriceUsd: 299,
    maxWorkspaces: 100,
    maxSocialConnections: 500,
    maxStorageCapGb: 2000,
    monthlyRenders: 10000,
    monthlyAiDirections: 25000,
    allowFullAutopilot: true,
    allowCustomAiModel: true,
    watermarkFree: true,
    allowedGeminiModels: ["*"],
  },
};

export function getPlanEntitlements(tier?: PlanTier | string | null): PlanEntitlements {
  if (tier && tier in PLAN_CATALOG) {
    return PLAN_CATALOG[tier as PlanTier];
  }
  return PLAN_CATALOG.free;
}

export function isPlatformAdminEmail(email?: string | null): boolean {
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!adminEmail) {
    return process.env.NODE_ENV !== "production" && !process.env.VITEST;
  }
  return Boolean(email && email.trim().toLowerCase() === adminEmail);
}

export function resolveDefaultPlanForUser(email?: string | null): PlanTier {
  if (isPlatformAdminEmail(email)) {
    return "label_studio";
  }
  const envDefault = process.env.STUDIO_DEFAULT_PLAN?.trim();
  if (envDefault && envDefault in PLAN_CATALOG) {
    return envDefault as PlanTier;
  }
  return process.env.NODE_ENV === "production" ? "free" : "creator_pro";
}

export function clampStorageCapToPlan(requestedGb: number, tier: PlanTier): number {
  const entitlements = getPlanEntitlements(tier);
  const rounded = Math.max(1, Math.round(requestedGb));
  return Math.min(entitlements.maxStorageCapGb, rounded);
}

export function isModelAllowedForPlan(model: string, tier: PlanTier): boolean {
  const normalized = normalizeGeminiModelId(model);
  if (!normalized) return true;
  const entitlements = getPlanEntitlements(tier);
  if (entitlements.allowedGeminiModels.includes("*")) return true;
  return entitlements.allowedGeminiModels.includes(normalized);
}

export interface MonthlyUsageSummary {
  periodStart: string;
  rendersUsed: number;
  aiDirectionsUsed: number;
  aiTokensUsed: number;
  publishesUsed: number;
  audioAnalysesUsed: number;
}

export function getUtcMonthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

export async function getMonthlyUsageSummary(
  organizationId: string,
  now = new Date(),
): Promise<MonthlyUsageSummary> {
  await ensureSchemaInitialized();
  const periodStart = getUtcMonthStart(now);

  const rows = await db
    .select({
      eventType: usageEvents.eventType,
      totalQty: sql<number>`coalesce(sum(${usageEvents.quantity}), 0)`,
    })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.organizationId, organizationId),
        gte(usageEvents.createdAt, periodStart),
      ),
    )
    .groupBy(usageEvents.eventType);

  let rendersUsed = 0;
  let aiDirectionsUsed = 0;
  let aiTokensUsed = 0;
  let publishesUsed = 0;
  let audioAnalysesUsed = 0;

  for (const row of rows) {
    const qty = Number(row.totalQty) || 0;
    if (row.eventType === "render_video") rendersUsed += qty;
    else if (row.eventType === "ai_direct" || row.eventType === "ai_copy_reroll") {
      aiDirectionsUsed += qty;
    } else if (row.eventType === "publish_post") publishesUsed += qty;
    else if (row.eventType === "audio_analyze") audioAnalysesUsed += qty;
  }

  // Also sum token counts stored in usage_events metadata for FinOps visibility
  const tokenRows = await db
    .select({
      totalTokens: sql<number>`coalesce(sum(coalesce((${usageEvents.metadata}->>'totalTokens')::double precision, 0)), 0)`,
    })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.organizationId, organizationId),
        gte(usageEvents.createdAt, periodStart),
      ),
    );

  aiTokensUsed = Math.round(Number(tokenRows[0]?.totalTokens) || 0);

  return {
    periodStart: periodStart.toISOString(),
    rendersUsed: Math.round(rendersUsed),
    aiDirectionsUsed: Math.round(aiDirectionsUsed),
    aiTokensUsed,
    publishesUsed: Math.round(publishesUsed),
    audioAnalysesUsed: Math.round(audioAnalysesUsed),
  };
}

export async function assertMonthlyQuota(params: {
  organizationId: string;
  planTier: PlanTier;
  eventType: "render_video" | "ai_direct";
  requestedQty?: number;
}): Promise<void> {
  const requested = Math.max(1, params.requestedQty ?? 1);
  const entitlements = getPlanEntitlements(params.planTier);
  const usage = await getMonthlyUsageSummary(params.organizationId);

  if (params.eventType === "render_video") {
    if (usage.rendersUsed + requested > entitlements.monthlyRenders) {
      throw new Error(
        `QUOTA_EXCEEDED: Monthly render limit reached (${usage.rendersUsed}/${entitlements.monthlyRenders} on ${entitlements.label}). Upgrade your plan for higher render capacity.`,
      );
    }
  } else if (params.eventType === "ai_direct") {
    if (usage.aiDirectionsUsed + requested > entitlements.monthlyAiDirections) {
      throw new Error(
        `QUOTA_EXCEEDED: Monthly AI Director limit reached (${usage.aiDirectionsUsed}/${entitlements.monthlyAiDirections} on ${entitlements.label}). Upgrade your plan for more AI credits.`,
      );
    }
  }
}

export async function recordUsageEvent(params: {
  organizationId?: string | null;
  workspaceId?: string | null;
  userId: string;
  eventType: UsageEventType;
  quantity?: number;
  unit?: string;
  metadata?: JsonRecord;
}): Promise<void> {
  await ensureSchemaInitialized();
  try {
    await db.insert(usageEvents).values({
      id: `usg-${randomUUID()}`,
      organizationId: params.organizationId ?? null,
      workspaceId: params.workspaceId ?? null,
      userId: params.userId,
      eventType: params.eventType,
      quantity: params.quantity ?? 1,
      unit: params.unit ?? "count",
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.warn("[UsageMeter] Failed to record usage event:", err);
  }
}

export async function recordAuditLog(params: {
  organizationId?: string | null;
  workspaceId?: string | null;
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: JsonRecord;
}): Promise<void> {
  await ensureSchemaInitialized();
  try {
    await db.insert(auditLogs).values({
      id: `aud-${randomUUID()}`,
      organizationId: params.organizationId ?? null,
      workspaceId: params.workspaceId ?? null,
      actorUserId: params.actorUserId ?? null,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.warn("[AuditLog] Failed to record audit log:", err);
  }
}
