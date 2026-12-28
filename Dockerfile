FROM node:22.22-bookworm-slim AS builder
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/jobs/package.json apps/jobs/package.json
COPY apps/icon-fetcher/package.json apps/icon-fetcher/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/persistence/package.json packages/persistence/package.json
COPY packages/storage/package.json packages/storage/package.json

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build && pnpm build:node

FROM node:22.22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/dist/server ./dist/server
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/packages/persistence/migrations ./packages/persistence/migrations

VOLUME ["/data", "/certs"]
EXPOSE 5890

CMD ["node", "dist/server/index.mjs"]
