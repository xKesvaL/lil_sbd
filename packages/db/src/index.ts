import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

type DrizzleDb = ReturnType<typeof drizzlePostgres<typeof schema>>;

const globalForDb = globalThis as unknown as {
  __lilSbdDb?: DrizzleDb;
  __lilSbdPgClient?: ReturnType<typeof postgres>;
  __lilSbdPgliteClient?: { exec: (sql: string) => Promise<unknown> };
  __lilSbdSchemaInitPromise?: Promise<void>;
};

export function hasRemoteDatabaseUrl(): boolean {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return false;
  if (url === "postgresql://user:password@localhost:5432/lil_sbd") return false;
  return true;
}

function createPgliteConnection(dataDir?: string): DrizzleDb {
  const pglitePkg = "@electric-sql/pglite";
  const drizzlePglitePkg = "drizzle-orm/pglite";
  const resolutionBases = [
    import.meta.url,
    pathToFileURL(resolve(process.cwd(), "packages", "db", "package.json")).href,
    pathToFileURL(resolve(process.cwd(), "..", "..", "packages", "db", "package.json")).href,
  ];
  let req = createRequire(import.meta.url);
  for (const base of resolutionBases) {
    try {
      const candidate = createRequire(base);
      candidate.resolve(pglitePkg);
      req = candidate;
      break;
    } catch {
      // try next workspace root
    }
  }
  const { PGlite } = req(pglitePkg) as typeof import("@electric-sql/pglite");
  const { drizzle: drizzlePglite } = req(
    drizzlePglitePkg,
  ) as typeof import("drizzle-orm/pglite");
  const pglite = dataDir ? new PGlite(dataDir) : new PGlite();
  globalForDb.__lilSbdPgliteClient = pglite;
  return drizzlePglite(pglite, { schema }) as unknown as DrizzleDb;
}

function createDatabaseConnection(): DrizzleDb {
  // Always isolate Vitest and E2E in-memory runs so tests never touch remote/dev Postgres or lock .data/pglite
  if (
    (process.env.VITEST || process.env.PGLITE_IN_MEMORY === "true") &&
    process.env.TEST_USE_REMOTE_DB !== "true"
  ) {
    return createPgliteConnection();
  }

  if (hasRemoteDatabaseUrl()) {
    const client = postgres(process.env.DATABASE_URL!, {
      prepare: false,
      max: Number(process.env.DB_POOL_MAX ?? "10") || 10,
      idle_timeout: 20,
      max_lifetime: 60 * 30,
      connect_timeout: 10,
      onnotice: () => {},
    });
    globalForDb.__lilSbdPgClient = client;
    return drizzlePostgres(client, { schema });
  }

  if (process.env.NODE_ENV === "production" && process.env.ALLOW_LOCAL_PGLITE !== "true") {
    throw new Error(
      "DATABASE_URL is not configured for production. Set DATABASE_URL to your Postgres instance (or explicitly set ALLOW_LOCAL_PGLITE=true for single-node local testing).",
    );
  }

  const dataDir = process.env.SOCIAL_DATA_DIR?.trim() || ".data";
  const pgliteDir = join(dataDir, "pglite");
  mkdirSync(pgliteDir, { recursive: true });
  return createPgliteConnection(pgliteDir);
}

export const db: DrizzleDb = globalForDb.__lilSbdDb ?? createDatabaseConnection();
globalForDb.__lilSbdDb = db;

const BOOTSTRAP_DDL = `
CREATE TABLE IF NOT EXISTS "user" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "email_verified" boolean DEFAULT false NOT NULL,
  "image" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text PRIMARY KEY NOT NULL,
  "expires_at" timestamp NOT NULL,
  "token" text NOT NULL UNIQUE,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  "ip_address" text,
  "user_agent" text,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "account" (
  "id" text PRIMARY KEY NOT NULL,
  "account_id" text NOT NULL,
  "provider_id" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "access_token" text,
  "refresh_token" text,
  "id_token" text,
  "access_token_expires_at" timestamp,
  "refresh_token_expires_at" timestamp,
  "scope" text,
  "password" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "verification" (
  "id" text PRIMARY KEY NOT NULL,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expires_at" timestamp NOT NULL,
  "created_at" timestamp DEFAULT now(),
  "updated_at" timestamp DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "organizations" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "slug" text NOT NULL UNIQUE,
  "kind" text DEFAULT 'solo_artist' NOT NULL,
  "owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "plan_tier" text DEFAULT 'free' NOT NULL,
  "subscription_status" text DEFAULT 'active' NOT NULL,
  "stripe_customer_id" text,
  "stripe_subscription_id" text,
  "billing_period_end" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "workspaces" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "kind" text DEFAULT 'artist' NOT NULL,
  "avatar_url" text,
  "primary_genre" text DEFAULT 'Electronic / Pop' NOT NULL,
  "brand_voice" text DEFAULT '' NOT NULL,
  "bpm_min" integer DEFAULT 65 NOT NULL,
  "bpm_max" integer DEFAULT 240 NOT NULL,
  "default_content_mode" text DEFAULT 'music' NOT NULL,
  "is_personal_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "workspace_memberships" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "role" text DEFAULT 'owner' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "usage_events" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text REFERENCES "organizations"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "event_type" text NOT NULL,
  "quantity" double precision DEFAULT 1 NOT NULL,
  "unit" text DEFAULT 'count' NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text REFERENCES "organizations"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "actor_user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
  "action" text NOT NULL,
  "resource_type" text NOT NULL,
  "resource_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "media_objects" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "storage_key" text NOT NULL UNIQUE,
  "namespace" text NOT NULL,
  "file_name" text NOT NULL,
  "mime_type" text DEFAULT 'application/octet-stream' NOT NULL,
  "size_bytes" bigint DEFAULT 0 NOT NULL,
  "sha256" text,
  "s3_upload_id" text,
  "lifecycle_tier" text DEFAULT 'hot' NOT NULL,
  "status" text DEFAULT 'ready' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "artist_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "stage_name" text DEFAULT 'New Artist' NOT NULL,
  "genre" text DEFAULT 'Electronic / Pop' NOT NULL,
  "tagline" text DEFAULT '' NOT NULL,
  "primary_language" text DEFAULT 'en' NOT NULL,
  "default_bio_link" text DEFAULT '' NOT NULL,
  "weekly_post_target" integer DEFAULT 5 NOT NULL,
  "target_platforms" jsonb DEFAULT '["instagram_reels","tiktok","youtube_shorts"]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "artist_catalog_items" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "type" text DEFAULT 'track' NOT NULL,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "album_or_chapter" text,
  "release_date" timestamp NOT NULL,
  "artwork_url" text,
  "audio_preview_url" text,
  "bpm" integer DEFAULT 128,
  "key_signature" text DEFAULT 'A Minor',
  "genre_tag" text DEFAULT 'Electronic',
  "description" text,
  "streaming_links" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "hook_timestamps" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "release_campaigns" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "catalog_item_id" text REFERENCES "artist_catalog_items"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "campaign_type" text DEFAULT 'single_release' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "start_date" timestamp NOT NULL,
  "release_date" timestamp NOT NULL,
  "end_date" timestamp NOT NULL,
  "notes" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "idea_templates" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "is_system" boolean DEFAULT false NOT NULL,
  "category" text NOT NULL,
  "pillar" text NOT NULL,
  "title" text NOT NULL,
  "description" text NOT NULL,
  "difficulty" text DEFAULT 'daw_capture' NOT NULL,
  "recommended_platforms" jsonb DEFAULT '["instagram_reels","tiktok","youtube_shorts"]'::jsonb NOT NULL,
  "hook_formula_en" text NOT NULL,
  "hook_formula_fr" text NOT NULL,
  "hook_variants_en" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "hook_variants_fr" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "caption_template_en" text NOT NULL,
  "caption_template_fr" text NOT NULL,
  "default_cta_en" text NOT NULL,
  "default_cta_fr" text NOT NULL,
  "default_shot_list" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "suggested_hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "why_it_works" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "social_connections" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "platform" text NOT NULL,
  "account_name" text NOT NULL,
  "external_account_id" text NOT NULL,
  "access_token" text NOT NULL,
  "refresh_token" text,
  "token_expires_at" timestamp,
  "scopes" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "social_posts" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "campaign_id" text REFERENCES "release_campaigns"("id") ON DELETE SET NULL,
  "catalog_item_id" text REFERENCES "artist_catalog_items"("id") ON DELETE SET NULL,
  "template_id" text REFERENCES "idea_templates"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "status" text DEFAULT 'idea' NOT NULL,
  "platforms" jsonb DEFAULT '["instagram_reels","tiktok","youtube_shorts"]'::jsonb NOT NULL,
  "pillar" text DEFAULT 'drop_showcase' NOT NULL,
  "scheduled_for" timestamp,
  "posted_at" timestamp,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "video_url" text,
  "video_file_name" text,
  "video_size_bytes" integer,
  "auto_publish" boolean DEFAULT false NOT NULL,
  "platform_deliveries" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "on_screen_hook_en" text DEFAULT '' NOT NULL,
  "on_screen_hook_fr" text DEFAULT '' NOT NULL,
  "hook_variants_en" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "hook_variants_fr" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "shot_list" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "audio_timestamp" text DEFAULT '0:42 - 0:58 (Main Drop)',
  "caption_en" text DEFAULT '' NOT NULL,
  "caption_fr" text DEFAULT '' NOT NULL,
  "cta_en" text DEFAULT '' NOT NULL,
  "cta_fr" text DEFAULT '' NOT NULL,
  "hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "pre_flight_checklist" jsonb DEFAULT '{"highResExport":false,"coverFrameSelected":false,"audioSynced":false,"linkInBioUpdated":false}'::jsonb NOT NULL,
  "published_url" text,
  "views" integer DEFAULT 0 NOT NULL,
  "likes" integer DEFAULT 0 NOT NULL,
  "saves" integer DEFAULT 0 NOT NULL,
  "shares" integer DEFAULT 0 NOT NULL,
  "comments" integer DEFAULT 0 NOT NULL,
  "performance_rating" text,
  "retrospective_notes" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "video_url" text;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "video_file_name" text;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "video_size_bytes" integer;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "thumbnail_url" text;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "edit_mode" text DEFAULT 'manual' NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "review_status" text DEFAULT 'approved' NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "edit_recipe" jsonb;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "raw_cleaned_at" timestamp;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "auto_publish" boolean DEFAULT false NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "platform_deliveries" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "platform_copy" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "auto_first_comment" boolean DEFAULT true NOT NULL;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "first_comment_text" text DEFAULT '' NOT NULL;

ALTER TABLE "artist_profiles" DROP CONSTRAINT IF EXISTS "artist_profiles_user_id_key";
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "brand_voice" text DEFAULT '' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "default_content_mode" text DEFAULT 'music' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "onboarding_completed_at" timestamp;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "timezone" text DEFAULT 'UTC' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "cadence_days" jsonb DEFAULT '[1,3,5,0]'::jsonb NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "cadence_time" text DEFAULT '18:00' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "avoid_consecutive_track" boolean DEFAULT true NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "smart_slots_enabled" boolean DEFAULT false NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "auto_replenish_enabled" boolean DEFAULT false NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "auto_replenish_min_runway_days" integer DEFAULT 5 NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "auto_replenish_mode" text DEFAULT 'review_inbox' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "last_analytics_sync_at" timestamp;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "full_autopilot" boolean DEFAULT false NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "always_preview_sync" boolean DEFAULT false NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "default_edit_preset" text DEFAULT 'punchy' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "default_color_grade" text DEFAULT 'clean_natural' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "burn_hook_overlay" boolean DEFAULT false NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "auto_first_comment" boolean DEFAULT true NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "audio_headroom_db" double precision DEFAULT -1.5 NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "raw_retention_days" integer DEFAULT 7 NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "rendered_retention_days" integer DEFAULT 90 NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "storage_cap_gb" integer DEFAULT 2 NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "gemini_model" text DEFAULT '' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "discord_webhook_url" text DEFAULT '' NOT NULL;
ALTER TABLE "artist_profiles" ADD COLUMN IF NOT EXISTS "copy_templates" jsonb DEFAULT '{}'::jsonb NOT NULL;

ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "master_audio_path" text;
ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "audio_analysis" jsonb;
ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "artists" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "collaborator_handles" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "is_free_download" boolean DEFAULT false NOT NULL;

ALTER TABLE "release_campaigns" ADD COLUMN IF NOT EXISTS "checklist" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "release_campaigns" ADD COLUMN IF NOT EXISTS "story_assets" jsonb DEFAULT '[]'::jsonb NOT NULL;

CREATE TABLE IF NOT EXISTS "social_raw_clips" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "post_id" text NOT NULL REFERENCES "social_posts"("id") ON DELETE CASCADE,
  "storage_key" text NOT NULL,
  "file_name" text NOT NULL,
  "size_bytes" integer DEFAULT 0 NOT NULL,
  "duration_sec" double precision,
  "width" integer,
  "height" integer,
  "fps" double precision,
  "detected_offset_sec" double precision,
  "sync_confidence" double precision,
  "order_index" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "background_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "post_id" text REFERENCES "social_posts"("id") ON DELETE CASCADE,
  "catalog_item_id" text REFERENCES "artist_catalog_items"("id") ON DELETE CASCADE,
  "job_type" text NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "progress" integer DEFAULT 0 NOT NULL,
  "stage_label" text DEFAULT 'Queued' NOT NULL,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "result" jsonb,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 3 NOT NULL,
  "run_after" timestamp DEFAULT now() NOT NULL,
  "locked_at" timestamp,
  "started_at" timestamp,
  "completed_at" timestamp,
  "error" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "social_broll_clips" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "storage_key" text NOT NULL,
  "thumbnail_url" text,
  "label" text DEFAULT '' NOT NULL,
  "file_name" text NOT NULL,
  "size_bytes" integer DEFAULT 0 NOT NULL,
  "duration_sec" double precision,
  "width" integer,
  "height" integer,
  "fps" double precision,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "energy_level" text DEFAULT 'high' NOT NULL,
  "usage_count" integer DEFAULT 0 NOT NULL,
  "last_used_at" timestamp,
  "source_raw_clip_id" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "hashtag_presets" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "is_system" boolean DEFAULT false NOT NULL,
  "name" text NOT NULL,
  "platform" text DEFAULT 'all' NOT NULL,
  "tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "social_connections" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "artist_catalog_items" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "release_campaigns" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "social_posts" ADD COLUMN IF NOT EXISTS "content_mode" text DEFAULT 'music' NOT NULL;
ALTER TABLE "social_raw_clips" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "social_broll_clips" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;
ALTER TABLE "background_jobs" ADD COLUMN IF NOT EXISTS "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_memberships_workspace_user_uidx" ON "workspace_memberships" ("workspace_id", "user_id");
CREATE INDEX IF NOT EXISTS "organizations_owner_user_idx" ON "organizations" ("owner_user_id");
CREATE INDEX IF NOT EXISTS "workspaces_org_idx" ON "workspaces" ("organization_id");
CREATE INDEX IF NOT EXISTS "workspaces_owner_idx" ON "workspaces" ("owner_user_id");
CREATE INDEX IF NOT EXISTS "workspace_memberships_user_idx" ON "workspace_memberships" ("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "artist_profiles_workspace_uidx" ON "artist_profiles" ("workspace_id");
CREATE INDEX IF NOT EXISTS "artist_profiles_user_idx" ON "artist_profiles" ("user_id");
CREATE INDEX IF NOT EXISTS "usage_events_org_type_created_idx" ON "usage_events" ("organization_id", "event_type", "created_at");
CREATE INDEX IF NOT EXISTS "usage_events_workspace_created_idx" ON "usage_events" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_logs_workspace_created_idx" ON "audit_logs" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "audit_logs_actor_created_idx" ON "audit_logs" ("actor_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "media_objects_workspace_ns_created_idx" ON "media_objects" ("workspace_id", "namespace", "created_at");
CREATE INDEX IF NOT EXISTS "media_objects_user_created_idx" ON "media_objects" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "media_objects_sha256_idx" ON "media_objects" ("sha256");
CREATE INDEX IF NOT EXISTS "social_connections_workspace_platform_idx" ON "social_connections" ("workspace_id", "platform");
CREATE INDEX IF NOT EXISTS "artist_catalog_items_workspace_release_idx" ON "artist_catalog_items" ("workspace_id", "release_date");
CREATE INDEX IF NOT EXISTS "release_campaigns_workspace_release_idx" ON "release_campaigns" ("workspace_id", "release_date");
CREATE INDEX IF NOT EXISTS "social_posts_workspace_sort_created_idx" ON "social_posts" ("workspace_id", "sort_order", "created_at");
CREATE INDEX IF NOT EXISTS "social_raw_clips_workspace_idx" ON "social_raw_clips" ("workspace_id");
CREATE INDEX IF NOT EXISTS "social_broll_clips_workspace_idx" ON "social_broll_clips" ("workspace_id");
CREATE INDEX IF NOT EXISTS "background_jobs_workspace_created_idx" ON "background_jobs" ("workspace_id", "created_at");

CREATE INDEX IF NOT EXISTS "session_user_id_idx" ON "session" ("user_id");
CREATE INDEX IF NOT EXISTS "session_expires_at_idx" ON "session" ("expires_at");
CREATE INDEX IF NOT EXISTS "account_user_id_idx" ON "account" ("user_id");
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");
CREATE INDEX IF NOT EXISTS "social_connections_user_platform_idx" ON "social_connections" ("user_id", "platform");
CREATE INDEX IF NOT EXISTS "artist_catalog_items_user_release_idx" ON "artist_catalog_items" ("user_id", "release_date");
CREATE INDEX IF NOT EXISTS "release_campaigns_user_release_idx" ON "release_campaigns" ("user_id", "release_date");
CREATE INDEX IF NOT EXISTS "idea_templates_user_created_idx" ON "idea_templates" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "hashtag_presets_user_name_idx" ON "hashtag_presets" ("user_id", "name");
CREATE INDEX IF NOT EXISTS "social_posts_user_sort_created_idx" ON "social_posts" ("user_id", "sort_order", "created_at");
CREATE INDEX IF NOT EXISTS "social_posts_autopilot_due_idx" ON "social_posts" ("auto_publish", "review_status", "status", "scheduled_for");
CREATE INDEX IF NOT EXISTS "social_posts_campaign_id_idx" ON "social_posts" ("campaign_id");
CREATE INDEX IF NOT EXISTS "social_posts_catalog_item_id_idx" ON "social_posts" ("catalog_item_id");
CREATE INDEX IF NOT EXISTS "background_jobs_status_run_after_idx" ON "background_jobs" ("status", "run_after");
CREATE INDEX IF NOT EXISTS "background_jobs_user_created_idx" ON "background_jobs" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "social_raw_clips_post_id_idx" ON "social_raw_clips" ("post_id");
CREATE INDEX IF NOT EXISTS "social_raw_clips_user_id_idx" ON "social_raw_clips" ("user_id");
CREATE INDEX IF NOT EXISTS "social_raw_clips_storage_key_idx" ON "social_raw_clips" ("storage_key");
CREATE INDEX IF NOT EXISTS "social_broll_clips_user_id_idx" ON "social_broll_clips" ("user_id");
CREATE INDEX IF NOT EXISTS "social_broll_clips_storage_key_idx" ON "social_broll_clips" ("storage_key");

CREATE TABLE IF NOT EXISTS "notifications" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "category" text DEFAULT 'job_done' NOT NULL,
  "title" text NOT NULL,
  "body" text DEFAULT '' NOT NULL,
  "href" text,
  "read_at" timestamp,
  "metadata" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "review_links" (
  "id" text PRIMARY KEY NOT NULL,
  "token" text NOT NULL UNIQUE,
  "post_id" text NOT NULL REFERENCES "social_posts"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "label" text DEFAULT 'Client / Label Review' NOT NULL,
  "allow_approval" boolean DEFAULT true NOT NULL,
  "expires_at" timestamp,
  "revoked_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "review_comments" (
  "id" text PRIMARY KEY NOT NULL,
  "post_id" text NOT NULL REFERENCES "social_posts"("id") ON DELETE CASCADE,
  "review_link_id" text REFERENCES "review_links"("id") ON DELETE SET NULL,
  "author_name" text NOT NULL,
  "author_role" text DEFAULT 'reviewer' NOT NULL,
  "timestamp_sec" double precision,
  "body" text NOT NULL,
  "decision" text DEFAULT 'comment' NOT NULL,
  "resolved_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "post_metrics_snapshots" (
  "id" text PRIMARY KEY NOT NULL,
  "post_id" text NOT NULL REFERENCES "social_posts"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "platform" text NOT NULL,
  "views" integer DEFAULT 0 NOT NULL,
  "likes" integer DEFAULT 0 NOT NULL,
  "comments" integer DEFAULT 0 NOT NULL,
  "shares" integer DEFAULT 0 NOT NULL,
  "saves" integer DEFAULT 0 NOT NULL,
  "downstream_clicks" integer DEFAULT 0 NOT NULL,
  "watch_time_sec" double precision,
  "completion_rate_pct" double precision,
  "captured_at" timestamp DEFAULT now() NOT NULL
);

ALTER TABLE "post_metrics_snapshots" ADD COLUMN IF NOT EXISTS "downstream_clicks" integer DEFAULT 0 NOT NULL;

CREATE TABLE IF NOT EXISTS "director_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL UNIQUE REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "explore_ratio_pct" integer DEFAULT 20 NOT NULL,
  "min_sample_posts" integer DEFAULT 5 NOT NULL,
  "min_views_threshold" integer DEFAULT 1000 NOT NULL,
  "preferred_preset" text,
  "preferred_content_mode" text,
  "preferred_hook_style" text,
  "preferred_cta_type" text,
  "retired_variants" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "director_notes" text DEFAULT '' NOT NULL,
  "last_weekly_sync_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "weekly_ai_digests" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "week_start_date" timestamp NOT NULL,
  "week_end_date" timestamp NOT NULL,
  "bottleneck_diagnosis" text NOT NULL,
  "sample_size_warning" text,
  "keep_formula_summary" text NOT NULL,
  "applied_bias" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "raw_ai_response" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "growth_experiments" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "hypothesis" text NOT NULL,
  "variable" text NOT NULL,
  "control_value" text NOT NULL,
  "challenger_value" text NOT NULL,
  "target_platform" text,
  "status" text DEFAULT 'queued' NOT NULL,
  "target_sample_posts" integer DEFAULT 5 NOT NULL,
  "target_min_views" integer DEFAULT 2500 NOT NULL,
  "source" text DEFAULT 'manual' NOT NULL,
  "weekly_digest_id" text REFERENCES "weekly_ai_digests"("id") ON DELETE SET NULL,
  "result_summary" text,
  "started_at" timestamp,
  "completed_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "saas_feature_ideas" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "weekly_digest_id" text REFERENCES "weekly_ai_digests"("id") ON DELETE SET NULL,
  "category" text NOT NULL,
  "title" text NOT NULL,
  "rationale" text NOT NULL,
  "impact" text DEFAULT 'medium' NOT NULL,
  "effort" text DEFAULT 'medium' NOT NULL,
  "priority_score" integer DEFAULT 50 NOT NULL,
  "status" text DEFAULT 'backlog' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "weekly_ai_digests_workspace_created_idx" ON "weekly_ai_digests" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "growth_experiments_workspace_status_idx" ON "growth_experiments" ("workspace_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "saas_feature_ideas_workspace_status_idx" ON "saas_feature_ideas" ("workspace_id", "status", "priority_score");

CREATE TABLE IF NOT EXISTS "referral_codes" (
  "id" text PRIMARY KEY NOT NULL,
  "code" text NOT NULL UNIQUE,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "owner_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "signups_count" integer DEFAULT 0 NOT NULL,
  "credits_awarded" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "notifications_user_created_idx" ON "notifications" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "notifications_workspace_read_idx" ON "notifications" ("workspace_id", "read_at");
CREATE INDEX IF NOT EXISTS "review_links_post_idx" ON "review_links" ("post_id");
CREATE INDEX IF NOT EXISTS "review_links_workspace_idx" ON "review_links" ("workspace_id");
CREATE INDEX IF NOT EXISTS "review_comments_post_created_idx" ON "review_comments" ("post_id", "created_at");
CREATE INDEX IF NOT EXISTS "post_metrics_workspace_captured_idx" ON "post_metrics_snapshots" ("workspace_id", "captured_at");
CREATE INDEX IF NOT EXISTS "post_metrics_post_platform_idx" ON "post_metrics_snapshots" ("post_id", "platform", "captured_at");
CREATE INDEX IF NOT EXISTS "referral_codes_org_idx" ON "referral_codes" ("organization_id");

CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL UNIQUE,
  "scopes" jsonb DEFAULT '["posts:read","analytics:read"]'::jsonb NOT NULL,
  "last_used_at" timestamp,
  "expires_at" timestamp,
  "revoked_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "outbound_webhooks" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "label" text DEFAULT 'Webhook' NOT NULL,
  "url" text NOT NULL,
  "secret" text NOT NULL,
  "events" jsonb DEFAULT '["post.published","render.completed"]'::jsonb NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "consecutive_failures" integer DEFAULT 0 NOT NULL,
  "last_delivered_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" text PRIMARY KEY NOT NULL,
  "webhook_id" text NOT NULL REFERENCES "outbound_webhooks"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "event_type" text NOT NULL,
  "status_code" integer,
  "success" boolean DEFAULT false NOT NULL,
  "duration_ms" integer DEFAULT 0 NOT NULL,
  "error" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "api_keys_workspace_idx" ON "api_keys" ("workspace_id");
CREATE INDEX IF NOT EXISTS "outbound_webhooks_workspace_active_idx" ON "outbound_webhooks" ("workspace_id", "active");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_webhook_created_idx" ON "webhook_deliveries" ("webhook_id", "created_at");

CREATE TABLE IF NOT EXISTS "promo_kits" (
  "id" text PRIMARY KEY NOT NULL,
  "token" text NOT NULL UNIQUE,
  "workspace_id" text NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "created_by_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "catalog_item_id" text NOT NULL REFERENCES "artist_catalog_items"("id") ON DELETE CASCADE,
  "campaign_id" text REFERENCES "release_campaigns"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "press_note" text DEFAULT '' NOT NULL,
  "require_feedback_for_download" boolean DEFAULT true NOT NULL,
  "allow_master_download" boolean DEFAULT true NOT NULL,
  "include_teaser_clips" boolean DEFAULT true NOT NULL,
  "expires_at" timestamp,
  "revoked_at" timestamp,
  "views_count" integer DEFAULT 0 NOT NULL,
  "downloads_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "promo_kit_feedback" (
  "id" text PRIMARY KEY NOT NULL,
  "promo_kit_id" text NOT NULL REFERENCES "promo_kits"("id") ON DELETE CASCADE,
  "recipient_name" text NOT NULL,
  "recipient_email" text NOT NULL,
  "affiliation" text DEFAULT '' NOT NULL,
  "rating" integer DEFAULT 5 NOT NULL,
  "will_support" boolean DEFAULT true NOT NULL,
  "favorite_drop_label" text,
  "comment" text DEFAULT '' NOT NULL,
  "downloaded_at" timestamp,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "promo_kits_workspace_idx" ON "promo_kits" ("workspace_id", "created_at");
CREATE INDEX IF NOT EXISTS "promo_kits_active_workspace_idx" ON "promo_kits" ("workspace_id", "created_by_user_id", "created_at") WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "promo_kits_track_idx" ON "promo_kits" ("catalog_item_id");
CREATE INDEX IF NOT EXISTS "promo_kit_feedback_kit_idx" ON "promo_kit_feedback" ("promo_kit_id", "created_at");

CREATE INDEX IF NOT EXISTS "background_jobs_post_type_status_idx" ON "background_jobs" ("post_id", "job_type", "status");
CREATE INDEX IF NOT EXISTS "background_jobs_status_type_run_after_idx" ON "background_jobs" ("status", "job_type", "run_after", "created_at");
CREATE INDEX IF NOT EXISTS "background_jobs_running_locked_idx" ON "background_jobs" ("locked_at") WHERE "status" = 'running';
CREATE INDEX IF NOT EXISTS "social_posts_workspace_track_updated_idx" ON "social_posts" ("workspace_id", "catalog_item_id", "updated_at");
CREATE INDEX IF NOT EXISTS "social_posts_user_status_posted_idx" ON "social_posts" ("user_id", "status", "posted_at");
CREATE INDEX IF NOT EXISTS "social_posts_workspace_status_scheduled_idx" ON "social_posts" ("workspace_id", "status", "scheduled_for");
CREATE INDEX IF NOT EXISTS "organizations_stripe_customer_idx" ON "organizations" ("stripe_customer_id") WHERE "stripe_customer_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "usage_events_org_created_idx" ON "usage_events" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "review_links_active_workspace_idx" ON "review_links" ("workspace_id", "created_by_user_id", "created_at") WHERE "revoked_at" IS NULL;
CREATE INDEX IF NOT EXISTS "post_metrics_workspace_user_captured_idx" ON "post_metrics_snapshots" ("workspace_id", "user_id", "captured_at");
CREATE INDEX IF NOT EXISTS "notifications_user_workspace_created_idx" ON "notifications" ("user_id", "workspace_id", "created_at");
`;

export async function ensureSchemaInitialized(): Promise<void> {
  if (!globalForDb.__lilSbdSchemaInitPromise) {
    globalForDb.__lilSbdSchemaInitPromise = (async () => {
      // Execute the idempotent bootstrap DDL in a single round-trip on both remote Postgres
      // and local PGlite (~10-50x faster cold boot than splitting into 130+ sequential queries).
      if (globalForDb.__lilSbdPgClient) {
        await globalForDb.__lilSbdPgClient.unsafe(BOOTSTRAP_DDL);
        return;
      }

      if (globalForDb.__lilSbdPgliteClient) {
        await globalForDb.__lilSbdPgliteClient.exec(BOOTSTRAP_DDL);
        return;
      }

      const statements = BOOTSTRAP_DDL.split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const stmt of statements) {
        await db.execute(sql.raw(stmt));
      }
    })().catch((err) => {
      // Clear failed promise so a transient boot blip does not permanently brick this replica
      globalForDb.__lilSbdSchemaInitPromise = undefined;
      throw err;
    });
  }
  return globalForDb.__lilSbdSchemaInitPromise;
}

export function getDatabaseMode(): "remote_postgres" | "local_pglite" {
  return hasRemoteDatabaseUrl() ? "remote_postgres" : "local_pglite";
}
