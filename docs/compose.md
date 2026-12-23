# Operating Waypoint with Docker Compose

[Install the writer](self-hosting.md) first. Run commands beside your
`compose.yaml` and private `.env`. Use the same project name for every command.

## Deploy a Cloudflare reader

1. [Provision a Worker domain and credentials](provisioning.md#part-2-cloud-reader).
   Check the hostname carefully. Unattended Wrangler can replace a conflicting
   DNS record or custom domain.
2. Set `WAYPOINT_PUBLIC_BASE_URL=https://share.example.com` on the writer,
   using your reader's origin. Set `WAYPOINT_SHARE_TOKEN_KEY` to the output of
   `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`. Keep it safe and
   stable. Generate a separate key the same way for `RAW_CAP_KEY`.
3. Add the following settings to the stack. The deployer receives the deploy
   token. The Worker gets only read access to storage.

| Setting | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Account and deploy token |
| `READER_WORKER`, `READER_DOMAIN` | Worker name and hostname, e.g. `waypoint-reader` and `share.example.com` |
| `READER_DATASET`, `READER_RATELIMIT_NAMESPACE` | Analytics dataset and unique numeric namespace, e.g. `waypoint_access` and `1001` |
| `READER_WORKERS_DEV` | Leave false to serve only on your domain |
| `TURSO_DATABASE_URL`, `R2_BUCKET`, `R2_ACCOUNT_ID` | Same as the writer, including the S3 substitute settings if applicable |
| `TURSO_READONLY_TOKEN`, `R2_READER_ACCESS_KEY_ID`, `R2_READER_SECRET_ACCESS_KEY` | Read-only database token and bucket credentials |
| `RAW_CAP_KEY` | The separate key generated above |

Set `COMPOSE_PROFILES=reader` in `.env` and run `docker compose up -d --wait`.
In a stack editor check that `reader-deploy` is included. If profiles are
ignored, remove its `profiles: [reader]` line. Give DNS and TLS time to provision.
Check `X-Waypoint-Version` with `curl -fsSi https://share.example.com/healthz`
using your domain. Create a public link to a synced document and open it.

For a second reader, create a separate directory and project. Copy only the
`reader-deploy` service under `services:` into its own `compose.yaml`, omit the
profile and set a unique top-level `name:`. Supply the table values independently
in a private `.env`. Use a different Worker, domain, dataset and namespace.
For dev use separate storage, credentials and keys too. Start a matching
writer with `WAYPOINT_ENV=dev`, its own project, port and data directory
so the dev database receives migrations. Run
`docker compose up -d --wait` there. Never run two deployers for one Worker.

## Verify an image

With GitHub CLI 2.102.0+ signed in, replace X.Y.Z with a published version.
Check each image you use. The attestation covers the multi-platform index.

```sh
version=X.Y.Z
for image in writer reader-deploy; do
  gh attestation verify "oci://ghcr.io/seancassiere/waypoint-$image:$version" \
    --repo SeanCassiere/waypoint \
    --signer-workflow SeanCassiere/waypoint/.github/workflows/release.yml \
    --source-ref refs/heads/main --deny-self-hosted-runners || break
done
```

Stop if verification fails. Find the index digest in the verified subject.
Tags can move after verification. For an exact pin replace each entire `image:` value with the repository followed by
`@sha256:` and its verified index digest. A digest pin overrides tag updates.

## Upgrade or roll back

Record the running versions and [back up](#back-up-the-writer) first. Review
the release notes and compare your Compose file with the new release's copy.
Image updates alone leave the file unchanged.

- To upgrade to the newest images, leave `WAYPOINT_VERSION` unset.
- To pin a release, set `WAYPOINT_VERSION=X.Y.Z` in `.env` for both images.
- To roll back, pause automatic updates and set it to the previous version.
  Prefer the immediately preceding release. This changes code and leaves data
  in place. Apply the same choice in separate reader projects.

Check that the target release published every image you use. If it predates
`reader-deploy`, leave the Worker serving its current version. Pin only
the writer by replacing its entire `image:` value with the older writer
reference. Keep the deployer on its working version. Run
`docker compose pull writer` and `docker compose up -d --wait --no-deps writer`.
Check that the older writer supports your mount and settings.

For releases with all required images, pull and apply the selected tags.

```sh
docker compose pull
docker compose up -d --wait
docker compose ps
```

Check **Status**, open a document and verify any reader version and share link.
Compose reports failed health checks but leaves the replacement in place.
If the writer is unhealthy, inspect `docker compose logs writer`, correct the
settings or pin the last working release and repeat the commands.

With an image updater, select the writer and any deployers on `latest`.
Schedule pulls and recreation, preserving mounts, environment and network.
Keep the Tailscale sidecar pinned. Either Waypoint image may update first.
Check both after each run. To pin or roll back, disable the schedule, change
the stack variable and redeploy with a pull. To resume, restore `latest`,
redeploy and re-enable updates. Neither Compose nor a basic updater verifies
provenance or automatically restores an unhealthy writer.

## Back up the writer

Pause updates and writes. Stop the writer before copying either database.
Archive **all** of `/data` together, including journals, sync files, queue
and blobs. Never copy individual live database files. Choose an unused archive
name and wait for each command to succeed.

```sh
umask 077
docker compose stop -t 60 writer
docker compose run --rm --no-deps -T writer tar -C /data -cf - . > writer.tar
tar -tf writer.tar >/dev/null
docker compose start writer
```

Keep the archive off-host and protect it like the data. Back up settings
and credentials separately, especially the share key. The archive excludes
the Tailscale identity and cloud storage. Protect the bucket independently.

## Restore a backup

Stop the writer and pause updates. Keep the original volume intact.
For either recovery method on a replacement Tailscale host, first retire
the old node or keep it offline. Preserve its state volume if available.
Otherwise provision a new key and confirm the assigned hostname matches
`WAYPOINT_BASE_URL`. Run `docker compose up -d ts-waypoint` before using
`run --no-deps` so the writer has its network namespace.

Restore into a new empty location. For example, with the default IDs on Linux,
run the following in the stack directory with a trusted archive.

```sh
docker compose stop -t 60 writer
mkdir -m 700 recovered
test "$(stat -c %u:%g recovered)" = 1000:1000
```

If the ownership check fails, have the directory assigned to the writer’s IDs
before continuing. Set `WAYPOINT_DATA_HOST_DIR` in `.env` to the absolute path of `recovered`.
Use the original environment, sync mode, keys and IDs. Confirm the mount is
empty before extracting. If extraction fails, leave the writer stopped.

```sh
docker compose run --rm --no-deps -T writer tar -C /data -xf - < writer.tar
docker compose up -d --wait
```

Check **Status**, the queue and sample files. For synced installations a
local archive does not rewind the cloud. Prefer a fresh cloud bootstrap
when the cloud is current. Never run the original and restored copy together.

## Recover from cloud storage

On a replacement Tailscale host [start the sidecar](#restore-a-backup) first.
Stop the writer with `docker compose stop -t 60 writer`. With a healthy
cloud database and bucket, select a fresh directory as above, keep sync on
and run `docker compose up -d --wait`. The writer pulls metadata and fetches
blobs as needed. On a large database `--wait` can fail while the first
sync is still running. Watch `docker compose logs -f writer` and let it
finish. If interrupted, retry with another empty directory. Pending or
failed work lost with the disk cannot be recovered from the cloud.

If the bucket has committed revisions missing from the database, stop the
writer again and replay missing manifests. Restore needs exclusive access.

```sh
docker compose stop -t 60 writer
docker compose run --rm --no-deps writer node dist/main.js restore --merge
docker compose up -d --wait
```

If the database itself was lost, instead create a new empty Turso Sync database.
Stop all writers first. Point the stack at the new database with new tokens
and a fresh local directory. Keep the original bucket and environment.
Rebuild before starting the writer. Update separate readers too.

```sh
docker compose run --rm --no-deps writer node dist/main.js restore --from-bucket
docker compose up -d --wait
```

Review the reported counts and [recovery limits](write-path-and-sync.md#restore--disaster-recovery).
Check sync and public links before reopening access.

## Troubleshooting

**Cannot write data directory.** Check the UID and GID in the writer log.
Keep the defaults for a fresh named volume. For a bind mount use an existing
absolute directory writable by that user, including its contents, or set
`WAYPOINT_UID` and `WAYPOINT_GID` to its owner. Keep the mount read/write.

**Cross-origin rejection.** Open the exact origin in `WAYPOINT_BASE_URL`.
Match scheme, hostname and port, including the distinction between localhost
and 127.0.0.1. After changing settings run `docker compose up -d --wait`.

### Unhealthy reader-deploy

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
