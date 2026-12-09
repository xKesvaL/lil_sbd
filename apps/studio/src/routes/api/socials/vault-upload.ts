import { existsSync, unlinkSync } from "node:fs";
import { createFileRoute } from "@tanstack/react-router";
import { db, ensureSchemaInitialized } from "@lilsbd/db";
import { socialBrollClips } from "@lilsbd/db/schema";
import { auth } from "@lilsbd/auth";
import { probeMediaFile } from "#/server/audio-analysis.server";
import {
  extractVaultThumbnail,
  sanitizeBrollTags,
  sanitizeEnergyLevel,
} from "#/server/broll-vault.server";
import {
  buildStorageKey,
  ensureLocalMediaFile,
  putMediaObject,
} from "#/server/media-storage.server";

export const Route = createFileRoute("/api/socials/vault-upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSchemaInitialized();
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session?.user) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        try {
          const formData = await request.formData();
          const file = formData.get("video");
          if (!(file instanceof File)) {
            return new Response(JSON.stringify({ error: "Missing video file field" }), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            });
          }

          const maxBytes = 250 * 1024 * 1024; // 250 MB per vault clip
          if (file.size > maxBytes) {
            return new Response(
              JSON.stringify({ error: "Vault clip exceeds maximum size of 250MB" }),
              {
                status: 413,
                headers: { "Content-Type": "application/json" },
              },
            );
          }

          const rawTags = formData.get("tags");
          let parsedTags: string[] = [];
          if (typeof rawTags === "string" && rawTags.trim()) {
            try {
              const maybeJson = JSON.parse(rawTags);
              parsedTags = Array.isArray(maybeJson) ? maybeJson : rawTags.split(",");
            } catch {
              parsedTags = rawTags.split(",");
            }
          }
          const tags = sanitizeBrollTags(parsedTags);
          const energyLevel = sanitizeEnergyLevel(formData.get("energyLevel"));
          const labelInput = formData.get("label");
          const defaultLabel = file.name.replace(/\.[^/.]+$/, "").replace(/[_-]+/g, " ").trim();
          const label =
            typeof labelInput === "string" && labelInput.trim()
              ? labelInput.trim().slice(0, 80)
              : defaultLabel.slice(0, 80) || "B-Roll Clip";

          const key = buildStorageKey("vault", file.name || "broll-clip.mp4");
          const arrayBuffer = await file.arrayBuffer();
          const stored = await putMediaObject(key, new Uint8Array(arrayBuffer));

          let probe: {
            durationSec: number;
            width?: number;
            height?: number;
            fps?: number;
          } = { durationSec: 0 };
          let thumbnailUrl: string | null = null;

          const local = await ensureLocalMediaFile(stored.key);
          try {
            probe = await probeMediaFile(local.localPath);
            thumbnailUrl = await extractVaultThumbnail(
              local.localPath,
              probe.durationSec,
              file.name || "broll",
            );
          } finally {
            if (local.isTemporary && existsSync(local.localPath)) {
              try {
                unlinkSync(local.localPath);
              } catch {
                // Ignore temp cleanup errors
              }
            }
          }

          const now = new Date();
          const id = `broll-${session.user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const [created] = await db
            .insert(socialBrollClips)
            .values({
              id,
              userId: session.user.id,
              storageKey: stored.key,
              thumbnailUrl,
              label,
              fileName: file.name || "broll-clip.mp4",
              sizeBytes: stored.sizeBytes,
              durationSec: probe.durationSec > 0 ? probe.durationSec : null,
              width: probe.width ?? null,
              height: probe.height ?? null,
              fps: probe.fps ?? null,
              tags: tags.length > 0 ? tags : ["rave"],
              energyLevel,
              usageCount: 0,
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          return new Response(JSON.stringify({ clip: created }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        } catch (err) {
          return new Response(
            JSON.stringify({
              error: err instanceof Error ? err.message : "Vault clip upload failed",
            }),
            {
              status: 500,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
      },
    },
  },
});
