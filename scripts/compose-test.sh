#!/usr/bin/env bash
# Exercise both Compose files using locally built images. Never pull a published tag.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
name="compose-$(openssl rand -hex 8)"
port="$(node -e 'const s=require("node:net").createServer(); s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
old_image="$1"
new_image="$2"
old_sha="$3"
new_sha="$4"
published=ghcr.io/seancassiere/waypoint-writer
step() { echo "--- $*"; }
fail() { echo "$*" >&2; exit 1; }
cleanup() {
  if declare -F standalone >/dev/null; then
    standalone down --volumes || true
  elif declare -F fresh >/dev/null; then
    fresh down --volumes || true
  fi
  docker image rm "$published:$name-first" "$published:$name-second" >/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

step "standalone writer settings match except for networking"
(
  cd "$repo"
  node --input-type=module <<'EOF'
import { readFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert";
import { parse } from "yaml";
function shared(file) {
  const writer = parse(readFileSync(file, "utf8")).services.writer;
  delete writer.ports;
  delete writer.network_mode;
  delete writer.environment.WAYPOINT_HOST;
  delete writer.environment.WAYPOINT_BASE_URL;
  return writer;
}
deepStrictEqual(shared("docker/compose.yaml"), shared("docker/compose.tailscale.yaml"));
EOF
)

step "standalone Compose in an empty directory"
mkdir "$work/standalone"
cp "$repo/docker/compose.yaml" "$work/standalone/"
docker tag "$new_image" "$published:$name-first"
# Roll back the populated volume to the merge base, then forward again.
docker tag "$old_image" "$published:$name-second"
export WAYPOINT_VERSION="$name-first"
fresh() (
  cd "$work/standalone"
  export WAYPOINT_HOST_PORT="$port"
  docker compose -p "$name-fresh" "$@"
)
fresh config --format json | jq -e --arg port "$port" '
  .services.writer | .environment.WAYPOINT_SYNC == "off" and
  .environment.WAYPOINT_BASE_URL == ("http://127.0.0.1:" + $port) and
  (.ports | length == 1 and .[0].host_ip == "127.0.0.1")' >/dev/null
WAYPOINT_VERSION="$name-second" fresh up -d --wait --pull never
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$old_sha"
url="http://127.0.0.1:$port/api/collections"
printf 'standalone note' > "$work/notes.md"
note="$(curl -fsS -F 'meta={"title":"Standalone","head_path":"notes.md"}' \
  -F "file:notes.md=@$work/notes.md;type=text/markdown" "$url" | jq -er .collection_id)"
read_note() { curl -fsS "$url/$note?include_head=1" | grep -q 'standalone note'; }
fresh down
fresh up -d --wait --pull never
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$new_sha"
read_note
before="$(fresh ps -q writer)"
WAYPOINT_VERSION="$name-second" fresh up -d --wait --pull never
[[ "$before" != "$(fresh ps -q writer)" ]] || fail "version change didn't replace writer"
read_note
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$old_sha"
fresh up -d --wait --pull never --force-recreate --no-deps writer
read_note
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$new_sha"

step "offline writer commands on the populated volume"
fresh stop writer
command_in_writer() { fresh run --rm --no-deps -T --pull never writer "$@"; }
if command_in_writer node dist/main.js restore --from-bucket >"$work/restore" 2>&1; then
  fail "restore must refuse local-only storage"
fi
grep -q 'restore needs cloud sync' "$work/restore"
drop_rendition() {
  # shellcheck disable=SC2016 # JavaScript, not shell
  command_in_writer node --input-type=module -e '
    import { connect } from "@tursodatabase/database";
    const db = await connect("/data/queue.db");
    const { changes } = await db.prepare("DELETE FROM pending_renditions").run();
    await db.close();
    if (changes !== 1) { console.error(`deleted ${changes} renditions, expected 1`); process.exit(1); }
  ' || fail "couldn't drop the rendition"
}
drop_rendition
rerender() { command_in_writer node dist/main.js rerender --all "$@" | sed -n '1p'; }
rerender --dry-run | jq -e '.sources == 1 and .current == 0'
rerender | jq -e '.queued == 1'
rerender --dry-run | jq -e '.current == 1'
drop_rendition
fresh up -d --wait --pull never
api="http://127.0.0.1:$port/api"
curl -fsS -X POST "$api/rerender/start" | jq -e '.mode == "auto"'
for _ in $(seq 60); do
  if curl -fsS "$api/status" | jq -e '.rerender.state == "done"' >/dev/null; then break; fi
  sleep 1
done
curl -fsS "$api/status" | jq -e '.rerender.state == "done"'
fresh stop writer
rerender --dry-run | jq -e '.current == 1'
step "cloud settings from a private file and stack variables"
(
  umask 077
  cat > "$work/cloud.env" <<EOF
WAYPOINT_SYNC=on
WAYPOINT_BASE_URL=https://writer.example.test
TURSO_DATABASE_URL=libsql://db.example.test
TURSO_AUTH_TOKEN=fixture
R2_ACCOUNT_ID=example
R2_ACCESS_KEY_ID=fixture
R2_SECRET_ACCESS_KEY=fixture
R2_BUCKET=example
EOF
  check_cloud() {
    fresh "$@" run -T --rm --no-deps --pull never writer node -e '
      const e = process.env;
      if (e.WAYPOINT_SYNC !== "on" || e.WAYPOINT_BASE_URL !== "https://writer.example.test" ||
          e.TURSO_DATABASE_URL !== "libsql://db.example.test" || e.TURSO_AUTH_TOKEN !== "fixture" ||
          e.R2_ACCOUNT_ID !== "example" || e.R2_ACCESS_KEY_ID !== "fixture" ||
          e.R2_SECRET_ACCESS_KEY !== "fixture" || e.R2_BUCKET !== "example") process.exit(1);
    '
  }
  check_cloud --env-file "$work/cloud.env"
  set -a
  # shellcheck disable=SC1091
  source "$work/cloud.env"
  set +a
  check_cloud
)
fresh down --volumes
step "Tailscale namespace and state across container recreation"
mkdir "$work/config" "$work/data"
check_document() {
  docker exec "$1" node -e '
    const r = await fetch("http://127.0.0.1:7410/api/collections/" + process.argv[1] + "?include_head=1");
    if (!r.ok || !(await r.text()).includes("Sidecar document")) process.exit(1);
  ' "$sidecar_note"
  test -s "$work/data/queue.db"
}
container() { standalone ps -q writer; }
check_serve() {
  docker exec "$1" cat /config/serve.json | jq -e '
    . == {
      TCP: {"443": {HTTPS:true}},
      Web: {"${TS_CERT_DOMAIN}:443": {Handlers: {"/": {Proxy:"http://127.0.0.1:7410"}}}}
    }' >/dev/null
}
cp "$repo/docker/compose.tailscale.yaml" "$work/standalone/compose.yaml"
# Exercise the real startup command with only containerboot stubbed out.
printf '#!/bin/sh\nexec sleep 3600\n' > "$work/containerboot"
chmod 755 "$work/containerboot"
cat > "$work/config/mock.yaml" <<EOF
services:
  ts-waypoint:
    image: $old_image
    user: "0:0"
    entrypoint: []
    healthcheck:
      disable: true
    volumes:
      - $work/containerboot:/usr/local/bin/containerboot:ro
EOF
standalone() (
  cd "$work/standalone"
  export WAYPOINT_DATA_HOST_DIR="$work/data" WAYPOINT_UID="$UID"
  WAYPOINT_GID="$(id -g)"
  export WAYPOINT_GID WAYPOINT_BASE_URL=https://writer.example.test
  docker compose -p "$name" \
    -f compose.yaml -f "$work/config/mock.yaml" "$@"
)
standalone config --format json | jq -e '.services.writer |
  (.ports // [] | length == 0) and .environment.WAYPOINT_HOST == "127.0.0.1"' >/dev/null
standalone up -d --wait --pull never
sidecar="$(standalone ps -q ts-waypoint)"
docker exec -u 0 "$sidecar" touch /var/lib/tailscale/marker
check_serve "$sidecar"
sidecar_note="$(docker exec "$(container)" node -e '
  const form = new FormData();
  form.append("meta", JSON.stringify({ title: "Sidecar", head_path: "notes.md" }));
  form.append("file:notes.md", new Blob(["Sidecar document"], { type: "text/markdown" }), "notes.md");
  const r = await fetch("http://127.0.0.1:7410/api/collections", { method: "POST", body: form });
  if (!r.ok) process.exit(1);
  console.log((await r.json()).collection_id);
')"
check_document "$(container)"
before="$(container)"
standalone up -d --wait --pull never --no-deps --force-recreate writer
[[ "$(container)" != "$before" && "$(standalone ps -q ts-waypoint)" == "$sidecar" ]] || fail "writer-only recreation"
[[ "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$(container)")" == "container:$sidecar" ]] || fail "wrong namespace"
[[ "$(docker ps -q --filter "label=com.docker.compose.project=$name" --filter label=com.docker.compose.service=writer | wc -l)" == 1 ]] || fail "expected one writer"

check_document "$(container)"
step "recreate the sidecar and writer from Docker inspection alone"
# Mirror an updater using the local Engine API. No Compose files, container
# filesystem copies or start hooks are available when it replaces a container.
socket="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
[[ "$socket" == unix://* ]] || fail "inspection replay requires a local Docker socket"
recreate() {
  local id="$1" target="$2" network="$3" payload
  payload="$(docker inspect "$id" | jq -c --arg network "$network" '
    .[0] | .Config + {HostConfig: .HostConfig} |
    # A container joining another namespace inherits its hostname and ports.
    if $network != "" then
      del(.Hostname, .Domainname, .ExposedPorts) | .HostConfig.NetworkMode = $network
    else . end')"
  docker rm -f "$id" >/dev/null
  printf '%s' "$payload" | curl -fsS --unix-socket "${socket#unix://}" \
    -H 'Content-Type: application/json' --data-binary @- \
    "http://localhost/containers/create?name=$target" | jq -er .Id
}
replacement="$(recreate "$sidecar" "$name-ts-waypoint-1" "")"
docker start "$replacement" >/dev/null
writer="$(recreate "$(container)" "$name-writer-1" "container:$replacement")"
docker start "$writer" >/dev/null
for _ in $(seq 60); do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$writer")" == healthy ]] && break
  sleep 1
done
docker inspect "$writer" "$replacement" | jq -e --arg sidecar "$replacement" '
  .[0].HostConfig.NetworkMode == ("container:" + $sidecar) and
  .[0].State.Health.Status == "healthy" and
  all(.[]; (.HostConfig.PortBindings // {} | length == 0))' >/dev/null
docker exec "$replacement" test -f /var/lib/tailscale/marker
docker exec "$replacement" node -e 'fetch("http://127.0.0.1:7410/healthz").then(r => process.exit(r.ok ? 0 : 1))'
check_serve "$replacement"
check_document "$writer"
