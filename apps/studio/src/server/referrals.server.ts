import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { type ReferralCodeRecord, referralCodes } from "@lilsbd/db/schema";
import { createNotification } from "./notifications.server";

export const REFERRAL_BONUS_RENDERS = 15;

export async function getOrCreateReferralCode(params: {
  organizationId: string;
  ownerUserId: string;
  slugHint?: string;
}): Promise<ReferralCodeRecord> {
  await ensureSchemaInitialized();
  const [existing] = await db
    .select()
    .from(referralCodes)
    .where(eq(referralCodes.organizationId, params.organizationId))
    .limit(1);

  if (existing) return existing;

  const cleanHint = (params.slugHint || "STUDIO")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  const code = `${cleanHint || "ARTIST"}-${suffix}`;

  const [created] = await db
    .insert(referralCodes)
    .values({
      id: randomUUID(),
      code,
      organizationId: params.organizationId,
      ownerUserId: params.ownerUserId,
    })
    .returning();

  return created!;
}

export async function redeemReferralCode(params: {
  code: string;
  newUserOrganizationId: string;
}): Promise<{ ok: boolean; bonusCredits: number; code?: string }> {
  await ensureSchemaInitialized();
  const normalized = params.code.trim().toUpperCase();
  if (!normalized) return { ok: false, bonusCredits: 0 };

  const [found] = await db
    .select()
    .from(referralCodes)
    .where(eq(referralCodes.code, normalized))
    .limit(1);

  if (!found || found.organizationId === params.newUserOrganizationId) {
    return { ok: false, bonusCredits: 0 };
  }

  await db
    .update(referralCodes)
    .set({
      signupsCount: sql`${referralCodes.signupsCount} + 1`,
      creditsAwarded: sql`${referralCodes.creditsAwarded} + ${REFERRAL_BONUS_RENDERS}`,
    })
    .where(eq(referralCodes.id, found.id));

  await createNotification({
    userId: found.ownerUserId,
    category: "referral",
    title: "Referral signup — bonus renders unlocked!",
    body: `Another artist joined via your invite code (${found.code}). +${REFERRAL_BONUS_RENDERS} bonus renders added.`,
    href: "/socials/analytics",
    metadata: { code: found.code, bonusCredits: REFERRAL_BONUS_RENDERS },
  }).catch(() => {});

  return { ok: true, bonusCredits: REFERRAL_BONUS_RENDERS, code: found.code };
}
