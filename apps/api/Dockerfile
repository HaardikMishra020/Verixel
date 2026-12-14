FROM node:24-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/core/package.json packages/core/
RUN pnpm install --frozen-lockfile --filter @verixel/api...
COPY packages/core packages/core
COPY apps/api apps/api
RUN pnpm --filter @verixel/core build && pnpm --filter @verixel/api build

FROM node:24-slim
WORKDIR /repo
COPY --from=build /repo /repo
COPY db/migrations /app/db/migrations
WORKDIR /repo/apps/api
EXPOSE 4000
CMD ["node", "dist/main.js"]
