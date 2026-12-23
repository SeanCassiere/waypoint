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
