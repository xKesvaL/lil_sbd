# LIL SBD (`lilsbd.com` & `studio.lilsbd.com`)

Bun workspaces + Turborepo monorepo powering the public **LIL SBD** artist site (`lilsbd.com`) and the separate producer studio (`studio.lilsbd.com`), built with **TanStack Start**, **React 19**, **Vite+**, **Drizzle ORM (PostgreSQL)**, **Better Auth**, **FFmpeg**, **Gemini AI**, and **Tailwind CSS v4**.

---

## Monorepo Structure

```text
lil_sbd/
├── apps/
│   ├── web/              # @lilsbd/web — Public artist site (lilsbd.com, dev port 3000)
│   └── studio/           # @lilsbd/studio — Producer studio (studio.lilsbd.com, dev port 3001)
└── packages/
    ├── ui/               # @lilsbd/ui — Shared shadcn/base UI + audiocn components, theme CSS, hooks
    ├── db/               # @lilsbd/db — Shared Drizzle schema & Postgres client
    ├── catalog/          # @lilsbd/catalog — Shared track catalog, providers & smart-link/asset URL helpers
    └── auth/             # @lilsbd/auth — Shared Better Auth server/client config
```

All internal packages under `packages/*` are **JIT TypeScript** packages (no separate build step during dev, instant Vite HMR, explicit subpath exports with no barrel files).

- **`apps/web`** stays lightweight (no FFmpeg, no media volume, no auth/studio dependencies) and owns `public/covers`, `public/songs`, and `public/presskit`.
- **`apps/studio`** runs in its own isolated container with FFmpeg, persistent media storage (`/app/.data`), the background Autopilot worker, and Better Auth. It keeps the `/socials/*` namespace so future music tools (mixing, etc.) can live alongside it cleanly.

---

## Quick Start

### Prerequisites (Local Development)

- **[Bun](https://bun.sh/)** (`1.3+`)
- **PostgreSQL** (`DATABASE_URL` in `.env` — shared by both apps)
- **[FFmpeg & ffprobe](https://ffmpeg.org/download.html)** available on your `PATH` *(required by `apps/studio` for audio BPM/drop analysis, acoustic auto-sync, and 1080×1920 vertical video rendering — pre-installed in [`apps/studio/Dockerfile`](./apps/studio/Dockerfile))*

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
| `PUBLIC_APP_URL` | Studio | **Required (IG Reels)** | Studio HTTPS origin (`https://studio.lilsbd.com`) for OAuth callbacks, Discord links & Meta video fetch | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `BETTER_AUTH_SECRET` | Studio | **Required (Prod)** | Signs studio login sessions | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `BETTER_AUTH_URL` | Studio | **Required (Prod)** | Canonical Studio origin for Better Auth (`https://studio.lilsbd.com`) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `AUTH_COOKIE_DOMAIN` / `AUTH_TRUSTED_ORIGINS` | Studio (+ Web later) | Optional | Optional cross-subdomain auth cookies (e.g. `.lilsbd.com` in prod; ignored on localhost) | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `ADMIN_EMAIL` / `PUBLIC_SIGNUP_ENABLED` | Studio | **Recommended (Prod)** | Locks `/login` registration to your email only | [1. Core URLs & Auth](#1-core-urls--studio-auth) |
| `SOCIAL_DATA_DIR` | Studio | Optional | Local data/media folder (default `.data`; `/app/.data` in Docker) | [2. Database & Storage](#2-database--local-storage) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Studio | **Recommended** | Powers AI dead-air trimming, edit direction & captions | [3. Gemini AI Director](#3-gemini-ai-director--copywriter) |
| `CRON_SECRET` | Studio | **Recommended (Prod)** | Secures `POST /api/socials/cron` heartbeat endpoint | [4. Cron & Discord Alerts](#4-unattended-cron-heartbeat--discord-alerts) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Studio | Optional (YT Shorts) | 1-click YouTube Shorts OAuth & auto-refreshing uploads | [5. YouTube Shorts](#5-youtube-shorts-google-cloud-console) |
| `META_APP_ID` / `META_APP_SECRET` | Studio | Optional (IG Reels) | Instagram Reels OAuth & 60-day long-lived token exchange | [6. Instagram Reels](#6-instagram-reels-meta-for-developers) |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | Studio | Optional (TikTok) | TikTok OAuth & Inbox Draft Push / Direct Post | [7. TikTok](#7-tiktok-tiktok-for-developers) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL` | Studio | Optional | Offloads permanent renders & masters to Cloudflare R2 / S3 | [8. Cloudflare R2 / S3](#8-optional-object-storage-cloudflare-r2--hetzner-s3) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | Studio | Optional | "Sign in with GitHub" button on `/login` | [9. Studio Login OAuth](#9-optional-studio-login-oauth-github--discord) |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | Studio | Optional | "Sign in with Discord" button on `/login` | [9. Studio Login OAuth](#9-optional-studio-login-oauth-github--discord) |
| `VITE_POSTHOG_KEY` / `VITE_POSTHOG_HOST` | Web | Optional | Public site analytics (build-time client env vars) | [10. PostHog Analytics](#10-optional-posthog-analytics) |

> **Tip:** Once Studio is running, open **`/socials/settings`** and scroll to **Production Readiness Diagnostics** to verify every integration live.

---

## Step-by-Step Environment Variable Tutorial

### 1. Core URLs & Studio Auth

These control Better Auth session signing, OAuth callback URLs, cross-app links between `studio.lilsbd.com` and `lilsbd.com`, and who can create an account at `/login`.

```env
# Public artist site origin (used by Studio for Smart Links and /covers + /songs asset resolution)
PUBLIC_SITE_URL="https://lilsbd.com"
VITE_PUBLIC_SITE_URL="https://lilsbd.com"

# Studio origin
BETTER_AUTH_SECRET="replace-with-a-64-char-random-hex-secret"
BETTER_AUTH_URL="https://studio.lilsbd.com"
PUBLIC_APP_URL="https://studio.lilsbd.com"

# Optional cross-subdomain auth cookies (ignored automatically on localhost)
AUTH_COOKIE_DOMAIN=".lilsbd.com"
AUTH_TRUSTED_ORIGINS="https://lilsbd.com,https://studio.lilsbd.com"

# Lock studio registration strictly to your own email in production
ADMIN_EMAIL="you@lilsbd.com"
PUBLIC_SIGNUP_ENABLED="false"
```

1. **Generate `BETTER_AUTH_SECRET`** (run in any terminal):
   ```bash
   openssl rand -hex 32
   ```
   *(PowerShell alternative: `-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })`)*
2. **Set URLs (no trailing slashes)**:
   - **Local dev**: `PUBLIC_SITE_URL` / `VITE_PUBLIC_SITE_URL` = `http://localhost:3000`; `BETTER_AUTH_URL` / `PUBLIC_APP_URL` = `http://localhost:3001`.
   - **Production**: `PUBLIC_SITE_URL` / `VITE_PUBLIC_SITE_URL` = `https://lilsbd.com`; `BETTER_AUTH_URL` / `PUBLIC_APP_URL` = `https://studio.lilsbd.com`.
   - Note: `VITE_PUBLIC_SITE_URL` is inlined into Studio's client bundle at build time, so mark it as **Available at Buildtime** in Coolify.
3. **Lock down signups (`ADMIN_EMAIL` + `PUBLIC_SIGNUP_ENABLED`)**:
   - Set `ADMIN_EMAIL` to your personal login email and `PUBLIC_SIGNUP_ENABLED="false"`.
   - Only that exact email will be allowed to register at `/login`; anyone else receives `403 FORBIDDEN`.
   - Flip `PUBLIC_SIGNUP_ENABLED="true"` if you ever want to open multi-producer workspaces.

---

### 2. Database & Local Storage

```env
DATABASE_URL="postgresql://postgres:password@your-postgres-host:5432/lil_sbd"
SOCIAL_DATA_DIR=".data"
```

- **`DATABASE_URL` (PostgreSQL)**:
  - Both `apps/web` (for `/listen/$slug` Smart Links) and `apps/studio` connect to the same PostgreSQL database via `@lilsbd/db`.
  - All tables and columns auto-initialize cleanly on first boot via `ensureSchemaInitialized()` in [`packages/db/src/index.ts`](./packages/db/src/index.ts).
  - If `DATABASE_URL` is ever omitted locally, Studio falls back to local PGlite (`.data/pglite`) while Web gracefully falls back to static [`packages/catalog/src/songs.ts`](./packages/catalog/src/songs.ts) so the two processes never fight over a file lock. Vitest tests always run on isolated in-memory PGlite.
- **`SOCIAL_DATA_DIR` (`apps/studio` only)**:
  - Directory where uploaded raw clips, rendered vertical MP4s, thumbnails, demo masters, cached web assets, and FFmpeg scratch files live when using local disk storage.
  - Defaults to `.data` locally and `/app/.data` inside [`apps/studio/Dockerfile`](./apps/studio/Dockerfile).
  - **On Coolify**: Do **not** override `SOCIAL_DATA_DIR` with `.data` — mount a persistent volume at `/app/.data` on the Studio service only.

---

### 3. Gemini AI Director & Copywriter

Gemini inspects a tiny `360p @ 2fps` muted proxy of your raw clip alongside your track's DSP BPM/Drop/Highlight markers to trim camera walk-up/walk-away dead air, choose the best drop window and FX preset, and write direct, non-corny music copy.

```env
GEMINI_API_KEY="AIzaSy..."
GEMINI_MODEL="gemini-2.5-flash"
```

1. Go to **[Google AI Studio](https://aistudio.google.com/apikey)** and create an API key.
2. Paste it into `GEMINI_API_KEY` on the Studio service.
3. **`GEMINI_MODEL`** (optional) defaults to `gemini-2.5-flash` and can also be overridden live in **`/socials/settings` → Gemini Model Override**.
4. If `GEMINI_API_KEY` is unset or rate-limited, Auto-Edit falls back to deterministic DSP framing and **Full Autopilot** automatically holds the clip in Review instead of publishing template copy.

---

### 4. Unattended Cron Heartbeat & Discord Alerts

Studio's background worker boots automatically on server startup ([`apps/studio/src/server.ts`](./apps/studio/src/server.ts)), draining queued renders, firing scheduled posts, and pruning expired media. Adding `CRON_SECRET` + a Discord webhook makes unattended Coolify publishing resilient across restarts.

```env
CRON_SECRET="replace-with-another-random-32-char-secret"
```

#### Step A — Set `CRON_SECRET` & Scheduled Ping
1. Generate a random secret (`openssl rand -hex 32`) and save it as `CRON_SECRET` on the Studio service.
2. In Coolify (or Uptime Kuma / cron-job.org), ping every **5 minutes** (`*/5 * * * *`):
   ```bash
   curl -fsS -X POST "https://studio.lilsbd.com/api/socials/cron" \
     -H "Authorization: Bearer YOUR_CRON_SECRET"
   ```
   *(Also accepts `x-cron-secret: YOUR_CRON_SECRET` header or `?secret=YOUR_CRON_SECRET` via `GET` or `POST`.)*

#### Step B — Configure Discord Webhook Alerts (Stored in Studio Settings)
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
2. Configure **OAuth consent screen** (External, Testing status, add your Google account under Test users) with scopes:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
3. Create a **Web application** OAuth Client ID and add both Authorized redirect URIs:
   ```text
   http://localhost:3001/api/socials/oauth/youtube_shorts
   https://studio.lilsbd.com/api/socials/oauth/youtube_shorts
   ```
4. Save `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, restart Studio, open **`/socials/settings`**, and click **Connect OAuth** on **YouTube Shorts**.

---

### 6. Instagram Reels (Meta for Developers)

```env
META_APP_ID="your_meta_app_id"
META_APP_SECRET="your_meta_app_secret"
```
*(Aliases `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` are also supported.)*

> **Development Mode Note:** Keeping your Meta app in **Development Mode** (Standard Access) lets you publish directly to your own Instagram Creator/Business account with zero Meta App Review.

1. Switch your Instagram account to **Creator** or **Business** and link it to a **Facebook Page** you admin.
2. In **[Meta for Developers](https://developers.facebook.com/apps/)**, create an app with use case **`Manage messaging & content on Instagram`** (and optionally `Manage everything on your Page`). Keep it in **Development** mode.
3. Under **Use cases → Customize**, pick **`API setup with Facebook login`** *(matches `graph.facebook.com` in [`apps/studio/src/routes/api/socials/oauth.$platform.ts`](./apps/studio/src/routes/api/socials/oauth.$platform.ts) and [`apps/studio/src/server/social-publisher.server.ts`](./apps/studio/src/server/social-publisher.server.ts) — skip Unified login and Instagram login)*.
4. Add permissions: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement` (and `business_management` if shown).
5. Under **Valid OAuth Redirect URIs**, add:
   ```text
   http://localhost:3001/api/socials/oauth/instagram_reels
   https://studio.lilsbd.com/api/socials/oauth/instagram_reels
   ```
6. Copy **App ID** and **App secret** from **App settings → Basic** into `META_APP_ID` / `META_APP_SECRET`, then connect in **`/socials/settings`**.
7. **Public HTTPS video fetch**: Meta downloads rendered `.mp4`s from `PUBLIC_APP_URL` (`https://studio.lilsbd.com`, or `S3_PUBLIC_URL` if R2/S3 is configured). For local testing, run `npx cloudflared tunnel --url http://localhost:3001` and set `PUBLIC_APP_URL` to the tunnel URL.

---

### 7. TikTok (TikTok for Developers)

```env
TIKTOK_CLIENT_KEY="your_tiktok_client_key"
TIKTOK_CLIENT_SECRET="your_tiktok_client_secret"
```

1. In **[TikTok for Developers](https://developers.tiktok.com/)**, connect an app (`LIL SBD Studio`) and enable **Login Kit** + **Content Posting API** (use **Sandbox** with your `@username` under Target Users for dev testing).
2. Add Redirect URIs under **Login Kit**:
   - Local dev (**Desktop** platform): `http://localhost:3001/api/socials/oauth/tiktok`
   - Production (**Web** platform): `https://studio.lilsbd.com/api/socials/oauth/tiktok`
3. Enable scopes: `user.info.basic`, `video.upload` *(Inbox Draft Push)*, `video.publish` *(Direct Post)*.
4. Copy **Client Key** / **Client Secret** into Studio env vars and connect in **`/socials/settings`**.

> **Inbox Draft Push (Default & Recommended)** uploads rendered `.mp4`s to your TikTok app Inbox immediately without waiting for TikTok Content Posting API audit.

---

### 8. Optional Object Storage (Cloudflare R2 / Hetzner S3)

Leave blank to use Studio's local `/app/.data` volume, or set all 6 variables on the Studio service to store permanent renders & demo masters on **Cloudflare R2** (10 GB free tier, $0 egress) or any S3-compatible bucket:

```env
S3_ENDPOINT="https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
S3_BUCKET="lilsbd-media"
S3_REGION="auto"
S3_ACCESS_KEY_ID="your_r2_access_key_id"
S3_SECRET_ACCESS_KEY="your_r2_secret_access_key"
S3_PUBLIC_URL="https://media.lilsbd.com"
```

---

### 9. Optional Studio Login OAuth (GitHub & Discord)

Email + password login works out of the box. Add these to the Studio service if you also want 1-click **GitHub** or **Discord** sign-in on `/login`:

```env
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""
DISCORD_CLIENT_ID=""
DISCORD_CLIENT_SECRET=""
```

- **GitHub callback URL**:
  - Local: `http://localhost:3001/api/auth/callback/github`
  - Prod: `https://studio.lilsbd.com/api/auth/callback/github`
- **Discord redirect URI**:
  - Local: `http://localhost:3001/api/auth/callback/discord`
  - Prod: `https://studio.lilsbd.com/api/auth/callback/discord`

---

### 10. Optional PostHog Analytics (`apps/web`)

Configured in [`apps/web/src/integrations/posthog/provider.tsx`](./apps/web/src/integrations/posthog/provider.tsx):

```env
VITE_POSTHOG_KEY="phc_..."
VITE_POSTHOG_HOST="https://eu.i.posthog.com"
```

Mark both as **Available at Buildtime** in Coolify on the `apps/web` service.

---

## Coolify Production Deployment Guide (2 Isolated Services)

Both services deploy from this same Git repository using `turbo prune --docker` so each image only installs its own dependencies and assets.

### Step 1 — Shared PostgreSQL Database

1. In Coolify, create **+ New Resource → Database → PostgreSQL** (16 or 17) and start it.
2. Copy the internal **Postgres URL** (`postgresql://postgres:...@<container-name>:5432/postgres`). Both services below will use this same `DATABASE_URL`.

### Step 2 — Deploy `lilsbd.com` (`apps/web`)

Create **+ New Resource → Git Repository** pointing to this repo:

- **General tab**:
  - **Build Pack**: `Dockerfile`
  - **Base Directory**: `/`
  - **Dockerfile Location**: `/apps/web/Dockerfile` *(lightweight Bun image — no FFmpeg, no media volume)*
  - **Domains**: `https://lilsbd.com`
  - **Ports Exposes**: `3000`
- **Environment Variables tab**:
  ```env
  DATABASE_URL=postgresql://postgres:password@your-postgres-container:5432/postgres
  # Optional (mark Available at Buildtime):
  # VITE_POSTHOG_KEY=phc_...
  # VITE_POSTHOG_HOST=https://eu.i.posthog.com
  ```
- **Storages tab**: None needed.

### Step 3 — Deploy `studio.lilsbd.com` (`apps/studio`)

Create a second **+ New Resource → Git Repository** pointing to this same repo:

- **General tab**:
  - **Build Pack**: `Dockerfile`
  - **Base Directory**: `/`
  - **Dockerfile Location**: `/apps/studio/Dockerfile` *(Bun + FFmpeg + DejaVu fonts, excludes the 1.2 GB of static WAV/MP3 downloads)*
  - **Domains**: `https://studio.lilsbd.com`
  - **Ports Exposes**: `3000`
- **Storages tab → + Add (Volume Mount)**:
  - **Name**: `lilsbd-studio-data`
  - **Destination Path**: `/app/.data`
  *(Do not set `SOCIAL_DATA_DIR=".data"` in env vars — the Dockerfile already sets `SOCIAL_DATA_DIR=/app/.data`.)*
- **Environment Variables tab**:
  ```env
  # Shared Database
  DATABASE_URL=postgresql://postgres:password@your-postgres-container:5432/postgres

  # Public Site & Studio URLs (no trailing slashes)
  PUBLIC_SITE_URL=https://lilsbd.com
  VITE_PUBLIC_SITE_URL=https://lilsbd.com
  PUBLIC_APP_URL=https://studio.lilsbd.com
  BETTER_AUTH_URL=https://studio.lilsbd.com
  BETTER_AUTH_SECRET=paste-your-64-char-hex-secret
  AUTH_COOKIE_DOMAIN=.lilsbd.com
  ADMIN_EMAIL=you@lilsbd.com
  PUBLIC_SIGNUP_ENABLED=false

  # AI Director & Copywriter
  GEMINI_API_KEY=AIzaSy...
  GEMINI_MODEL=gemini-2.5-flash

  # Unattended Autopilot Cron Heartbeat
  CRON_SECRET=paste-another-64-char-hex-secret

  # Social Publishing OAuth (add the platforms you use)
  GOOGLE_CLIENT_ID=...
  GOOGLE_CLIENT_SECRET=...
  META_APP_ID=...
  META_APP_SECRET=...
  TIKTOK_CLIENT_KEY=...
  TIKTOK_CLIENT_SECRET=...
  ```
  > Mark **`VITE_PUBLIC_SITE_URL`** as **Available at Buildtime** in Coolify so client cover/audio preview URLs resolve to `https://lilsbd.com`.
- **Scheduled Tasks tab → + Add**:
  - **Name**: `Autopilot Heartbeat`
  - **Frequency**: `*/5 * * * *`
  - **Command**:
    ```sh
    bun -e "fetch('http://127.0.0.1:3000/api/socials/cron',{method:'POST',headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(async r=>{const t=await r.text();console.log(r.status,t);if(!r.ok)process.exit(1)})"
    ```

### Step 4 — First-Time Studio Setup

1. Deploy both services and confirm both go healthy.
2. Visit `https://studio.lilsbd.com/login` and sign in / create your owner account (`ADMIN_EMAIL`).
3. Open **`https://studio.lilsbd.com/socials/settings`**:
   - Check **Production Readiness Diagnostics** (`FFmpeg`, `Gemini`, `Public HTTPS`, `Storage`, `Cron Heartbeat`, `Discord Alerts`).
   - Add your **Discord Webhook URL** → **Send Test Alert** → **Save Defaults**.
   - Connect **YouTube Shorts**, **Instagram Reels**, and **TikTok** OAuth (confirm your developer portal redirect URIs point to `https://studio.lilsbd.com/api/socials/oauth/<platform>`).
4. Open **`https://studio.lilsbd.com/socials/releases`** → sync tracks and run Audio Brain analysis.

---

## Studio Architecture

- **Routes (`apps/studio/src/routes/`)**:
  - `/` — Redirects to `/socials` (ready to expand into a multi-tool Studio home)
  - `/login` — Better Auth sign-in / owner onboarding ([`login.tsx`](./apps/studio/src/routes/login.tsx))
  - `/socials` — Drop Zone + Review Inbox ([`socials.index.tsx`](./apps/studio/src/routes/socials.index.tsx))
  - `/socials/queue` — Autopilot Cadence Calendar, Upcoming Drops & Worker Log ([`socials.queue.tsx`](./apps/studio/src/routes/socials.queue.tsx))
  - `/socials/vault` — Reusable B-Roll Vault & Fill Next 2 Weeks ([`socials.vault.tsx`](./apps/studio/src/routes/socials.vault.tsx))
  - `/socials/releases` — Track Catalog, Audio Brain v3, Release Rollouts & 9:16 Promo Stories ([`socials.releases.tsx`](./apps/studio/src/routes/socials.releases.tsx))
  - `/socials/settings` — Channels OAuth, Cadence Defaults, Discord Alerts, Storage & Readiness Diagnostics ([`socials.settings.tsx`](./apps/studio/src/routes/socials.settings.tsx))
- **On-Demand Web Assets**: [`apps/studio/src/server/web-assets.server.ts`](./apps/studio/src/server/web-assets.server.ts) reads `apps/web/public` directly during local dev/tests and fetches + caches `/covers/*` and `/songs/*` on-demand from `PUBLIC_SITE_URL` in production so Studio's Docker image stays small.
- **Persistent Worker & Cleanup**: Boots on server start ([`apps/studio/src/server.ts`](./apps/studio/src/server.ts)) + `/api/socials/cron` heartbeat ([`apps/studio/src/routes/api/socials/cron.ts`](./apps/studio/src/routes/api/socials/cron.ts)), retries failed jobs with exponential backoff, and prunes expired raw takes & old renders automatically.
