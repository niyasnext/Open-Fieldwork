# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24.21.0-bookworm-slim
FROM ${NODE_IMAGE} AS base
LABEL org.opencontainers.image.title="Open Fieldwork" \
      org.opencontainers.image.description="Open-source field service management software" \
      org.opencontainers.image.vendor="The Open Fieldwork Authors" \
      org.opencontainers.image.source="https://github.com/niyasnext/Open-Fieldwork" \
      org.opencontainers.image.licenses="Apache-2.0"
ENV PNPM_HOME=/pnpm
ENV COREPACK_HOME=/opt/corepack
ENV PATH=/pnpm:$PATH
ENV NEXT_TELEMETRY_DISABLED=1
# Apply Debian security fixes published after the Node image was built. Every image starts from this stage, so the
# upgrade covers the api, web and tools images.
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack prepare pnpm@11.25.0 --activate
WORKDIR /workspace

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/database/package.json packages/database/package.json
RUN --mount=type=cache,id=open-fieldwork-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store

FROM dependencies AS source
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY deploy/copy-prisma-client.mjs ./deploy/copy-prisma-client.mjs
COPY turbo.json ./
RUN pnpm --filter @open-fieldwork/database generate

FROM source AS api-build
RUN pnpm --filter @open-fieldwork/api build \
    && pnpm --filter @open-fieldwork/api deploy --prod --legacy /opt/api \
    && node deploy/copy-prisma-client.mjs /workspace/apps/api/package.json /opt/api/package.json

FROM source AS web-build
# Next rewrites are captured at build time. No credentials are build arguments.
ARG API_INTERNAL_URL=http://api:4100
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
RUN pnpm --filter @open-fieldwork/web build \
    && pnpm --filter @open-fieldwork/web deploy --prod --legacy /opt/web

FROM base AS api
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4100
WORKDIR /app
COPY --from=api-build --chown=node:node /opt/api/node_modules ./node_modules
COPY --from=api-build --chown=node:node /opt/api/package.json ./package.json
COPY --from=api-build --chown=node:node /workspace/apps/api/dist ./dist
COPY --from=api-build --chown=node:node /workspace/apps/api/assets ./assets
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:4100/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM base AS web
ENV NODE_ENV=production
ENV API_INTERNAL_URL=http://api:4100
WORKDIR /app
COPY --from=web-build --chown=node:node /opt/web/node_modules ./node_modules
COPY --from=web-build --chown=node:node /opt/web/package.json ./package.json
COPY --from=web-build --chown=node:node /workspace/apps/web/.next ./.next
COPY --from=web-build --chown=node:node /workspace/apps/web/public ./public
# Plain JS avoids installing a TypeScript compiler when next start loads config.
COPY --chown=node:node deploy/next.config.mjs ./next.config.mjs
USER node
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:3100/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "3100"]

# One-shot operator image: Prisma migrations and explicit first-admin bootstrap.
# Development dependencies are intentionally retained here, not in API/web images.
FROM source AS tools
ENV NODE_ENV=production
USER node
CMD ["pnpm", "--filter", "@open-fieldwork/database", "migrate"]
