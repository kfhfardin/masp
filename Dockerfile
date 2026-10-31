# MASP MainSpace. Build from the repository root:  docker build -t masp .
# Run:  docker run -d --name masp -p 127.0.0.1:8787:8787 -v masp-data:/data ghcr.io/kfhfardin/masp
#
# The image binds 0.0.0.0 inside its container; publish on host loopback. Current local credentials do not create
# a multi-user service. Host adapter credentials must be provisioned from the server volume; see DEPLOY.md.

FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/mainspace/package.json packages/mainspace/
COPY packages/adapter-core/package.json packages/adapter-core/
COPY packages/adapter/package.json packages/adapter/
COPY packages/adapters/claude-code/package.json packages/adapters/claude-code/
COPY packages/adapters/opencode/package.json packages/adapters/opencode/
COPY packages/adapters/codex/package.json packages/adapters/codex/
RUN npm ci --ignore-scripts
COPY packages/shared packages/shared
COPY packages/adapter-core packages/adapter-core
COPY packages/adapter packages/adapter
COPY packages/adapters packages/adapters
COPY packages/mainspace packages/mainspace
RUN npm run build

FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Only the one native runtime dependency; everything else is bundled into dist/cli.js. A minimal manifest so npm
# does not try to resolve the workspace's dev dependencies (which include the unpublished @masp/shared).
RUN echo '{"name":"masp-runtime","private":true,"type":"module"}' > package.json \
 && npm install --omit=dev --no-package-lock better-sqlite3@^11.7.0 \
 && npm cache clean --force

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    MASP_HOST=0.0.0.0 \
    MASP_ALLOW_REMOTE=1 \
    MASP_PORT=8787 \
    MASP_DATA_DIR=/data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /src/packages/mainspace/dist/cli.js /src/packages/mainspace/dist/schema.sql ./dist/
# cli.js reads its version from ../package.json
COPY packages/mainspace/package.json ./
RUN mkdir -p /data && chown -R node:node /app /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.MASP_PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "dist/cli.js"]
CMD ["serve"]
