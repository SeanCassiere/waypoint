# Self-hosting Waypoint

Use Docker Engine 25+ and Compose 2.24+ on Linux. Install curl to download
the file. Run the writer on a private Docker network. It serves the
viewer and API. **Anyone who can reach the writer can read and change everything.**
Keep it on loopback or restrict access to trusted devices with Tailscale.

Choose storage before starting. Local-only needs no accounts. For cloud sync,
[set up storage](#tier-2-cloud-sync) before the first start, even if you plan to
add sharing later. A local-only data directory cannot switch to sync.

## Tier 0: local-only

Start in an empty directory. Download one Compose file from a
[release](https://github.com/SeanCassiere/waypoint/releases) that includes it.
Replace `X.Y.Z` with its version. The file follows the `latest` image tag by
default. To pin the image too, put `WAYPOINT_VERSION=X.Y.Z` (without the v)
in the new `.env` before starting.

```sh
release=vX.Y.Z
url=https://raw.githubusercontent.com/SeanCassiere/waypoint/$release/docker
curl -fsSLO "$url/compose.yaml"
(umask 077 && touch .env)
```

If you want to pin the image, enable sync or use Tailscale, configure those
settings now. For a local-only writer, start it with the defaults.

```sh
docker compose up -d --wait
```

Open <http://127.0.0.1:7410> and check **Status**. Compose sets
`WAYPOINT_SYNC=off`. The volume `waypoint_writer-data` is your only copy.
Keep the project name stable and never use `down --volumes`. To change the
loopback port, put `WAYPOINT_HOST_PORT=17410` in `.env` and run
`docker compose up -d --wait` again. Open the new port in your browser.

Keep settings beside the file in `.env`, one `KEY=value` per line. Protect
it like a password. Shell variables override the file. Avoid printing resolved
Compose configuration. With Dockhand, paste the single file into a stack
named `waypoint`, enter the same settings as stack variables and mark credentials
secret. Docker administrators can still inspect them.

## Connecting agents

On a machine with Node.js 26+ that can reach the writer, open its `/mcp` page
(for example <http://127.0.0.1:7410/mcp>). Copy the setup for your client,
install the skill and start a new session. Ask the agent to run
`waypoint_status` and publish a short document. Open the returned link.
The launcher fetches the current MCP server on each start.

## Tier 1: Tailscale

Enable MagicDNS and HTTPS certificates. Allow only trusted devices on TCP 443.
Create a single-use [auth key](provisioning.md#13-tailscale-sidecar-node-for-the-writer).
Add these settings to `.env`, replacing the examples with your own values.

```dotenv
WAYPOINT_BASE_URL=https://waypoint.<tailnet>.ts.net
TS_AUTHKEY=replace-me
```

For a different node name set `WAYPOINT_TS_HOSTNAME` and adjust the URL.
For a tag you own, set `WAYPOINT_TS_EXTRA_ARGS=--advertise-tags=tag:waypoint`.
Use the same release as above. This file replaces the loopback file.
Keep the project and data mount unchanged. **For Tailscale with cloud sync,
add the [cloud settings](#tier-2-cloud-sync) to `.env` before starting below.**

```sh
release=vX.Y.Z
url=https://raw.githubusercontent.com/SeanCassiere/waypoint/$release/docker
curl -fsSL "$url/compose.tailscale.yaml" -o compose.yaml
```

When your network and storage settings are ready, start the stack.

```sh
docker compose up -d --wait
```

Check that `docker compose ps` shows `ts-waypoint` and no published ports.
The writer’s health check cannot confirm Tailscale access. If the
address fails, run `docker compose logs ts-waypoint` and check the key,
node name, tags, access policy and HTTPS setting.
Open the HTTPS address from a trusted device. Use that address for agents too.
Keep the `waypoint_tailscale-state` volume. It holds the node identity after
first login, so you can remove the key from your settings.

## Tier 2: cloud sync

First [download the file and create a private `.env`](#tier-0-local-only).
For Tailscale use the [Tailscale file](#tier-1-tailscale) and its settings.
Skip the start commands in those sections until you finish this one.

[Create a Turso Sync database and a bucket](provisioning.md#part-1-local-writer).
Use a full-access database token and a read/write bucket key. Fill in these
settings before starting the writer. Use the Tailscale URL instead if applicable.

```dotenv
WAYPOINT_SYNC=on
WAYPOINT_BASE_URL=http://127.0.0.1:7410
TURSO_DATABASE_URL=turso://db.example.com
TURSO_AUTH_TOKEN=replace-me
R2_ACCOUNT_ID=replace-me
R2_BUCKET=waypoint-prod
R2_ACCESS_KEY_ID=replace-me
R2_SECRET_ACCESS_KEY=replace-me
```

For another S3-compatible store replace `R2_ACCOUNT_ID` with
`WAYPOINT_S3_ENDPOINT` and set `WAYPOINT_S3_REGION` as needed.
If you tried local-only first, stop the writer. Create a new empty directory
owned by UID and GID 1000 before setting `WAYPOINT_DATA_HOST_DIR` to its
absolute path. Your old
volume stays separate. Its documents do not transfer.

Run `docker compose up -d --wait`. Publish a test document and check **Status**
for sync errors. Wait for the revision to show as synced before relying on
the cloud copy. Pending and failed writes still depend on local storage.

## Tier 3: the public reader

With sync working, [deploy a Cloudflare reader](compose.md#deploy-a-cloudflare-reader).
The reader serves share links on your domain with read-only cloud credentials.
The writer stays private.

## Upgrading and rolling back

[Manage images and backups with Compose](compose.md). A scheduled updater can
follow `latest`. Compose does not check release provenance or roll back an
unhealthy writer automatically. After a renderer upgrade the writer normally
re-renders stale files in the background after 45 minutes. Check **Status**.

## Alternative installation with upgrade.sh

The [deploy runbook](../deploy/README.md) covers this supported alternative.
It rolls back failed health checks. Install GitHub CLI 2.102.0+ and sign in.
Set `VERIFY_ATTESTATIONS=1` so a missing CLI stops deployment. In an
extracted bundle use the included README.md and instance.env.example at its
root. The standalone Docker files are available separately from the release
tag as shown above.

### Getting the deploy files

For the script, use the writer image `ghcr.io/seancassiere/waypoint-writer:<version>` (amd64 and
arm64) and the deploy bundle, `waypoint-deploy-<version>.tgz`, holding `upgrade.sh`, the Compose
files and the prebuilt reader, on the
[Releases page](https://github.com/SeanCassiere/waypoint/releases). Both carry a build provenance
attestation from the repository's release workflow ([releasing](releasing.md)). For a first
install, download a bundle, check it, and extract it:

```bash
v=X.Y.Z   # replace with the version you want
gh release download "v$v" --repo SeanCassiere/waypoint --pattern "waypoint-deploy-$v.tgz"
gh attestation verify "waypoint-deploy-$v.tgz" --repo SeanCassiere/waypoint \
  --signer-workflow SeanCassiere/waypoint/.github/workflows/release.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
tar -xzf "waypoint-deploy-$v.tgz" && cd "waypoint-deploy-$v"
```

For a first local-only install, follow [the script setup](../deploy/README.md#first-local-install)
or the **First local install** section in the bundle's README.md. On later
runs the script fetches the requested release and checks provenance when
enabled ([release provenance](../deploy/README.md#release-provenance)).

To deploy a commit that isn't a release (your own changes, or a fork), use a git checkout instead:
clone the repository and run `deploy/upgrade.sh current-checkout`, which builds the writer image
locally (and, with reader targets, the reader; run
`pnpm install --frozen-lockfile --filter @waypoint/reader...` first). Nothing verifies such a build
against a release attestation. From a bundle use `./upgrade.sh` in place of `deploy/upgrade.sh`.

### Optional: automatic deploys on release

To run `upgrade.sh` for every release as soon as it's published, without logging in to the host, use a private
GitHub repository for operations whose one workflow is
[deploy/ops/deploy.yml.example](../deploy/ops/deploy.yml.example) (also in each bundle, under
`ops/`), with a self-hosted runner on the instance's host. What it does and why cancelling it is
safe: [deploy/README.md](../deploy/README.md#automatic-deploys-on-release).

1. Create the private repository (say `<you>/waypoint-ops`) and copy the template to
   `.github/workflows/deploy.yml` there.
2. Register a self-hosted runner for that repository only, on the instance's host, as the user
   that runs `upgrade.sh` (it reads `instance.env` and the env files it names), with the label
   `waypoint-deploy`. Runners of a private repository never run anything from forks. Run it as a
   service that survives logouts, for example a systemd user unit with linger enabled
   (`loginctl enable-linger`), with `KillMode=process` so stopping the runner never kills a deploy
   in progress, a low priority (`Nice=10`) so deploys don't starve the host's other work, and a
   `PATH` that has `node` and `gh` (`upgrade.sh` needs both; a job gets the unit's `PATH`, not your
   login shell's, so a Node installed in your home directory, or by a version manager, isn't found
   without it):

   ```ini
   [Unit]
   Description=GitHub Actions runner that deploys Waypoint
   After=network-online.target

   [Service]
   WorkingDirectory=%h/actions-runner-waypoint
   Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
   ExecStart=%h/actions-runner-waypoint/run.sh
   Restart=always
   RestartSec=10
   KillMode=process
   KillSignal=SIGTERM
   TimeoutStopSec=5min
   Nice=10

   [Install]
   WantedBy=default.target
   ```

   Never register that runner to a repository that runs pull-request code, this one included: it
   can read every secret of the instance ([trust model](trust-model.md#deploy-pipeline)).
3. Optionally set repository variables there: `WAYPOINT_RELEASE_REPO` (the repository you deploy
   from, default `SeanCassiere/waypoint`; it must be the one `instance.env`'s `RELEASE_REPO` or
   `IMAGE` names), `WAYPOINT_DEPLOY_ADMIN` (the user login that may choose a version; default
   the repository's owner), `WAYPOINT_INSTANCE` and `WAYPOINT_DEPLOY_WORK`. **Set
   `WAYPOINT_DEPLOY_ADMIN` explicitly for an organization-owned ops repository:** the default is
   then the organization's login, which is never a run's actor, so no one could choose a version
   (the workflow fails a run that asks for one, rather than deploy the latest release instead).
4. Run it by hand (Actions → Deploy → Run workflow) to deploy the latest release.

That's enough to deploy on demand. To deploy on every release, the repository that publishes the
releases has to dispatch it: on your own fork, set up the dispatch as in
[releasing.md](releasing.md#deploy-dispatch) (a GitHub App with Actions: write on the ops
repository only). Following upstream releases instead, start the workflow on a schedule: add
`schedule: [{cron: "17 4 * * *"}]` to its `on:`, and it deploys whatever is latest each day
(a rerun at the deployed version only repeats the health checks).
