FROM node:24-slim
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/ai/package.json packages/ai/
RUN pnpm install --frozen-lockfile --filter @verixel/worker...
COPY packages/core packages/core
COPY packages/ai packages/ai
COPY apps/worker apps/worker
COPY profiles profiles
RUN pnpm --filter @verixel/core build && pnpm --filter @verixel/ai build && pnpm --filter @verixel/worker build
WORKDIR /repo/apps/worker
CMD ["node", "dist/main.js"]
