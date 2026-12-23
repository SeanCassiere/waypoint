# Standalone Docker Compose

Use Docker Compose 2.24 or newer. In an empty directory, replace `X.Y.Z` with a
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

Before starting, download the override alongside the base file. Compose loads
this filename automatically. It removes the host port and binds the writer to
loopback in the Tailscale container's network namespace.

```sh
curl -fsSL "$url/compose.tailscale.yaml" -o compose.override.yaml
```

Enable tailnet HTTPS, set `WAYPOINT_BASE_URL=https://waypoint.<tailnet>.ts.net`
and supply `TS_AUTHKEY` for the first login. Set `WAYPOINT_TS_HOSTNAME` and
`WAYPOINT_TS_EXTRA_ARGS` for a different hostname or tags. Keep the
`waypoint_tailscale-state` volume. For Dockhand use a Git stack with both files
in the same directory under the names above. Check that the stack includes
`ts-waypoint` and publishes no ports before deploying.

## Reuse an existing installation

Stop automated deployments. Keep the project name (default `waypoint`), data
directory, IDs, environment, sync mode and URLs. For a synced writer explicitly
set `WAYPOINT_SYNC=on` even if the old file relied on the writer's default.
Set the bind mount and sidecar options above. Pass private files as Compose
interpolation inputs, for example with the Tailscale override installed:

```sh
docker compose -p waypoint --env-file /path/to/writer.env --env-file /path/to/ts.env \
  --env-file .env up -d --wait
```

Later files take precedence and shell variables override files. Omit the TS file
for host access. Use the same options on subsequent commands. In Dockhand name
the stack after the existing project and enter the equivalent variables.
Do not run a second project against the same data.
