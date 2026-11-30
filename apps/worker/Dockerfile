# Conditions worker. Build from the repo root: docker build -f apps/worker/Dockerfile .
# Plain node:24-alpine (no native modules), so the same file builds for linux/amd64 (Railway) and linux/arm64 (Raspberry Pi).
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @trailaroo/worker...
RUN pnpm --filter @trailaroo/worker build
# Only the worker's runtime dependency (@sentry/node) plus its bundle and package.json, not the monorepo.
RUN pnpm --filter @trailaroo/worker deploy --prod --legacy /out

FROM node:24-alpine
ENV NODE_ENV=production
ENV WORKER_ROLES=conditions
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
USER node
CMD ["node","dist/main.js"]
