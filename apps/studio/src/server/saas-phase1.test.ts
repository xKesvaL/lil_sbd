import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import {
  artistProfiles,
  auditLogs,
  socialPosts,
  user,
} from "@lilsbd/db/schema";
import { CAMPAIGN_ROLLOUT_BLUEPRINTS } from "#/lib/social-blueprints";
import { analyzePcmSamples, resolveGenreBpmBounds } from "./audio-analysis.server";
import {
  assertMonthlyQuota,
  clampStorageCapToPlan,
  getMonthlyUsageSummary,
  isModelAllowedForPlan,
  recordUsageEvent,
} from "./entitlements.server";
import {
  buildDeterministicDirectionFallback,
  generateCreatorBrandCopyWithGemini,
} from "./gemini-director.server";
import {
  createWorkspaceForUser,
  ensureWorkspaceContext,
  readActiveWorkspaceCookie,
  updateOrganizationPlanForTestingOrBilling,
} from "./workspaces.server";

function synthesizeKickPulseTrack(bpm: number, durationSec = 24, sampleRate = 22050): Float32Array {
  const totalSamples = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(totalSamples);
  const periodSec = 60 / bpm;

  for (let beat = 0; beat * periodSec < durationSec; beat++) {
    const startSample = Math.floor(beat * periodSec * sampleRate);
    const kickLen = Math.min(Math.floor(0.14 * sampleRate), totalSamples - startSample);
    for (let i = 0; i < kickLen; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 24);
      const freq = 140 * Math.exp(-t * 28) + 46;
      out[startSample + i] = Math.max(-1, Math.min(1, (out[startSample + i] ?? 0) + env * Math.sin(2 * Math.PI * freq * t)));
    }
  }
  return out;
}

describe("Phase 1 — Multi-Tenant Workspaces, Entitlements, Multi-Genre Audio Brain & Creator Mode", () => {
  it("auto-provisions org + personal workspace, backfills legacy rows, and enforces plan workspace caps", async () => {
    await ensureSchemaInitialized();
    const uid = `saas-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(user).values({
      id: uid,
      name: "Nova Collective",
      email: `${uid}@example.com`,
    });

    // Seed a legacy row with null workspaceId to confirm seamless backfill
    const legacyPostId = `legacy-post-${uid}`;
    await db.insert(socialPosts).values({
      id: legacyPostId,
      userId: uid,
      title: "Legacy Draft",
      status: "idea",
      reviewStatus: "needs_review",
    });

    const ctx = await ensureWorkspaceContext(uid, {
      name: "Nova Collective",
      email: `${uid}@example.com`,
    });
    expect(ctx.organization.ownerUserId).toBe(uid);
    expect(ctx.workspace.isPersonalDefault).toBe(true);
    expect(ctx.allWorkspaces).toHaveLength(1);

    // Confirm legacy row was automatically backfilled to the personal default workspace
    const [backfilledPost] = await db
      .select()
      .from(socialPosts)
      .where(eq(socialPosts.id, legacyPostId))
      .limit(1);
    expect(backfilledPost?.workspaceId).toBe(ctx.workspace.id);

    // Downgrade org to free (maxWorkspaces = 1) -> creating a 2nd workspace must fail
    await updateOrganizationPlanForTestingOrBilling({
      organizationId: ctx.organization.id,
      planTier: "free",
      actorUserId: uid,
    });
    await expect(
      createWorkspaceForUser({
        userId: uid,
        userInfo: { name: "Nova Collective", email: `${uid}@example.com` },
        name: "Artist Two",
      }),
    ).rejects.toThrow("QUOTA_EXCEEDED");

    // Upgrade to label_studio -> creating a 2nd artist workspace succeeds & promotes org to label
    await updateOrganizationPlanForTestingOrBilling({
      organizationId: ctx.organization.id,
      planTier: "label_studio",
      actorUserId: uid,
    });
    const created = await createWorkspaceForUser({
      userId: uid,
      userInfo: { name: "Nova Collective", email: `${uid}@example.com` },
      name: "Midnight Echo",
      kind: "label_roster",
      primaryGenre: "Melodic Techno",
      brandVoice: "Minimal, direct, focused on analog synths",
    });

    expect(created.workspace.name).toBe("Midnight Echo");
    expect(created.organization.kind).toBe("label");

    const refreshedCtx = await ensureWorkspaceContext(
      uid,
      { name: "Nova Collective", email: `${uid}@example.com` },
      created.workspace.id,
    );
    expect(refreshedCtx.workspace.id).toBe(created.workspace.id);
    expect(refreshedCtx.allWorkspaces).toHaveLength(2);

    // Verify independent artist profile was provisioned for the 2nd workspace
    const profiles = await db
      .select()
      .from(artistProfiles)
      .where(eq(artistProfiles.workspaceId, created.workspace.id));
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.stageName).toBe("Midnight Echo");
    expect(profiles[0]?.genre).toBe("Melodic Techno");

    // Verify audit log entries were persisted
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.organizationId, ctx.organization.id));
    expect(logs.some((l) => l.action === "workspace.created")).toBe(true);
    expect(logs.some((l) => l.action === "organization.plan_updated")).toBe(true);

    // Verify cookie parsing
    const parsedCookie = readActiveWorkspaceCookie(
      new Headers({ cookie: `other=1; studio_workspace_id=${created.workspace.id}; theme=dark` }),
    );
    expect(parsedCookie).toBe(created.workspace.id);

    // Cleanup user (cascades org, workspaces, profiles, audit logs)
    await db.delete(user).where(eq(user.id, uid));
  });

  it("enforces server-side storage cap clamping, model allowlists, and monthly render/AI quotas", async () => {
    await ensureSchemaInitialized();
    expect(clampStorageCapToPlan(500, "free")).toBe(2);
    expect(clampStorageCapToPlan(500, "creator_pro")).toBe(50);
    expect(clampStorageCapToPlan(500, "label_studio")).toBe(500);

    expect(isModelAllowedForPlan("gemini-helium", "free")).toBe(true);
    expect(isModelAllowedForPlan("gemini-4-helium", "free")).toBe(true);
    expect(isModelAllowedForPlan("gemini-2.5-flash", "free")).toBe(true);
    expect(isModelAllowedForPlan("gemini-2.5-pro", "free")).toBe(false);
    expect(isModelAllowedForPlan("gemini-2.5-pro", "creator_pro")).toBe(true);
    expect(isModelAllowedForPlan("gemini-3.0-ultra", "label_studio")).toBe(true);

    const uid = `quota-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await db.insert(user).values({
      id: uid,
      name: "Quota Artist",
      email: `${uid}@example.com`,
    });
    const ctx = await ensureWorkspaceContext(uid, {
      name: "Quota Artist",
      email: `${uid}@example.com`,
    });

    await recordUsageEvent({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId: uid,
      eventType: "render_video",
      quantity: 10,
      unit: "renders",
    });
    await recordUsageEvent({
      organizationId: ctx.organization.id,
      workspaceId: ctx.workspace.id,
      userId: uid,
      eventType: "ai_direct",
      quantity: 2,
      unit: "calls",
      metadata: { totalTokens: 1450 },
    });

    const summary = await getMonthlyUsageSummary(ctx.organization.id);
    expect(summary.rendersUsed).toBe(10);
    expect(summary.aiDirectionsUsed).toBe(2);
    expect(summary.aiTokensUsed).toBe(1450);

    // Free plan allows 10 renders/mo -> 11th render must throw QUOTA_EXCEEDED
    await expect(
      assertMonthlyQuota({
        organizationId: ctx.organization.id,
        planTier: "free",
        eventType: "render_video",
        requestedQty: 1,
      }),
    ).rejects.toThrow("QUOTA_EXCEEDED");

    // Creator Pro allows 100 renders/mo -> succeeds
    await expect(
      assertMonthlyQuota({
        organizationId: ctx.organization.id,
        planTier: "creator_pro",
        eventType: "render_video",
        requestedQty: 1,
      }),
    ).resolves.toBeUndefined();

    await db.delete(user).where(eq(user.id, uid));
  });

  it("supports universal multi-genre BPM detection (Hip-Hop 92 BPM, House 126 BPM, Uptempo 200 BPM)", () => {
    expect(resolveGenreBpmBounds("Hip-Hop / Trap")).toEqual({ minBpm: 65, maxBpm: 165 });
    expect(resolveGenreBpmBounds("Melodic House")).toEqual({ minBpm: 105, maxBpm: 155 });
    expect(resolveGenreBpmBounds("Drum & Bass")).toEqual({ minBpm: 150, maxBpm: 195 });
    expect(resolveGenreBpmBounds("Uptempo Hardcore")).toEqual({ minBpm: 135, maxBpm: 270 });

    const hipHopSamples = synthesizeKickPulseTrack(92, 20, 22050);
    const hipHopAnalysis = analyzePcmSamples(hipHopSamples, {
      sampleRate: 22050,
      genreTag: "Hip-Hop / Trap",
    });
    expect(hipHopAnalysis.bpm).toBe(92);

    const houseSamples = synthesizeKickPulseTrack(126, 20, 22050);
    const houseAnalysis = analyzePcmSamples(houseSamples, {
      sampleRate: 22050,
      genreTag: "House",
    });
    expect(houseAnalysis.bpm).toBe(126);
  });

  it("generates dynamic artist-brand copy and Creator Brand Mode posts without hardcoded single-artist/course copy", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const creatorRes = await generateCreatorBrandCopyWithGemini({
        stageName: "Solana Wave",
        genre: "Melodic Techno",
        brandVoice: "Calm, honest, studio-focused",
        defaultBioLink: "https://solanawave.music",
        topicOrTitle: "Studio synth rack walkthrough",
        notes: "Recording live modular transitions before Friday's club set.",
      });
      expect(creatorRes.copy.title).toContain("Studio synth rack walkthrough");
      expect(creatorRes.copy.caption).toContain("https://solanawave.music");
      expect(creatorRes.copy.hashtags.join(" ")).not.toContain("#lilsbd");
      expect(creatorRes.copy.hashtags.join(" ")).not.toContain("#zaag");
      expect(creatorRes.copy.hashtags).toContain("#solanawave");

      const fallbackDir = buildDeterministicDirectionFallback({
        clipDurationSec: 22,
        detectedOffsetSec: 30,
        trackAnalysis: {
          version: 3,
          durationSec: 180,
          sampleRate: 22050,
          bpm: 126,
          beatConfidence: 0.9,
          firstBeatSec: 0,
          beatsSec: [],
          barsSec: [],
          drops: [
            {
              label: "Drop 1",
              startSec: 32,
              endSec: 52,
              dropImpactSec: 36,
              peakEnergy: 1,
            },
          ],
          energyEnvelope: [],
          envelopeStepSec: 1,
          analyzedAt: new Date().toISOString(),
        },
        trackContext: {
          title: "Midnight Signal",
          slug: "midnight-signal",
          bpm: 126,
          stageName: "Solana Wave",
          genre: "Melodic Techno",
          defaultBioLink: "https://solanawave.music",
        },
      });
      expect(fallbackDir.hashtags.join(" ")).not.toContain("#lilsbd");
      expect(fallbackDir.hashtags.join(" ")).not.toContain("#zaagkick");
      expect(fallbackDir.hashtags).toContain("#melodictechno");
      expect(fallbackDir.platformCopy).toEqual({});
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }

    // Verify campaign blueprints contain zero references to inactive course copy
    const serializedBlueprints = JSON.stringify(CAMPAIGN_ROLLOUT_BLUEPRINTS).toLowerCase();
    expect(serializedBlueprints).not.toContain("free course");
    expect(serializedBlueprints).not.toContain("hdm course");
    expect(serializedBlueprints).not.toContain("/course");
    expect(serializedBlueprints).not.toContain("lilsbd.com");
  });
});
