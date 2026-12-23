# Agents

- Lil SBD is the user's artist project.
- Music direction: uptempo hardcore, with emphasis on zaag kicks and a more musical backbone.
- Site purpose: present who Lil SBD is and showcase the music.
- The free production course is no longer active: do not delete existing course files or code, but never mention, promote, or reference the free course anywhere in UI, copy, or AI prompts.
- Tone: professional, human, direct, and not corny.
- Language: English-only across both apps.

- Monorepo: Bun workspaces + Turborepo with JIT TypeScript internal packages:
  - `apps/web` (`@lilsbd/web`): public artist site (`lilsbd.com`, dev port `3000`).
  - `apps/studio` (`@lilsbd/studio`): producer studio (`studio.lilsbd.com`, dev port `3001`, `/socials/*` namespace + future music tools).
  - `packages/ui` (`@lilsbd/ui`): shared shadcn/base UI + audiocn components (subpath exports, no barrel), `styles.css`, utils, audio hooks. Add new shadcn components via `bun run ui:add <name>`.
  - `packages/db` (`@lilsbd/db`): shared Drizzle schema and Postgres client.
  - `packages/catalog` (`@lilsbd/catalog`): shared `songs`, `providers`, smart-link & `PUBLIC_SITE_URL` asset URL helpers.
  - `packages/auth` (`@lilsbd/auth`): shared Better Auth server/client config with optional cross-subdomain cookies.
- Stack: TanStack Start, React 19, Vite+, shadcn/base UI, Tailwind v4, Bun, Turborepo.
- Public site shell lives in `apps/web/src/routes/__root.tsx`; it mounts the global `Header` and `Footer`.
- Keep `apps/web/src/routes/index.tsx` thin. Homepage sections should live in `apps/web/src/containers/home/*`.
- `apps/web/src/components/layout/Header.tsx` owns global nav, listen-now UI, and the mobile sheet menu.
- `apps/web/src/containers/home/home-hero.tsx` owns the above-the-fold hero, release card, provider shortcuts, and audio-player surface.
- Song/provider logic stays centralized in `packages/catalog` (`@lilsbd/catalog`); do not duplicate it in route files.
- Keep the dark purple brand direction. Do not casually change identity tokens in `packages/ui/src/styles.css`, especially `--primary` and `--accent`.
- Use existing `@lilsbd/ui` shadcn/base components before inventing new primitives.
- Read current files before editing. The user actively changes the homepage structure.
- Validation & testing contract:
  - Define and export Studio server-function Zod schemas in `apps/studio/src/server/socials.schemas.ts` (never leave critical mutation schemas inline-only in `socials.ts`).
  - Mocked server functions in UI tests (`studio-ui.test.tsx`) MUST parse incoming `data` through the real exported Zod schemas so UI-to-server validation mismatches fail tests immediately.
  - Run `bun run verify` (`typecheck`, `lint`, `test`, `build`) after meaningful changes, and run `bun run test:e2e` whenever modifying upload, sync, auth, routing, or server-function flows.
