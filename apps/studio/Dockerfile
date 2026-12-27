# syntax=docker/dockerfile:1

# Build from monorepo root in Coolify:
#   Base Directory: /
#   Dockerfile Location: apps/studio/Dockerfile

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

# 2. Source files (Studio + shared packages only)
COPY tsconfig.base.json ./
COPY packages/auth ./packages/auth
COPY packages/catalog ./packages/catalog
COPY packages/db ./packages/db
COPY packages/ui ./packages/ui
COPY apps/studio ./apps/studio

# 3. Build-time arguments placed AFTER bun install to preserve dependency cache
ARG VITE_PUBLIC_SITE_URL
ARG SOURCE_COMMIT
ENV VITE_PUBLIC_SITE_URL=${VITE_PUBLIC_SITE_URL}
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
ENV NITRO_PRESET=bun

RUN bun run --cwd apps/studio build

FROM oven/bun:1.4.5-slim AS runner
WORKDIR /app

# Native FFmpeg/ffprobe + fonts for video rendering and audio DSP, plus curl for Coolify healthchecks
RUN rm -f /etc/apt/apt.conf.d/docker-clean \
  && echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache
RUN --mount=type=cache,id=apt-cache,target=/var/cache/apt,sharing=locked \
  --mount=type=cache,id=apt-lib,target=/var/lib/apt,sharing=locked \
  apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates curl

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV SOCIAL_DATA_DIR=/app/.data

COPY --from=builder /app/apps/studio/.output ./.output
COPY --from=builder /app/apps/studio/package.json ./package.json

RUN mkdir -p /app/.data/uploads /app/.data/scratch /app/.data/pglite \
  && chown -R bun:bun /app

USER bun
VOLUME ["/app/.data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/healthz > /dev/null || exit 1

CMD ["bun", ".output/server/index.mjs"]
