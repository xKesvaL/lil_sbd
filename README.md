# LIL SBD (`lilsbd.com` & `studio.lilsbd.com`)

Bun workspaces + Turborepo monorepo powering the public **LIL SBD** artist site (`lilsbd.com`) and the multi-tenant **Artist & Label Social Studio** (`studio.lilsbd.com`), built with **TanStack Start**, **React 19**, **Vite+**, **Drizzle ORM (PostgreSQL)**, **Better Auth**, **FFmpeg**, **Gemini AI**, **Stripe**, and **Tailwind CSS v4**.

---

## Monorepo Structure

```text
lil_sbd/
├── apps/
│   ├── web/              # @lilsbd/web — Public artist site (lilsbd.com, dev port 3000)
│   └── studio/           # @lilsbd/studio — Multi-tenant artist & label studio (studio.lilsbd.com, dev port 3001)
└── packages/
    ├── ui/               # @lilsbd/ui — Shared shadcn/base UI + audiocn components, theme CSS, hooks
    ├── db/               # @lilsbd/db — Shared Drizzle schema & Postgres client
    ├── catalog/          # @lilsbd/catalog — Shared track catalog, providers & smart-link/asset URL helpers
    └── auth/             # @lilsbd/auth — Shared Better Auth server/client config
```

All internal packages under `packages/*` are **JIT TypeScript** packages (no separate build step during dev, instant Vite HMR, explicit subpath exports with no barrel files).

- **`apps/web`** stays lightweight (no FFmpeg, no media volume, no auth/studio dependencies) and owns `public/covers`, `public/presskit`, and `media/songs` (streamed via `/songs/*` so builds never copy or hash lossless WAVs).
- **`apps/studio`** runs in its own isolated container (or split web + dedicated worker containers) with FFmpeg, Direct-to-R2/S3 multipart uploads (or local `/app/.data` storage), multi-tenant workspaces, Better Auth, Stripe billing, Public REST API v1, and real-time SSE job streaming. It keeps the `/socials/*` namespace so future music tools can live alongside it cleanly.

---

## Key Studio Capabilities

- **Multi-Tenant Organizations & Label Workspaces**: Unlimited artist/brand workspaces under an organization with instant workspace switching, 60-second onboarding, plan entitlements (`free`, `creator_pro`, `label_studio`, `enterprise`), usage metering, and immutable audit logs.
- **Dual Content Modes**:
  - **Music Mode**: Universal multi-genre Audio Brain (`65–270 BPM` with sub-harmonic kick disambiguation and drop-weighted octave detection), acoustic auto-sync, beat-cut multi-take editing, timezone-accurate release rollouts, and 9:16 promo Story cards.
  - **Creator Brand Mode**: Create talking-head, studio vlog, and behind-the-scenes posts without requiring a master track, complete with an in-app **Creator Mic + Teleprompter** recorder and brand-voice AI copywriting.
- **Cloud-Native Media & Worker Pipeline**:
  - **Direct-to-R2/S3 Presigned Multipart Uploads** with IndexedDB resumable browser checkpoints (falls back automatically to chunked proxy uploads on local NVMe).
  - **HDR-to-SDR BT.709 Tone-Mapping & CFR Normalization** on video ingest.
  - **Decoupled Worker Topology** (`STUDIO_WORKER_MODE`: `embedded`, `web_only`, `worker_all`, `worker_media`, `worker_io`) with fair-share per-workspace queuing, lease heartbeats, poison-pill dead-lettering, and graceful `SIGTERM` drain.
- **Realtime Creator UX & Visual Planning**:
  - **Server-Sent Events (SSE)** push (`/api/socials/events`) and an **In-App Notification Center** for live render progress, publishing results, and external approvals.
  - **Drag-and-Drop Calendar**, **Instagram 3-Column Visual Grid Planner** (drag to swap slots), **Inline Quick-Edit** without unapproving, and **Bulk Schedule Shift** (`+1d` / `+7d`).
  - **B-Roll Vault DAM** with instant search, energy/vibe/unused filters, sorting, and bulk tag/delete actions.
- **Collaboration, Analytics & Growth**:
  - **Shareable Client / Label Approval Links** (`/review/$token`) with HMAC-signed private video playback, frame-accurate `@0:07.4` comments, and 1-click Approve / Request Changes sign-off.
  - **Cross-Platform Analytics & Closed-Loop AI Insights** (`/socials/analytics`) comparing Reels, TikTok, YouTube Shorts, and Music vs. Creator Brand ROI — feeding winning hooks and presets back into Gemini AI Director.
  - **PLG Referral Program** awarding bonus renders per invited artist/label.
- **Monetization, Public API & Enterprise Security**:
  - **Stripe Checkout, Billing Portal & Signed Webhooks** (`/api/billing/stripe-webhook`).
  - **Public REST API v1** (`/api/v1/posts`, `/api/v1/analytics`, `/api/v1/openapi`) with SHA-256 hashed scoped API keys, sliding-window rate limiting, and **SSRF-Protected HMAC-Signed Outbound Webhooks**.
  - **Security & Compliance**: AES-256-GCM OAuth token encryption at rest, signed OAuth `state`/PKCE cookies, FFmpeg `textfile` + `-protocol_whitelist file,pipe`, Meta Deauth/Data Deletion webhooks, TikTok Direct Post compliance (`creator_info/query` + `status/fetch`), Prometheus `/api/metrics`, and 1-click redacted **GDPR/SOC 2 Compliance Bundle Export**.

---

## Quick Start

### Prerequisites (Local Development)

- **[Bun](https://bun.sh/)** (`1.3+`)
- **PostgreSQL** (`DATABASE_URL` in `.env` — shared by both apps)
- **[FFmpeg & ffprobe](https://ffmpeg.org/download.html)** available on your `PATH` *(required by `apps/studio` for audio BPM/drop analysis, acoustic auto-sync, HDR tone-mapping, and 1080×1920 vertical video rendering — pre-installed in [`apps/studio/Dockerfile`](./apps/studio/Dockerfile))*

```bash
bun install
cp .env.example .env
bun run dev
```

This starts both apps via Turborepo:
- Public site (`@lilsbd/web`): `http://localhost:3000`
- Studio (`@lilsbd/studio`): `http://localhost:3001`

### Common Commands

| Command | Description |
| :--- | :--- |
| `bun run dev` | Run both `apps/web` (`:3000`) and `apps/studio` (`:3001`) |
| `bun run dev:web` | Run only `apps/web` (`:3000`) |
| `bun run dev:studio` | Run only `apps/studio` (`:3001`) |
| `bun run --filter @lilsbd/studio worker` | Run a standalone Studio background worker process (respects `STUDIO_WORKER_MODE`) |
| `bun run build` | Production build for all apps (Turborepo cached) |
| `bun run build:web` / `bun run build:studio` | Production build for a single app |
| `bun run test` | Run all Vitest suites across the monorepo (uses isolated in-memory PGlite) |
| `bun run typecheck` | Run strict `tsc --noEmit` across all 6 workspace packages |
| `bun run lint` | Run Vite+ type-aware lint |
| `bun run db:generate` / `db:push` / `db:studio` | Run Drizzle Kit commands in `packages/db` |
| `bun run ui:add <component>` | Add a shadcn component straight into `packages/ui` |

---

## Environment Variables Overview

Copy `.env.example` to `.env` for local development (both apps load the root `.env` automatically), or configure each service's environment variables in **Coolify**.

| Variable | App(s) | Requirement | Purpose | Jump to |
| :--- | :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Web + Studio | **Required (Prod)** | Shared PostgreSQL connection string (used by Studio and Web `/listen/$slug` Smart Links) | [2. Database & Storage](#2-database--local-storage) |
| `PUBLIC_SITE_URL` / `VITE_PUBLIC_SITE_URL` | Studio | **Required (Prod)** | Public site origin (`https://lilsbd.com`) used for Smart Links, cover/audio preview URLs, and on-demand FFmpeg asset fetch | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `PUBLIC_APP_URL` | Studio | **Required (IG Reels)** | Studio HTTPS origin (`https://studio.lilsbd.com`) for OAuth callbacks, Discord links & signed Meta media URLs | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `BETTER_AUTH_SECRET` | Studio | **Required (Prod)** | Signs studio login sessions (required in production; fails fast if omitted) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `TOKEN_ENCRYPTION_KEY` | Studio | **Recommended (Prod)** | Dedicated AES-256-GCM key for OAuth tokens & outbound webhook secrets at rest (falls back to `BETTER_AUTH_SECRET`) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `BETTER_AUTH_URL` | Studio | **Required (Prod)** | Canonical Studio origin for Better Auth (`https://studio.lilsbd.com`) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `AUTH_COOKIE_DOMAIN` / `AUTH_TRUSTED_ORIGINS` | Studio (+ Web later) | Optional | Optional cross-subdomain auth cookies (e.g. `.lilsbd.com` in prod; ignored on localhost) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `ADMIN_EMAIL` / `PUBLIC_SIGNUP_ENABLED` | Studio | **Recommended (Prod)** | Controls owner admin privileges and whether public multi-tenant signup is enabled at `/login` | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `SOCIAL_DATA_DIR` | Studio | Optional | Local data/media folder (default `.data`; `/app/.data` in Docker) | [2. Database & Storage](#2-database--local-storage) |
| `STUDIO_WORKER_MODE` | Studio | Optional | Worker topology: `embedded` (default), `web_only`, `worker_all`, `worker_media`, `worker_io` | [4. Workers, Cron & Alerts](#4-workers-cron-heartbeat--discord-alerts) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Studio | **Recommended** | Powers AI dead-air trimming, edit direction, closed-loop copywriting & Creator Brand copy | [3. Gemini AI Director](#3-gemini-ai-director--copywriter) |
| `CRON_SECRET` | Studio | **Recommended (Prod)** | Secures header-only `POST /api/socials/cron` heartbeat endpoint | [4. Workers, Cron & Alerts](#4-workers-cron-heartbeat--discord-alerts) |
| `METRICS_TOKEN` | Studio | Optional | Bearer token protecting Prometheus `GET /api/metrics` (defaults to `CRON_SECRET` in prod) | [4. Workers, Cron & Alerts](#4-workers-cron-heartbeat--discord-alerts) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Studio | Optional (YT + Login) | 1-click YouTube Shorts OAuth, auto-refreshing uploads, and "Sign in with Google" on `/login` | [5. YouTube Shorts](#5-youtube-shorts-google-cloud-console) |
| `META_APP_ID` / `META_APP_SECRET` | Studio | Optional (IG Reels) | Instagram Reels/Stories/Carousels OAuth, proactive 60-day token refresh & signed compliance webhooks | [6. Instagram Reels](#6-instagram-reels-meta-for-developers) |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | Studio | Optional (TikTok) | TikTok OAuth, Inbox Draft Push & audited Direct Post | [7. TikTok](#7-tiktok-tiktok-for-developers) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL`, `STUDIO_DIRECT_S3_UPLOADS` | Studio | Optional | Enables Direct-to-R2/S3 presigned multipart uploads & permanent object storage | [8. Cloudflare R2 / S3](#8-optional-object-storage-cloudflare-r2--hetzner-s3) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_CREATOR_PRO`, `STRIPE_PRICE_LABEL_STUDIO` | Studio | Optional | Enables Stripe Checkout, Billing Portal & subscription webhook automation | [9. Stripe Billing](#9-optional-stripe-billing) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | Studio | Optional | 1-click GitHub & Discord sign-in buttons on `/login` | [10. Studio Login OAuth](#10-optional-studio-login-oauth-google-github--discord) |
| `VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST` | Web | Optional | Public site analytics (build-time client env vars) | [11. PostHog Analytics](#11-optional-posthog-analytics) |

> **Tip:** Once Studio is running, sign in with `ADMIN_EMAIL` and open **`/socials/settings?section=system`** to inspect **Production Readiness Diagnostics**, manage **Stripe Billing**, generate **Developer API Keys**, register **Outbound Webhooks**, and export **GDPR/SOC 2 Compliance Bundles**.

---

## Step-by-Step Environment Variable Tutorial

### 1. Core URLs & Studio Auth

These control Better Auth session signing, AES-256-GCM secret encryption at rest, OAuth callback URLs, cross-app links between `studio.lilsbd.com` and `lilsbd.com`, and signup access at `/login`.

```env
# Public artist site origin (used by Studio for Smart Links and /covers + /songs asset resolution)
PUBLIC_SITE_URL="https://lilsbd.com"
VITE_PUBLIC_SITE_URL="https://lilsbd.com"

# Studio origin & secrets
BETTER_AUTH_SECRET="replace-with-a-64-char-random-hex-secret"
TOKEN_ENCRYPTION_KEY="replace-with-a-separate-64-char-random-hex-secret"
BETTER_AUTH_URL="https://studio.lilsbd.com"
PUBLIC_APP_URL="https://studio.lilsbd.com"

# Optional cross-subdomain auth cookies (ignored automatically on localhost)
AUTH_COOKIE_DOMAIN=".lilsbd.com"
AUTH_TRUSTED_ORIGINS="https://lilsbd.com,https://studio.lilsbd.com"

# Platform owner email & multi-tenant registration control
ADMIN_EMAIL="you@lilsbd.com"
PUBLIC_SIGNUP_ENABLED="true"
```

1. **Generate `BETTER_AUTH_SECRET` and `TOKEN_ENCRYPTION_KEY`** (run twice in any terminal):
   ```bash
   openssl rand -hex 32
   ```
   *(PowerShell alternative: `-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })`)*
2. **Set URLs (no trailing slashes)**:
   - **Local dev**: `PUBLIC_SITE_URL` / `VITE_PUBLIC_SITE_URL` = `http://localhost:3000`; `BETTER_AUTH_URL` / `PUBLIC_APP_URL` = `http://localhost:3001`.
   - **Production**: `PUBLIC_SITE_URL` / `VITE_PUBLIC_SITE_URL` = `https://lilsbd.com`; `BETTER_AUTH_URL` / `PUBLIC_APP_URL` = `https://studio.lilsbd.com`.
   - Note: `VITE_PUBLIC_SITE_URL` is inlined into Studio's client bundle at build time, so mark it as **Available at Buildtime** in Coolify.
3. **Access mode (`ADMIN_EMAIL` + `PUBLIC_SIGNUP_ENABLED`)**:
   - `ADMIN_EMAIL` receives platform admin visibility (system readiness diagnostics & Enterprise plan defaults).
   - Set `PUBLIC_SIGNUP_ENABLED="false"` to restrict registration strictly to `ADMIN_EMAIL`, or `"true"` to allow self-serve multi-tenant artist & label onboarding.

---

### 2. Database & Local Storage

```env
DATABASE_URL="postgresql://postgres:password@your-postgres-host:5432/lil_sbd"
SOCIAL_DATA_DIR=".data"
```

- **`DATABASE_URL` (PostgreSQL)**:
  - Both `apps/web` (for `/listen/$slug` Smart Links) and `apps/studio` connect to the same PostgreSQL database via `@lilsbd/db`.
  - All tables, tenant columns, and composite indexes auto-initialize cleanly on first boot via `ensureSchemaInitialized()` in [`packages/db/src/index.ts`](./packages/db/src/index.ts).
  - If `DATABASE_URL` is omitted locally, Studio falls back to local PGlite (`.data/pglite`) while Web gracefully falls back to static [`packages/catalog/src/songs.ts`](./packages/catalog/src/songs.ts). Vitest tests always run on isolated in-memory PGlite.
- **`SOCIAL_DATA_DIR` (`apps/studio` only)**:
  - Scratch & local media directory (defaults to `.data` locally and `/app/.data` inside [`apps/studio/Dockerfile`](./apps/studio/Dockerfile)).
  - **On Coolify**: Do **not** override `SOCIAL_DATA_DIR` with `.data` — mount a persistent volume at `/app/.data` on the Studio service (or configure Cloudflare R2 / S3 for stateless multi-container scaling).

---

### 3. Gemini AI Director & Copywriter

Gemini inspects a tiny `360p @ 2fps` muted proxy of your raw clip alongside your track's DSP BPM/Drop/Highlight markers, workspace Brand Voice, and closed-loop historical analytics insights to trim dead air, choose the best drop window and FX preset, and write direct, non-corny copy.

```env
GEMINI_API_KEY="AIzaSy..."
GEMINI_MODEL="gemini-2.5-flash"
```

1. Go to **[Google AI Studio](https://aistudio.google.com/apikey)** and create an API key.
2. Paste it into `GEMINI_API_KEY` on the Studio service (sent via `x-goog-api-key` header, never in URL query strings).
3. **`GEMINI_MODEL`** (optional) defaults to `gemini-2.5-flash` and can be overridden in Settings (validated server-side against your organization's plan entitlements).
4. If `GEMINI_API_KEY` is unset or rate-limited, Auto-Edit falls back to deterministic DSP framing and **Full Autopilot** automatically holds the clip in Review instead of publishing template copy.

---

### 4. Workers, Cron Heartbeat & Discord Alerts

Studio supports both single-container deployment (`STUDIO_WORKER_MODE="embedded"`) and horizontally scaled web + worker fleets (`web_only` + standalone `worker_media` / `worker_io` containers running `bun run --filter @lilsbd/studio worker`).

```env
STUDIO_WORKER_MODE="embedded" # embedded | web_only | worker_all | worker_media | worker_io
CRON_SECRET="replace-with-another-random-32-char-secret"
METRICS_TOKEN="replace-with-prometheus-scrape-token"
```

#### Step A — Set `CRON_SECRET` & Scheduled Ping
1. Generate a random secret (`openssl rand -hex 32`) and save it as `CRON_SECRET` on the Studio service.
2. **Coolify Scheduled Task** (runs inside the Studio container every **5 minutes**, `*/5 * * * *` — paste as a **single line**):
   ```sh
   curl -fsS -X POST "http://127.0.0.1:3000/api/socials/cron" -H "Authorization: Bearer $CRON_SECRET"
   ```
3. **External cron** (Uptime Kuma / cron-job.org / manual CLI) — single-line `POST` request:
   ```bash
   curl -fsS -X POST "https://studio.lilsbd.com/api/socials/cron" -H "Authorization: Bearer YOUR_CRON_SECRET"
   ```
   *(Header-only `POST` — accepts `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret: <CRON_SECRET>`.)*

#### Step B — Observability & Health Endpoints
- `GET /api/healthz`: Lightweight liveness probe (used by Docker `HEALTHCHECK`).
- `GET /api/readyz`: Readiness probe checking Postgres latency, storage mode, worker mode, and queue depth.
- `GET /api/metrics`: Prometheus text exposition endpoint (protected by `Authorization: Bearer <METRICS_TOKEN>` or `CRON_SECRET` in production).

#### Step C — Configure Discord Webhook Alerts (Stored per Workspace in Settings)
1. In your private Discord server, open **Channel Settings → Integrations → Webhooks → New Webhook**.
2. Copy the webhook URL (`https://discord.com/api/webhooks/...`).
3. Open **`https://studio.lilsbd.com/socials/settings`** → paste into **Discord Webhook Alerts** → click **Send Test Alert** → **Save Defaults**.

---

### 5. YouTube Shorts (Google Cloud Console)

```env
GOOGLE_CLIENT_ID="xxxx.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="GOCSPX-xxxx"
```
*(Aliases `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET` are also supported.)*

1. Go to **[Google Cloud Console](https://console.cloud.google.com/)** → enable **YouTube Data API v3**.
2. Configure **OAuth consent screen** with scopes:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
3. Create a **Web application** OAuth Client ID and add Authorized redirect URIs:
   ```text
   http://localhost:3001/api/socials/oauth/youtube_shorts
   https://studio.lilsbd.com/api/socials/oauth/youtube_shorts
   http://localhost:3001/api/auth/callback/google
   https://studio.lilsbd.com/api/auth/callback/google
   ```
4. Save `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, restart Studio, open **`/socials/settings`**, and click **Connect OAuth** on **YouTube Shorts** (automatically uses YouTube category `10` Music for Music Mode posts and `22` People & Blogs for Creator Brand Mode posts).

---

### 6. Instagram Reels (Meta for Developers)

```env
META_APP_ID="your_meta_app_id"
META_APP_SECRET="your_meta_app_secret"
```
*(Aliases `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` are also supported.)*

1. Switch your Instagram account to **Creator** or **Business** and link it to a **Facebook Page** you admin.
2. In **[Meta for Developers](https://developers.facebook.com/apps/)**, create an app with use case **`Manage messaging & content on Instagram`** and choose **`API setup with Facebook login`**.
3. Add permissions: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` (and `business_management` if shown).
4. Under **Valid OAuth Redirect URIs**, add:
   ```text
   http://localhost:3001/api/socials/oauth/instagram_reels
   https://studio.lilsbd.com/api/socials/oauth/instagram_reels
   ```
5. For Meta App Review (production public SaaS), register these HMAC-verified compliance webhooks in Meta App Dashboard:
   - **Deauthorize Callback URL**: `https://studio.lilsbd.com/api/socials/webhooks/meta-deauth`
   - **Data Deletion Request URL**: `https://studio.lilsbd.com/api/socials/webhooks/meta-data-deletion`
6. Studio automatically refreshes expiring 60-day long-lived Meta tokens and signs short-lived HTTPS media URLs when Meta fetches Reels, Image/Video Stories, or Carousels.

---

### 7. TikTok (TikTok for Developers)

```env
TIKTOK_CLIENT_KEY="your_tiktok_client_key"
TIKTOK_CLIENT_SECRET="your_tiktok_client_secret"
```

1. In **[TikTok for Developers](https://developers.tiktok.com/)**, create an app and enable **Login Kit** + **Content Posting API**.
2. Add Redirect URIs under **Login Kit**:
   - Local dev: `http://localhost:3001/api/socials/oauth/tiktok`
   - Production: `https://studio.lilsbd.com/api/socials/oauth/tiktok`
3. Enable scopes: `user.info.basic`, `video.upload` *(Inbox Draft Push)*, `video.publish` *(Direct Post)*.
4. Copy **Client Key** / **Client Secret** into Studio env vars and connect in **`/socials/settings`**.

> **Direct Post & Inbox Compliance**: Inbox Draft Push works immediately in sandbox/unreviewed mode. Direct Post automatically calls TikTok's `creator_info/query` endpoint before upload, respects creator privacy/duet/stitch/comment settings, and polls `post/publish/status/fetch` to completion.

---

### 8. Optional Object Storage (Cloudflare R2 / Hetzner S3)

Leave blank to use Studio's local `/app/.data` volume, or configure **Cloudflare R2** ($0 egress fees — strongly recommended for video SaaS) or any S3-compatible bucket:

```env
S3_ENDPOINT="https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
S3_BUCKET="lilsbd-media"
S3_REGION="auto"
S3_ACCESS_KEY_ID="your_r2_access_key_id"
S3_SECRET_ACCESS_KEY="your_r2_secret_access_key"
S3_PUBLIC_URL="https://media.lilsbd.com"
STUDIO_DIRECT_S3_UPLOADS="true"
```

When `S3_*` and `STUDIO_DIRECT_S3_UPLOADS="true"` are configured, Studio issues AWS SigV4 presigned multipart upload URLs (`/api/socials/uploads/presign-init`) so browsers upload large video files directly to R2/S3 in parallel with IndexedDB resume support — bypassing the Bun web server completely. Configure a CORS rule on your R2/S3 bucket allowing `PUT` from your `PUBLIC_APP_URL` origin and exposing the `ETag` response header.

---

### 9. Optional Stripe Billing

```env
STRIPE_SECRET_KEY="sk_live_..."
STRIPE_WEBHOOK_SECRET="whsec_..."
STRIPE_PRICE_CREATOR_PRO="price_..."
STRIPE_PRICE_LABEL_STUDIO="price_..."
```

1. Create **Creator Pro** and **Label Studio** recurring prices in the Stripe Dashboard and set their Price IDs above.
2. Add a Stripe webhook endpoint pointing to `https://studio.lilsbd.com/api/billing/stripe-webhook` subscribed to:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.payment_failed`
3. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`. Users can then upgrade or open the Billing Portal directly from **`/socials/settings?section=system`**.

---

### 10. Optional Studio Login OAuth (Google, GitHub & Discord)

Email + password login (8-character minimum) works out of the box. Add any of these to enable 1-click social login on `/login`:

```env
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""
DISCORD_CLIENT_ID=""
DISCORD_CLIENT_SECRET=""
```

Callback URLs:
- Google: `https://studio.lilsbd.com/api/auth/callback/google`
- GitHub: `https://studio.lilsbd.com/api/auth/callback/github`
- Discord: `https://studio.lilsbd.com/api/auth/callback/discord`

---

### 11. Optional PostHog Analytics (`apps/web`)

Configured in [`apps/web/src/integrations/posthog/provider.tsx`](./apps/web/src/integrations/posthog/provider.tsx):

```env
VITE_POSTHOG_KEY="phc_..."
VITE_POSTHOG_HOST="https://eu.i.posthog.com"
```

Mark both as **Available at Buildtime** in Coolify on the `apps/web` service.

---

## Coolify Production Deployment Guide

Both services deploy directly from this same Git repository using BuildKit cache mounts (`--mount=type=cache`) and per-Dockerfile ignore files (`apps/web/Dockerfile.dockerignore` and `apps/studio/Dockerfile.dockerignore`) so each image only transfers and builds its own code and assets.

### Step 1 — Shared PostgreSQL Database

1. In Coolify, create **+ New Resource → Database → PostgreSQL** (16 or 17) and start it.
2. Copy the internal **Postgres URL** (`postgresql://postgres:...@<container-name>:5432/postgres`).

### Step 2 — Deploy `lilsbd.com` (`apps/web`)

- **Build Pack**: `Dockerfile` | **Base Directory**: `/` | **Dockerfile Location**: `/apps/web/Dockerfile`
- **Domains**: `https://lilsbd.com` | **Ports Exposes**: `3000`
- **Watch Paths** (*Configuration → General → Watch Paths*):
  ```text
  apps/web/**
  packages/ui/**
  packages/catalog/**
  packages/db/**
  package.json
  bun.lock
  tsconfig.base.json
  ```
- **Env**: `DATABASE_URL` (**Runtime only**); optional `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST` (**Available at Buildtime**).
- **Advanced → Build**:
  - **Use Docker Build Cache**: Enabled
  - **Build Arguments**: Managed manually in Dockerfile *(prevents Coolify from injecting `ARG`s above `bun install`)*
  - **Source Commit Availability**: Excluded *(maximizes cache reuse)*

### Step 3 — Deploy `studio.lilsbd.com` (`apps/studio`)

- **Build Pack**: `Dockerfile` | **Base Directory**: `/` | **Dockerfile Location**: `/apps/studio/Dockerfile` *(non-root Bun 1.4.5 image + FFmpeg + DejaVu fonts + `/api/healthz` `HEALTHCHECK`; excludes `apps/web` from build context)*
- **Domains**: `https://studio.lilsbd.com` | **Ports Exposes**: `3000`
- **Watch Paths** (*Configuration → General → Watch Paths*):
  ```text
  apps/studio/**
  packages/ui/**
  packages/catalog/**
  packages/db/**
  packages/auth/**
  package.json
  bun.lock
  tsconfig.base.json
  ```
- **Env**: Mark **only** `VITE_PUBLIC_SITE_URL` as **Available at Buildtime**. Keep `DATABASE_URL`, auth/encryption secrets, OAuth keys, S3/R2, Stripe, Gemini, and worker vars strictly **Runtime only** so changing secrets never busts Docker build caches.
- **Advanced → Build**:
  - **Use Docker Build Cache**: Enabled
  - **Build Arguments**: Managed manually in Dockerfile *(Dockerfiles declare `ARG VITE_PUBLIC_SITE_URL` and `ARG SOURCE_COMMIT` after `bun install`)*
  - **Source Commit Availability**: Included *(injects real Git SHA into `/api/healthz` `buildId` without busting `bun install` or `apt-get install ffmpeg`)*
- **Storage**: Mount a persistent volume at `/app/.data` (or configure Cloudflare R2 for stateless multi-replica scaling).
- **Scheduled Task (`*/5 * * * *`)** *(single-line command; uses the container's `CRON_SECRET` env var)*:
  ```sh
  curl -fsS -X POST "http://127.0.0.1:3000/api/socials/cron" -H "Authorization: Bearer $CRON_SECRET"
  ```
- **Optional Scaling to Dedicated Workers**: When traffic grows, set `STUDIO_WORKER_MODE=web_only` on the web service (with Cloudflare R2 enabled) and deploy dedicated worker services from the same image overriding the start command to `bun run --filter @lilsbd/studio worker` with `STUDIO_WORKER_MODE=worker_media` (FFmpeg/audio) and `STUDIO_WORKER_MODE=worker_io` (publishing/AI/webhooks).

### Step 4 — Coolify Server Build-Speed Checklist

- **Git Submodules**: Disable on both apps (no submodules in this repo).
- **BuildKit Cache Retention** (*Server → Advanced → Docker Cleanup*): Keep moderate disk cleanup thresholds rather than pruning build cache on every deploy, so `bun-cache`, `apt-cache`, and `presskit-thumbs` BuildKit mounts stay warm.
- **Concurrent Builds** (*Server → Settings*): Set to `1` on VPS instances with ≤ 4 vCPUs / ≤ 8 GB RAM so shared `packages/*` pushes build `web` and `studio` sequentially without starving live FFmpeg renders.
- **Verify Cache Hits**: Temporarily set `BUILDKIT_PROGRESS=plain` on an app if you want line-by-line confirmation that `bun install`, `apt-get`, and `COPY apps/web/media/songs` report `CACHED`.

---

## Studio Architecture & API Reference

### UI Routes (`apps/studio/src/routes/`)
- `/` — Redirects to `/socials`
- `/login` — Better Auth sign-in / multi-tenant signup ([`login.tsx`](./apps/studio/src/routes/login.tsx))
- `/socials` — Drop Zone + Review Inbox + In-App Camera/Teleprompter ([`socials.index.tsx`](./apps/studio/src/routes/socials.index.tsx))
- `/socials/queue` — Autopilot Queue, Drag-and-Drop Cadence Calendar, 3-Column Visual Grid Planner & Inline Quick-Edit ([`socials.queue.tsx`](./apps/studio/src/routes/socials.queue.tsx))
- `/socials/vault` — B-Roll Vault DAM (search, filters, bulk actions), Fill Next 2 Weeks & Evergreen Recycle ([`socials.vault.tsx`](./apps/studio/src/routes/socials.vault.tsx))
- `/socials/releases` — Track Catalog, Audio Brain, Release Rollouts & 9:16 Promo Stories ([`socials.releases.tsx`](./apps/studio/src/routes/socials.releases.tsx))
- `/socials/analytics` — Cross-Platform Analytics, Music vs. Creator Brand ROI, Closed-Loop AI Insights, Approval Links & PLG Referrals ([`socials.analytics.tsx`](./apps/studio/src/routes/socials.analytics.tsx))
- `/socials/settings` — Channels OAuth, Cadence Defaults, Discord Alerts, Stripe Billing, Developer API Keys, Outbound Webhooks, Compliance Export & Diagnostics ([`socials.settings.tsx`](./apps/studio/src/routes/socials.settings.tsx))
- `/review/$token` — Public no-login Client / Label Review page with signed video playback & frame-accurate `@0:07.4` comments ([`review.$token.tsx`](./apps/studio/src/routes/review.$token.tsx))

### Key HTTP & Public API Endpoints (`apps/studio/src/routes/api/`)
- **Public REST API v1** *(Bearer `stdo_live_*` scoped keys + rate limiting)*:
  - `GET /api/v1/posts` (`posts:read`) & `POST /api/v1/posts` (`posts:write`)
  - `GET /api/v1/analytics` (`analytics:read`)
  - `GET /api/v1/openapi` (OpenAPI 3.1 JSON spec)
- **Realtime & Uploads**:
  - `GET /api/socials/events` — Authenticated workspace-scoped SSE stream
  - `POST /api/socials/uploads/presign-init`, `presign-complete`, `presign-abort` — Direct-to-R2/S3 multipart presigning
  - `POST /api/socials/uploads/init`, `PUT /api/socials/uploads/$uploadId` — Resumable chunked proxy fallback
  - `GET / HEAD /api/socials/media/$` — Authenticated / HMAC-signed media delivery with HTTP `206 Range` support
- **Billing & Platform Webhooks**:
  - `POST /api/billing/stripe-webhook` — HMAC-verified Stripe subscription lifecycle handler
  - `POST /api/socials/webhooks/meta-deauth` & `meta-data-deletion` — HMAC-verified Meta App Review callbacks
- **SRE & Operations**:
  - `GET /api/healthz` — Liveness probe
  - `GET /api/readyz` — Readiness + DB/queue/storage status
  - `GET /api/metrics` — Prometheus metrics exposition
  - `POST /api/socials/cron` — Header-authenticated unattended autopilot heartbeat
