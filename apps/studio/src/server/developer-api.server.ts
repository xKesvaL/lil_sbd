import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  type ApiKeyRecord,
  type ApiKeyScope,
  apiKeys,
  type OutboundWebhookEvent,
  type OutboundWebhookRecord,
  outboundWebhooks,
  webhookDeliveries,
} from "@lilsbd/db/schema";
import { recordAuditLog } from "./entitlements.server";
import {
  checkRateLimit,
  logStructuredEvent,
  recordWebhookDeliveryMetric,
} from "./observability.server";
import { assertSafeExternalUrl, decryptSecret, encryptSecret } from "./security.server";

export const ALL_API_KEY_SCOPES: ApiKeyScope[] = [
  "posts:read",
  "posts:write",
  "analytics:read",
  "vault:read",
  "webhooks:manage",
];

export const ALL_WEBHOOK_EVENTS: OutboundWebhookEvent[] = [
  "render.completed",
  "render.failed",
  "post.published",
  "post.approved",
  "review.commented",
];

function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export async function createWorkspaceApiKey(params: {
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  scopes?: ApiKeyScope[];
  expiresInDays?: number | null;
}): Promise<{ apiKey: ApiKeyRecord; rawKey: string }> {
  await ensureSchemaInitialized();
  const rawSecret = randomBytes(24).toString("base64url");
  const rawKey = `stdo_live_${rawSecret}`;
  const keyPrefix = rawKey.slice(0, 16);
  const keyHash = hashApiKey(rawKey);
  const cleanScopes =
    params.scopes && params.scopes.length > 0
      ? Array.from(new Set(params.scopes))
      : (["posts:read", "analytics:read"] as ApiKeyScope[]);
  const expiresAt =
    typeof params.expiresInDays === "number" && params.expiresInDays > 0
      ? new Date(Date.now() + params.expiresInDays * 86_400_000)
      : null;

  const [created] = await db
    .insert(apiKeys)
    .values({
      id: randomUUID(),
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      createdByUserId: params.userId,
      name: params.name.trim().slice(0, 80) || "API Key",
      keyPrefix,
      keyHash,
      scopes: cleanScopes,
      expiresAt,
    })
    .returning();

  await recordAuditLog({
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    actorUserId: params.userId,
    action: "api_key.created",
    resourceType: "api_key",
    resourceId: created!.id,
    metadata: { name: created!.name, keyPrefix, scopes: cleanScopes },
  });

  return { apiKey: created!, rawKey };
}

export async function listWorkspaceApiKeys(
  workspaceId: string,
): Promise<Array<Omit<ApiKeyRecord, "keyHash">>> {
  await ensureSchemaInitialized();
  const rows = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.workspaceId, workspaceId), isNull(apiKeys.revokedAt)))
    .orderBy(desc(apiKeys.createdAt))
    .limit(50);

  return rows.map(({ keyHash: _hash, ...safe }) => safe);
}

export async function revokeWorkspaceApiKey(params: {
  organizationId: string;
  workspaceId: string;
  userId: string;
  keyId: string;
}): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, params.keyId), eq(apiKeys.workspaceId, params.workspaceId)));

  await recordAuditLog({
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    actorUserId: params.userId,
    action: "api_key.revoked",
    resourceType: "api_key",
    resourceId: params.keyId,
  });
  return { ok: true };
}

export interface AuthenticatedApiKeyContext {
  apiKeyId: string;
  organizationId: string;
  workspaceId: string;
  userId: string;
  scopes: ApiKeyScope[];
  rateLimit: { limit: number; remaining: number; resetAtSec: number };
}

export async function authenticateApiKeyRequest(
  request: Request,
  requiredScope: ApiKeyScope,
  options?: { maxRequestsPerMin?: number },
): Promise<
  | { ok: true; ctx: AuthenticatedApiKeyContext }
  | { ok: false; response: Response }
> {
  await ensureSchemaInitialized();
  const authHeader = request.headers.get("authorization") ?? "";
  const rawKey = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : request.headers.get("x-api-key")?.trim() ?? "";

  if (!rawKey || !rawKey.startsWith("stdo_")) {
    return {
      ok: false,
      response: Response.json(
        { error: "Missing or invalid API key. Pass Authorization: Bearer stdo_live_..." },
        { status: 401 },
      ),
    };
  }

  const keyHash = hashApiKey(rawKey);
  const [found] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, keyHash))
    .limit(1);

  if (!found || found.revokedAt) {
    return {
      ok: false,
      response: Response.json({ error: "API key is invalid or revoked." }, { status: 401 }),
    };
  }
  if (found.expiresAt && new Date(found.expiresAt).getTime() < Date.now()) {
    return {
      ok: false,
      response: Response.json({ error: "API key has expired." }, { status: 401 }),
    };
  }

  const rateLimit = checkRateLimit(`apikey:${found.id}`, {
    maxRequests: options?.maxRequestsPerMin ?? 120,
    windowMs: 60_000,
  });
  if (!rateLimit.allowed) {
    return {
      ok: false,
      response: Response.json(
        { error: "Rate limit exceeded. Retry shortly." },
        {
          status: 429,
          headers: {
            "X-RateLimit-Limit": String(rateLimit.limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(rateLimit.resetAtSec),
          },
        },
      ),
    };
  }

  const scopes = (found.scopes ?? []) as ApiKeyScope[];
  if (!scopes.includes(requiredScope)) {
    return {
      ok: false,
      response: Response.json(
        { error: `Insufficient scope. Required scope: "${requiredScope}".` },
        { status: 403 },
      ),
    };
  }

  // Update lastUsedAt without blocking the API response path
  void db
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, found.id))
    .catch(() => {});

  return {
    ok: true,
    ctx: {
      apiKeyId: found.id,
      organizationId: found.organizationId,
      workspaceId: found.workspaceId,
      userId: found.createdByUserId,
      scopes,
      rateLimit,
    },
  };
}

// ============================================================================
// Outbound Webhooks (Signed HMAC-SHA256 + SSRF-Protected Dispatcher)
// ============================================================================

export function signOutboundWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000),
): string {
  const sig = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${timestampSec},v1=${sig}`;
}

export async function createOutboundWebhook(params: {
  organizationId: string;
  workspaceId: string;
  userId: string;
  label: string;
  url: string;
  events: OutboundWebhookEvent[];
}): Promise<{ webhook: Omit<OutboundWebhookRecord, "secret">; signingSecret: string }> {
  await ensureSchemaInitialized();
  const safeUrl = await assertSafeExternalUrl(params.url.trim());
  const signingSecret = `whsec_${randomBytes(24).toString("base64url")}`;
  const cleanEvents =
    params.events.length > 0 ? Array.from(new Set(params.events)) : (["post.published"] as OutboundWebhookEvent[]);

  const [created] = await db
    .insert(outboundWebhooks)
    .values({
      id: randomUUID(),
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      createdByUserId: params.userId,
      label: params.label.trim().slice(0, 80) || "Outbound Webhook",
      url: safeUrl.toString(),
      secret: encryptSecret(signingSecret),
      events: cleanEvents,
      active: true,
    })
    .returning();

  await recordAuditLog({
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    actorUserId: params.userId,
    action: "webhook.created",
    resourceType: "outbound_webhook",
    resourceId: created!.id,
    metadata: { label: created!.label, url: created!.url, events: cleanEvents },
  });

  const { secret: _enc, ...safe } = created!;
  return { webhook: safe, signingSecret };
}

export async function listOutboundWebhooks(
  workspaceId: string,
): Promise<Array<Omit<OutboundWebhookRecord, "secret">>> {
  await ensureSchemaInitialized();
  const rows = await db
    .select()
    .from(outboundWebhooks)
    .where(eq(outboundWebhooks.workspaceId, workspaceId))
    .orderBy(desc(outboundWebhooks.createdAt))
    .limit(30);
  return rows.map(({ secret: _enc, ...safe }) => safe);
}

export async function deleteOutboundWebhook(params: {
  organizationId: string;
  workspaceId: string;
  userId: string;
  webhookId: string;
}): Promise<{ ok: boolean }> {
  await ensureSchemaInitialized();
  await db
    .delete(outboundWebhooks)
    .where(
      and(
        eq(outboundWebhooks.id, params.webhookId),
        eq(outboundWebhooks.workspaceId, params.workspaceId),
      ),
    );
  await recordAuditLog({
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    actorUserId: params.userId,
    action: "webhook.deleted",
    resourceType: "outbound_webhook",
    resourceId: params.webhookId,
  });
  return { ok: true };
}

export async function dispatchOutboundWebhookEvent(params: {
  workspaceId: string | null | undefined;
  eventType: OutboundWebhookEvent;
  data: Record<string, unknown>;
}): Promise<{ dispatchedCount: number; succeededCount: number }> {
  if (!params.workspaceId) return { dispatchedCount: 0, succeededCount: 0 };
  await ensureSchemaInitialized();

  const hooks = await db
    .select()
    .from(outboundWebhooks)
    .where(
      and(
        eq(outboundWebhooks.workspaceId, params.workspaceId),
        eq(outboundWebhooks.active, true),
      ),
    );

  const matching = hooks.filter((h) => (h.events ?? []).includes(params.eventType));
  if (matching.length === 0) return { dispatchedCount: 0, succeededCount: 0 };

  const envelope = {
    id: `evt_${randomUUID().replaceAll("-", "")}`,
    type: params.eventType,
    workspaceId: params.workspaceId,
    createdAt: new Date().toISOString(),
    data: params.data,
  };
  const rawBody = JSON.stringify(envelope);

  let succeededCount = 0;
  for (const hook of matching) {
    const started = Date.now();
    let statusCode: number | null = null;
    let success = false;
    let errorMsg: string | null = null;

    try {
      await assertSafeExternalUrl(hook.url);
      const secret = decryptSecret(hook.secret);
      const signature = signOutboundWebhookPayload(rawBody, secret);

      const res = await fetch(hook.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Studio-Webhooks/1.0",
          "X-Studio-Event": params.eventType,
          "X-Studio-Signature": signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(10_000),
      });
      statusCode = res.status;
      success = res.ok;
      if (!res.ok) {
        errorMsg = `HTTP ${res.status}`;
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Webhook delivery failed";
    }

    const durationMs = Date.now() - started;
    if (success) succeededCount++;
    recordWebhookDeliveryMetric(params.eventType, success);

    await db.insert(webhookDeliveries).values({
      id: randomUUID(),
      webhookId: hook.id,
      workspaceId: params.workspaceId,
      eventType: params.eventType,
      statusCode,
      success,
      durationMs,
      error: errorMsg,
    });

    const nextFailures = success ? 0 : (hook.consecutiveFailures ?? 0) + 1;
    await db
      .update(outboundWebhooks)
      .set({
        consecutiveFailures: nextFailures,
        active: nextFailures >= 10 ? false : hook.active,
        ...(success ? { lastDeliveredAt: new Date() } : {}),
      })
      .where(eq(outboundWebhooks.id, hook.id));

    logStructuredEvent(success ? "info" : "warn", "webhook.dispatched", {
      workspaceId: params.workspaceId,
      durationMs,
      meta: { webhookId: hook.id, eventType: params.eventType, statusCode, success },
    });
  }

  return { dispatchedCount: matching.length, succeededCount };
}
