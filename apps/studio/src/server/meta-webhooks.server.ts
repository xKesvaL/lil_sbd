import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { socialConnections } from "@lilsbd/db/schema";
import { recordAuditLog } from "./entitlements.server";

export interface MetaSignedRequestPayload {
  user_id?: string;
  algorithm?: string;
  issued_at?: number;
  [key: string]: unknown;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, "base64");
}

/**
 * Verifies a Meta Graph API `signed_request` (HMAC-SHA256 using META_APP_SECRET)
 * required for Meta App Review Deauthorization & Data Deletion callbacks.
 */
export function parseMetaSignedRequest(
  signedRequest: string,
  appSecret = process.env.META_APP_SECRET?.trim() || "",
): MetaSignedRequestPayload | null {
  if (!signedRequest || !appSecret) return null;
  const parts = signedRequest.split(".");
  if (parts.length !== 2) return null;

  const [encodedSig, encodedPayload] = parts as [string, string];
  try {
    const providedSig = base64UrlDecode(encodedSig);
    const expectedSig = createHmac("sha256", appSecret).update(encodedPayload).digest();
    if (
      providedSig.length !== expectedSig.length ||
      !timingSafeEqual(providedSig, expectedSig)
    ) {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(encodedPayload).toString("utf8")) as MetaSignedRequestPayload;
    if (payload.algorithm && payload.algorithm.toUpperCase() !== "HMAC-SHA256") {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function extractSignedRequestFromBody(request: Request): Promise<string> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const json = (await request.json().catch(() => null)) as { signed_request?: unknown } | null;
    return typeof json?.signed_request === "string" ? json.signed_request.trim() : "";
  }
  const text = await request.text();
  const params = new URLSearchParams(text);
  return params.get("signed_request")?.trim() ?? "";
}

export async function handleMetaDeauthWebhook(request: Request): Promise<Response> {
  await ensureSchemaInitialized();
  const signedRequest = await extractSignedRequestFromBody(request);
  const payload = parseMetaSignedRequest(signedRequest);
  if (!payload?.user_id) {
    return Response.json({ error: "Invalid signed_request" }, { status: 400 });
  }

  const deleted = await db
    .delete(socialConnections)
    .where(
      and(
        eq(socialConnections.platform, "instagram_reels"),
        eq(socialConnections.externalAccountId, String(payload.user_id)),
      ),
    )
    .returning({ id: socialConnections.id, workspaceId: socialConnections.workspaceId });

  await recordAuditLog({
    workspaceId: deleted[0]?.workspaceId ?? null,
    action: "meta.deauthorized",
    resourceType: "social_connection",
    resourceId: String(payload.user_id),
    metadata: { removedConnections: deleted.length },
  });

  return Response.json({ ok: true, removed: deleted.length }, { status: 200 });
}

export async function handleMetaDataDeletionWebhook(request: Request): Promise<Response> {
  await ensureSchemaInitialized();
  const signedRequest = await extractSignedRequestFromBody(request);
  const payload = parseMetaSignedRequest(signedRequest);
  if (!payload?.user_id) {
    return Response.json({ error: "Invalid signed_request" }, { status: 400 });
  }

  const confirmationCode = `del-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const deleted = await db
    .delete(socialConnections)
    .where(
      and(
        eq(socialConnections.platform, "instagram_reels"),
        eq(socialConnections.externalAccountId, String(payload.user_id)),
      ),
    )
    .returning({ id: socialConnections.id, workspaceId: socialConnections.workspaceId });

  await recordAuditLog({
    workspaceId: deleted[0]?.workspaceId ?? null,
    action: "meta.data_deletion_completed",
    resourceType: "social_connection",
    resourceId: String(payload.user_id),
    metadata: { confirmationCode, removedConnections: deleted.length },
  });

  const baseUrl = (
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.BETTER_AUTH_URL?.trim() ||
    "https://studio.lilsbd.com"
  ).replace(/\/$/, "");

  return Response.json(
    {
      url: `${baseUrl}/login?deletion_code=${encodeURIComponent(confirmationCode)}`,
      confirmation_code: confirmationCode,
    },
    { status: 200 },
  );
}
