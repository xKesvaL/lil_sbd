# syntax=docker/dockerfile:1

# Build from monorepo root in Coolify:
#   Base Directory: /
#   Dockerfile Location: apps/web/Dockerfile

FROM oven/bun:1.4-debian AS pruner
WORKDIR /app
COPY . .
RUN bunx turbo@2 prune @lilsbd/web --docker

FROM oven/bun:1.4-debian AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/bun.lock* ./
RUN bun install --frozen-lockfile

COPY --from=pruner /app/out/full/ .
COPY tsconfig.base.json ./
ENV NITRO_PRESET=bun
RUN bun run --cwd apps/web build

FROM oven/bun:1.3-slim AS runner
WORKDIR /app

# Minimal runtime (no FFmpeg, no media volume) + curl for Coolify healthchecks
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=builder /app/apps/web/.output ./.output
COPY --from=builder /app/apps/web/public ./public
COPY --from=builder /app/apps/web/package.json ./package.json

EXPOSE 3000

CMD ["bun", ".output/server/index.mjs"]
