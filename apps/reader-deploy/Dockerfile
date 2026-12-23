FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
RUN npm install -g --no-audit --no-fund corepack@0.36.0 && corepack enable
WORKDIR /src
COPY . .
ENV TURBO_TELEMETRY_DISABLED=1 WRANGLER_SEND_METRICS=false
RUN pnpm install --frozen-lockfile && pnpm exec turbo run build --filter=@waypoint/reader --cache=local:,remote: \
    && pnpm --filter @waypoint/reader-deploy deploy --prod --legacy /out \
    && rm -rf /out/node_modules/.pnpm/@img+sharp-* \
    && test -z "$(find /out -name '*libvips*.so*' -type f)"
ARG WAYPOINT_BUILD_SHA=""
ARG WAYPOINT_BUILD_VERSION=""
# Recreating a container may preserve the old image's environment.
RUN node -e 'const version=require("./package.json").version; if(process.env.WAYPOINT_BUILD_VERSION && version!==process.env.WAYPOINT_BUILD_VERSION)process.exit(1);require("fs").writeFileSync("/out/build.json",JSON.stringify({version,sha:process.env.WAYPOINT_BUILD_SHA||""}))'

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
WORKDIR /app
COPY --from=build /out/ ./
COPY --from=build /src/apps/reader/dist/index.js ./
COPY apps/reader-deploy/reader-config.mjs apps/reader/wrangler.jsonc LICENSE THIRD_PARTY_NOTICES.md ./
ARG WAYPOINT_BUILD_SHA=""
ARG WAYPOINT_BUILD_VERSION=""
LABEL org.opencontainers.image.licenses="MIT" \
    org.opencontainers.image.source="https://github.com/SeanCassiere/waypoint" \
    org.opencontainers.image.title="Waypoint reader deploy" \
    org.opencontainers.image.version=$WAYPOINT_BUILD_VERSION \
    org.opencontainers.image.revision=$WAYPOINT_BUILD_SHA
ENV WAYPOINT_BUILD_SHA=$WAYPOINT_BUILD_SHA
USER 1000:1000
HEALTHCHECK --start-period=5m --start-interval=2s --interval=10s --timeout=3s --retries=3 CMD ["test","-f","/tmp/ready"]
ENTRYPOINT ["node","main.ts"]
