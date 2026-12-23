# Standalone Docker Compose

Use Docker Compose 2.24 or newer. Choose one file, either the host loopback
setup below or [Tailscale](#tailscale). In an empty directory, replace `X.Y.Z` with a
[release](https://github.com/SeanCassiere/waypoint/releases) containing these files.

```sh
release=vX.Y.Z
url=https://raw.githubusercontent.com/SeanCassiere/waypoint/$release/docker
curl -fsSLO "$url/compose.yaml"
docker compose up -d --wait
```

Open http://127.0.0.1:7410. The writer has **no login**. Keep its network private.
The file selects local-only storage (`WAYPOINT_SYNC=off`) on the
`waypoint_writer-data` volume. Never use `down --volumes` on a real stack.
Choose cloud sync **before the first write**. It needs a fresh directory.

Set variables in a mode-600 `.env` or as Dockhand stack variables (mark credentials
secret). The release above selects the file. The image follows `latest` unless
you set `WAYPOINT_VERSION=X.Y.Z` without the v. To update, run `docker compose pull`
and `docker compose up -d --wait`. You manage verification, backups and rollback.
An automatic updater may replace a container before it knows the new one is healthy.

- `WAYPOINT_HOST_PORT` changes the loopback port and default writer URL.
- For cloud sync set `WAYPOINT_SYNC=on`, `WAYPOINT_BASE_URL` and the
  [cloud settings](configuration.md#writer) for Turso and the bucket. Public links
  also require a separately deployed reader.
- For a bind mount set `WAYPOINT_DATA_HOST_DIR` to an existing absolute directory
  owned by `WAYPOINT_UID:WAYPOINT_GID` (default `1000:1000`). Keep the default
  IDs for a fresh named volume.

## Tailscale

Download this file instead of the host setup, using the same release URL above.
It publishes no port and binds the writer to loopback in the Tailscale
container's network namespace.

```sh
curl -fsSL "$url/compose.tailscale.yaml" -o compose.yaml
```

Enable tailnet HTTPS, set `WAYPOINT_BASE_URL=https://waypoint.<tailnet>.ts.net`
and supply `TS_AUTHKEY` for the first login. Set `WAYPOINT_TS_HOSTNAME` and
`WAYPOINT_TS_EXTRA_ARGS` for a different hostname or tags. Keep the
`waypoint_tailscale-state` volume. Use this single file in Dockhand too.
The sidecar writes its Serve configuration on every start. Check that the
stack includes
`ts-waypoint` and publishes no ports before deploying.

## Reuse an existing installation

Stop automated deployments. Keep the project name (default `waypoint`), data
directory, IDs, environment, sync mode and URLs. For a synced writer explicitly
set `WAYPOINT_SYNC=on` even if the old file relied on the writer's default.
Pin the running release with `WAYPOINT_VERSION` during takeover. Map `DATA_DIR`
to `WAYPOINT_DATA_HOST_DIR`, `WRITER_UID` and `WRITER_GID` to `WAYPOINT_UID` and
`WAYPOINT_GID`, and `WRITER_HOST_PORT` to `WAYPOINT_HOST_PORT`. For Tailscale map
`TAILSCALE_HOSTNAME` to `WAYPOINT_TS_HOSTNAME` and `TAILSCALE_TAGS=tag:example`
to `WAYPOINT_TS_EXTRA_ARGS=--advertise-tags=tag:example`. Only `TS_AUTHKEY`
comes from the sidecar file. Review custom overrides separately. Pass private files as Compose
interpolation inputs, for example with the Tailscale file:

```sh
docker compose -p waypoint --env-file /path/to/writer.env --env-file /path/to/ts.env \
  --env-file .env up -d --wait
```

Later files take precedence and shell variables override files. Omit the TS file
for host access. Use the same options on subsequent commands. In Dockhand name
the stack after the existing project and enter the equivalent variables.
Do not run a second project against the same data.

To return to managed deployment, stop automatic updates and run the original
`upgrade.sh --instance /path/to/instance.env X.Y.Z` with its original state
directory, bind mount and project name intact.

## Deploy a Cloudflare reader

For either file, enable the `reader` profile with `COMPOSE_PROFILES=reader` in
the stack variables or `.env`. Run `docker compose up -d --wait`. In Dockhand check
that the stack preview includes `reader-deploy`. If the agent ignores profiles,
remove `profiles: [reader]` from that service in the main file. No other file,
socket, volume or port is needed. Leave the profile disabled to run only the
original stack. Use the same `WAYPOINT_VERSION` for both images.

Set the writer's `WAYPOINT_PUBLIC_BASE_URL=https://share.example.com` to the
reader's origin. Keep the writer's share key and write credentials on the
writer. Supply the following [provisioned values](provisioning.md) as private
stack variables. For takeover, stop the old deployment automation and reuse
each target's exact values. This updates the same Worker in place. Double-check the domain before starting.
Unattended Wrangler can replace a conflicting DNS record or custom domain.

| Stack variable | Existing source for target `t` |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Cloudflare deploy env file |
| `READER_WORKER`, `READER_DOMAIN` | `READER_t_WORKER`, `READER_t_DOMAIN` (hostname only) |
| `READER_DATASET` | `READER_t_ANALYTICS_DATASET` |
| `READER_RATELIMIT_NAMESPACE` | `READER_t_RATELIMIT_NAMESPACE` |
| `READER_WORKERS_DEV` | `READER_t_WORKERS_DEV`, default false |
| `TURSO_DATABASE_URL`, `TURSO_READONLY_TOKEN`, `R2_BUCKET`, `R2_READER_ACCESS_KEY_ID`, `R2_READER_SECRET_ACCESS_KEY`, `RAW_CAP_KEY` | Same keys in `READER_t_SECRETS_FILE` |
| `R2_ACCOUNT_ID` or `WAYPOINT_S3_ENDPOINT`, optional `WAYPOINT_S3_REGION` | Same keys in that file |

For production and development use separate stack projects with their own
settings. For a second reader alone, copy just the `reader-deploy` service
under `services:` in a separate stack, remove its profile and set that stack's
variables independently, including its database URL and bucket. Never point
two deployers at the same Worker. To switch back, stop the service and use
`upgrade.sh --force` with the original target settings and release argument
so its saved fingerprint cannot skip the takeover.

The deployer starts in Docker’s `starting` state. It becomes healthy as soon
as deployment succeeds. After a five-minute grace period, repeated failed
checks make it unhealthy and `docker compose up -d --wait` can return an error.
The service keeps running and retrying. Use `docker compose logs reader-deploy`
to see the failing stage and next attempt time. If migrations are missing,
start the matching writer for that database and let it sync. The service
checks every minute for all the synced migrations in this release. Use the
same Turso URL as the reader (`turso://`, `libsql://` or `https://`).

A private version message identifies the build, settings and previous Worker
version. A verified deployment needs no further work. Otherwise Wrangler
uploads code and secrets together. The deployer checks the live version,
database and bucket, denial headers, home and robots file. It retries failed
checks every ten seconds for at least two minutes before restoring the previous
Worker version. Rollback covers versioned bindings and code. Review domain and
workers.dev changes separately because Cloudflare manages triggers outside
versions. On first install there is no rollback target. The service keeps
checking while DNS and TLS provision.

After rollback, automatic retries pause for six hours. If you fix the cause
sooner, run `docker compose restart reader-deploy` to try again immediately.
Use `docker compose up -d --wait` to apply changed settings. Every container
start bypasses the previous cooldown, so disable external watchdogs that
restart unhealthy containers. Docker’s `unless-stopped` policy leaves a running
unhealthy container alone. Other retries back off from 30 seconds to 15 minutes.
Restarting resumes an unfinished deployment from Cloudflare. After success
the container stays idle until restarted, so automatic image updates can
replace it and manual changes stay in place.
