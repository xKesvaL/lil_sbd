# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Independent music artists and small labels running their own short-form social promotion across Instagram Reels, TikTok, and YouTube Shorts, plus external collaborators (label A&R, managers, clients) who review and approve cuts via shareable links.

## Product Purpose

Social Autopilot Studio (`studio.lilsbd.com`) turns raw studio/performance video clips and master audio tracks into beat-synced, ready-to-publish vertical promo posts and keeps multi-channel release calendars running on autopilot. Success means an artist or small label can go from raw clip drop or in-app recording to audio-synced cut, AI-directed captioning, client sign-off, and scheduled multi-platform delivery in minutes rather than hours of manual editing and posting.

## Positioning

Purpose-built for music promotion rather than generic social scheduling: combines a multi-genre Audio Brain (65-270 BPM detection, drop/highlight markers, acoustic auto-sync, beat-cut multi-take FFmpeg rendering) with Creator Brand Mode (in-app camera + teleprompter for talking-head/studio vlogs), reusable B-Roll Vault auto-fill, release rollouts with 9:16 promo Story cards, no-login frame-accurate client approval links, and closed-loop analytics that feed winning hooks back into Gemini AI direction.

## Operating Context

Used daily by artists and small labels across desktop studio setups (during production, mixing, and release planning) and mobile devices/PWA (recording raw clips, uploading from camera roll, quick-approving review inbox cuts on the go). External reviewers open `/review/$token` on desktop or mobile without creating an account. Operates alongside `lilsbd.com` (`apps/web`) via shared database and catalog URLs while remaining a standalone multi-tenant SaaS application.

## Capabilities and Constraints

- **Core surfaces in `apps/studio`**:
  - `/login`: Better Auth email/password and optional Google, GitHub, and Discord OAuth sign-in/sign-up.
  - `/socials`: Workspace shell with multi-artist workspace switcher, real-time SSE job progress, notification center, command palette, and first-run walkthrough; houses **Create & Review** (Drop Zone, Pre-Edit Sync Studio, In-App Camera/Teleprompter, Review Inbox with waveform trim scrubber, safe-zone overlays, cover frame picker, FX/color grade presets, and per-platform copy editing).
  - `/socials/queue`: **Autopilot Queue** with drag-and-drop cadence calendar, 3-column Instagram Visual Grid Planner, inline quick-edit, bulk schedule shift, and live delivery status.
  - `/socials/vault`: **B-Roll Vault** DAM with search, energy/vibe/unused filtering, bulk tagging/deletion, 1-click Fill Next 2 Weeks, and Evergreen Recycle.
  - `/socials/releases`: **Music & Releases** with Track Catalog, Audio Brain analysis, Release Rollout campaigns, 9:16 Promo Story generator, and Smart Links.
  - `/socials/analytics`: **Analytics & Growth** with cross-platform metrics, Music vs. Creator Brand ROI comparison, closed-loop AI insights, shareable review links manager, and PLG referral program.
  - `/socials/settings`: **Settings** covering OAuth channel connections (Instagram Reels, TikTok, YouTube Shorts), cadence defaults, copy templates, hashtag presets, Discord alerts, Stripe billing, Public REST API v1 keys, outbound webhooks, media storage, compliance export, and readiness diagnostics.
  - `/review/$token`: Public no-login Client / Label Review page with signed 9:16 playback, SMPTE transport controls, platform safe-zone toggles, timeline-pinned frame-accurate comments, and Approve / Request Changes sign-off.
- **Technical & repo constraints**:
  - Redesign scope is strictly `apps/studio`; `apps/web` and shared identity tokens (`--primary`, `--accent`) in `packages/ui/src/styles.css` must remain untouched.
  - Use existing `@lilsbd/ui` shadcn/base UI primitives where appropriate; keep studio-specific overrides scoped to `apps/studio`.
  - Studio server-function Zod schemas live in `apps/studio/src/server/socials.schemas.ts`; UI tests (`studio-ui.test.tsx`) parse mocked calls through real exported schemas.
  - English-only across the entire product.
  - Never mention, promote, or reference the inactive free production course anywhere in UI, copy, or AI prompts.
  - Verification contract: `bun run verify` (`typecheck`, `lint`, `test`, `build`) and `bun run test:e2e` for upload/sync/auth/routing/server-function changes.

## Brand Commitments

- **Umbrella & Product Identity**: Standalone commercial multi-tenant SaaS operating under the **LIL SBD Studio** umbrella (`studio.lilsbd.com`), serving independent artists and small labels.
- **Color Commitment**: Preserve LIL SBD's dark-purple brand direction inside `apps/studio` without modifying `packages/ui/src/styles.css` `--primary`/`--accent` tokens used by `apps/web`.
- **Voice & Tone**: Professional, human, direct, and not corny — no generic marketing hype or gimmicky music clichés.

## Evidence on Hand

- Real application code, routes, server functions, FFmpeg/DSP pipeline, Drizzle schema, and tests in `apps/studio` and `packages/*`.
- Real catalog tracks, covers, and audio assets referenced via `@lilsbd/catalog` when connected to `lilsbd.com`.
- No external customer testimonials, fabricated metrics, or unverified pricing claims should be invented in UI copy.

## Product Principles

1. **Disappear into the studio task**: Every surface serves active creation, review, scheduling, or release execution — scanability, state clarity, and direct manipulation beat decorative chrome.
2. **Audio-first, music-native workflows**: Music concepts (tracks, BPM, drops, sync offsets, safe zones, release rollouts, visual feed rhythm) are first-class citizens, not bolted onto a generic social calendar.
3. **Zero-friction capture to publish**: Moving from raw clip or camera take to beat-synced edit, review approval, and scheduled multi-channel slot should never force unnecessary modals or dead ends.
4. **Trustworthy state and recovery**: Background renders, chunked/resumable uploads, OAuth token health, unsaved edits, and publishing errors must always surface crisp, actionable status.
5. **Direct, grounded studio voice**: Clear operational language for working artists and labels — zero corny hype, zero filler.

## Accessibility & Inclusion

- Keyboard-accessible studio workflows (command palette, review transport shortcuts, visible focus states, semantic landmarks, proper form labels and `aria-invalid`/`aria-describedby` wiring).
- Respects `prefers-reduced-motion` and maintains WCAG AA contrast across dark studio surfaces and status indicators.
