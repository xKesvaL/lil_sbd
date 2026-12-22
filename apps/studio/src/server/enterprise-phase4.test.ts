import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  organizations,
  socialConnections,
  user,
  webhookDeliveries,
} from "@lilsbd/db/schema";
import { handleStripeWebhookPost } from "#/routes/api/billing/stripe-webhook";
import { handleMetricsGet } from "#/routes/api/metrics";
import { handleV1AnalyticsGet } from "#/routes/api/v1/analytics";
import { handleOpenApiGet } from "#/routes/api/v1/openapi";
import { handleV1PostsGet, handleV1PostsPost } from "#/routes/api/v1/posts";
import { exportWorkspaceComplianceBundle } from "./compliance.server";
import {
  authenticateApiKeyRequest,
  createOutboundWebhook,
  createWorkspaceApiKey,
  dispatchOutboundWebhookEvent,
  revokeWorkspaceApiKey,
  signOutboundWebhookPayload,
} from "./developer-api.server";
import { resetRateLimitBuckets } from "./observability.server";
import { encryptSecret } from "./security.server";
import { verifyStripeWebhookSignature } from "./stripe-billing.server";
import { ensureWorkspaceContext } from "./workspaces.server";

function makeStripeSig(rawBody: string, secret: string, ts = Math.floor(Date.now() / 1000)) {
  const sig = createHmac("sha256", secret).update(`${ts}.${rawBody}`, "utf8").digest("hex");
  return `t=${ts},v1=${sig}`;
}

describe("Phase 4 — Stripe Billing, Public REST API v1, Signed Webhooks, Observability & Compliance", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeAll(async () => {
    await ensureSchemaInitialized();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    resetRateLimitBuckets();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
  });

  it("verifies Stripe webhook signatures (including replay rejection) and processes subscription upgrades & cancellations", async () => {
    const whSecret = "whsec_test_stripe_secret";
    setEnv("STRIPE_WEBHOOK_SECRET", whSecret);

    const userId = `u-p4-stripe-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Stripe Artist",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId, { name: "Stripe Artist" });

    // Reject expired replay & tampered payloads
    const checkoutPayload = JSON.stringify({
      id: "evt_checkout_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          customer: "cus_test_123",
          subscription: "sub_test_123",
          client_reference_id: ctx.organization.id,
          metadata: { organizationId: ctx.organization.id, planTier: "creator_pro" },
        },
      },
    });

    const oldSig = makeStripeSig(checkoutPayload, whSecret, Math.floor(Date.now() / 1000) - 900);
    expect(verifyStripeWebhookSignature(checkoutPayload, oldSig, whSecret)).toBe(false);
    expect(
      verifyStripeWebhookSignature(checkoutPayload + " ", makeStripeSig(checkoutPayload, whSecret), whSecret),
    ).toBe(false);

    // Valid checkout webhook upgrades organization to creator_pro
    const validSig = makeStripeSig(checkoutPayload, whSecret);
    const res1 = await handleStripeWebhookPost(
      new Request("https://studio.example.com/api/billing/stripe-webhook", {
        method: "POST",
        headers: { "stripe-signature": validSig, "content-type": "application/json" },
        body: checkoutPayload,
      }),
    );
    expect(res1.status).toBe(200);

    const [upgradedOrg] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.organization.id))
      .limit(1);
    expect(upgradedOrg?.planTier).toBe("creator_pro");
    expect(upgradedOrg?.stripeCustomerId).toBe("cus_test_123");

    // Subscription deleted downgrades back to free
    const cancelPayload = JSON.stringify({
      id: "evt_cancel_1",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_test_123",
          customer: "cus_test_123",
          status: "canceled",
        },
      },
    });
    const res2 = await handleStripeWebhookPost(
      new Request("https://studio.example.com/api/billing/stripe-webhook", {
        method: "POST",
        headers: {
          "stripe-signature": makeStripeSig(cancelPayload, whSecret),
          "content-type": "application/json",
        },
        body: cancelPayload,
      }),
    );
    expect(res2.status).toBe(200);

    const [downgradedOrg] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, ctx.organization.id))
      .limit(1);
    expect(downgradedOrg?.planTier).toBe("free");
    expect(downgradedOrg?.subscriptionStatus).toBe("canceled");
  });

  it("enforces scoped API keys, rate limiting, Public REST API v1 endpoints, and OpenAPI 3.1 spec", async () => {
    const userId = `u-p4-api-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "API Label",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId, { name: "API Label" });

    // Read-only key cannot POST /api/v1/posts
    const readOnly = await createWorkspaceApiKey({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId,
      name: "Read Only Key",
      scopes: ["posts:read", "analytics:read"],
    });
    expect(readOnly.rawKey).toMatch(/^stdo_live_/);

    const forbiddenWrite = await handleV1PostsPost(
      new Request("https://studio.example.com/api/v1/posts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${readOnly.rawKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: "Should fail 403" }),
      }),
    );
    expect(forbiddenWrite.status).toBe(403);

    // Full key can create & list posts and read analytics
    const rwKey = await createWorkspaceApiKey({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId,
      name: "Automation Key",
      scopes: ["posts:read", "posts:write", "analytics:read"],
    });

    const createRes = await handleV1PostsPost(
      new Request("https://studio.example.com/api/v1/posts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rwKey.rawKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Zapier Triggered Release Draft",
          caption: "Created via Public API v1",
          contentMode: "creator_brand",
          platforms: ["instagram_reels", "tiktok"],
        }),
      }),
    );
    expect(createRes.status).toBe(201);

    const listRes = await handleV1PostsGet(
      new Request("https://studio.example.com/api/v1/posts?limit=10", {
        headers: { Authorization: `Bearer ${rwKey.rawKey}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { data: Array<{ title: string }> };
    expect(listJson.data.some((p) => p.title === "Zapier Triggered Release Draft")).toBe(true);

    const analyticsRes = await handleV1AnalyticsGet(
      new Request("https://studio.example.com/api/v1/analytics", {
        headers: { Authorization: `Bearer ${rwKey.rawKey}` },
      }),
    );
    expect(analyticsRes.status).toBe(200);

    // Rate limiting returns 429 when bucket exhausted
    resetRateLimitBuckets();
    const rlReq = new Request("https://studio.example.com/api/v1/posts", {
      headers: { Authorization: `Bearer ${readOnly.rawKey}` },
    });
    const rl1 = await authenticateApiKeyRequest(rlReq, "posts:read", { maxRequestsPerMin: 2 });
    const rl2 = await authenticateApiKeyRequest(rlReq, "posts:read", { maxRequestsPerMin: 2 });
    const rl3 = await authenticateApiKeyRequest(rlReq, "posts:read", { maxRequestsPerMin: 2 });
    expect(rl1.ok).toBe(true);
    expect(rl2.ok).toBe(true);
    expect(rl3.ok).toBe(false);
    if (!rl3.ok) expect(rl3.response.status).toBe(429);

    // Revoking key immediately rejects with 401
    await revokeWorkspaceApiKey({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId,
      keyId: rwKey.apiKey.id,
    });
    const revokedRes = await handleV1PostsGet(
      new Request("https://studio.example.com/api/v1/posts", {
        headers: { Authorization: `Bearer ${rwKey.rawKey}` },
      }),
    );
    expect(revokedRes.status).toBe(401);

    // OpenAPI 3.1 endpoint
    const openApiRes = handleOpenApiGet();
    expect(openApiRes.status).toBe(200);
    const spec = (await openApiRes.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/api/v1/posts"]).toBeDefined();
  });

  it("blocks SSRF webhook URLs, dispatches signed outbound webhooks, exports redacted GDPR/SOC2 bundles, and serves /api/metrics", async () => {
    const userId = `u-p4-comp-${randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Enterprise Label",
      email: `${userId}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(userId, { name: "Enterprise Label" });

    // SSRF guard blocks localhost/internal IPs
    await expect(
      createOutboundWebhook({
        organizationId: ctx.organization.id,
        workspaceId: ctx.workspace.id,
        userId,
        label: "Bad Hook",
        url: "http://127.0.0.1:8080/internal",
        events: ["post.published"],
      }),
    ).rejects.toThrow();

    // Valid outbound webhook delivers signed HMAC payload
    const createdHook = await createOutboundWebhook({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId,
      label: "Make.com Hook",
      url: "https://example.com/studio-webhook",
      events: ["post.published"],
    });
    expect(createdHook.signingSecret).toMatch(/^whsec_/);

    let capturedSig = "";
    let capturedBody = "";
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      capturedSig = headers.get("x-studio-signature") ?? "";
      capturedBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const dispatch = await dispatchOutboundWebhookEvent({
      workspaceId: ctx.workspace.id,
      eventType: "post.published",
      data: { postId: "post-123" },
    });
    expect(dispatch.dispatchedCount).toBe(1);
    expect(dispatch.succeededCount).toBe(1);

    // Verify HMAC signature matches signingSecret
    const tsMatch = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(capturedSig);
    expect(tsMatch).not.toBeNull();
    const expectedSig = signOutboundWebhookPayload(
      capturedBody,
      createdHook.signingSecret,
      Number(tsMatch![1]),
    );
    expect(capturedSig).toBe(expectedSig);

    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, createdHook.webhook.id));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.success).toBe(true);

    // Compliance bundle export strictly excludes sensitive OAuth tokens
    await db.insert(socialConnections).values({
      id: randomUUID(),
      userId,
      workspaceId: ctx.workspace.id,
      platform: "instagram_reels",
      accountName: "@EnterpriseIG",
      externalAccountId: "ig-ent-1",
      accessToken: encryptSecret("SUPER_SECRET_OAUTH_TOKEN_NEVER_EXPORT"),
    });

    const bundle = await exportWorkspaceComplianceBundle({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      actorUserId: userId,
    });
    const serialized = JSON.stringify(bundle);
    expect(bundle.schemaVersion).toBe("1.0");
    expect(bundle.connectedAccounts).toHaveLength(1);
    expect(serialized).not.toContain("SUPER_SECRET_OAUTH_TOKEN_NEVER_EXPORT");
    expect(serialized).not.toContain("accessToken");
    expect(bundle.auditTrail.length).toBeGreaterThan(0);

    // Prometheus /api/metrics authentication + exposition format
    setEnv("METRICS_TOKEN", "prom-secret-token");
    const unauthMetrics = await handleMetricsGet(new Request("https://studio.example.com/api/metrics"));
    expect(unauthMetrics.status).toBe(401);

    const authMetrics = await handleMetricsGet(
      new Request("https://studio.example.com/api/metrics", {
        headers: { Authorization: "Bearer prom-secret-token" },
      }),
    );
    expect(authMetrics.status).toBe(200);
    const metricsText = await authMetrics.text();
    expect(metricsText).toContain("studio_process_uptime_seconds");
    expect(metricsText).toContain("studio_jobs_queued_total");
    expect(metricsText).toContain("studio_outbound_webhooks_total");
  });
});
