# syntax=docker/dockerfile:1

# Build the server with pnpm, then run the emitted JavaScript as PID 1.
# `node` is exec'd directly so SIGTERM reaches the process and the HTTP
# server can drain. The runtime image has no package manager and no root user.

FROM node:24-alpine AS build
WORKDIR /repo
RUN npm install --global pnpm@12.9.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/tsconfig.json apps/server/tsconfig.build.json apps/server/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @miniplan/server...

COPY apps/server apps/server
RUN pnpm --filter @miniplan/server build

# Production dependencies only, as real files instead of workspace symlinks.
# `deploy` leaves out gitignored files, so `dist` is copied separately below.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter @miniplan/server deploy --prod --legacy /out

FROM node:24-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/server/dist ./dist
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "dist/main.js"]
