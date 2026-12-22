# syntax=docker/dockerfile:1

# Build from monorepo root in Coolify:
#   Base Directory: /
#   Dockerfile Location: apps/studio/Dockerfile

FROM oven/bun:1.4-debian AS pruner
WORKDIR /app
COPY . .
RUN bunx turbo@2 prune @lilsbd/studio --docker

FROM oven/bun:1.4-debian AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock* ./
RUN bun install --frozen-lockfile

COPY --from=pruner /app/out/full/ .
COPY tsconfig.base.json ./
ENV NITRO_PRESET=bun
RUN bun run --cwd apps/studio build

FROM oven/bun:1.4-slim AS runner
WORKDIR /app

# Native FFmpeg/ffprobe + fonts for video rendering and audio DSP, plus curl for Coolify healthchecks
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV SOCIAL_DATA_DIR=/app/.data

COPY --from=builder /app/apps/studio/.output ./.output
COPY --from=builder /app/apps/studio/public ./public
COPY --from=builder /app/apps/studio/package.json ./package.json

RUN mkdir -p /app/.data/uploads /app/.data/scratch /app/.data/pglite \
  && chown -R bun:bun /app

USER bun
VOLUME ["/app/.data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/healthz > /dev/null || exit 1

CMD ["bun", ".output/server/index.mjs"]
