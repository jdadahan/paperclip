# syntax=docker/dockerfile:1.20
FROM node:24-trixie-slim AS base
ARG USER_UID=1000
ARG USER_GID=1000
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates gosu curl gh git wget ripgrep python3 \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

# Modify the existing node user/group to have the specified UID/GID to match host user
RUN usermod -u $USER_UID --non-unique node \
  && groupmod -g $USER_GID --non-unique node \
  && usermod -g $USER_GID -d /paperclip node

FROM base AS deps
WORKDIR /app
COPY --parents \
  package.json \
  pnpm-workspace.yaml \
  pnpm-lock.yaml \
  .npmrc \
  cli/package.json \
  server/package.json \
  ui/package.json \
  packages/shared/package.json \
  packages/db/package.json \
  packages/adapter-utils/package.json \
  packages/mcp-server/package.json \
  packages/skills-catalog/package.json \
  packages/adapters/acpx-local/package.json \
  packages/adapters/claude-local/package.json \
  packages/adapters/codex-local/package.json \
  packages/adapters/cursor-cloud/package.json \
  packages/adapters/cursor-local/package.json \
  packages/adapters/gemini-local/package.json \
  packages/adapters/grok-local/package.json \
  packages/adapters/openclaw-gateway/package.json \
  packages/adapters/opencode-local/package.json \
  packages/adapters/pi-local/package.json \
  packages/plugins/sdk/package.json \
  packages/plugins/sandbox-providers/*/package.json \
  packages/plugins/paperclip-plugin-fake-sandbox/package.json \
  packages/plugins/plugin-llm-wiki/package.json \
  packages/plugins/plugin-workspace-diff/package.json \
  patches/ \
  scripts/link-plugin-dev-sdk.mjs \
  ./

RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm --filter @paperclipai/ui build \
  && pnpm --filter @paperclipai/plugin-sdk build \
  && pnpm --filter @paperclipai/server build \
  && (test -f server/dist/index.js || (echo "ERROR: server build output missing" && exit 1))

FROM base AS production
ARG USER_UID=1000
ARG USER_GID=1000
WORKDIR /app
COPY --chown=node:node --from=build /app /app
RUN npm install --global --omit=dev @anthropic-ai/claude-code@latest @openai/codex@latest opencode-ai \
  && apt-get update \
  && apt-get install -y --no-install-recommends openssh-client jq \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /paperclip \
  && chown node:node /paperclip

COPY scripts/docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production \
  HOME=/paperclip \
  HOST=0.0.0.0 \
  PORT=3100 \
  SERVE_UI=true \
  PAPERCLIP_HOME=/paperclip \
  PAPERCLIP_INSTANCE_ID=default \
  USER_UID=${USER_UID} \
  USER_GID=${USER_GID} \
  PAPERCLIP_CONFIG=/paperclip/instances/default/config.json \
  PAPERCLIP_DEPLOYMENT_MODE=authenticated \
  PAPERCLIP_DEPLOYMENT_EXPOSURE=private \
  OPENCODE_ALLOW_ALL_MODELS=true

EXPOSE 3100

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--import", "./server/node_modules/tsx/dist/loader.mjs", "server/dist/index.js"]
