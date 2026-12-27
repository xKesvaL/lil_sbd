# syntax=docker/dockerfile:1

# Build from monorepo root in Coolify:
#   Base Directory: /
#   Dockerfile Location: apps/web/Dockerfile

FROM oven/bun:1.4.5-debian AS builder
WORKDIR /app

# 1. Dependency manifests (cached unless package.json or bun.lock changes)
COPY package.json bun.lock ./
COPY packages/auth/package.json packages/auth/
COPY packages/catalog/package.json packages/catalog/
COPY packages/db/package.json packages/db/
COPY packages/ui/package.json packages/ui/
COPY apps/web/package.json apps/web/
COPY apps/studio/package.json apps/studio/

RUN --mount=type=cache,id=bun-cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile

# 2. Source files (Web + shared packages; excludes 1.2 GB media/songs!)
COPY tsconfig.base.json ./
COPY packages/catalog ./packages/catalog
COPY packages/db ./packages/db
COPY packages/ui ./packages/ui
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/content-collections.ts ./apps/web/
COPY apps/web/src ./apps/web/src
COPY apps/web/public ./apps/web/public
COPY apps/web/content ./apps/web/content

# 3. Build-time arguments placed AFTER bun install to preserve dependency cache
ARG VITE_POSTHOG_KEY
ARG VITE_POSTHOG_HOST
ENV VITE_POSTHOG_KEY=${VITE_POSTHOG_KEY}
ENV VITE_POSTHOG_HOST=${VITE_POSTHOG_HOST}
ENV NITRO_PRESET=bun

RUN --mount=type=cache,id=presskit-thumbs,target=/app/apps/web/.cache/presskit-thumbs \
  bun run --cwd apps/web build

FROM oven/bun:1.4.5-slim AS runner
WORKDIR /app

# Minimal runtime (no FFmpeg, no media volume) + curl for Coolify healthchecks
RUN rm -f /etc/apt/apt.conf.d/docker-clean \
  && echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
  --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked \
  apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

# Cached static songs layer (reused across all code-only deploys; never touches builder/Nitro)
COPY apps/web/media/songs ./media/songs

COPY --from=builder /app/apps/web/.output ./.output
COPY --from=builder /app/apps/web/package.json ./package.json

EXPOSE 3000

CMD ["bun", ".output/server/index.mjs"]
