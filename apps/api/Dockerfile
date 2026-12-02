# Public API. Build from the repo root: docker build -f apps/api/Dockerfile .
# Railway runs `node dist/db-cli.js` (migrate, then import trails.json) before each deploy: apps/api/railway.json.
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @trailaroo/api...
RUN pnpm --filter @trailaroo/api build
RUN pnpm --filter @trailaroo/api deploy --prod --legacy /out

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/migrations ./migrations
USER node
EXPOSE 3200
CMD ["node","dist/main.js"]
