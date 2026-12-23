# Releasing

How Waypoint versions are cut and published, what a release contains, the repository settings and
secrets it needs, how forks publish their own, and how a release reaches a deployment. Deploy a
release with [Docker Compose](compose.md). See decision D93 and the
[trust model](trust-model.md#deploy-pipeline).

Instances deploy releases, never merges: merging a pull request to `main` publishes and deploys
nothing until the release PR that includes it is merged, and no workflow in this repository runs
on a self-hosted runner (D58). CI's `release-dry-run` job checks workflow syntax, release configuration,
PR approval and recovery without publishing.

## Versions and the release PR

Waypoint has one version for the whole repository: the root `package.json` `version`, also
`WAYPOINT_VERSION` in `packages/core/src/version.ts` (a core test checks they match), which the
writer and the reader report on their health endpoints. Workspace packages aren't published.

[release-please](https://github.com/googleapis/release-please) maintains it from the conventional
commits on `main` ([release-please-config.json](../release-please-config.json),
[.release-please-manifest.json](../.release-please-manifest.json)):

1. PRs are squash-merged, so the **PR title** is the commit release-please reads. The squash
   commit's body is left blank (the repository's default squash message): release-please also
   parses commit bodies for `BREAKING CHANGE:` and `Release-As:` footers, and a PR description, or
   the upstream release notes a Dependabot PR quotes, must not change the version or the changelog
   by accident. The PR title check
   ([.github/workflows/pr-title.yml](../.github/workflows/pr-title.yml)) requires
   `type(scope): subject`, with `!` after the type or scope for a breaking change. Types: `feat`,
   `fix`, `perf`, `refactor`, `revert`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `spike`.
   Scopes are free-form (`writer`, `reader`, `viewer`, `mcp`, `render`, `deploy`, `deps`, ...).
   Its check, `conventional-title`, isn't a required status check: `ci-ok` is the only one. It
   runs on `pull_request` events only, so on the release PR only once its runs are approved
   (step 3), and the release PR's title is release-please's own.
2. Every push to `main` runs [.github/workflows/release.yml](../.github/workflows/release.yml).
   Its first job, `release-please`, only creates releases (below). The second, `release-pr`, runs
   release-please again to keep one open **release PR**, `chore(main): release X.Y.Z`, up to date: the
   version bump in `package.json`, the manifest and `version.ts` (through its
   `x-release-please-version` annotation), and `CHANGELOG.md` (features, fixes, performance,
   reverts, refactors, docs and build changes; CI, tests, chores, style and spikes are left out).
   release-please owns `CHANGELOG.md` and writes it in its own style, so oxfmt ignores it (else the
   release PR's format check would fail on every update). The two are separate jobs (release-please's
   `skip-github-pull-request` and `skip-github-release`) so that a failure opening or updating the
   PR (for instance with the Actions PR setting below off) fails the run without skipping the
   publishing jobs of a release the first job created: nothing that publishes depends on
   `release-pr`.
3. release-please opens and updates the release PR with GITHUB_TOKEN, so GitHub creates the PR's
   `pull_request` runs (CI and PR title) **awaiting approval** instead of starting them: the PR's
   merge box shows "Approve workflows to run", and until someone with write access approves, the
   PR has no `ci-ok` and branch protection blocks it. The next job, `release-pr-checks`
   ([scripts/release-pr-approve.sh](../scripts/release-pr-approve.sh)), approves them through the
   API with the job's token (`actions: write`): it polls for up to two minutes for the runs
   awaiting approval on the PR's head commit, and approves only runs of the release branch in this
   repository, never a fork's. GitHub doesn't document whether GITHUB_TOKEN may approve runs of a
   PR it opened itself. If it refuses, or no run turns up, the job still succeeds but leaves a
   warning on the run (and in its summary) with the PR's URL and the command that approves the
   runs by hand ([below](#cutting-a-release)). Once approved, they're ordinary `pull_request`
   runs, and their `ci-ok` is the check branch protection counts (D59).
4. **Merging the release PR is the release.** The next `release.yml` run tags `vX.Y.Z`, creates the
   GitHub release with the changelog, and publishes it (below).

CI started by hand (`gh workflow run ci.yml --ref <branch>`, which CI keeps for that) doesn't help
a PR: GitHub doesn't associate workflow_dispatch runs with a PR, so their `ci-ok` never satisfies
its branch protection, even on the PR's head commit.

Versioning before 1.0: a `feat` bumps the minor version, a `fix` the patch version, and a breaking
change the minor version (`bump-minor-pre-major`). The first release is **0.1.0**: the manifest
starts at 0.0.0, no `v0.0.0` tag exists, so release-please treats it as a first release and uses
`initial-version`, which it ignores once a release exists, so nothing needs removing afterwards. To
force a version, add a `Release-As: X.Y.Z` footer to the commit message in the squash-merge
dialog of the PR you merge.

## Cutting a release

1. Open the release PR, `chore(main): release X.Y.Z`, and read its `CHANGELOG.md` entry and
   version bump: that's what will be published.
2. Check its checks. Normally the latest `release.yml` run approved its runs, and CI is running or
   done. If the merge box still says **Approve workflows to run** (the run's `release-pr-checks`
   job then has a warning, "Release PR checks need approval" or "Release PR checks not found"),
   select it, or approve them from a terminal with the command the warning gives, which is:

   ```bash
   gh run list --repo <repo> --commit <head commit> --branch <release branch> --status action_required \
     --json databaseId --jq '.[].databaseId' | xargs -I{} gh api -X POST repos/<repo>/actions/runs/{}/approve
   ```

   Each update of the release PR (every merge to `main`) is a new head commit, whose runs need
   approving again; the release workflow does it on each update.
3. When `ci-ok` passes, squash-merge it. The release run that follows publishes the release
   ([below](#what-a-release-publishes)).

### If the release doesn't start

GitHub occasionally drops a push event, so merging the release PR can start no `Release` run
(`gh run list --repo <repo> --workflow release.yml --limit 1` shows nothing for the merge commit).
The merged release PR stays labelled `autorelease: pending`, and nothing is published. How to
recover depends on whether `main` has moved on since the merge.

**Why it matters.** GitHub refuses GITHUB_TOKEN a release, or its tag, at a commit that **isn't the
head of `main`** when workflow files changed between that commit and the head: creating the ref
there would need the `workflows` permission, which GITHUB_TOKEN can't have. release-please creates
the release (and with it the tag) at the release commit, always passing `target_commitish`, so a
run started after any later merge that touched `.github/workflows/` fails with "Resource not
accessible by integration", and creating the tag first doesn't help. Normal releases never hit
this: the push of the release PR's merge starts the run while that merge is the head of `main`.

1. **The release commit is still the head of `main`** (`gh api repos/<repo>/commits/main --jq .sha`
   is the release PR's merge commit). Run the workflow by hand from `main`:

   ```bash
   gh workflow run release.yml --repo <repo> --ref main
   ```

   release-please then tags and publishes the pending release exactly as the push would have, and
   every publishing job builds the release commit, not whatever is the head of `main` by then
   (D60). Runs from any other branch skip everything.

2. **`main` has moved on.** Create the release by hand, then let the workflow publish it. With
   `<pr>` for the merged release PR and `X.Y.Z` for its version, from an up-to-date clone:

   1. Create the tag on the release commit and the GitHub release, with that version's
      `CHANGELOG.md` section as its notes (release-please's own format), with a maintainer's login.
      If GitHub refuses the tag push for the same reason as above, the login lacks the `workflow`
      scope: `gh auth refresh -s workflow`, and push again.

      ```bash
      version=X.Y.Z
      sha="$(gh pr view <pr> --repo <repo> --json mergeCommit --jq .mergeCommit.oid)"
      git fetch origin main
      git show "$sha:CHANGELOG.md" \
        | awk -v h="## [$version]" 'index($0, h) == 1 { p = 1; next } p && /^## / { exit } p' > notes.md
      cat notes.md                                    # the section for X.Y.Z, nothing else
      git tag "v$version" "$sha" && git push origin "v$version"
      gh release create "v$version" --repo <repo> --verify-tag --title "v$version" --notes-file notes.md
      ```

   2. Relabel the release PR from `autorelease: pending` to `autorelease: tagged`, as release-please
      would have. This matters: while a merged release PR is labelled pending, every later release
      run tries to release it again, fails, and opens no new release PR.

      ```bash
      gh pr edit <pr> --repo <repo> --remove-label 'autorelease: pending' --add-label 'autorelease: tagged'
      ```

   3. Publish it:

      ```bash
      gh workflow run release.yml --repo <repo> --ref main -f publish_tag="v$version"
      ```

      In this **publish mode** the `release-please` job runs no release-please. It runs
      [scripts/release-publish-check.sh](../scripts/release-publish-check.sh), from the run's own
      commit, which refuses, with an error naming the problem:

      - a run from any ref but `main`;
      - a tag that isn't `vX.Y.Z`;
      - a missing, draft, prerelease or immutable release;
      - a release that isn't the newest published one (the image's `latest` tag would move back);
      - a tag (annotated tags peeled) whose commit isn't on `main`'s first-parent line, as of the
        run: a commit merged to `main`, never a branch's (the release PR's head, or a commit of a
        branch merged with a merge commit);
      - a commit whose `package.json` `version`, `.release-please-manifest.json` and
        `packages/core/src/version.ts` don't all say `X.Y.Z`, or whose parent already did (so the
        tag must name the commit that released `X.Y.Z`, not a later one);
      - an existing version tag on either image unless you set `republish=true`, or an unsuccessful GHCR lookup other than a missing tag.

      It warns if a merged release PR is still labelled `autorelease: pending`. Then it sets the
      outputs release-please would have set (the tag, the version and the release commit), and the
      publishing jobs build and attest both images from that commit. The release PR jobs
      are skipped. Provenance identifies the workflow commit on `main` that ran the build.
      The image revision and `WAYPOINT_BUILD_SHA` identify the release commit.

   **Republishing** can replace both image digests under existing tags. Prefer re-running
   failed jobs from the original run. If either version tag already exists and a new run
   must rebuild the newest release, add `-f republish=true` alongside `publish_tag`.

A dedicated release GitHub App with `workflows: write`, used by release-please instead of
GITHUB_TOKEN, would let a manual re-run create the release at any commit and remove the steps by
hand. It's not used (D61): it would be another long-lived credential that can push to this
repository, workflows included, for a recovery that has been needed once.

## What a release publishes

All from the release commit, in the run that created the release:

| Job | Publishes |
|---|---|
| `image-build` | The writer and [reader deployment image](#reader-deployment-image) (writer: `apps/writer/Dockerfile`, `WAYPOINT_BUILD_SHA` = the release commit), built natively on `ubuntu-latest` (amd64) and `ubuntu-24.04-arm` (arm64) and pushed by digest. Always from source: no Turborepo cache. Each writer runs locally until `/healthz` reports the release version and commit. Each deployer runs Wrangler offline with synthetic settings. |
| `image` | The multi-arch indexes `ghcr.io/<owner>/waypoint-writer` and `ghcr.io/<owner>/waypoint-reader-deploy`, tagged `X.Y.Z`, `X.Y`, `latest` and `sha-<commit>`, after checking that each holds both platforms, each built from the release commit. A build provenance attestation on the **index digest** (actions/attest-build-provenance), stored by GitHub and pushed to the registry. |

[Verify each image](compose.md#verify-an-image) before deploying. Tags can become
visible before attestation finishes. If publication fails, re-run the failed jobs.

## Settings and secrets

| What | Where | Why |
|---|---|---|
| "Allow GitHub Actions to create and approve pull requests" | Settings → Actions → General → Workflow permissions | release-please opens the release PR with GITHUB_TOKEN. Without it the `release-pr` job fails (releases still publish). |
| A public repository (or GitHub Enterprise Cloud) | | Artifact attestations and the free arm64 runners. |
| Branch protection on `main` requiring `ci-ok` | Settings → Branches | The release PR merges only after CI passed on it, in its approved `pull_request` run (above). Require `ci-ok` only. |
| Both `waypoint-writer` and `waypoint-reader-deploy` public | the package's settings, during the first release ([below](#the-first-release)) | GHCR creates a package as private on its first push; instances pull without credentials. |

Every workflow declares its own least-privilege `permissions:`; the repository default can stay
read-only. The release workflow needs no other secret: the image is pushed and attested with
GITHUB_TOKEN, and nothing uses the Turborepo remote cache.

## The first release

After GitHub creates both packages, make them public so operators can pull without credentials.

1. Check the repository settings above.
2. Merge the release PR and wait for the release run to pass:
   `gh run watch --repo <repo> "$(gh run list --repo <repo> --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')"`.
3. Repeat this step for both `waypoint-writer` and `waypoint-reader-deploy`, substituting
   the package name throughout. Make the package public: github.com → your profile (or organization) → Packages →
   `waypoint-writer` → Package settings → Danger Zone → Change visibility → Public. Check that it
   pulls anonymously (`<owner>` lowercased, as in the image name):

   ```bash
   token="$(curl -fsS 'https://ghcr.io/token?scope=repository:<owner>/waypoint-writer:pull' | jq -r .token)"
   curl -fsS -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $token" \
     -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
     -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
     https://ghcr.io/v2/<owner>/waypoint-writer/manifests/X.Y.Z   # 200; fails while private
   ```

## Forks

Use your own lowercase GHCR owner in both image references and your own repository
and workflow when verifying attestations. Follow the first release steps for both images.

## Testing the pipeline without publishing

CI's `release-dry-run` job ([scripts/release-dry-run.sh](../scripts/release-dry-run.sh)) runs
actionlint and ShellCheck, validates the release-please configuration and changelog
formatting, and exercises approval and publish mode with a scratch Git history and
stand-ins for GitHub and GHCR. Run `bash scripts/release-dry-run.sh` after `pnpm install`.

### Reader deployment image

The release matrix starts the writer and the reader deployment image on
both native architectures before publishing tags for either. The deployer
runs Wrangler offline with synthetic settings. Both indexes get the release,
minor, latest and commit tags and separate provenance attestations.
