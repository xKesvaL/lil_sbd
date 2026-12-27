import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { artistProfiles, socialConnections, user } from "@lilsbd/db/schema";
import {
  buildStudioSetupReminders,
  probeCronSecret,
  probeDatabase,
  probeDiscordWebhook,
  probeFfmpegAndFfprobe,
  probeGeminiAi,
  probeMediaStorage,
  probePublicHttpsUrl,
  runLiveReadinessProbes,
} from "./readiness-probes.server";

describe("Live Readiness Probes & In-App Studio Setup Reminders", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalCronSecret = process.env.CRON_SECRET;
  const originalPublicUrl = process.env.PUBLIC_APP_URL;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
    if (originalPublicUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = originalPublicUrl;
  });

  it("verifies live database SELECT 1, FFmpeg+ffprobe+libx264, and real Media Storage write/read/delete round-trip", async () => {
    const [dbRes, ffRes, storageRes] = await Promise.all([
      probeDatabase(),
      probeFfmpegAndFfprobe(),
      probeMediaStorage(),
    ]);

    expect(dbRes.status).toBe("verified");
    expect(dbRes.latencyMs).toBeGreaterThan(0);

    expect(ffRes.status).toBe("verified");
    expect(ffRes.summary).toContain("libx264");

    expect(storageRes.status).toBe("verified");
    expect(storageRes.summary).toContain("Write, read-back, and delete round-trip succeeded");
  });

  it("verifies Gemini API key, model metadata & 1-token live inference and catches 403 billing/404 failures", async () => {
    delete process.env.GEMINI_API_KEY;
    const missing = await probeGeminiAi("gemini-2.5-flash");
    expect(missing.status).toBe("optional");

    process.env.GEMINI_API_KEY = "test-valid-key";
    const okFetch = vi.fn(async (url: string | URL) => {
      const href = String(url);
      if (href.includes(":generateContent")) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "ok" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          name: "models/gemini-2.5-flash",
          displayName: "Gemini 2.5 Flash",
          supportedGenerationMethods: ["generateContent"],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", okFetch);
    const ok = await probeGeminiAi("gemini-2.5-flash");
    expect(ok.status).toBe("verified");
    expect(ok.summary).toContain("Gemini 2.5 Flash");
    expect(okFetch).toHaveBeenCalledTimes(2);

    // Metadata succeeds (200) but generateContent returns 403 free-tier/billing error
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const href = String(url);
        if (href.includes(":generateContent")) {
          return new Response(
            JSON.stringify({
              error: {
                message:
                  "The Gemini API free tier is not available for this project. Please set up billing to upgrade to the paid tier.",
                status: "PERMISSION_DENIED",
              },
            }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    const billingBlocked = await probeGeminiAi("gemini-2.5-flash");
    expect(billingBlocked.status).toBe("failed");
    expect(billingBlocked.summary).toContain("HTTP 403");
    expect(billingBlocked.detail).toContain("free tier is not available");
    expect(billingBlocked.actionHint).toContain("billing");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { message: "Model models/bad-model not found" } }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    const badModel = await probeGeminiAi("bad-model");
    expect(badModel.status).toBe("failed");
    expect(badModel.actionHint).toContain("bad-model");
  });

  it("verifies Discord webhook silently via GET (no channel spam) and flags deleted webhooks", async () => {
    const empty = await probeDiscordWebhook("");
    expect(empty.status).toBe("optional");

    const invalid = await probeDiscordWebhook("https://evil.example/hook");
    expect(invalid.status).toBe("failed");

    const webhook = "https://discord.com/api/webhooks/123456789/valid-token";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        expect(init?.method).toBe("GET");
        return new Response(JSON.stringify({ id: "123456789", name: "Lil SBD Alerts" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const active = await probeDiscordWebhook(webhook);
    expect(active.status).toBe("verified");
    expect(active.summary).toContain("Lil SBD Alerts");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ message: "Unknown Webhook" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const deleted = await probeDiscordWebhook(webhook);
    expect(deleted.status).toBe("failed");
    expect(deleted.detail).toContain("Unknown Webhook");
  });

  it("validates Public HTTPS URL, CRON_SECRET strength, and full user probe suite", async () => {
    process.env.PUBLIC_APP_URL = "http://localhost:3000";
    const localRes = await probePublicHttpsUrl();
    expect(localRes.status).toBe("warning");
    expect(localRes.actionHint).toContain("PUBLIC_APP_URL=https://");

    process.env.CRON_SECRET = "short";
    expect(probeCronSecret().status).toBe("warning");

    process.env.CRON_SECRET = "super-strong-production-cron-secret-2026";
    expect(probeCronSecret().status).toBe("verified");

    // Full suite for a user with an expired Instagram token
    await ensureSchemaInitialized();
    const userId = `u-probe-${Date.now()}`;
    await db.insert(user).values({
      id: userId,
      name: "LIL SBD",
      email: `${userId}@example.com`,
      emailVerified: true,
    });
    await db.insert(artistProfiles).values({
      id: `prof-${userId}`,
      userId,
      stageName: "LIL SBD",
      discordWebhookUrl: "",
    });
    await db.insert(socialConnections).values({
      id: `conn-${userId}-ig`,
      userId,
      platform: "instagram_reels",
      accountName: "@lilsbd",
      externalAccountId: "ig-123",
      accessToken: "expired-tok",
      tokenExpiresAt: new Date(Date.now() - 86_400_000),
      metadata: {},
    });

    delete process.env.GEMINI_API_KEY;
    const all = await runLiveReadinessProbes({
      userId,
      skipPublicUrlNetwork: true,
    });
    expect(all.length).toBe(8);
    expect(all.find((r) => r.id === "database")?.status).toBe("verified");
    expect(all.find((r) => r.id === "media_storage")?.status).toBe("verified");
    expect(all.find((r) => r.id === "social_channels")?.status).toBe("failed");
  });

  it("builds actionable Studio Setup Reminders for unanalyzed tracks, empty vault, low runway, and expiring tokens", () => {
    const reminders = buildStudioSetupReminders({
      catalog: [
        {
          id: "t1",
          title: "PHONKYZAAG",
          masterAudioPath: "/songs/phonkyzaag.wav",
          audioPreviewUrl: "/songs/phonkyzaag.mp3",
          audioAnalysis: null,
        },
      ],
      posts: [],
      brollCount: 0,
      connectionsCount: 1,
      expiringConnectionCount: 1,
      discordConfigured: false,
    });

    const ids = reminders.map((r) => r.id);
    expect(ids).toContain("rem-analyze-tracks");
    expect(ids).toContain("rem-expiring-tokens");
    expect(ids).toContain("rem-low-runway");
    expect(ids).toContain("rem-empty-vault");
    expect(ids).toContain("rem-discord-optional");
    expect(JSON.stringify(reminders).toLowerCase()).not.toContain("course");
  });
});
