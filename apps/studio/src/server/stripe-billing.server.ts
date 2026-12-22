import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { organizations, type PlanTier, type SubscriptionStatus } from "@lilsbd/db/schema";
import { recordAuditLog } from "./entitlements.server";
import { logStructuredEvent } from "./observability.server";

export type PaidPlanTier = Exclude<PlanTier, "free" | "enterprise">;

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

export function resolveStripePriceIdForPlan(planTier: PaidPlanTier): string | null {
  if (planTier === "creator_pro") {
    return process.env.STRIPE_PRICE_CREATOR_PRO?.trim() || null;
  }
  if (planTier === "label_studio") {
    return process.env.STRIPE_PRICE_LABEL_STUDIO?.trim() || null;
  }
  return null;
}

export function resolvePlanForStripePriceId(priceId: string | null | undefined): PlanTier | null {
  const clean = priceId?.trim();
  if (!clean) return null;
  if (clean === process.env.STRIPE_PRICE_CREATOR_PRO?.trim()) return "creator_pro";
  if (clean === process.env.STRIPE_PRICE_LABEL_STUDIO?.trim()) return "label_studio";
  return null;
}

function getStripeApiKey(): string {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) {
    throw new Error("Stripe billing is not configured on this server (STRIPE_SECRET_KEY missing).");
  }
  return key;
}

function getStudioBaseUrl(): string {
  return (
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "http://localhost:3001"
  ).replace(/\/$/, "");
}

export async function createStripeCheckoutSession(params: {
  organizationId: string;
  userId: string;
  userEmail: string;
  planTier: PaidPlanTier;
  stripeCustomerId?: string | null;
}): Promise<{ checkoutUrl: string; sessionId: string }> {
  const apiKey = getStripeApiKey();
  const priceId = resolveStripePriceIdForPlan(params.planTier);
  if (!priceId) {
    throw new Error(
      `Stripe Price ID is not configured for plan "${params.planTier}". Set STRIPE_PRICE_${params.planTier.toUpperCase()}.`,
    );
  }

  const baseUrl = getStudioBaseUrl();
  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    success_url: `${baseUrl}/socials/settings?section=system&billing=success`,
    cancel_url: `${baseUrl}/socials/settings?section=system&billing=canceled`,
    client_reference_id: params.organizationId,
    "metadata[organizationId]": params.organizationId,
    "metadata[planTier]": params.planTier,
    "metadata[userId]": params.userId,
    "subscription_data[metadata][organizationId]": params.organizationId,
    "subscription_data[metadata][planTier]": params.planTier,
  });

  if (params.stripeCustomerId?.trim()) {
    form.set("customer", params.stripeCustomerId.trim());
  } else if (params.userEmail?.trim()) {
    form.set("customer_email", params.userEmail.trim());
  }

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const json = (await res.json()) as {
    id?: string;
    url?: string;
    error?: { message?: string };
  };
  if (!res.ok || !json.url || !json.id) {
    throw new Error(json.error?.message || `Stripe Checkout failed (${res.status})`);
  }

  return { checkoutUrl: json.url, sessionId: json.id };
}

export async function createStripeBillingPortalSession(params: {
  stripeCustomerId: string;
}): Promise<{ portalUrl: string }> {
  const apiKey = getStripeApiKey();
  const baseUrl = getStudioBaseUrl();

  const form = new URLSearchParams({
    customer: params.stripeCustomerId,
    return_url: `${baseUrl}/socials/settings?section=system`,
  });

  const res = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  const json = (await res.json()) as { url?: string; error?: { message?: string } };
  if (!res.ok || !json.url) {
    throw new Error(json.error?.message || `Stripe Billing Portal failed (${res.status})`);
  }
  return { portalUrl: json.url };
}

/**
 * Verifies a Stripe `Stripe-Signature` header (`t=<unix>,v1=<hmac_hex>`) with
 * constant-time comparison and a 5-minute replay tolerance window.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || "",
  options?: { toleranceSec?: number; nowSec?: number },
): boolean {
  if (!signatureHeader || !webhookSecret) return false;

  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v) {
      const parsed = Number(v);
      if (Number.isFinite(parsed)) timestamp = parsed;
    } else if (k === "v1" && v) {
      signatures.push(v);
    }
  }
  if (timestamp === null || signatures.length === 0) return false;

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = options?.toleranceSec ?? 300;
  if (Math.abs(nowSec - timestamp) > toleranceSec) return false;

  const expected = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");

  for (const sig of signatures) {
    if (!/^[a-f0-9]{64}$/i.test(sig)) continue;
    const providedBuf = Buffer.from(sig, "hex");
    if (providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export interface StripeWebhookEvent {
  id?: string;
  type: string;
  data?: {
    object?: {
      id?: string;
      customer?: string;
      subscription?: string;
      status?: string;
      client_reference_id?: string;
      current_period_end?: number;
      metadata?: Record<string, string | undefined>;
      items?: {
        data?: Array<{ price?: { id?: string } }>;
      };
    };
  };
}

function mapStripeSubscriptionStatus(status?: string): SubscriptionStatus {
  if (status === "trialing") return "trialing";
  if (status === "past_due" || status === "unpaid") return "past_due";
  if (status === "canceled" || status === "incomplete_expired") return "canceled";
  return "active";
}

export async function handleStripeWebhookEvent(
  event: StripeWebhookEvent,
): Promise<{ handled: boolean; organizationId?: string; planTier?: PlanTier }> {
  await ensureSchemaInitialized();
  const obj = event.data?.object;
  if (!obj) return { handled: false };

  let orgId = obj.metadata?.organizationId || obj.client_reference_id || null;
  const customerId = typeof obj.customer === "string" ? obj.customer : null;

  if (!orgId && customerId) {
    const [byCustomer] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.stripeCustomerId, customerId))
      .limit(1);
    orgId = byCustomer?.id ?? null;
  }

  if (!orgId) {
    return { handled: false };
  }

  const now = new Date();
  if (event.type === "checkout.session.completed") {
    const planTier = (obj.metadata?.planTier as PlanTier | undefined) || "creator_pro";
    await db
      .update(organizations)
      .set({
        planTier,
        subscriptionStatus: "active",
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(typeof obj.subscription === "string"
          ? { stripeSubscriptionId: obj.subscription }
          : {}),
        updatedAt: now,
      })
      .where(eq(organizations.id, orgId));

    await recordAuditLog({
      organizationId: orgId,
      action: "billing.subscription_activated",
      resourceType: "organization",
      resourceId: orgId,
      metadata: { planTier, stripeEventId: event.id ?? null },
    });
    logStructuredEvent("info", "billing.checkout_completed", {
      meta: { organizationId: orgId, planTier },
    });
    return { handled: true, organizationId: orgId, planTier };
  }

  if (
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.created"
  ) {
    const priceId = obj.items?.data?.[0]?.price?.id;
    const resolvedPlan =
      resolvePlanForStripePriceId(priceId) ||
      (obj.metadata?.planTier as PlanTier | undefined) ||
      undefined;
    const subStatus = mapStripeSubscriptionStatus(obj.status);
    const periodEnd =
      typeof obj.current_period_end === "number"
        ? new Date(obj.current_period_end * 1000)
        : undefined;

    await db
      .update(organizations)
      .set({
        ...(resolvedPlan ? { planTier: resolvedPlan } : {}),
        subscriptionStatus: subStatus,
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(obj.id ? { stripeSubscriptionId: obj.id } : {}),
        ...(periodEnd ? { billingPeriodEnd: periodEnd } : {}),
        updatedAt: now,
      })
      .where(eq(organizations.id, orgId));

    await recordAuditLog({
      organizationId: orgId,
      action: "billing.subscription_updated",
      resourceType: "organization",
      resourceId: orgId,
      metadata: { planTier: resolvedPlan ?? null, status: subStatus },
    });
    return { handled: true, organizationId: orgId, planTier: resolvedPlan };
  }

  if (event.type === "customer.subscription.deleted") {
    await db
      .update(organizations)
      .set({
        planTier: "free",
        subscriptionStatus: "canceled",
        updatedAt: now,
      })
      .where(eq(organizations.id, orgId));

    await recordAuditLog({
      organizationId: orgId,
      action: "billing.subscription_canceled",
      resourceType: "organization",
      resourceId: orgId,
      metadata: { stripeEventId: event.id ?? null },
    });
    return { handled: true, organizationId: orgId, planTier: "free" };
  }

  if (event.type === "invoice.payment_failed") {
    await db
      .update(organizations)
      .set({
        subscriptionStatus: "past_due",
        updatedAt: now,
      })
      .where(eq(organizations.id, orgId));

    await recordAuditLog({
      organizationId: orgId,
      action: "billing.payment_failed",
      resourceType: "organization",
      resourceId: orgId,
      metadata: { stripeEventId: event.id ?? null },
    });
    return { handled: true, organizationId: orgId };
  }

  return { handled: false };
}
