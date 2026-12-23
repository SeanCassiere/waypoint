#!/usr/bin/env bash
# Exercise the actual entrypoint, config generation, secrets upload format and pinned
# Wrangler without credentials or network access.
set -euo pipefail
docker run --rm --network none --read-only --tmpfs /tmp \
  -e CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000000 -e CLOUDFLARE_API_TOKEN=offline \
  -e READER_DOMAIN=reader.example.test -e READER_WORKER=reader -e READER_DATASET=access \
  -e READER_RATELIMIT_NAMESPACE=1000 -e TURSO_DATABASE_URL=libsql://db.example.test \
  -e TURSO_READONLY_TOKEN=offline -e R2_READER_ACCESS_KEY_ID=offline \
  -e R2_READER_SECRET_ACCESS_KEY=offline -e R2_BUCKET=example -e R2_ACCOUNT_ID=example \
  -e RAW_CAP_KEY=offline "$1" check
