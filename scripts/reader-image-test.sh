#!/usr/bin/env bash
# Exercise the actual entrypoint, config generation, secrets upload format and pinned
# Wrangler without credentials or network access.
set -euo pipefail
image="$1"
check_reader() {
  docker run --rm --network none --read-only --tmpfs /tmp \
  -e CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000000 -e CLOUDFLARE_API_TOKEN=offline \
  -e READER_DOMAIN=reader.example.test -e READER_WORKER=reader -e READER_DATASET=access \
  -e READER_RATELIMIT_NAMESPACE=1000 -e TURSO_DATABASE_URL=turso://db.example.test \
  -e TURSO_READONLY_TOKEN=offline -e R2_READER_ACCESS_KEY_ID=offline \
  -e R2_READER_SECRET_ACCESS_KEY=offline -e R2_BUCKET=example -e R2_ACCOUNT_ID=example \
  -e RAW_CAP_KEY=offline "$@" "$image" check
}
check_reader
check_reader -e READER_DOMAIN=dev.example.test -e READER_WORKER=reader-dev \
  -e READER_DATASET=access_dev -e READER_RATELIMIT_NAMESPACE=1001 -e READER_WORKERS_DEV=true \
  -e R2_ACCOUNT_ID= -e WAYPOINT_S3_ENDPOINT=https://storage.example.test -e WAYPOINT_S3_REGION=test
# Check the exact output, including stderr, so failures cannot echo values.
if output="$(check_reader -e TURSO_READONLY_TOKEN= 2>&1)"; then exit 1; fi
[[ "$output" == "Reader deployment: Settings: missing TURSO_READONLY_TOKEN" ]]
if output="$(check_reader -e READER_DOMAIN=invalid-secret-value 2>&1)"; then exit 1; fi
[[ "$output" == "Reader deployment: Settings: invalid READER_DOMAIN" ]]
