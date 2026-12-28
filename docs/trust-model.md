# Trust model

This is the single source of truth for **who can do what** in Waypoint and **why**. Other docs link here instead of restating it. If you change anything listed here, update this page in the same PR and record the reason in [decisions.md](decisions.md).

## Zones

| Zone | Who is in it | Can read | Can write | Authenticated by |
|---|---|---|---|---|
| **Tailnet** | Any device on the owner's private network: with the Tailscale stack, every device on their tailnet and the agents running on them; without it, the writer's own host (the writer listens on its loopback) | Everything, including deleted, pending, and failed items | Everything: create, revise, edit titles, delete, purge, create or revoke share links | Tailnet membership only. The writer has no login (D2). |
| **Public** | Anyone on the internet | Only what a valid, unrevoked, unexpired share link allows | **Nothing, ever** (D3) | Possession of a share token or derived revision capability |
| **Cloud providers** | Turso (metadata) and Cloudflare R2 (file contents) | Everything, at rest | Only through Waypoint's credentials | Provider accounts |

The tailnet is the trust boundary, not the home LAN. The writer is **not reachable from the plain LAN** (D37): LANs contain guests and IoT devices, and the writer has no auth. `docker/compose.yaml` publishes it on the host's `127.0.0.1` only, and the Tailscale stack publishes no host port at all. An operator who publishes it further (a LAN port, a reverse proxy without its own authentication) puts everyone who can reach it in this zone.

The standalone Docker image listens on all container IPv4 interfaces so published
ports work. Publish on loopback (`-p 127.0.0.1:7410:7410`) and trust every container
on the same Docker network. With `--network host` that default exposes the writer
on the host's LAN interfaces even without port publishing. Avoid host networking
or explicitly set `WAYPOINT_HOST=127.0.0.1`.

The [standalone Compose stack](compose.md) publishes only on host loopback or, with the standalone Tailscale file, uses only the sidecar’s loopback. It explicitly selects local storage by default. Operators trust the selected image tag and manage verification and rollback. Docker administrators can inspect environment credentials. Protect interpolation files and avoid printing resolved Compose configuration.

## The core rules

1. **IDs identify; they never authorize** (D4). Collection and revision IDs and public IDs end up in logs, screenshots, and chat. Knowing one never grants public access.
2. **Stored is not exposed** (D5). Turso and R2 hold *everything*, private content included. Public access exists only through share links.
3. **Deny by default in public.** The reader answers **404** for anything not explicitly allowed by a valid share link, with **one fixed page per route family**, byte-identical for every reason within the family: the raw-content family (`/x/…`) gets a small framable card (`frame-ancestors 'self'`) so a denial inside the shell's frame is readable, and everything else gets the full denial page. The family is visible in the URL the client requested, so the choice reveals nothing. It never returns 403, so it never confirms that something exists. The other non-denial URLs are the bare root `/` (a fixed 200 with no data, which has nothing to confirm) and the operational endpoints `/healthz`, `/healthz/deep` and `/robots.txt`. `/healthz/deep` counts toward the per-IP limiter, since it queries Turso and R2. The health endpoints reveal only the release version and deployed commit (`X-Waypoint-Version`, `X-Waypoint-Sha`), which are public in the repository anyway; the shell page carries the release version alone (`data-waypoint-version`, exposed as `window._WAYPOINT_VERSION`).
4. **The reader can't write, structurally:**
   - **Metadata:** its Turso token is created `--read-only`; writes return `BLOCKED`.
   - **Blobs:** it reads R2 over the S3 API with an **Object Read only** token scoped to one bucket. It has no R2 binding (D38).
   - **Code:** the Worker build contains no write routes.
   - **Logs:** access events go to Workers Analytics Engine, never the main DB (D26).
5. **The writer is the only path to the cloud** (D21 + phase-1 design). No machine writes to Turso or R2 directly.
6. **Agents can't destroy.** The MCP server exposes no delete, purge, title or metadata edit, or share-link creation. Those are owner actions in the writer UI or API. An agent may publish and revise, but publishing to the public is a human decision.

## Credentials: who holds what

| Credential | Power | Held by | Stored at |
|---|---|---|---|
| Turso full-access token (`waypoint-<env>`) | Read/write metadata | Writer | Private stack settings |
| R2 `waypoint-writer-<env>` | Read/write/delete objects in one bucket | Writer | same |
| Turso read-only token | Read metadata | Reader Worker | Private stack settings, then uploaded as a Worker secret |
| R2 `waypoint-reader-<env>` | Read and list one bucket | Reader Worker | same |
| Cloudflare deploy token | Deploy Workers and manage reader DNS and routes | Reader deployer only | Private stack settings, never a GitHub secret |
| GITHUB_TOKEN of the release workflow | Push to GHCR, attest, create the release and the release PR, approve the release PR's workflow runs (per job, least privilege) | `release.yml` jobs on `main` | Minted per run by GitHub |
| Tailscale auth key (for example tagged `tag:waypoint`) | Join the tailnet as the sidecar, once | Sidecar | Private stack settings; single-use, consumed at the node's first login |
| Share token key (`WAYPOINT_SHARE_TOKEN_KEY`) | Reproduce the working URL of every link whose ID it's combined with (D50) | Writer | Private stack settings |
| Share tokens (`wps_…`) | Read one collection (or one revision) publicly | Whoever the owner shares the URL with, and the writer, which can re-derive them | Never stored. Only `sha256(token)` is, so a leaked database alone doesn't leak working links; the database plus the key does |

With Compose use a private mode-600 `.env` or secret stack variables for the values above. The reader deployer receives the deploy token and read-only credentials. They're passed to processes at runtime and never committed or baked into images. How to create or rotate them: [provisioning.md](provisioning.md).

## Share links

- **Format:** `https://<reader domain>/s/<token>/c/<collection public id>/…`. The token is `wps_` plus base64url(HMAC-SHA256(share token key, `"waypoint/share-token/v1\n"` + link ID)): 32 bytes that only a holder of the writer's key can produce (D50). The prefix makes leaked tokens easy for secret scanners to spot.
- **Recoverable, not stored:** the database keeps only `sha256(token)`, and the reader checks that hash. The writer re-derives a link's token from its ID whenever the owner asks for its URL, so the URL isn't a secret from the owner. A leaked database alone doesn't leak working URLs; the database plus the key does.
- **Rotating the key:** existing links keep working (the reader checks the stored hash), but the writer can no longer show their URLs (`url: null`); new links use the new key. If the key leaks, rotate it and revoke and recreate the links that matter. Links created before D50 used random tokens and never had a recoverable URL. The writer keeps no previous key, so the UI shows such links as "URL unavailable".
- **Scope:** one collection. A link either **follows the latest** revision or is **pinned** to one revision (D20). Viewers of a following link never see older revisions, since an older revision may contain something later removed.
- **Lifecycle:** created and revoked only on the tailnet. They can carry an expiry. Revocation takes effect within about 5 s of the writer's push, which starts immediately after the revoke (the reader caches live links for at most 5 s per isolate and never caches denials).
- **Tombstones win:** deleting a collection makes every link to it return 404. Undeleting reactivates links that were not revoked or expired; accepting a purge immediately revokes all its links. The viewer never undeletes without asking: every Restore opens a dialog that lists the paused links and requires a choice (revoke, or turn them back on) before it calls undelete. Restoring a selection (D94) asks once, and that choice covers every paused link in it.
- **What the holder sees about the link:** whether it follows the latest version or is a snapshot, and its own expiry (decision a). Never the link's label (the owner's private note), and no claim about logging.
- **What a link shows of the collection:** its revisions' files and the collection's title, read live, so renaming changes what every link shows, pinned ones included. The title is the only collection field public links show; project, tags, host and other metadata stay on the tailnet. The Collection details dialog says so when live links exist.
- **Syncing note (RX-11):** holders of a Latest link learn that a newer revision is being synced and roughly when it started, but nothing about its content. Pinned links learn nothing.
- **Counts match the reader:** the writer's counts and filters use the reader's own liveness rule (revoked, expired, Trash, and the target revision having synced), written once in `shares.ts` in SQL and JS and tested against the reader.
- **Properties of a capability URL**, which the owner should understand:
  - Anyone holding the URL can view the content until it's revoked or expires.
  - URLs can end up in browser history, chat logs, and screenshots. Mitigations:
    - `Referrer-Policy: no-referrer` stops the token leaking to other sites.
    - `X-Robots-Tag: noindex` and a disallow-all `robots.txt` keep it out of search engines.
    - `Cache-Control: private` keeps shared caches from serving it after revocation.
    - Only denied protected requests count toward rate limiting. Once an IP exceeds 30 denials per 60 seconds, that reader isolate blocks it for 60 seconds before any DB or R2 access. Even valid links from that IP receive the same generic 404 during the block; this is acceptable because the block follows more than 30 denials. Blocked and ordinary denials have identical status, body, and headers.

## Untrusted content

Content is written by agents, so treat it as **untrusted HTML** wherever someone other than the owner might view it.

- **On the tailnet** (D23): agent HTML and markdown renditions are served from the writer's own origin without sandboxing. The owner trusts their own agents, and the convenience is worth it. Consequence: a malicious document opened in the tailnet viewer could call the writer API. The writer's CSRF checks (`Origin`/`Sec-Fetch-Site`, JSON-only) stop *other* websites, but not same-origin content. Revisit this if untrusted parties ever get tailnet access. Such content can also read working public share URLs (`GET /api/share-links`, D50). That's no new power: it could already create links.
- **In public**, content is sandboxed so a shared document can't act as the reader's origin:
  - Raw content responses carry `Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms`, **without** `allow-same-origin`, so they run in an opaque origin.
  - The reader shell embeds content in `<iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox">`.
  - Images are shown with `<img>` on the shell page, which never runs SVG script; the shell's `img-src` is the response's own capability prefix for its revision (decision c), so the shell can't load images from anywhere else.
  - The shell itself has a strict, hash-only CSP and runs no agent-supplied code. Its one non-hash allowance is `font-src 'self'` (the shell and the static pages too): the chrome's font (D76), fixed bytes the Worker serves itself from a content-hashed path, so the pages load no third-party resource. Chromium sends a page's full URL (which can hold a share token or a raw capability) as the Referer of a font an inline style sheet loads, whatever the page's referrer policy, so every reader page preloads the font with `referrerpolicy="no-referrer"` and the style sheet reuses that response: the font is fetched once, with no Referer (a reader browser test checks every request's Referer). A browser that fetched it again would send the page's URL only to the reader itself, never to a third party. Its iframe URL contains a derived capability for only the resolved revision, never the full share token. Scripts in agent HTML can still read and exfiltrate the revision content they are shown, and may disclose that revision capability while it remains valid.
  - The shell's script stores the Files panel's state (D74) on the reader's origin, as `localStorage["wp:panel"]` = `open` or `closed`: a fixed key and value that never contain the share token or any collection data. It also keeps the folders the viewer opened in the Files tree (D75) for the tab, as `sessionStorage["wp:tree:<collection public ID>"]` = a JSON list of folder paths (from the rows' `data-dir`, paths the page already lists). The collection's public ID only identifies (IDs never authorise, and it is already in the page's URL); the share token and the link's ID never reach storage, and a browser test checks every key and value for them. Documents run in an opaque origin (no `allow-same-origin`), so they can't read or write the reader's storage, and the panel and tree scripts act on no message from the frame.
  - The shell's one script listens for the rendition's `waypoint:location` message. A document (or any page it navigates the frame to) can post anything, so the shell accepts only messages from the frame's own window, and only uses them to highlight a file it already links to and to replace its URL with that link's own href. A section fragment from the frame is pattern-checked and capped at 256 characters before it is appended to the shell's own link; fragments never reach the server. The shell sends `Cross-Origin-Opener-Policy: same-origin`, so a popup a document opens (allowed to escape the sandbox) has no opener to navigate the shell with.
- **Markdown renditions** pass raw HTML through (they're agent content), so the same rules apply to them.
- **Text and CSV renditions** escape every character of the file, show bidi and invisible control characters as visible `⟪U+XXXX⟫` markers, and derive no markup, links or URLs from content. Their one inline script fills the header from the frame's own URL (`textContent`) and reports the location like markdown renditions. They are served under the same raw sandbox.

## Writer request safety (tailnet)

The writer trusts any client on the tailnet, but defends against *websites* attacking it through a tailnet user's browser:
- JSON endpoints require `Content-Type: application/json` (415 otherwise).
- Mutating requests from another origin are rejected with 403. The check is `Sec-Fetch-Site: cross-site`/`same-site`, or an `Origin` header that doesn't match a loopback origin on the listening port or the configured writer origin (`WAYPOINT_BASE_URL`, including any published port). The request's `Host` cannot authorize a write.
- Requests without browser headers (MCP, curl) pass.
- `POST /api/rerender/start` only ends the background rerender's wait early, which would otherwise end by itself; it passes through the same check.
- Viewer HTML pages send `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, so another site can't frame them and trick a click on Revoke or Share. `/raw` (framed by the viewer itself) and the JSON API don't.
- GETs have no side effects, with the one bounded exception below, but can be triggered cross-site (`<img src=…>`; the cross-origin check covers only mutating requests), so costly ones are bounded: diffs and Changes-page Markdown run under time budgets in a worker thread (D47).
- One GET has a bounded side effect (D89). With `WAYPOINT_RERENDER=auto`, a document GET that serves a stale rendition moves its source to the front of the background rerender's in-memory list of opened sources (at most 32; the oldest falls off). It starts no render, survey or wake, adds no work, and bypasses none of the backfill's gates (mode, delay, Trash, purge, skips), so the most a cross-site page can do is reorder work that was already queued.

## Code that runs on agent machines

The MCP launcher fetches `/mcp/server.mjs` from the writer and **executes it** (D36). The trust root is the writer, reached over **tailnet HTTPS**, and the bundle is checked against `X-Waypoint-Content-SHA256`. That check guards against truncation, not tampering: the writer itself is trusted. The launcher warns on stderr when `WAYPOINT_URL` is plain HTTP to a host other than loopback or `*.ts.net`, unless the operator sets `WAYPOINT_MCP_ALLOW_HTTP=1`, accepting that the bundle it then executes crosses that network unprotected.

## Local development (`pnpm dev`)

`pnpm dev` (D95) runs the writer and the public reader in one server process, with stand-ins for the cloud: a directory for the bucket, a push that does nothing for Turso Sync, and for the reader the writer's own open DB and files instead of a read-only token and a scoped bucket key. So rule 4 above, that the reader can't write, holds there only through the reader's code. That's acceptable because:

- **Both listen on `127.0.0.1` only**, with no option to change it. As with any writer on loopback, every user and process on the machine can use it without a login.
- **None of it ships.** It lives in `scripts/dev`, which no image, bundle or release contains, and the writer and the reader have no development switch.
- **It can't pick up a real instance's settings.** Its config is built in code, and `WAYPOINT_*`, `TURSO_*`, `R2_*` and similar variables are removed from the server's environment, so a shell that sourced a real env file changes nothing.
- **Its keys are its own.** The share token key and the raw capability key are generated per data directory, in `dev.json` (mode 600) under the gitignored `.dev/local`, which `.dockerignore` also keeps out of image builds.
- **It only deletes what it made.** `--reset` removes the server's two directories, `writer` and `bucket`, and only next to a `dev.json` that `pnpm dev` wrote. It refuses while another `pnpm dev` is using them, and `pnpm dev` won't start if there's a symbolic or hard link directly in the data directory or in one of the server's directories, which could lead its writes elsewhere. It checks only those two levels, and only when `pnpm dev` starts, not when it restarts the server.

### The closer-to-production stack (`pnpm dev:stack`)

`pnpm dev:stack` (D96) runs the built writer with sync on and the reader's Worker under Wrangler, so these are the real cloud clients, pointed at local programs: `tursodb`, a translator in front of it for the reader, and a directory served as a bucket. The points above hold for it too, with its data in `.dev/stack`, plus:

- **The stand-ins check nothing.** They accept any token and any signature, and the reader's "read-only" credentials could write. So the stack says nothing about permissions: rule 4's token scopes can only be tested against the real services. Any user or process on the machine can read and change its data.
- **Every program listens on `127.0.0.1` and gets only `127.0.0.1` URLs**, built in code with no option to change the host.
- **No setting of the shell reaches a program.** Each environment is built from an allowlist (`PATH`, `TMPDIR` and a few terminal variables) plus the stack's own values, rather than by removing known names. Wrangler gets a home directory inside the data directory, so it never sees a contributor's Cloudflare login, and an explicit `--env-file` (mode 600), which keeps it from loading a `.dev.vars` or `.env` in `apps/reader`. Its usage statistics, error reports and update check are off.
- **`tursodb` is downloaded only by running `scripts/fetch-tursodb.sh`**, which pins the version and each platform's SHA-256. Once it's in `.tools/`, `pnpm dev:stack` and the tests run it. `TURSODB_BIN` instead runs whatever it names, if that reports the pinned version. The version check catches a stale binary, not a tampered one: it asks the binary itself.

## Deploy pipeline

- **Who can merge.** Only trusted maintainers have write access to this repository and can merge to `main`; branch protection requires `ci-ok`. Everything below rests on that: a merge to `main` is what a release is built from, and a release is what instances deploy (an accepted risk, below). Contributions from everyone else arrive as fork PRs.
- CI runs on GitHub-hosted runners. Its only credentials are for the Turborepo remote cache on Vercel (D52): the secrets `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, plus the repository variable `TURBO_TEAM`. They can read and write that cache and nothing of Waypoint's. Fork PRs get no secrets and run without the remote cache, and a first-time outside contributor's workflows wait for a maintainer's approval.
  - **Release builds are isolated from the remote cache.** Both images build from source with Turbo caches disabled and no cache credentials.
  - **The cache can only change CI's verdict.** turbo replays a cached result instead of running a check, so whoever holds both the token and the signing key could plant a passing result for a future task hash, and CI would skip that check. turbo rejects artifacts without a valid signature, so the token alone isn't enough. Same-repo PR runs get both, which is accepted because only maintainers can push branches here (see the accepted risks below). They're set for the whole workflow, and turbo passes every `TURBO_*` variable to its tasks even in strict env mode, so any step or test process of such a run can read them.
- **Operators control deployment** (D93). Merging to `main` deploys nothing. Compose and image updaters do not automatically verify provenance or roll back an unhealthy writer. [Verify each image and check health](compose.md) before accepting an update. Pin the previous version to roll back. CI checks tracked files for instance-specific values (`scripts/check-owner-strings.sh`).
- **Runner isolation** (D58).
  - **No self-hosted runner is attached to this repository**, and no workflow here may use one: CI's lint job parses every workflow as YAML and fails if any job's `runs-on` is anything but one GitHub-hosted label (from an explicit list, so an invented label shaped like GitHub's, such as `ubuntu-99.99`, fails), or a matrix value whose every value, spelled out in that job's own matrix, is one; `self-hosted` anywhere, label lists, runner groups, dynamic matrices, other expressions and reusable workflows of other repositories fail too (`scripts/check-hosted-runners.ts`). actionlint, which knows no custom label here, also fails on a custom label, though it accepts `self-hosted` itself. A self-hosted runner on a public repository that takes fork PRs could be made to run arbitrary code on its host.
  - **Never use `pull_request_target`** here: it would run with this repository's permissions for fork PRs.
- **Releases** (D56, D93, [releasing.md](releasing.md)). Only runs on `main` can publish. The workflow pins actions by commit, scopes permissions per job and uses GitHub-hosted runners to build and test both images on amd64 and arm64. Each multi-platform index gets a signed provenance attestation identifying the workflow, commit, ref and runner.
  - **Manual publishing** (D61). A maintainer can supply `publish_tag` for the newest published stable, mutable release. The workflow checks the tag against the first-parent history of the run on `main`, checks the version bump in all three version files and builds the resolved commit by SHA. The attestation names the workflow run's source commit. Image metadata records the release commit. The workflow checks both GHCR version tags and requires explicit `republish=true` to replace either. Rebuilding can change both digests.
  - **The release PR's checks are approved by the release workflow** (D59). Because GITHUB_TOKEN opens and updates the release PR, GitHub holds its `pull_request` runs for approval by someone with write access, a safeguard against automation-written code running workflows that can read secrets unattended. The `release-pr-checks` job (`actions: write`, `pull-requests: read`) approves them through the API, so CI runs on the release PR without a click. That waives the safeguard for one branch only: it approves runs on the release PR's head commit, of `release-please--*` in this repository (never a fork's run, even on the same commit), on a branch that only release-please and people with write access can push, whose diff release-please derives from commits already reviewed on `main` (version strings and the changelog). If GitHub refuses the approval, nothing runs until a maintainer approves the runs on the PR, which they do when they review it to merge it anyway.
- **Reader exposure.** Worker Previews are disabled. Each Worker uses its custom domain only unless the operator enables `READER_WORKERS_DEV=true`.
- Dependencies: Dependabot alerts are triaged, and Dependabot's weekly, grouped version updates ([.github/dependabot.yml](../.github/dependabot.yml)) go through the full CI like any PR. Lockfiles are frozen in CI. pnpm's `minimumReleaseAge`, and a matching Dependabot cooldown, delay brand-new package versions. Workflow actions and base images are pinned by commit and digest.

## What's out of scope (accepted risks)

| Risk | Why it's accepted |
|---|---|
| A compromised tailnet device can read and modify everything | The tailnet is the trust boundary by design (D2). Protect it with Tailscale device approval and key expiry if that ever matters. |
| A leaked share URL grants access until revoked or expired | Capability-URL model. Revoke it in the writer; it takes effect within about 5 s of the writer's push. Passwords and audience grants are planned to narrow this. |
| Malicious agent HTML in the tailnet viewer can call the writer API | D23. The agents are the owner's own. |
| Turso or Cloudflare can read stored content | Accepted provider trust. There's no client-side encryption. |
| Maintainers can publish code that automatic updaters install | Provenance identifies the build source. Review and the required `ci-ok` check protect `main`. Pin versions for independent review. |
| Docker administrators control containers and can read their settings | Restrict access to the daemon and stack manager as carefully as host administrator access. |
| Whoever holds the CI cache credentials can make a CI check pass without running it | D52. Same-repo PR runs get `TURBO_TOKEN` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, so code pushed to a branch can plant signed cache entries that a later run on `main` replays instead of running that check. Deploys never use the cache, so this can hide a failing check but can't put cached code into production. Accepted because only maintainers can push branches here and fork PRs get no secrets. Rotate both secrets if either leaks. |
| Losing the R2 bucket loses content | The bucket is the durability floor; see [write-path-and-sync.md](write-path-and-sync.md#restore--disaster-recovery). |

## Related decisions

D1–D6, D20, D21, D23, D24, D26, D36, D37, D38, D40, D41, D49 (reversed), D50, D55, D56, D57, D58, D91, D93, D95, D96. See [decisions.md](decisions.md).

### Standalone reader deployment and version checks

The optional reader deployer is a separate trust boundary. Anyone with access
to Docker inspection or stack variables can read its Cloudflare deploy token
and read-only reader credentials. It never receives writer write credentials
or the share-token key. Wrangler gets the deploy token in its environment,
and Worker secrets through a temporary mode-600 JSON file on tmpfs. Its output
is suppressed. The settings digest, including secrets, is in authenticated
Cloudflare metadata only. Treat access to deployment history as sensitive.
The image has no socket, inbound listener or persistent state. It queries
the configured Turso origin over HTTPS and checks the live reader anonymously.
The deployer maps `turso://` and `libsql://` to HTTPS and accepts HTTPS directly.
It uses the provisioning guide’s `/v2/pipeline` endpoint to reject redirects
on the authenticated request. The current reader client cannot set that policy.
Diagnostics use fixed stage and variable names, migration IDs from the image,
HTTP status and numeric API codes, Worker version IDs and retry times. They
omit raw exceptions, provider messages, URLs and credential values. Each
container start permits one immediate attempt after a previous rollback.
Avoid health-based restart automation that would defeat the six-hour pause.
Do not run competing deployers. Rollback restores a Worker version, including
its credentials, so revoke compromised credentials at the provider.

Only when the operator sets `WAYPOINT_PUBLIC_BASE_URL`, writer status requests
can initiate a background GET to that origin's `/healthz`. It sends no share
links, cookies or credentials, follows no redirects and times out after two
seconds. The operator controls the destination and must trust it with the
writer's source IP. Only a bounded numeric release version is displayed.
The result is cached for a minute and has no effect on writer health.
