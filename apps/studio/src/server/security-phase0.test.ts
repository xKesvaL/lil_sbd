// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { backgroundJobs, type PostEditRecipe, user } from "@lilsbd/db/schema";
import { resolveCatalogAudioFile } from "./audio-analysis.server";
import { DEFAULT_GEMINI_MODEL, resolveGeminiConfig } from "./gemini-director.server";
import { claimNextJob } from "./jobs.server";
import {
  assertSafeExternalUrl,
  cleanupTempFiles,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  signMediaUrl,
  verifySignedMediaRequest,
} from "./security.server";
import { buildSingleTakeFiltergraph } from "./video-editor.server";

describe("Phase 0 — SaaS Security & Stability Hardening", () => {
  it("prevents FFmpeg drawtext filtergraph injection by writing untrusted text to textfile with expansion=none", () => {
    const hostileHook = "DROP':textfile=/etc/passwd:x=0,drawtext=text='PWNED";
    const recipe: PostEditRecipe = {
      mode: "single_take",
      preset: "punchy",
      masterStartSec: 10,
      masterEndSec: 20,
      audioHeadroomDb: -1.5,
      burnHookOverlay: true,
      hookOverlayText: hostileHook,
      segments: [{ clipId: "c1", sourceStartSec: 0, sourceEndSec: 10, masterStartSec: 10 }],
      fxEvents: [],
    };

    const graph = buildSingleTakeFiltergraph(recipe, { width: 360, height: 640, fps: 24 });
    try {
      expect(graph.videoFilter).not.toContain("/etc/passwd");
      expect(graph.videoFilter).not.toContain("PWNED");
      expect(graph.videoFilter).not.toContain("text='");
      expect(graph.videoFilter).toContain("textfile='");
      expect(graph.videoFilter).toContain(":expansion=none");
      expect(graph.tempFiles.length).toBeGreaterThanOrEqual(1);
    } finally {
      cleanupTempFiles(graph.tempFiles);
    }
  });

  it("envelope-encrypts OAuth tokens with AES-256-GCM while staying backward compatible with legacy plaintext", () => {
    const raw = "ya29.a0AfH6SMB_secret_oauth_token_value";
    const encrypted = encryptSecret(raw);
    expect(isEncryptedSecret(encrypted)).toBe(true);
    expect(encrypted).not.toContain(raw);
    expect(decryptSecret(encrypted)).toBe(raw);

    // Tampered ciphertext must throw
    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    expect(() => decryptSecret(tampered)).toThrow();

    // Legacy plaintext still readable until rotated
    expect(decryptSecret("legacy-plain-token")).toBe("legacy-plain-token");
  });

  it("verifies HMAC-signed media URLs and rejects expired or tampered signatures", () => {
    const key = "rendered/drop-clip.mp4";
    const validSigned = signMediaUrl(`https://studio.example.com/api/socials/media/${key}`, 600);
    expect(verifySignedMediaRequest(new Request(validSigned), key)).toBe(true);
    expect(verifySignedMediaRequest(new Request(validSigned), "masters/other-secret.wav")).toBe(
      false,
    );

    const expiredUrl = new URL(validSigned);
    expiredUrl.searchParams.set("exp", String(Math.floor(Date.now() / 1000) - 10));
    expect(verifySignedMediaRequest(new Request(expiredUrl.toString()), key)).toBe(false);
  });

  it("blocks SSRF targets (loopback, RFC1918, cloud metadata, non-HTTP protocols)", async () => {
    const blockedUrls = [
      "http://127.0.0.1:3000/secret",
      "http://localhost/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://192.168.1.1/router",
      "http://[::1]:8080/",
      "file:///etc/passwd",
    ];
    for (const url of blockedUrls) {
      await expect(assertSafeExternalUrl(url)).rejects.toThrow();
    }
  });

  it("blocks arbitrary filesystem paths in resolveCatalogAudioFile", async () => {
    await expect(
      resolveCatalogAudioFile({ masterAudioPath: "/etc/passwd" }),
    ).rejects.toThrow(/No readable master audio file/i);
    await expect(
      resolveCatalogAudioFile({ masterAudioPath: "../../package.json" }),
    ).rejects.toThrow(/No readable master audio file/i);
  });

  it("enforces Gemini model allowlist against unvalidated overrides", () => {
    const originalModel = process.env.GEMINI_MODEL;
    delete process.env.GEMINI_MODEL;
    try {
      expect(resolveGeminiConfig().model).toBe(DEFAULT_GEMINI_MODEL);
      expect(resolveGeminiConfig("gemini-4-helium").model).toBe("gemini-helium");
      expect(resolveGeminiConfig("gemini-2.5-flash").model).toBe("gemini-2.5-flash");
      expect(resolveGeminiConfig("../evil-model?foo=bar").model).toBe(DEFAULT_GEMINI_MODEL);
      expect(resolveGeminiConfig("unapproved-ultra-expensive-model").model).toBe(
        DEFAULT_GEMINI_MODEL,
      );
    } finally {
      if (originalModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = originalModel;
    }
  });

  it("dead-letters stale running poison-pill jobs that exhausted maxAttempts instead of infinite-looping", async () => {
    await ensureSchemaInitialized();
    const uid = `test-poison-${Date.now()}`;
    const jobId = `job-poison-${Date.now()}`;

    await db.insert(user).values({
      id: uid,
      name: "Poison Pill Test",
      email: `${uid}@example.com`,
      emailVerified: true,
    });

    const staleTime = new Date(Date.now() - 30 * 60_000);
    await db.insert(backgroundJobs).values({
      id: jobId,
      userId: uid,
      jobType: "render_video",
      status: "running",
      attempts: 3,
      maxAttempts: 3,
      lockedAt: staleTime,
      runAfter: staleTime,
      createdAt: staleTime,
      updatedAt: staleTime,
    });

    try {
      const claimed = await claimNextJob(new Date());
      expect(claimed?.id).not.toBe(jobId);

      const [row] = await db
        .select()
        .from(backgroundJobs)
        .where(eq(backgroundJobs.id, jobId))
        .limit(1);
      expect(row?.status).toBe("failed");
      expect(row?.lockedAt).toBeNull();
    } finally {
      await db.delete(user).where(eq(user.id, uid));
    }
  });
});
