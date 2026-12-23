FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS base
# Node 25+ no longer ships corepack: install it pinned, and it provides the pnpm that package.json's
# packageManager pins.
RUN npm install -g --no-audit --no-fund corepack@0.36.0 && corepack enable
ENV TURBO_TELEMETRY_DISABLED=1

# The writer, the MCP bundles and the workspace packages they use, with the lockfile cut down to
# them (`turbo prune --docker`): json/ holds the manifests and lockfile, full/ the sources. Uses
# the turbo version pinned in the root package.json.
FROM base AS prune
WORKDIR /src
COPY . .
RUN pnpm dlx "turbo@$(node -p 'require("./package.json").devDependencies.turbo')" \
    prune @waypoint/writer @waypoint/mcp --docker --out-dir /pruned

FROM base AS build
WORKDIR /src
# Manifests and lockfile first, so the install layer is reused until dependencies change.
COPY --from=prune /pruned/json/ ./
RUN pnpm install --frozen-lockfile
COPY --from=prune /pruned/full/ ./
# The MCP build puts LICENSE and THIRD_PARTY_NOTICES.md in the server bundle and launcher package,
# and fails if the server bundle inlines a package scripts/inlined-packages.json doesn't list.
COPY tsconfig.base.json .node-version LICENSE THIRD_PARTY_NOTICES.md ./
COPY scripts/inlined-packages.json ./scripts/
# Turborepo builds the writer, the MCP bundles and their workspace dependencies. The image is
# always built from source: `--cache=local:,remote:` turns off both the local and the remote
# cache, whatever TURBO_* variables or config the build environment has. `pnpm deploy` then
# keeps the writer's bundle (dist/, its `files`) and its production npm dependencies; the
# workspace packages are inlined in the bundle.
RUN pnpm exec turbo run build --filter=@waypoint/writer --filter=@waypoint/mcp --cache=local:,remote: \
    && pnpm --filter @waypoint/writer deploy --prod --legacy /out

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
RUN apt-get update && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
# Docker copies the mount point's ownership into a fresh named volume.
RUN install -d -m 0700 -o 1000 -g 1000 /data
WORKDIR /app
COPY --from=build --chown=1000:1000 /out/ ./
COPY --from=build --chown=1000:1000 /src/packages/mcp/dist/waypoint-mcp.tgz /app/static/waypoint-mcp.tgz
COPY --from=build --chown=1000:1000 /src/packages/mcp/dist/launcher.mjs /app/static/launcher.mjs
COPY --from=build --chown=1000:1000 /src/packages/mcp/dist/waypoint-mcp-server.mjs /app/static/waypoint-mcp-server.mjs
COPY --chown=1000:1000 skills/waypoint/SKILL.md /app/static/skills/waypoint/SKILL.md
# Waypoint's license, and the notices (with full license texts) of the third-party code the MCP
# bundles inline and of the npm dependencies under node_modules/ that ship no license file (the
# rest carry their own).
COPY --chown=1000:1000 LICENSE THIRD_PARTY_NOTICES.md /app/

# The git commit the image is built from, reported on /healthz and /status. Optional: an image
# built without it reports `"sha": null`. Declared late, so a new commit reuses the build layers.
ARG WAYPOINT_BUILD_SHA=""
ARG WAYPOINT_BUILD_VERSION=""
LABEL org.opencontainers.image.licenses="MIT" \
    org.opencontainers.image.source="https://github.com/SeanCassiere/waypoint" \
    org.opencontainers.image.title="Waypoint writer" \
    org.opencontainers.image.description="Private document server for people and their agents" \
    org.opencontainers.image.version=$WAYPOINT_BUILD_VERSION \
    org.opencontainers.image.revision=$WAYPOINT_BUILD_SHA
ENV WAYPOINT_ENV=prod WAYPOINT_HOST=0.0.0.0 WAYPOINT_IMAGE_DATA_DIR=/data
ENV WAYPOINT_BUILD_SHA=$WAYPOINT_BUILD_SHA
ENV NODE_ENV=production WAYPOINT_MCP_TARBALL=/app/static/waypoint-mcp.tgz WAYPOINT_MCP_LAUNCHER=/app/static/launcher.mjs WAYPOINT_MCP_SERVER=/app/static/waypoint-mcp-server.mjs WAYPOINT_MCP_SKILL=/app/static/skills/waypoint/SKILL.md
USER 1000:1000
EXPOSE 7410
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --start-interval=1s --retries=3 CMD node -e 'const {WAYPOINT_HOST:h,WAYPOINT_PORT:p}=process.env; const host=!h||h==="0.0.0.0"?"127.0.0.1":h==="::"?"[::1]":h.includes(":")?"["+h+"]":h; fetch("http://"+host+":" +Number(p??7410)+"/healthz").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js", "serve"]
