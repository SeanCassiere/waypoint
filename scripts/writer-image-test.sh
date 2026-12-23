#!/usr/bin/env bash
# Exercise the built image without Compose or upgrade.sh.
set -euo pipefail
image="${1:?pass the writer image}"
work="$(mktemp -d)"
volume="$(docker volume create)"
id=""
cleanup() {
  if [[ -n "$id" ]]; then docker rm -f "$id" >/dev/null; fi
  docker volume rm "$volume" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
docker run --rm --user 0 -v "$work:/work" "$image" mkdir /work/root

fails_with() {
  local pattern="$1" output
  shift
  if output="$(docker run --rm "$@" "$image" 2>&1)" || ! grep -Eq "$pattern" <<<"$output"; then
    echo "Expected startup failure matching $pattern, got $output" >&2
    exit 1
  fi
  echo "$output"
}
fails_with 'WAYPOINT_SYNC=off.*configuration.md'
fails_with '/data.*uid 1000 gid 1000.*read-write' -e WAYPOINT_SYNC=off -v "$work/root:/data"
fails_with 'WAYPOINT_DATA_DIR=/home/node/.local/share/waypoint/prod' -e WAYPOINT_SYNC=off \
  -v "$work/root:/home/node/.local/share/waypoint/prod"

fails_with 'WAYPOINT_DATA_DIR=/custom/.local/share/waypoint/dev' -e WAYPOINT_SYNC=off \
  -e HOME=/custom -e WAYPOINT_ENV=dev -v "$work/root:/custom/.local/share/waypoint/dev"

start() {
  id="$(docker run -d -e WAYPOINT_SYNC=off "$@" "$image")"
  wait_healthy
}
wait_healthy() {
  for ((i=0; i<45; i++)); do
    case "$(docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$id")" in
      'running healthy') return ;;
      'running starting') sleep 1 ;;
      *) break ;;
    esac
  done
  docker logs "$id" >&2
  docker inspect -f '{{json .State.Health}}' "$id" >&2
  exit 1
}
stop() {
  docker stop "$id" >/dev/null
  docker rm "$id" >/dev/null
  id=""
}

start -p 127.0.0.1::7410 -v "$volume:/data"
url="http://$(docker port "$id" 7410/tcp)"
curl -fsS "$url/healthz"
fails_with 'already owned by process' -e WAYPOINT_SYNC=off -v "$volume:/data"
# Even a matching Host header must not authorize a different browser origin.
[[ "$(curl -sS -o "$work/error" -w '%{http_code}' -H "Origin: $url" -X POST "$url/api/collections")" == 403 ]]
grep WAYPOINT_BASE_URL "$work/error"
rm "$work/error"
echo '# Persistent' >"$work/notes.md"
collection="$(curl -fsS -F 'meta={"title":"Persistent","head_path":"notes.md"}' \
  -F "file:notes.md=@$work/notes.md;type=text/markdown" "$url/api/collections" | jq -er .collection_id)"
rm "$work/notes.md"
stop

start -e WAYPOINT_PORT=8080 -p 127.0.0.1::8080 -v "$volume:/data" --read-only --tmpfs /tmp
curl -fsS "http://$(docker port "$id" 8080/tcp)/api/collections/$collection" | jq -e '.title == "Persistent"'
stop

legacy=/home/node/.local/share/waypoint/prod
start -e WAYPOINT_DATA_DIR="$legacy" -v "$volume:$legacy" -e WAYPOINT_HOST=::1
stop

uid_args=(--user 1234:1234 --tmpfs "/data:uid=1234,gid=1234,mode=0700" -e WAYPOINT_HOST=127.0.0.2)
start "${uid_args[@]}" -e HOME=/root
stop
# Docker supplies HOME even for unknown uids. Remove it inside the container.
id="$(docker run -d -e WAYPOINT_SYNC=off "${uid_args[@]}" "$image" env -u HOME node dist/main.js serve)"
wait_healthy
stop
