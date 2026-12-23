#!/usr/bin/env bash
# The adopter install test: drives the real deploy/upgrade.sh against a throwaway instance (local
# writer, sync off, no readers) and checks install, upgrade, rollback, idempotence, failure
# rollback, interruption, convergence after a killed run (including one killed in the external
# health gate), rerender (its count, its lock, its refusal of changed settings, and watching a
# writer that re-renders by itself without the lock or a restart), a redeploy by an edited writer
# env file alone, a reader
# deploy killed midway (against a stand-in Wrangler), and idempotence with the writer in a
# sidecar's network namespace (the Tailscale overlay's layout) and an interruption right after
# the sidecar is recreated, with the same data directory throughout.
#
# Needs a local Docker socket, curl, jq and pnpm with the workspace installed (upgrade.sh builds the reader).
#
#   scripts/install-test.sh [old-ref]
#
# old-ref is the commit to roll back to (default: the merge base with origin/main, or HEAD^ when
# HEAD is on it). Everything it creates is named after INSTALL_TEST_NAME (default install-test):
# the Compose project, the waypoint-writer:<name>-* images and a scratch directory. It removes
# them at the end, and never touches another project.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
name="${INSTALL_TEST_NAME:-install-test}"
[[ "$name" =~ ^[a-z0-9][a-z0-9-]*$ && "$name" != waypoint ]] || { echo "bad INSTALL_TEST_NAME" >&2; exit 2; }
port="${INSTALL_TEST_PORT:-17410}"
upgrade=(bash "$repo/deploy/upgrade.sh")

if docker info >/dev/null 2>&1; then
  docker_() { docker "$@"; }
else
  # A login session that predates docker-group membership.
  docker_() { local q='' a; for a in "$@"; do printf -v q '%s%q ' "$q" "$a"; done; sg docker -c "docker $q"; }
fi

old_ref="${1:-}"
if [[ -z "$old_ref" ]]; then
  old_ref="$(git -C "$repo" merge-base HEAD origin/main)"
  if [[ "$old_ref" == "$(git -C "$repo" rev-parse HEAD)" ]]; then old_ref="$(git -C "$repo" rev-parse HEAD^)"; fi
fi
old_sha="$(git -C "$repo" rev-parse --verify "$old_ref^{commit}")"
new_sha="$(git -C "$repo" rev-parse HEAD)"
new_version="$(node -p 'require(process.argv[1]).version' "$repo/package.json")"
old_image="waypoint-writer:$name-old"
new_image="waypoint-writer:$name-$new_sha"
broken_image="waypoint-writer:$name-broken"
hung_image="waypoint-writer:$name-hung"

work="$(mktemp -d)"
step() { printf '\n=== %s\n' "$*" >&2; }
fail() { echo "install test FAILED: $*" >&2; exit 1; }
cleanup() {
  local status=$?
  step "cleanup"
  if [[ -n "${pid:-}" ]]; then kill -KILL "$pid" 2>/dev/null || true; fi
  if [[ -n "${holder:-}" ]]; then kill -KILL "$holder" 2>/dev/null || true; fi
  if [[ -n "${gate:-}" ]]; then kill -KILL "$gate" 2>/dev/null || true; fi
  if [[ -f "$work/wrangler/hung.pid" ]]; then kill -KILL "$(cat "$work/wrangler/hung.pid")" 2>/dev/null || true; fi
  # A throwaway project, so its volumes go too.
  "${upgrade[@]}" --instance "$work/config/instance.env" compose down --remove-orphans --volumes >/dev/null 2>&1 || true
  if [[ -n "${published:-}" ]]; then
    docker_ compose -p "$name-fresh" -f "$work/standalone/compose.yaml" down --volumes >/dev/null 2>&1 || true
    docker_ image rm "$published:$name-first" "$published:$name-second" >/dev/null 2>&1 || true
  fi
  local tag
  while IFS= read -r tag; do
    if [[ "$tag" == "$name-"* ]]; then docker_ image rm "waypoint-writer:$tag" >/dev/null 2>&1 || true; fi
  done < <(docker_ image ls waypoint-writer --format '{{.Tag}}')
  git -C "$repo" worktree remove --force "$work/old" >/dev/null 2>&1 || true
  if [[ -d "$work/data" && "$(stat -c %u "$work/data")" != "$(id -u)" ]]; then sudo -n rm -rf "$work/data" || true; fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

step "old image from $old_sha"
git -C "$repo" worktree add --detach "$work/old" "$old_sha" >/dev/null
docker_ build -q -f "$work/old/apps/writer/Dockerfile" --build-arg "WAYPOINT_BUILD_SHA=$old_sha" -t "$old_image" "$work/old" >/dev/null
git -C "$repo" worktree remove --force "$work/old"

step "instance"
mkdir -m 700 "$work/config"
# The rerender steps test upgrade.sh's stop-and-render path first, so the writer's background
# rerender starts off (the default is auto); a later step turns it on, and the sidecar step
# drops the setting to check the default.
printf 'WAYPOINT_ENV=dev\nWAYPOINT_SYNC=off\nWAYPOINT_RERENDER=off\n' > "$work/config/writer.env"
chmod 600 "$work/config/writer.env"
if [[ "$(id -u)" == 1000 ]]; then
  mkdir -m 700 "$work/data"
else
  sudo -n install -d -m 700 -o 1000 -g 1000 "$work/data"
fi
cat > "$work/config/instance.env" <<EOF
DATA_DIR=$work/data
WRITER_ENV_FILE=writer.env
COMPOSE_PROJECT=$name
WRITER_HOST_PORT=$port
EOF
chmod 600 "$work/config/instance.env"
"${upgrade[@]}" --instance "$work/config/instance.env" validate

up() { "${upgrade[@]}" --instance "$work/config/instance.env" "$@"; }
container() { up compose ps -q writer; }
# Runs JavaScript inside the writer container, against the writer's own port.
writer_js() { docker_ exec -i "$(container)" node --input-type=module -; }
healthz() { echo 'const r = await fetch("http://127.0.0.1:7410/healthz"); process.stdout.write(await r.text());' | writer_js; }
# The writer's background rerender: the `rerender` block of its /api/status, as JSON.
writer_rerender() { echo 'const r = await fetch("http://127.0.0.1:7410/api/status"); process.stdout.write(JSON.stringify((await r.json()).rerender ?? null));' | writer_js; }
expect_build() {
  local body; body="$(healthz)"
  node -e '
    const [body, sha, version] = process.argv.slice(1); const h = JSON.parse(body);
    if (h.ok !== true || h.sha !== sha || (version && h.version !== version)) { console.error(body); process.exit(1); }
  ' "$body" "$1" "${2:-}" || fail "expected build $1, got $body"
}
expect_data() {
  local text
  text="$(writer_js <<EOF
const r = await fetch("http://127.0.0.1:7410/api/collections/$collection?include_head=1");
const c = await r.json();
process.stdout.write(c.head?.text ?? c.head_text ?? JSON.stringify(c));
EOF
)"
  [[ "$text" == *"written before the hops"* ]] || fail "data written before the hops is gone: $text"
}

step "install the old writer (no previous image)"
up image "$old_image"
expect_build "$old_sha"
collection="$(writer_js <<'EOF'
const form = new FormData();
form.append("meta", JSON.stringify({ title: "Install test", head_path: "notes.md" }));
form.append("file:notes.md", new Blob(["# Notes\n\nwritten before the hops\n"], { type: "text/markdown" }), "notes.md");
const r = await fetch("http://127.0.0.1:7410/api/collections", { method: "POST", body: form });
if (!r.ok) { console.error(await r.text()); process.exit(1); }
process.stdout.write((await r.json()).collection_id);
EOF
)"
[[ "$collection" == col_* ]] || fail "couldn't create a collection: $collection"
expect_data

step "upgrade to this commit (current-checkout)"
up current-checkout
expect_build "$new_sha" "$new_version"
expect_data
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$new_sha" || fail "the published port doesn't reach the writer"
# The image's 1 s start interval reaches the container, though Compose sets its own health check.
start_interval="$(docker_ inspect --format '{{.Config.Healthcheck.StartInterval}}' "$(container)")"
[[ "$start_interval" == 1s ]] || fail "the writer's health check start interval is $start_interval, not 1s"

step "the same version again is a no-op"
before="$(container)"
up current-checkout
[[ "$(container)" == "$before" ]] || fail "a rerun recreated the writer"

step "roll back to the old writer"
up image "$old_image"
expect_build "$old_sha"
expect_data

step "and forward again"
up current-checkout
expect_build "$new_sha" "$new_version"
expect_data

step "a writer that crashed and restarted once still counts as healthy"
before="$(container)"
# Kill the server process (tini is PID 1), as an OOM kill would; Docker restarts the container.
# When the container stops before this helper exits, the helper is killed with it and the exec
# exits 137: the kill still happened, so only that status is let through.
# shellcheck disable=SC2016 # JavaScript, not shell
docker_ exec "$before" node -e '
  const fs = require("node:fs");
  for (const p of fs.readdirSync("/proc").filter((d) => /^[0-9]+$/.test(d) && d !== String(process.pid)))
    try { if (fs.readFileSync(`/proc/${p}/cmdline`, "utf8").startsWith("node\0dist/main.js\0")) process.kill(Number(p), "SIGKILL"); } catch {}
' || [[ $? == 137 ]] || fail "couldn't kill the writer's server process"
for _ in $(seq 90); do
  [[ "$(docker_ inspect --format '{{.RestartCount}} {{.State.Health.Status}}' "$before")" == "1 healthy" ]] && break
  sleep 1
done
[[ "$(docker_ inspect --format '{{.RestartCount}} {{.State.Health.Status}}' "$before")" == "1 healthy" ]] || fail "the writer didn't restart and recover"
up current-checkout
[[ "$(container)" == "$before" ]] || fail "a rerun recreated a writer that had restarted once"

step "a broken image is rolled back"
printf 'FROM %s\nCMD ["node", "-e", "process.exit(3)"]\n' "waypoint-writer:$name-current" | docker_ build -q -t "$broken_image" - >/dev/null
if up image "$broken_image"; then fail "deploying a broken image succeeded"; fi
expect_build "$new_sha" "$new_version"
expect_data

step "an interrupted deploy is rolled back"
printf 'FROM %s\nCMD ["node", "-e", "setInterval(() => {}, 1000)"]\n' "waypoint-writer:$name-current" | docker_ build -q -t "$hung_image" - >/dev/null
# Started directly (not through a function), so $! is upgrade.sh itself.
"${upgrade[@]}" --instance "$work/config/instance.env" image "$hung_image" &
pid=$!
state="$work/config/state/$name"
for _ in $(seq 60); do [[ -f "$state/deploying" ]] && break; sleep 1; done
[[ -f "$state/deploying" ]] || fail "the deploy never started"
sleep 5
kill -TERM "$pid"
status=0; wait "$pid" || status=$?
[[ "$status" == 143 ]] || fail "an interrupted deploy exited $status, expected 143"
[[ ! -f "$state/deploying" ]] || fail "the deploying marker survived a successful rollback"
expect_build "$new_sha" "$new_version"
expect_data

step "a killed deploy leaves its marker, and a rerun converges"
hung_id="$(docker_ image inspect --format '{{.Id}}' "$hung_image")"
new_id="$(docker_ image inspect --format '{{.Id}}' "$new_image")"
# Its scratch directory goes with $work.
TMPDIR="$work" "${upgrade[@]}" --instance "$work/config/instance.env" image "$hung_image" &
pid=$!
for _ in $(seq 60); do
  [[ "$(docker_ inspect --format '{{.Image}} {{.State.Status}}' "$(container)" 2>/dev/null)" == "$hung_id running" ]] && break
  sleep 1
done
[[ "$(docker_ inspect --format '{{.Image}}' "$(container)")" == "$hung_id" ]] || fail "the hung writer never started"
kill -KILL "$pid"
wait "$pid" || true
pid=""
[[ -f "$state/deploying" ]] || fail "the deploying marker didn't survive SIGKILL"
up current-checkout
expect_build "$new_sha" "$new_version"
expect_data
[[ "$(docker_ inspect --format '{{.Image}}' "$(container)")" == "$new_id" ]] || fail "the rerun didn't go back to this commit's image"
[[ ! -f "$state/deploying" ]] || fail "the rerun left the deploying marker"
# The killed run's writer was never healthy, so the last healthy image stays the rollback target.
[[ "$(docker_ image inspect --format '{{.Id}}' "waypoint-writer:$name-previous")" == "$new_id" ]] || fail "the previous image isn't the last healthy one"
[[ ! -f "$state/rollback-writer" ]] || fail "the rerun left the writer's rollback record"

step "a deploy killed in the external health gate keeps the last verified writer as the rollback target"
# A stand-in for WRITER_HEALTH_URL that answers like this commit's writer and logs each request.
# The old image passes its Docker health check but never this gate (it reports another commit);
# a rollback, which expects no particular build, passes it.
gate_port=$((port + 1))
# shellcheck disable=SC2016 # JavaScript, not shell
node -e '
  const [port, sha, log] = process.argv.slice(1);
  require("node:http").createServer((_, res) => {
    require("node:fs").appendFileSync(log, "request\n");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, sha }));
  }).listen(Number(port), "127.0.0.1");
' "$gate_port" "$new_sha" "$work/gate-requests" &
gate=$!
{ cat "$work/config/instance.env"; echo "WRITER_HEALTH_URL=http://127.0.0.1:$gate_port/healthz"; } > "$work/config/gate-instance.env"
chmod 600 "$work/config/gate-instance.env"
old_id="$(docker_ image inspect --format '{{.Id}}' "$old_image")"
TMPDIR="$work" WRITER_URL_TIMEOUT=600 "${upgrade[@]}" --instance "$work/config/gate-instance.env" image "$old_image" &
pid=$!
for _ in $(seq 180); do [[ -s "$work/gate-requests" ]] && break; sleep 1; done
[[ -s "$work/gate-requests" ]] || fail "the deploy never reached the external health gate"
[[ "$(docker_ inspect --format '{{.Image}} {{.State.Health.Status}}' "$(container)")" == "$old_id healthy" ]] || fail "the gate ran before the old writer was healthy"
kill -KILL "$pid"
wait "$pid" || true
pid=""
[[ -f "$state/rollback-writer" ]] || fail "the killed deploy left no writer rollback record"
# The rerun finds the unverified writer Docker-healthy; it must still roll back past it.
if WRITER_URL_TIMEOUT=5 "${upgrade[@]}" --instance "$work/config/gate-instance.env" image "$old_image" 2> "$work/gate.log"; then
  fail "a writer that fails the external health gate deployed"
fi
grep -q "an earlier writer deploy didn't finish" "$work/gate.log" || { cat "$work/gate.log" >&2; fail "the rerun didn't use the killed run's rollback target"; }
expect_build "$new_sha" "$new_version"
expect_data
[[ "$(docker_ image inspect --format '{{.Id}}' "waypoint-writer:$name-previous")" == "$new_id" ]] || fail "the unverified writer became the rollback target"
[[ ! -f "$state/rollback-writer" && ! -f "$state/deploying" ]] || { cat "$work/gate.log" >&2; fail "a successful rollback left its records"; }
kill -KILL "$gate"
wait "$gate" 2>/dev/null || true
gate=""
# A rollback leaves a container the state doesn't record; one deploy brings them together again.
up current-checkout
expect_build "$new_sha" "$new_version"

step "rerender waits for the instance lock, dry runs too"
( exec 8> "$state/lock"; flock 8; exec sleep 300 ) &
holder=$!
for _ in $(seq 20); do flock -n "$state/lock" true || break; sleep 0.5; done
started="$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")"
if LOCK_WAIT_SECONDS=2 up --dry-run rerender 2> "$work/locked.log"; then fail "a rerender ran while another run held the lock"; fi
grep -q 'timed out waiting for the instance lock' "$work/locked.log" || { cat "$work/locked.log" >&2; fail "rerender didn't wait for the lock"; }
[[ "$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")" == "$started" ]] || fail "a locked-out rerender restarted the writer"
kill -KILL "$holder"
wait "$holder" 2>/dev/null || true
holder=""

step "rerender refuses a writer that doesn't run with the instance's settings"
# Its batches would render into the new DATA_DIR, which the running writer never uploads from.
{ grep -v '^DATA_DIR=' "$work/config/instance.env"; echo "DATA_DIR=$work/data-moved"; } > "$work/config/moved-instance.env"
chmod 600 "$work/config/moved-instance.env"
started="$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")"
if "${upgrade[@]}" --instance "$work/config/moved-instance.env" rerender 2> "$work/moved.log"; then
  fail "a rerender ran with a DATA_DIR the writer doesn't use"
fi
grep -q "doesn't run with the instance's current settings" "$work/moved.log" || { cat "$work/moved.log" >&2; fail "rerender didn't name the changed settings"; }
[[ "$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")" == "$started" ]] || fail "a refused rerender restarted the writer"
[[ ! -e "$work/data-moved" ]] || fail "a refused rerender touched the new DATA_DIR"

step "rerender renders a source whose rendition is gone"
# As after a renderer upgrade: the markdown has no rendition at the image's renderer version.
# With sync off its revision never commits, so the rendition is a queued one, in queue.db.
up compose stop writer >/dev/null 2>&1
# shellcheck disable=SC2016 # JavaScript, not shell
up compose run --rm --no-deps -T writer node --input-type=module -e '
  import { connect } from "@tursodatabase/database";
  const db = await connect("/data/queue.db");
  const { changes } = await db.prepare("DELETE FROM pending_renditions").run();
  await db.close();
  if (changes !== 1) { console.error(`deleted ${changes} renditions, expected 1`); process.exit(1); }
' || fail "couldn't drop the rendition"
up compose start writer >/dev/null 2>&1
up --dry-run rerender 2> "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "rerender dry run failed"; }
grep -q '1 sources, 0 current, 1 to render' "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "the dry run miscounted"; }
up rerender > "$work/rerender.log" 2>&1 || { cat "$work/rerender.log" >&2; fail "rerender failed"; }
grep -q '"sources":1,"current":0,"queued":1' "$work/rerender.log" || { cat "$work/rerender.log" >&2; fail "rerender didn't render the markdown"; }
up --dry-run rerender 2> "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "rerender dry run failed"; }
grep -q '1 sources, 1 current, 0 to render' "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "the rendition wasn't committed"; }
expect_build "$new_sha" "$new_version"
expect_data

step "rerender watches a writer that re-renders by itself, without the lock or a restart"
# The rendition gone again, as above; then the writer re-renders in the background, after a
# delay this test doesn't wait out: upgrade.sh rerender ends it (POST /api/rerender/start).
up compose stop writer >/dev/null 2>&1
# shellcheck disable=SC2016 # JavaScript, not shell
up compose run --rm --no-deps -T writer node --input-type=module -e '
  import { connect } from "@tursodatabase/database";
  const db = await connect("/data/queue.db");
  const { changes } = await db.prepare("DELETE FROM pending_renditions").run();
  await db.close();
  if (changes !== 1) { console.error(`deleted ${changes} renditions, expected 1`); process.exit(1); }
' || fail "couldn't drop the rendition"
up compose start writer >/dev/null 2>&1
sed -i 's/^WAYPOINT_RERENDER=off$/WAYPOINT_RERENDER=auto\nWAYPOINT_RERENDER_DELAY_MINUTES=600/' "$work/config/writer.env"
grep -qx 'WAYPOINT_RERENDER=auto' "$work/config/writer.env" || fail "couldn't turn the rerender on in writer.env"
# The edited env file alone must redeploy the writer, whatever the Compose release hashes.
before="$(container)"
up current-checkout 2> "$work/auto-deploy.log" || { cat "$work/auto-deploy.log" >&2; fail "the redeploy with WAYPOINT_RERENDER=auto failed"; }
if grep -q 'writer already runs' "$work/auto-deploy.log"; then cat "$work/auto-deploy.log" >&2; fail "an edited writer env file didn't redeploy the writer"; fi
[[ "$(container)" != "$before" ]] || fail "an edited writer env file didn't recreate the writer"
expect_build "$new_sha" "$new_version"
rerender_status="$(writer_rerender)"
node -e 'process.exit(JSON.parse(process.argv[1])?.mode === "auto" ? 0 : 1)' "$rerender_status" || fail "the redeployed writer doesn't re-render by itself: $rerender_status"
( exec 8> "$state/lock"; flock 8; exec sleep 300 ) &
holder=$!
for _ in $(seq 20); do flock -n "$state/lock" true || break; sleep 0.5; done
started="$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")"
LOCK_WAIT_SECONDS=2 up --dry-run rerender 2> "$work/wait-dry.log" || { cat "$work/wait-dry.log" >&2; fail "the dry run of a watching rerender failed (the writer's rerender: $(writer_rerender || true))"; }
grep -q 'markdown renderer v[0-9]*: 1 stale, 0 skipped, 1 to render' "$work/wait-dry.log" || { cat "$work/wait-dry.log" >&2; fail "the watching dry run miscounted"; }
grep -q 'would start re-rendering at' "$work/wait-dry.log" || { cat "$work/wait-dry.log" >&2; fail "the writer wasn't waiting out its delay"; }
LOCK_WAIT_SECONDS=2 RERENDER_UPLOAD_TIMEOUT=120 up rerender --limit 5 2> "$work/wait.log" || { cat "$work/wait.log" >&2; fail "a watching rerender failed (it mustn't need the instance lock; the writer's rerender: $(writer_rerender || true))"; }
grep -q -- '--limit is ignored' "$work/wait.log" || { cat "$work/wait.log" >&2; fail "rerender didn't say --limit is ignored"; }
grep -q 'told the writer to start re-rendering now' "$work/wait.log" || { cat "$work/wait.log" >&2; fail "rerender didn't end the writer's delay"; }
grep -q 're-rendering done' "$work/wait.log" || { cat "$work/wait.log" >&2; fail "rerender didn't wait for the writer to finish"; }
[[ "$(docker_ inspect --format '{{.State.StartedAt}}' "$(container)")" == "$started" ]] || fail "a watching rerender restarted the writer"
kill -KILL "$holder"
wait "$holder" 2>/dev/null || true
holder=""
rerender_status="$(writer_rerender)"
node -e '
  const r = JSON.parse(process.argv[1]);
  const md = r?.renderers?.find((x) => x.renderer === "markdown");
  if (r?.mode !== "auto" || r.state !== "done" || md?.left !== 0) process.exit(1);
' "$rerender_status" || fail "the writer's rerender isn't done: $rerender_status"
# The stop-and-render path (--collection keeps it) finds the rendition the writer queued.
up --dry-run --collection "$collection" rerender 2> "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "rerender dry run failed"; }
grep -q '1 sources, 1 current, 0 to render' "$work/rerender-dry.log" || { cat "$work/rerender-dry.log" >&2; fail "the writer didn't queue the rendition"; }
expect_build "$new_sha" "$new_version"
expect_data

step "a reader deploy killed midway rolls back to the version from before it"
# A stand-in Wrangler for one Worker: `deploy` makes a new version the deployed one, `rollback`
# deploys the one named, `deployments list` reports the deployed one. With $fake/hang, `deploy`
# hangs after deploying, like a run killed before its smoke test.
fake="$work/wrangler"
mkdir -p "$fake"
echo v0 > "$fake/current"
echo 0 > "$fake/count"
cat > "$fake/wrangler" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
d="$(dirname "$0")"
printf '%s\n' "$*" >> "$d/calls"
case "$1 ${2:-}" in
  "deployments list") printf '[{"versions":[{"version_id":"%s"}]}]\n' "$(cat "$d/current")" ;;
  "secret bulk") ;;
  deploy*)
    n=$(( $(cat "$d/count") + 1 )); echo "$n" > "$d/count"; echo "v$n" > "$d/current"
    if [[ -f "$d/hang" ]]; then echo "$$" > "$d/hung.pid"; exec sleep 600; fi
    ;;
  "rollback "*) echo "$2" > "$d/current" ;;
  *) exit 2 ;;
esac
EOF
chmod 700 "$fake/wrangler"
printf 'CLOUDFLARE_ACCOUNT_ID=install-test\nCLOUDFLARE_API_TOKEN=install-test\n' > "$work/config/cloudflare.env"
printf '%s\n' TURSO_DATABASE_URL=libsql://db.example.test TURSO_READONLY_TOKEN=x R2_ACCOUNT_ID=x \
  R2_READER_ACCESS_KEY_ID=x R2_READER_SECRET_ACCESS_KEY=x R2_BUCKET=x RAW_CAP_KEY=x > "$work/config/reader.env"
chmod 600 "$work/config/cloudflare.env" "$work/config/reader.env"
# In the same directory, so it shares the state directory of the instance without readers. A
# .test domain never resolves, so every smoke test fails.
{
  cat "$work/config/instance.env"
  printf '%s\n' READER_TARGETS=one READER_one_WORKER=install-test-reader READER_one_DOMAIN=reader.example.test \
    READER_one_SECRETS_FILE=reader.env READER_one_ANALYTICS_DATASET=install_test READER_one_RATELIMIT_NAMESPACE=1
} > "$work/config/reader-instance.env"
chmod 600 "$work/config/reader-instance.env"
before="$(container)"
touch "$fake/hang"
TMPDIR="$work" WRANGLER="$fake/wrangler" "${upgrade[@]}" --instance "$work/config/reader-instance.env" current-checkout &
pid=$!
for _ in $(seq 600); do [[ -f "$fake/hung.pid" ]] && break; sleep 1; done
[[ -f "$fake/hung.pid" ]] || fail "the reader deploy never started"
kill -KILL "$pid"
wait "$pid" || true
pid=""
# Wrangler outlives a killed upgrade.sh and holds the instance lock it inherited; stop it too.
kill -KILL "$(cat "$fake/hung.pid")"
rm -f "$fake/hang" "$fake/hung.pid"
[[ "$(cat "$fake/current")" == v1 ]] || fail "the killed run didn't deploy"
[[ -f "$state/rollback-reader-one" && -f "$state/deploying" ]] || fail "the killed reader deploy left no rollback record"
: > "$fake/calls"
if SMOKE_TIMEOUT_SECONDS=1 WRANGLER="$fake/wrangler" "${upgrade[@]}" --instance "$work/config/reader-instance.env" current-checkout 2> "$work/reader.log"; then
  fail "a reader that fails its smoke test deployed"
fi
grep -q '^rollback v0 ' "$fake/calls" || { cat "$fake/calls" "$work/reader.log" >&2; fail "the rerun didn't roll back to the version from before the killed run"; }
! grep -q '^deployments list' "$fake/calls" || fail "the rerun looked up a new rollback target"
[[ "$(cat "$fake/current")" == v0 ]] || fail "the Worker doesn't serve the version from before the killed run"
[[ ! -f "$state/rollback-reader-one" && ! -f "$state/deploying" ]] || fail "a successful rollback left its records"
[[ "$(container)" == "$before" ]] || fail "the reader runs recreated the writer"

step "with the writer in a sidecar's network namespace, a rerun is still a no-op"
# The Tailscale overlay's layout (network_mode: service:ts-waypoint), with a stand-in sidecar
# that only holds the namespace. Compose labels such a writer with a config hash that never
# equals `compose config --hash`, so upgrade.sh mustn't rely on the label.
printf 'TS_AUTHKEY=unused\n' > "$work/config/ts.env"
chmod 600 "$work/config/ts.env"
cat > "$work/config/sidecar.yaml" <<EOF
services:
  ts-waypoint:
    image: $old_image
    entrypoint: ["node", "-e", "setInterval(() => {}, 1 << 30)"]
    healthcheck:
      disable: true
EOF
chmod 644 "$work/config/sidecar.yaml"
printf 'TAILSCALE=on\nTAILSCALE_ENV_FILE=ts.env\nCOMPOSE_OVERRIDE=sidecar.yaml\n' >> "$work/config/instance.env"
# This deploy recreates the writer anyway, so it also checks the default: a writer env file that
# doesn't set WAYPOINT_RERENDER gets a writer that re-renders by itself. (The delay set above
# stays, so it only waits; nothing is stale by now.)
sed -i '/^WAYPOINT_RERENDER=/d' "$work/config/writer.env"
if grep -q '^WAYPOINT_RERENDER=' "$work/config/writer.env"; then fail "couldn't drop WAYPOINT_RERENDER from writer.env"; fi
before="$(container)"
up current-checkout
[[ "$(container)" != "$before" ]] || fail "the deploy that moved the writer behind the sidecar and dropped WAYPOINT_RERENDER didn't recreate it"
expect_build "$new_sha" "$new_version"
expect_data
rerender_status="$(writer_rerender)"
node -e 'process.exit(JSON.parse(process.argv[1])?.mode === "auto" ? 0 : 1)' "$rerender_status" || fail "a writer without WAYPOINT_RERENDER doesn't re-render by itself: $rerender_status"
[[ "$(docker_ inspect --format '{{.HostConfig.NetworkMode}}' "$(container)")" == container:* ]] || fail "the writer isn't in the sidecar's namespace"
before="$(container)"
up current-checkout
[[ "$(container)" == "$before" ]] || fail "a rerun recreated the writer behind the sidecar"

step "a deploy interrupted right after it recreated the sidecar moves the writer into the new one"
# A changed sidecar config makes the deploy recreate the sidecar. A docker stand-in holds the run
# right after that (until $work/docker-hold goes), before the writer is recreated; SIGTERM there
# must still leave the writer in the new sidecar's namespace, not stranded in the old one.
mkdir -p "$work/bin"
cat > "$work/bin/docker" <<EOF
#!/usr/bin/env bash
"$(command -v docker)" "\$@" || exit
if [[ " \$* " == *" up -d ts-waypoint "* && -f "$work/docker-hold" ]]; then
  : > "$work/docker-held"
  while [[ -f "$work/docker-hold" ]]; do sleep 1; done
fi
EOF
chmod 700 "$work/bin/docker"
printf '    environment:\n      INSTALL_TEST_SIDECAR: "2"\n' >> "$work/config/sidecar.yaml"
sidecar_before="$(up compose ps -q ts-waypoint)"
touch "$work/docker-hold"
TMPDIR="$work" PATH="$work/bin:$PATH" "${upgrade[@]}" --instance "$work/config/instance.env" current-checkout &
pid=$!
for _ in $(seq 120); do [[ -f "$work/docker-held" ]] && break; sleep 1; done
[[ -f "$work/docker-held" ]] || fail "the deploy never recreated the sidecar"
sidecar_after="$(up compose ps -q ts-waypoint)"
[[ -n "$sidecar_after" && "$sidecar_after" != "$sidecar_before" ]] || fail "the sidecar wasn't recreated"
[[ -f "$state/rollback-writer" && -f "$state/deploying" ]] || fail "the writer's rollback wasn't armed before the sidecar changed"
[[ "$(docker_ inspect --format '{{.HostConfig.NetworkMode}}' "$(container)")" == "container:$sidecar_before" ]] || fail "the writer already left the old sidecar's namespace, so this step tests nothing"
kill -TERM "$pid"
rm -f "$work/docker-hold"
status=0; wait "$pid" || status=$?
pid=""
[[ "$status" == 143 ]] || fail "the interrupted deploy exited $status, expected 143"
[[ "$(docker_ inspect --format '{{.HostConfig.NetworkMode}}' "$(container)")" == "container:$sidecar_after" ]] || fail "the writer was left in the old sidecar's namespace"
[[ ! -f "$state/rollback-writer" && ! -f "$state/deploying" ]] || fail "a successful rollback left its records"
expect_build "$new_sha" "$new_version"
expect_data
# The rollback's container isn't the one the state records; one deploy brings them together.
up current-checkout
expect_build "$new_sha" "$new_version"
before="$(container)"
up current-checkout
[[ "$(container)" == "$before" ]] || fail "a rerun after the sidecar change recreated the writer"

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
published=ghcr.io/seancassiere/waypoint-writer
docker_ tag "$new_image" "$published:$name-first"
# Roll back the populated volume to the merge base, then forward again.
docker_ tag "$old_image" "$published:$name-second"
export WAYPOINT_VERSION="$name-first"
fresh() (
  cd "$work/standalone"
  export WAYPOINT_HOST_PORT="$port"
  docker_ compose -p "$name-fresh" "$@"
)
fresh config --format json | jq -e --arg port "$port" '
  .services.writer | .environment.WAYPOINT_SYNC == "off" and
  .environment.WAYPOINT_BASE_URL == ("http://127.0.0.1:" + $port) and
  (.ports | length == 1 and .[0].host_ip == "127.0.0.1")' >/dev/null
fresh up -d --wait --pull never
url="http://127.0.0.1:$port/api/collections"
printf 'standalone note' > "$work/notes.md"
note="$(curl -fsS -F 'meta={"title":"Standalone","head_path":"notes.md"}' \
  -F "file:notes.md=@$work/notes.md;type=text/markdown" "$url" | jq -er .collection_id)"
read_note() { curl -fsS "$url/$note?include_head=1" | grep -q 'standalone note'; }
fresh down
fresh up -d --wait --pull never
read_note
before="$(fresh ps -q writer)"
WAYPOINT_VERSION="$name-second" fresh up -d --wait --pull never
[[ "$before" != "$(fresh ps -q writer)" ]] || fail "version change didn't replace writer"
read_note
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$old_sha"
fresh up -d --wait --pull never --force-recreate --no-deps writer
read_note
curl -fsS "http://127.0.0.1:$port/healthz" | grep -q "$new_sha"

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

step "take over the managed project and return it to upgrade.sh"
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
docker_ exec -u 0 "$sidecar_after" touch /var/lib/tailscale/marker
standalone() (
  cd "$work/standalone"
  export WAYPOINT_DATA_HOST_DIR="$work/data"
  export WAYPOINT_BASE_URL=https://writer.example.test
  docker_ compose -p "$name" --env-file "$work/config/writer.env" --env-file "$work/config/ts.env" \
    -f compose.yaml -f "$work/config/mock.yaml" "$@"
)
standalone config --format json | jq -e '.services.writer |
  (.ports // [] | length == 0) and .environment.WAYPOINT_HOST == "127.0.0.1"' >/dev/null
standalone up -d --wait --pull never
sidecar="$(standalone ps -q ts-waypoint)"
docker_ exec "$sidecar" test -f /var/lib/tailscale/marker
docker_ exec "$sidecar" cat /config/serve.json | jq -e --slurpfile expected "$repo/deploy/serve.json" '. == $expected[0]' >/dev/null
expect_data
before="$(container)"
standalone up -d --wait --pull never --no-deps --force-recreate writer
[[ "$(container)" != "$before" && "$(standalone ps -q ts-waypoint)" == "$sidecar" ]] || fail "writer-only recreation"
[[ "$(docker_ inspect --format '{{.HostConfig.NetworkMode}}' "$(container)")" == "container:$sidecar" ]] || fail "wrong namespace"
[[ "$(docker_ ps -q --filter "label=com.docker.compose.project=$name" --filter label=com.docker.compose.service=writer | wc -l)" == 1 ]] || fail "expected one writer"
expect_data

step "recreate the sidecar and writer from Docker inspection alone"
# Mirror an updater using the local Engine API. No Compose files, container
# filesystem copies or start hooks are available when it replaces a container.
socket="${DOCKER_HOST:-$(docker_ context inspect --format '{{.Endpoints.docker.Host}}')}"
[[ "$socket" == unix://* ]] || fail "inspection replay requires a local Docker socket"
recreate() {
  local id="$1" target="$2" network="$3" payload
  payload="$(docker_ inspect "$id" | jq -c --arg network "$network" '
    .[0] | .Config + {HostConfig: .HostConfig} |
    # A container joining another namespace inherits its hostname and ports.
    if $network != "" then
      del(.Hostname, .Domainname, .ExposedPorts) | .HostConfig.NetworkMode = $network
    else . end')"
  docker_ rm -f "$id" >/dev/null
  printf '%s' "$payload" | curl -fsS --unix-socket "${socket#unix://}" \
    -H 'Content-Type: application/json' --data-binary @- \
    "http://localhost/containers/create?name=$target" | jq -er .Id
}
replacement="$(recreate "$sidecar" "$name-ts-waypoint-1" "")"
docker_ start "$replacement" >/dev/null
writer="$(recreate "$(container)" "$name-writer-1" "container:$replacement")"
docker_ start "$writer" >/dev/null
for _ in $(seq 60); do
  [[ "$(docker_ inspect --format '{{.State.Health.Status}}' "$writer")" == healthy ]] && break
  sleep 1
done
docker_ inspect "$writer" "$replacement" | jq -e --arg sidecar "$replacement" '
  .[0].HostConfig.NetworkMode == ("container:" + $sidecar) and
  .[0].State.Health.Status == "healthy" and
  all(.[]; (.HostConfig.PortBindings // {} | length == 0))' >/dev/null
docker_ exec "$replacement" test -f /var/lib/tailscale/marker
docker_ exec "$replacement" cat /config/serve.json | jq -e --slurpfile expected "$repo/deploy/serve.json" '. == $expected[0]' >/dev/null
docker_ exec "$replacement" node -e 'fetch("http://127.0.0.1:7410/healthz").then(r => process.exit(r.ok ? 0 : 1))'
expect_data
up current-checkout
expect_build "$new_sha" "$new_version"
expect_data
docker_ exec "$(up compose ps -q ts-waypoint)" test -f /var/lib/tailscale/marker

step "status"
up status

echo "install test passed: $old_sha -> $new_sha -> $old_sha -> $new_sha" >&2
