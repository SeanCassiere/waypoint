# Operating a Waypoint instance

The runbook for installing, upgrading, rolling back and operating a Waypoint instance with
[`upgrade.sh`](upgrade.sh). For this method keep instance settings in one `instance.env` outside the repository. New to
Waypoint? Start with [docs/self-hosting.md](../docs/self-hosting.md). What each setting means:
[docs/configuration.md](../docs/configuration.md). Who can reach what: [docs/trust-model.md](../docs/trust-model.md).

| File | What it is |
|---|---|
| `upgrade.sh` | Install, upgrade, roll back, status, validate, rerender, compose passthrough |
| `instance.env.example` | Every instance setting, documented line by line |
| `make-instance-env.sh` | Writes an `instance.env` from flags, for an install whose env files already exist |
| `compose.yaml` | The writer, published on the host's `127.0.0.1:7410` by default |
| `compose.tailscale.yaml` | Overlay: the writer behind its own Tailscale node, with no host port |
| `serve.json` | The Tailscale sidecar's Serve config: HTTPS on 443 to the writer |
| `lib/env.sh` | The strict env-file parser |
| `lib/reader-config.mjs` | Renders a reader target's Wrangler config from `apps/reader/wrangler.jsonc` |
| `ops/deploy.yml.example` | The workflow of a private ops repository that deploys every release automatically |

A release bundle (`waypoint-deploy-X.Y.Z.tgz`, built by
[scripts/build-release-bundle.sh](../scripts/build-release-bundle.sh)) holds these files plus the
release's prebuilt reader; how releases are made: [docs/releasing.md](../docs/releasing.md).

## Requirements

A Linux host with Docker Engine and Docker Compose 2.24 or later, bash 4.4+ (`upgrade.sh` checks), `flock`, `curl`,
`sha256sum` and Node.js 22 or later (`upgrade.sh` uses it for JSON, and Wrangler 4 refuses
anything older; `upgrade.sh` checks before deploying a reader). Deploying a git checkout
(`current-checkout`) also needs `git` and Docker Engine 25 or later (the writer image's health check
uses `--start-interval`; older engines run released images and ignore it), and with reader targets, Node.js 26 (the workspace's
minimum), pnpm and an installed workspace (`pnpm install --frozen-lockfile --filter @waypoint/reader...`).
Verifying releases needs the [GitHub CLI](https://cli.github.com) 2.102.0 or later, logged in
(`gh auth login`) or with `GH_TOKEN` set (see [Release provenance](#release-provenance)).

If your login session predates your `docker` group membership, `upgrade.sh` runs Docker through
`sg docker`; no logout or daemon restart is needed.

## First local install

From the extracted bundle root, use a **new** configuration directory.
These commands assume the default writer UID and GID of 1000 and a new
data directory. For a different owner set `WRITER_UID` and `WRITER_GID`
in the instance file and make those IDs the directory owner and group.

```bash
umask 077
mkdir -p ~/.config
mkdir ~/.config/waypoint
```

Stop if the directory already exists. Keep the existing settings intact.
Otherwise create the two private files and deploy the bundled version.

```bash
set -C
printf '%s\n' WAYPOINT_ENV=prod WAYPOINT_SYNC=off > ~/.config/waypoint/writer.env
printf '%s\n' "DATA_DIR=$HOME/.local/share/waypoint/prod" WRITER_ENV_FILE=writer.env VERIFY_ATTESTATIONS=1 > ~/.config/waypoint/instance.env
set +C
./upgrade.sh validate && ./upgrade.sh "$(cat VERSION)"
```

Open <http://127.0.0.1:7410>. For Tailscale set `TAILSCALE=on` and supply
the sidecar key and writer HTTPS URL. For sync start with a new data
directory, `WAYPOINT_SYNC=on` and cloud credentials in the writer file.
For sharing add [reader targets](#public-reader-workers) and the public URL
and share key. See [instance.env.example](instance.env.example) for the
script settings. In the commands below, replace `deploy/` with `./` when
running from a bundle.

## The instance file

`upgrade.sh` reads `~/.config/waypoint/instance.env` (or `$XDG_CONFIG_HOME/waypoint/instance.env`,
`$WAYPOINT_INSTANCE`, or `--instance FILE`, in increasing precedence). Copy [instance.env.example](instance.env.example) and fill it in, or have
[make-instance-env.sh](make-instance-env.sh) write it. `upgrade.sh` refuses an instance file (or
a `COMPOSE_OVERRIDE` file) that's writable by group or others, which a plain `cp` gives you under
the usual umask 002, so copy with a mode:

```bash
install -m 600 deploy/instance.env.example ~/.config/waypoint/instance.env
```

or:

```bash
deploy/make-instance-env.sh --output ~/.config/waypoint/instance.env \
  --data-dir ~/.local/share/waypoint/prod --writer-env writer.env
```

The instance file holds no secrets. It names the files that do (the writer env file, the
Tailscale auth key, the Cloudflare deploy token, each reader's secrets), which must be mode 600.
It's parsed strictly: literal `KEY=value` lines with known keys only, never executed, and values
are never printed. `cloudflare.env` and the reader secrets files are parsed the same way, except
that their values may contain quotes, `$` and backticks, taken literally (a value wrapped in a
pair of quotes is refused, since the quotes would become part of it). Check the instance, and
every file it names, with:

```bash
deploy/upgrade.sh validate
```

## Deploying

```bash
deploy/upgrade.sh 1.4.0            # a release: its image (pinned by digest) and its bundle
deploy/upgrade.sh latest           # the newest release that has its deploy bundle
deploy/upgrade.sh current-checkout # this git checkout: builds the writer image and the reader
deploy/upgrade.sh image my/waypoint-writer:test   # the writer from an image you built
deploy/upgrade.sh --dry-run current-checkout      # everything except changing anything
```

A release is deployed by **its own** `upgrade.sh`: run from a release bundle
(`waypoint-deploy-X.Y.Z.tgz`) at the same version, it uses the files beside it; asked for any
other version, it downloads that release's bundle into the state directory, verifies it (below)
and runs that bundle's `upgrade.sh`. The release image is pulled by the digest the bundle names
(`IMAGE_DIGEST`, the multi-arch index the release workflow attested), so the writer runs exactly
that image, never a moving tag, and it must report the bundle's commit. (A bundle without
`IMAGE_DIGEST` pulls by tag and pins the digest that arrives.) Downloaded bundles live in
`<STATE_DIR>/releases/`; the running one and the newest three others are kept. Each records
whether its attestation was verified (`.provenance`): a bundle cached while verification was off
or impossible (`VERIFY_ATTESTATIONS=0`, or no `gh`) is downloaded and verified again before it
runs once verification is on. A run that fetches
another version's bundle takes the instance lock first (a `--dry-run` too) and its bundle's
`upgrade.sh` inherits it, so concurrent runs never unpack over, replace or prune a bundle another
run is using.

**The hand-off between releases is a fixed contract**, because an old release's `upgrade.sh`
starts every newer one: the bundle is downloaded from
`https://github.com/<RELEASE_REPO>/releases/download/vX.Y.Z/waypoint-deploy-X.Y.Z.tgz`, holds one
top-level directory that's unpacked with `--strip-components=1` into
`<STATE_DIR>/releases/X.Y.Z` once its attestation and `SHA256SUMS` pass, and its script runs as
`WAYPOINT_UPGRADE_REEXEC=1 bash <dir>/upgrade.sh --instance <file> [--dry-run] [--force] X.Y.Z`,
holding the instance lock on file descriptor 9. The bundle and the image are attested by
`.github/workflows/release.yml` running on `main`, which is what older scripts verify. New releases
may add options, never change these.

### Release provenance

Every release's bundle and writer image carry a build provenance attestation from the release
workflow ([docs/releasing.md](../docs/releasing.md)). Before anything running changes,
`upgrade.sh` checks both with `gh attestation verify`, requiring that the release workflow of
`RELEASE_REPO` (`.github/workflows/release.yml`) built them, from `refs/heads/main`, on a
GitHub-hosted runner: the bundle before it's unpacked, the image's digest before it's pulled. A
dry run checks both too. `SHA256SUMS` inside the bundle then guards against a corrupted
download.

`VERIFY_ATTESTATIONS` in `instance.env` decides: `1` requires the checks (and fails without the
GitHub CLI), `0` turns them off (`SHA256SUMS` and the digest pin only), and by default they run
whenever `gh` is installed, with a warning when it isn't. A `gh` older than 2.102.0 is an error
rather than a skipped check: older versions match the signer workflow by prefix and the source ref
case-insensitively. `gh` needs a login or `GH_TOKEN` (any token can read a public repository's
attestations). `GH_BIN=<path>` picks another `gh`.

A bundle you download yourself (a first install) is verified by you, before you run anything in
it; the command is in [docs/releasing.md](../docs/releasing.md#what-a-release-publishes).

What a deploy does, in order:

1. **Fetch and check, before anything running changes.** Validate the instance and every file it
   names. Build or pull the writer image. With reader targets, render each target's Wrangler
   config, build the reader (`current-checkout`), prepare the secrets, and record the Worker
   version each target to deploy serves now (`wrangler deployments list`), the one a failure
   rolls back to. If that lookup fails for any reason other than the Worker not existing yet,
   the run stops here: deploying without a rollback target isn't safe.
2. **The writer.** Record the running image as the rollback target (`rollback-writer`, see
   below), start the Tailscale sidecar if the overlay is on (a no-op when it's already running
   unchanged), tag the rollback target `waypoint-writer:<project>-previous`, point
   `waypoint-writer:<project>-current` at the new one, and recreate only the writer. The
   rollback target is recorded before the sidecar step because a recreated or restarted sidecar
   leaves the running writer in the old sidecar's network namespace, unreachable: interrupted
   from there on, the writer is recreated from its rollback target, in the new sidecar's
   namespace, and a sidecar change always recreates the writer.
   Wait for the container's health check, for up to 120 s (`WRITER_HEALTH_TIMEOUT`; raise it
   for a writer that starts slowly, such as a first start that restores from the cloud); a
   restart of the new container fails it at once. Then check that `/healthz` (from inside the
   container) reports the expected version and commit, then that `WRITER_HEALTH_URL`, if set,
   answers the same within 90 s (`WRITER_URL_TIMEOUT`). On any failure, print the failed writer's logs, recreate it from the previous image, and
   exit nonzero. A first install with no previous image stops the failed writer instead.
3. **Each reader target, in `READER_TARGETS` order.** Upload the secrets (`wrangler secret
   bulk`), deploy the prebuilt Worker with the commit as the `WAYPOINT_BUILD_SHA` variable, then
   smoke test the custom domain for up to 120 s
   (`SMOKE_TIMEOUT_SECONDS`): `/healthz` answers `ok` with the expected `X-Waypoint-Version` and
   `X-Waypoint-Sha`, `/healthz/deep` answers `ok`, an unknown share link answers 404 with
   `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`, `/` answers 200, and
   `/robots.txt` disallows everything. On failure, `wrangler rollback` to the recorded version.
   A reader failure stops the run; the readers after it aren't touched. Wrangler is the
   checkout's (`apps/reader/node_modules/.bin/wrangler`) or, from a release bundle, the version
   it pins, through `npx`; `WRANGLER=<path>` overrides both.

Old local builds and pulled releases are pruned to the newest three; the current and previous
images keep their tags. A pulled release is also tagged `waypoint-writer:<project>-X.Y.Z`, and
only those tags are counted, so instances that share a host and an `IMAGE` don't prune each
other's releases.

### Re-entrance and idempotence

`upgrade.sh` keeps its state in `STATE_DIR` (default `<CONFIG_DIR>/state/<project>`): what each
component runs (`writer`, `reader-<target>`), the last completed deploy (`release`), a `lock`
that serializes runs on one instance (a second run waits up to 30 minutes, `LOCK_WAIT_SECONDS`,
then fails without changing anything), and a `deploying` marker while a deploy is in progress.

- **The same version twice** only repeats the health checks and smoke tests. The writer counts as
  deployed when it's the container the last successful run created, on the target image, with
  the Compose config that run recorded (`compose config --hash` together with a digest of the
  writer env file, since not every Compose release hashes an `env_file`'s contents; an edited env
  file or instance setting redeploys it, and so does the first run of an `upgrade.sh` that records
  the digest, once) and, with the overlay, in the running sidecar's network namespace; a
  reader, when the build, its generated config and its secrets are unchanged. `--force` redeploys anyway. A component that runs the target but
  fails its checks is reported, not redeployed: rerun with `--force`.
- **A partial deploy converges on a rerun.** If the writer was upgraded and a reader rolled back,
  the next run leaves the writer alone and deploys the reader again.
- **Failures and interruptions roll back the component in progress.** A failed step, `Ctrl-C`
  (SIGINT) or SIGTERM rolls back the writer or the reader being deployed, then exits nonzero
  (130 or 143 for a signal). Further `Ctrl-C`s and SIGTERMs are ignored while the rollback runs,
  so it can't be cut short halfway. The `deploying` marker is removed once the rollback succeeds. If the
  process is killed outright (SIGKILL), the marker stays and the next run reports it and
  converges.
- **A killed run keeps its rollback targets.** Before uploading anything to a reader,
  `upgrade.sh` saves the Worker version it serves in `rollback-reader-<target>`, and removes the
  file only once that deploy passes its smoke test or is rolled back. A run killed in between
  leaves it, so the next run deploys that reader again (even at the same version) and, if the
  smoke test fails, rolls back to the version from before the killed run, not to whatever the
  killed run left. The writer works the same way: before recreating it, `upgrade.sh` saves the
  image it rolls back to in `rollback-writer`, and removes the file once the new writer passes
  every health gate (including `WRITER_HEALTH_URL`) or the previous one is back. A rerun after a
  killed run keeps that image as `<project>-previous`, even if the writer the killed run started
  is Docker-healthy by then. A reader's file also names its Worker: if `READER_<target>_WORKER`
  changed since, the next run looks up the new Worker's version instead, and reports that the
  old Worker may still serve what the killed run uploaded. After a failed first install (no image to go back to) the file stays
  until a deploy succeeds. `status` reports leftover files. If you fix a component by hand
  meanwhile, delete its file.

### Rolling back

Rolling back is deploying the older version: `upgrade.sh 1.3.2`, or `upgrade.sh image
waypoint-writer:<project>-previous` for the writer alone. **The rollback window:** schema changes
are additive only ([docs/data-model.md](../docs/data-model.md#migrations)), so an older writer
runs on a data directory and cloud DB that a newer one migrated, ignoring the tables and columns
it doesn't know. CI proves exactly one hop on every change: the install test runs the previous
`main` writer, this one, the previous one again and this one again against one data directory
([scripts/install-test.sh](../scripts/install-test.sh)). Going back further is expected to work
but isn't tested; read the release notes in between first. An older `upgrade.sh` refuses `instance.env` keys it doesn't know (keys are only ever added), so comment out settings introduced after the release you're going back to. Renditions made by a newer renderer
stay in place, and Worker secrets aren't versioned: after rolling back a reader because of a bad
secret, fix the secrets file and deploy again.

To roll back a reader by hand, with `cloudflare.env` loaded in the shell (without echoing it):

```bash
cd apps/reader
./node_modules/.bin/wrangler deployments list --name <worker>
./node_modules/.bin/wrangler rollback <version-id> --name <worker> --yes
```

## Automatic deploys on release

An instance can deploy every release as it's published, through a private "ops" repository whose
one workflow is [ops/deploy.yml.example](ops/deploy.yml.example), run by a self-hosted runner on
the instance's host. The release workflow of the repository you deploy from dispatches it
([docs/releasing.md](../docs/releasing.md#deploy-dispatch)); you can also start it by hand. Each
run:

1. picks the release: the latest one, or its `version` input, which only `WAYPOINT_DEPLOY_ADMIN`
   (by default the ops repository's owner; set it to your login when an organization owns the ops
   repository, else a `version` input fails the run) can choose; for anyone else, and for the
   dispatch, it's ignored. "Latest" is the highest `X.Y.Z` that isn't a draft or prerelease and
   already has its `waypoint-deploy-X.Y.Z.tgz`: GitHub marks a release latest the moment it's
   created, before the release workflow has published its image and bundle (or for good, if a
   publishing job failed), so newer releases without a bundle are skipped and named in the log
   (`upgrade.sh latest` resolves it the same way);
2. installs a pinned GitHub CLI (checked against its checksum) in its work directory, downloads
   `waypoint-deploy-X.Y.Z.tgz`, and verifies its attestation and `SHA256SUMS` before running
   anything in it;
3. runs that release's `upgrade.sh --instance <instance.env> X.Y.Z`, which verifies and pulls the
   image by digest and deploys as above.

**Cancelling is safe.** Cancelling a run (or its timeout) makes the runner signal the job's
processes and kill them seconds later, which could cut a rollback short. So step 3 runs detached
from the job (`setsid`, without the runner's process-tracking variable), and the job only follows
its log: a cancelled job leaves the deploy to finish, or roll back, on its own, still holding the
instance lock, and the next run waits for it. If the detached deploy itself is killed before it
records its exit status, the job fails as soon as it notices rather than waiting out its timeout
(`upgrade.sh` converges on the next run). Each run's bundle, temporary files and log stay in
`<WAYPOINT_DEPLOY_WORK>/runs/<run>-<attempt>/` (default `~/.local/state/waypoint-deploy`), removed
once nothing in them has changed for two weeks. Setup: [docs/self-hosting.md](../docs/self-hosting.md#optional-automatic-deploys-on-release).

## Status, logs and stopping

```bash
deploy/upgrade.sh status                          # recorded and running versions, health
deploy/upgrade.sh compose ps
deploy/upgrade.sh compose logs --tail=100 writer
deploy/upgrade.sh compose restart -t 60 writer    # safe: queued writes survive in queue.db
deploy/upgrade.sh compose stop                    # keeps the data and the Tailscale state
```

`compose` runs `docker compose` with this instance's project, files and values (with
`--dry-run`, it only prints the command). Commands that can change containers (`up`, `restart`,
`start`, `stop`, `down`, `run` and the rest, but not `ps`, `logs`, `config`, `exec` and other
read-only ones) wait for the instance lock first, so they can't start the writer under a
`rerender` or recreate it in the middle of a deploy. Never use
`down --volumes` with the Tailscale overlay: the `<project>_tailscale-state` volume holds the
node's identity, and losing it means a new auth key. Nothing here touches other Compose projects,
the Docker daemon, the host's Tailscale daemon or its Serve config.

## Memory

The writer container is limited to 1 GB (`COMPOSE_OVERRIDE` can change it). Check its usage with
`docker stats --no-stream <project>-writer-1`.

The Turso engine leaks native memory for each statement it prepares, so the writer caches
prepared statements by SQL text and reuses them (see
[Prepared statements and native memory](../docs/architecture.md#prepared-statements-and-native-memory)).
With the cache, RSS grows by about 0.16 KB per query and flattens over time, instead of about
12.5 KB per query before. If usage still climbs toward the limit, restarting the writer is safe
(above). Note the usage and uptime first, so the growth rate can be compared.

## Re-rendering markdown after a renderer upgrade

Markdown is rendered at ingest, so a release that bumps `RENDERER_VERSION` only affects new
content. Older documents keep their previous rendition (which is fine to serve) until they're
re-rendered. The writer does that by itself: `WAYPOINT_RERENDER` defaults to `auto`, so once a
deploy's post-start delay (`WAYPOINT_RERENDER_DELAY_MINUTES`, 45 by default) has passed, the
running writer re-renders stale renditions in the background, without stopping and with no step
to run (D89). **Status** (`/status`) shows its progress. Nothing needs to be done after such a
deploy.

`upgrade.sh rerender` is optional with such a writer. It only watches it (and ends the delay
early), or forces one collection with `--collection`, or, on a writer with
`WAYPOINT_RERENDER=off` (or an older release, which doesn't read the key), runs the legacy loop
that stops the writer and renders in batches. Rolling back to a release from before the
background rerender is safe: it ignores `WAYPOINT_RERENDER` and the `WAYPOINT_RERENDER_*` keys,
so the writer env file needn't change, and it keeps what the newer release rendered.

**More than one writer:** set `WAYPOINT_RERENDER=off` in every writer's env file but one. Two
writers re-rendering at once duplicate the work, and can store different outputs under one
rendition key (the same bytes stored under MIME types that render differently): one writer's row
stands, so a file may show another MIME type's view, and nothing fails
([multiple writers](../docs/write-path-and-sync.md#multiple-writers)).

```bash
deploy/upgrade.sh rerender               # watch until done; or --collection <id>
deploy/upgrade.sh --dry-run rerender     # count only ("N to render")
```

The subcommand first asks the running writer (`/api/status`) whether it re-renders by itself, and
takes one of two paths. When it takes the second, it says why: the writer didn't answer, has no
`rerender` block, or reports another mode (with its state).

### A writer that re-renders by itself

A writer with `WAYPOINT_RERENDER=auto`, the default (its `/api/status` has a `rerender` block with
`mode: "auto"`, D89), re-renders stale renditions in the background, without stopping
([background re-rendering](../docs/architecture.md#background-re-rendering)). Then, unless
`--collection` is given, `rerender` only watches it:

1. it takes **no instance lock** and stops nothing, so agents' writes go on and a deploy can run
   meanwhile;
2. it prints one `{renderer} renderer v{N}: S stale, K skipped, L to render` line per renderer,
   once the writer has counted (a writer counts at start). A dry run stops here;
3. if the writer is still waiting out its post-start delay (`WAYPOINT_RERENDER_DELAY_MINUTES`), it
   ends the delay (`POST /api/rerender/start`, sent from inside the writer's container like every
   other request `upgrade.sh` makes to it, and to the very container whose status said `waiting`:
   if a deploy has replaced it since, the request fails rather than reaching the new one);
4. it waits until the writer reports `done` (no source left to re-render apart from skipped ones,
   and with sync on no standalone re-rendered rendition still queued for upload), logging how many
   are left as that changes. Renditions attached to queued or failed revisions don't count: they
   upload with those revisions (see "If **Status** lists failed revisions" below). While the
   writer is paused (the bucket account paused, uploads failing, sync blocked) it keeps waiting
   and says why. A writer that stops answering, as when a deploy recreates it, is waited for. The watch remembers the
   writer container's image ID from when it began: a writer that comes back on that same image,
   waiting out its delay again (a restart, or a recreate with the same image), is told to start
   again. One that comes back on another image (a release deployed meanwhile, even one reporting
   the same version, as an image built without `WAYPOINT_BUILD_SHA` reports no commit), or whose
   image can't be read, is **not**: a new release waits out its
   own post-deploy delay, its window to be rolled back before it re-renders everything (D89), and
   the watch says so and goes on until that writer starts by itself and finishes. One that comes
   back without automatic re-rendering (`WAYPOINT_RERENDER=off`, or a rollback to a release
   without it) ends the run with an error, and a rerun takes the path below;
5. it fails if the counts of sources left and of renditions queued for upload don't move for
   `RERENDER_UPLOAD_TIMEOUT` seconds (an hour by default), whatever the state, except that the
   clock is held while a release deployed during the watch waits out its delay: it starts again
   when that delay ends, so a long delay doesn't fail the watch. The writer goes on by itself
   regardless; rerun to watch it again (a new watch starts on the running build, so it ends the
   delay).

`--limit` is accepted and ignored (the writer renders one source at a time, at its own pace),
with a log line saying so. Sources the writer can't render (too large, or failing and retried
later) are counted as `skipped` and keep their previous rendition. The background rerender leaves
out collections in Trash; `--collection <id>` renders one of them, on the path below.

### Stopping the writer and rendering in batches

With a writer that doesn't re-render by itself (an older release, or `WAYPOINT_RERENDER=off`), or
with `--collection`, the subcommand covers the markdown, text and CSV renderers: it dry-runs all
three in one stop of the writer (one `{renderer} renderer v{N}: …` line each), then runs the batches below for each
renderer in turn (markdown, text, csv), pinning that renderer's version and skipping any with
nothing to render. The release that introduces `text` v1 and `csv` v1 together with markdown v3
needs exactly one run, and so does the release that moves documents to Logbook's palette
(markdown v4, `text` v2 and `csv` v2, D88): one run re-renders all three. Markdown v5 (parse5 8.1,
which keeps the whitespace in tables where it was written) changes no visible output; a run
renders at the writer's current version, so a release that carries both v4 and v5 also needs only
one run.

`rerender` takes the data directory's lock, so the writer must be stopped while a batch runs (for
a dry run's count too), and agents' writes fail meanwhile. The subcommand:

1. takes the instance lock, dry runs included (so no deploy recreates the writer meanwhile), and
   refuses to start if a deploy didn't finish or the writer isn't healthy (a restart while it
   waits counts as unhealthy; one from before doesn't). If the writer didn't answer before the
   lock (a deploy was recreating it) and the one that answers now re-renders by itself, it lets go
   of the lock and watches it as above instead;
2. refuses, before every stop, if the writer doesn't run with the instance's current settings:
   the batches run in one-off containers built from `instance.env`, the writer env file and the
   current image, while the running writer, created by the last deploy, uploads what they queue.
   After a change to any of those (a new `DATA_DIR`, say), or a rollback, deploy first;
3. stops the writer (60 s to finish in-flight uploads) and runs the rerender dry run in a one-off
   container of the same image, to learn the image's renderer version, which every batch then
   pins with `--version`;
4. renders a batch of at most `--limit` (default 500) renditions, starts the writer, waits until
   it's healthy, then waits until it has uploaded the queued renditions (`rerender_pending` on
   `/api/status` reaches 0, for up to an hour per batch: `RERENDER_UPLOAD_TIMEOUT` seconds);
5. repeats from the check while the batch reported `remaining` above 0.

If anything fails, or the run is interrupted, it starts the writer again before exiting. It
starts the same container it stopped (`compose start`), never a new one: applying a changed
config is a deploy's job, with its health gate and rollback. A deploy
that starts meanwhile waits for the lock for at most 30 minutes (`LOCK_WAIT_SECONDS`) and then
fails without changing anything; a long rerender can outlast that, so deploy again afterwards. Each
batch's JSON summary lists `missing` sources (in neither the local blob cache nor the bucket) and
`failed` ones (the renderer returned nothing or timed out, as at ingest); those keep their
previous rendition, and a later run retries them. Text and CSV files over the renderers' bounds
(over 2 MB; text also over 50,000 lines) never get a rendition and are served as they are: every
dry run counts them as `to render` and every batch reports them as `failed`, so the text or csv
line never reaches `0 to render`, and each later run still stops the writer for one batch that
renders nothing. Once a renderer's `to render` count equals its last batch's `failed` count, and
the failures are such files, its backfill is done. Every step is safe to repeat: sources whose
newest rendition, committed or queued, is at or above the current version are skipped (so after a
rollback, what a newer release rendered is kept). Only the writer container is stopped
and started; the Tailscale sidecar, Docker and the host are left alone.

If **Status** (`/status`) lists failed revisions, retry or drop them first: their own renditions
stay queued until they commit or are dropped, so they show in `pending_renditions` but not in
`rerender_pending`.

## The writer's network

Without the overlay, the writer listens on `0.0.0.0` inside its container (`WAYPOINT_HOST`) and
Docker publishes it on `WRITER_BIND_ADDRESS:WRITER_HOST_PORT` (default `127.0.0.1:7410`). The
writer has no login, so keep it on loopback and put something you trust in front of it.

With `TAILSCALE=on`, the `ts-waypoint` sidecar joins the tailnet as its own node
(`TAILSCALE_HOSTNAME`, userspace networking, optional `TAILSCALE_TAGS`) and serves
`https://<hostname>.<tailnet>.ts.net`, proxying to the writer on the loopback they share. The
writer listens on `127.0.0.1` only and publishes no host port. The auth key in
`TAILSCALE_ENV_FILE` (`TS_AUTHKEY=...`) is used only for the node's first login
(`TS_AUTH_ONCE=true`); afterwards the identity lives in the `<project>_tailscale-state` volume.
The sidecar mounts a copy of [serve.json](serve.json) that `upgrade.sh` keeps in `STATE_DIR`, so
its path doesn't change from one release directory to the next (a changed mount would recreate
the sidecar on every upgrade). Enable HTTPS certificates for the tailnet so Serve can use the
node's certificate. Set
`WAYPOINT_BASE_URL` in the writer env file to the `https://…ts.net` URL. Set `WRITER_HEALTH_URL`
to its `/healthz` only if the deploying host can reach it, that is, the host is on the tailnet and
resolves `*.ts.net` through MagicDNS: `upgrade.sh` checks it from the host, and an unreachable URL
fails every deploy and its rollback. The sidecar is its own node, so the host doesn't have to be
on the tailnet; leave the URL out then, and the container's health check gates the deploy.

The service and volume names are fixed (`writer`, `ts-waypoint`, `tailscale-state`), so a
`COMPOSE_PROJECT` keeps the same containers (`<project>-writer-1`, `<project>-ts-waypoint-1`) and
Tailscale state across upgrades.

## Public reader Workers

Each reader target is a Cloudflare Worker on a custom domain, deployed after the writer. It
needs, on the deploying host:

- `CLOUDFLARE_ENV_FILE` with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (a token that can
  deploy Workers and edit the zone's DNS and routes; [provisioning](../docs/provisioning.md#23-cloudflare-deploy-api-token)).
- The target's `READER_<t>_SECRETS_FILE`, with `TURSO_DATABASE_URL`, `TURSO_READONLY_TOKEN`,
  `R2_READER_ACCESS_KEY_ID`, `R2_READER_SECRET_ACCESS_KEY`, `R2_BUCKET`, `RAW_CAP_KEY`, and
  `R2_ACCOUNT_ID` or `WAYPOINT_S3_ENDPOINT` (plus `WAYPOINT_S3_REGION` if needed)
  ([configuration](../docs/configuration.md#public-reader-cloudflare-worker)). Only the keys that
  are set are uploaded. Removing a key from the file doesn't delete the Worker secret; do that
  with `wrangler secret delete`.

The deploy renders a Wrangler config from the committed
[apps/reader/wrangler.jsonc](../apps/reader/wrangler.jsonc) (compatibility settings, observability,
binding names and limits) and the target (Worker name, custom domain, Analytics Engine dataset,
rate-limit namespace). Worker Previews are always off, and so is the `workers.dev` hostname unless
`READER_<t>_WORKERS_DEV=true` (decision D55). It uploads the reader build (`dist/index.js` in a
checkout, `reader/index.js` in a bundle) unchanged. Wrangler attaches the custom domain, so don't
add DNS records by hand. Credentials reach Wrangler through its environment only, and the
secrets go through a mode-600 temporary file that's written just before the upload and deleted
right after it, in `$TMPDIR` or, under GitHub Actions, the runner's per-job `$RUNNER_TEMP`
(emptied after every job, so even a killed run's file doesn't outlive it).

The first deployment of a Worker has no previous version to roll back to; if its smoke test fails
because DNS or the certificate is still provisioning, raise `SMOKE_TIMEOUT_SECONDS` and run again.

`--dry-run` renders every target's config and validates it with `wrangler deploy --dry-run`, runs
the deploy steps against a stand-in Wrangler, and skips the smoke test. `DRY_RUN_LOG=<file>`
records the stand-in's calls; `DRY_RUN_FAIL_SMOKE=<target>` makes that target's smoke test fail,
to exercise the rollback ([scripts/deploy-dry-run.sh](../scripts/deploy-dry-run.sh) does both).

## Tuning

All optional, set in the environment of the `upgrade.sh` run (`upgrade.sh --help` lists them
too):

| Variable | Default | What it bounds |
|---|---|---|
| `WAYPOINT_INSTANCE` | `~/.config/waypoint/instance.env` | the instance file, when `--instance` isn't given |
| `WRITER_HEALTH_TIMEOUT` | 120 | seconds the new writer gets to pass its container health check |
| `WRITER_URL_TIMEOUT` | 90 | seconds `WRITER_HEALTH_URL` gets to answer with the new build |
| `SMOKE_TIMEOUT_SECONDS` | 120 | seconds each reader's smoke test retries for |
| `LOCK_WAIT_SECONDS` | 1800 | seconds a run waits for another run on the same instance |
| `RERENDER_UPLOAD_TIMEOUT` | 3600 | seconds the writer gets to upload one rerender batch, or, when it re-renders by itself, to make progress |
| `WRANGLER` | the checkout's, or the bundle's pinned version through `npx` | the Wrangler executable |
| `GH_BIN` | `gh` | the GitHub CLI that verifies release attestations |
