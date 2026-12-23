#!/usr/bin/env bash
# Check workflow syntax, release-please, approvals, publish mode and owner isolation.
# Set ACTIONLINT to use a local binary. The runner provides ShellCheck.
# with CI=true a missing shellcheck fails the run (GitHub's runner image has it), else it's a warning.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail() { echo "release dry run FAILED: $*" >&2; exit 1; }
step() { echo "--- $*" >&2; }
chmod 700 "$work"

actionlint_version=1.7.12
actionlint_sha256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 # linux_amd64
# release-please 17.6.0, the version googleapis/release-please-action v5.0.0 runs.
schema_url=https://raw.githubusercontent.com/googleapis/release-please/712fcf01effd08d7b0e7b1fd3861f2cb388bc8d1/schemas/config.json
schema_sha256=82ae5d0a805cd3e4c437ce7a4d3eae1e3db51706ad414c624cc749ca02e7c1c5

# A relative ACTIONLINT or SHELLCHECK path means one from where the script was started; the
# actionlint runs below change directory, so it's made absolute here.
absolute() { if [[ "$1" == */* && "$1" != /* ]]; then echo "$PWD/$1"; else echo "$1"; fi; }

step "actionlint"
actionlint="$(absolute "${ACTIONLINT:-}")"
if [[ -z "$actionlint" ]]; then
  [[ "$(uname -sm)" == "Linux x86_64" ]] || fail "no pinned actionlint for $(uname -sm); set ACTIONLINT"
  curl -fsSL --retry 3 -o "$work/actionlint.tgz" \
    "https://github.com/rhysd/actionlint/releases/download/v$actionlint_version/actionlint_${actionlint_version}_linux_amd64.tar.gz"
  echo "$actionlint_sha256  $work/actionlint.tgz" | sha256sum -c --quiet -
  tar -xzf "$work/actionlint.tgz" -C "$work" actionlint
  actionlint="$work/actionlint"
fi
# Without shellcheck, actionlint silently skips the run: scripts, so a local run could pass what CI
# then fails.
shellcheck="$(absolute "${SHELLCHECK:-$(command -v shellcheck || true)}")"
if [[ -n "$shellcheck" ]]; then
  "$shellcheck" --version > /dev/null || fail "$shellcheck doesn't run"
elif [[ "${CI:-}" == true ]]; then
  fail "shellcheck isn't installed, so actionlint can't check the workflows' run: scripts"
else
  echo "WARNING: shellcheck isn't installed (or set SHELLCHECK=<path>), so actionlint doesn't check the workflows' run: scripts; CI does" >&2
fi
# Check both workflow extensions with the default hosted runner labels.
workflows=()
for workflow in "$repo"/.github/workflows/*.yml "$repo"/.github/workflows/*.yaml; do
  [[ -e "$workflow" ]] && workflows+=(".github/workflows/${workflow##*/}")
done
(( ${#workflows[@]} > 0 )) || fail "no workflows in .github/workflows"
(cd "$repo" && "$actionlint" -shellcheck="$shellcheck" "${workflows[@]}") || fail "actionlint"

step "release-please config"
curl -fsSL --retry 3 -o "$work/release-please-schema.json" "$schema_url"
echo "$schema_sha256  $work/release-please-schema.json" | sha256sum -c --quiet -
(cd "$work" && npx --yes -p ajv-cli@5.0.0 -p ajv-formats@3.0.1 ajv validate --spec=draft7 --strict=false \
  -c ajv-formats -s "$work/release-please-schema.json" -d "$repo/release-please-config.json") \
  || fail "release-please-config.json doesn't match the schema"
# The root package.json, the manifest and WAYPOINT_VERSION (whose agreement a core test checks)
# move together, and release-please rewrites version.ts through its annotation.
# shellcheck disable=SC2016 # JavaScript, not shell
node -e '
  const fs = require("node:fs");
  const [root, manifest, config, versionTs] = process.argv.slice(1).map((f) => fs.readFileSync(f, "utf8"));
  const version = JSON.parse(root).version;
  if (JSON.parse(manifest)["."] !== version) throw new Error("manifest version != package.json version");
  const pkg = JSON.parse(config).packages["."];
  if (!pkg["extra-files"].includes("packages/core/src/version.ts")) throw new Error("version.ts is not an extra file");
  if (!versionTs.includes(`"${version}"; // x-release-please-version`)) throw new Error("version.ts lost its annotation");
' "$repo/package.json" "$repo/.release-please-manifest.json" "$repo/release-please-config.json" \
  "$repo/packages/core/src/version.ts" || fail "release-please's versions are out of step"
# release-please writes CHANGELOG.md in its own style (`*` bullets, two blank lines between
# sections), which oxfmt would rewrite, so the release PR's format check would always fail.
# Checked in a copy of the root config: a NOTES.md with the same text must fail, CHANGELOG.md pass.
fmt="$work/oxfmt"
mkdir "$fmt"
cp "$repo/oxfmt.config.ts" "$fmt/"
ln -s "$repo/node_modules" "$fmt/node_modules"
cat > "$fmt/CHANGELOG.md" <<'EOF'
# Changelog

## [0.2.0](https://github.com/example/waypoint/compare/v0.1.0...v0.2.0) (2026-10-08)


### Features

* **writer:** a feature ([#12](https://github.com/example/waypoint/issues/12)) ([abc1234](https://github.com/example/waypoint/commit/abc1234))


### Bug Fixes

* a fix ([def5678](https://github.com/example/waypoint/commit/def5678))
EOF
cp "$fmt/CHANGELOG.md" "$fmt/NOTES.md"
if (cd "$fmt" && "$repo/node_modules/.bin/oxfmt" --check NOTES.md > /dev/null 2>&1); then
  fail "oxfmt accepts release-please's changelog style, so this check proves nothing"
fi
rm "$fmt/NOTES.md"
(cd "$fmt" && "$repo/node_modules/.bin/oxfmt" --check . > "$work/err.log" 2>&1) \
  || { cat "$work/err.log" >&2; fail "oxfmt checks CHANGELOG.md, which release-please writes; add it to oxfmt's ignorePatterns"; }

step "approving the release PR's checks (scripts/release-pr-approve.sh)"
# A stand-in gh answers from the directory $FAKE_APPROVE: the PR (pull.json, or an error with
# pull.fail), the runs awaiting approval (runs-<n>.json on the n-th listing, else none), and the
# approvals (logged; refused with a 403 when `refuse` exists).
ap="$work/approve"
mkdir -p "$ap/bin"
cat > "$ap/bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
dir="$FAKE_APPROVE"
[[ "$1" == api ]] || { echo "fake gh: unexpected $*" >&2; exit 2; }
case "$*" in
  "api repos/example/waypoint/pulls/7")
    [[ ! -e "$dir/pull.fail" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
    cat "$dir/pull.json" ;;
  "api repos/example/waypoint/actions/runs?event=pull_request&status=action_required&head_sha="*"&per_page=100")
    echo x >> "$dir/listings"
    n="$(wc -l < "$dir/listings")"
    if [[ -f "$dir/runs-$n.json" ]]; then cat "$dir/runs-$n.json"; else echo '{"total_count":0,"workflow_runs":[]}'; fi ;;
  "api --method POST repos/example/waypoint/actions/runs/"*"/approve")
    id="${4#repos/example/waypoint/actions/runs/}"
    echo "${id%/approve}" >> "$dir/approved"
    [[ ! -e "$dir/refuse" ]] || { echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1; } ;;
  *) echo "fake gh: unexpected $*" >&2; exit 2 ;;
esac
EOF
chmod +x "$ap/bin/gh"
head_sha="$(printf 'release PR head' | sha1sum | cut -d' ' -f1)"
other_sha="$(printf 'another commit' | sha1sum | cut -d' ' -f1)"
branch="release-please--branches--main--components--waypoint"
pr_output="$(jq -nc --arg b "$branch" '{headBranchName: $b, baseBranchName: "main", number: 7, title: "chore(main): release 0.2.0"}')"
# A run awaiting approval, as GET /actions/runs lists it (completed, with the conclusion
# action_required): $1 id, $2 workflow, $3 head repository, $4 head commit (default the PR's).
run_json() {
  jq -nc --argjson id "$1" --arg name "$2" --arg repo "$3" --arg sha "${4:-$head_sha}" --arg b "$branch" \
    '{id: $id, name: $name, event: "pull_request", status: "completed", conclusion: "action_required", head_sha: $sha,
      head_branch: $b, head_repository: {full_name: $repo}}'
}
runs_json() { jq -sc '{total_count: length, workflow_runs: .}'; }
approve_case() { # a fresh fake: $1 the PR's state, $2 its head repository
  rm -rf "$ap/case"
  mkdir "$ap/case"
  jq -n --arg sha "$head_sha" --arg b "$branch" --arg state "${1:-open}" --arg repo "${2:-example/waypoint}" \
    '{number: 7, state: $state, html_url: "https://github.com/example/waypoint/pull/7",
      head: {sha: $sha, ref: $b, repo: {full_name: $repo}}}' > "$ap/case/pull.json"
}
approve_run() { # the job's script, with short waits; output in $ap/out, summary in $ap/summary
  : > "$ap/summary"
  FAKE_APPROVE="$ap/case" PATH="$ap/bin:$PATH" GITHUB_REPOSITORY=example/waypoint GH_TOKEN=fake \
    GITHUB_STEP_SUMMARY="$ap/summary" APPROVE_INTERVAL=1 "$@" \
    bash "$repo/scripts/release-pr-approve.sh" > "$ap/out" 2>&1
}
approve_show() { cat "$ap/out" "$ap/summary" >&2; }

# Found and approved: CI's run appears on the second listing and PR title's a listing later (each
# workflow's run turns up on its own); a fork's run on the same commit, a run on another commit and
# one already running are left alone.
approve_case
echo '{"total_count":0,"workflow_runs":[]}' > "$ap/case/runs-1.json"
{ run_json 101 CI example/waypoint; run_json 900 CI someone/waypoint; run_json 901 CI example/waypoint "$other_sha"
  run_json 902 CI example/waypoint | jq -c '.status = "in_progress" | .conclusion = null'; } | runs_json > "$ap/case/runs-2.json"
run_json 102 "PR title" example/waypoint | runs_json > "$ap/case/runs-3.json"
approve_run env PR="$pr_output" APPROVE_WAIT=10 APPROVE_SETTLE=2 || { approve_show; fail "approving the release PR's runs failed"; }
[[ "$(cat "$ap/case/approved")" == $'101\n102' ]] || { approve_show; fail "approved $(paste -sd' ' "$ap/case/approved"), not the release PR's runs 101 and 102"; }
grep -q '^::notice title=Release PR checks::Approved 2 workflow run(s) of the release PR #7: CI (run 101); PR title (run 102)$' "$ap/out" \
  || { approve_show; fail "the approvals aren't reported"; }
! grep -q '^::\(warning\|error\)' "$ap/out" || { approve_show; fail "a warning or error after approving every run"; }
grep -q "^- PR title (run 102)$" "$ap/summary" || { approve_show; fail "the job summary doesn't list the approved runs"; }

# Refused: a warning with the PR and the command that approves the runs by hand, and success.
approve_case
touch "$ap/case/refuse"
{ run_json 101 CI example/waypoint; run_json 102 "PR title" example/waypoint; } | runs_json > "$ap/case/runs-1.json"
approve_run env PR="$pr_output" APPROVE_WAIT=10 APPROVE_SETTLE=0 || { approve_show; fail "a refused approval failed the job"; }
[[ "$(cat "$ap/case/approved")" == $'101\n102' ]] || { approve_show; fail "didn't try to approve both runs"; }
# shellcheck disable=SC2016 # the command in the warning, not an expansion
grep -q '^::warning title=Release PR checks need approval::GitHub refused to approve 2 workflow run(s) of the release PR #7 with this token: CI (run 101): gh: Resource not accessible by integration (HTTP 403); PR title (run 102): .*https://github.com/example/waypoint/pull/7.*Approve workflows to run.*for id in 101 102; do gh api -X POST repos/example/waypoint/actions/runs/\$id/approve; done$' "$ap/out" \
  || { approve_show; fail "the refusal's warning doesn't name the runs, the PR and the fix"; }
! grep -q '^::\(notice\|error\)' "$ap/out" || { approve_show; fail "a refusal reported as an approval or an error"; }
grep -q 'Approve workflows to run' "$ap/summary" || { approve_show; fail "the job summary doesn't explain the fix"; }

# None within the wait: a warning with the PR and a command that finds and approves them, and success.
approve_case
approve_run env PR="$pr_output" APPROVE_WAIT=2 APPROVE_SETTLE=0 || { approve_show; fail "finding no runs failed the job"; }
[[ ! -e "$ap/case/approved" ]] || { approve_show; fail "approved a run that wasn't listed"; }
(( $(wc -l < "$ap/case/listings") >= 2 )) || { approve_show; fail "didn't keep looking for the runs"; }
grep -q "^::warning title=Release PR checks not found::No workflow run awaiting approval appeared on the release PR #7 (head ${head_sha::7}) within 2s\..*https://github.com/example/waypoint/pull/7.*gh run list --repo example/waypoint --commit $head_sha --branch [^ ]* --status action_required" "$ap/out" \
  || { approve_show; fail "no runs found isn't explained"; }
! grep -q '^::error' "$ap/out" || { approve_show; fail "finding no runs reported an error"; }

# The PR can't be read: a warning, and success.
approve_case
touch "$ap/case/pull.fail"
approve_run env PR="$pr_output" APPROVE_WAIT=2 || { approve_show; fail "an unreadable PR failed the job"; }
grep -q "^::warning title=Release PR checks need approval::Couldn't read the release PR #7 (gh: Not Found (HTTP 404))" "$ap/out" \
  || { approve_show; fail "an unreadable PR isn't explained"; }
[[ ! -e "$ap/case/listings" ]] || { approve_show; fail "listed runs without the PR's head commit"; }

# A closed PR: nothing to approve.
approve_case closed
approve_run env PR="$pr_output" || { approve_show; fail "a closed release PR failed the job"; }
if ! grep -q '^::notice title=Release PR checks::The release PR #7 is closed' "$ap/out" || [[ -e "$ap/case/listings" ]]; then
  approve_show; fail "a closed release PR wasn't skipped"
fi

# Refused before anything is approved: release-please's output naming another branch or no PR,
# and a PR whose head isn't this repository's release branch.
approve_case
for bad in "$(jq -c '.headBranchName = "main"' <<< "$pr_output")" "$(jq -c '.number = "7 x"' <<< "$pr_output")" "not json"; do
  if approve_run env PR="$bad"; then approve_show; fail "accepted the release PR output $bad"; fi
  grep -q '^::error::unexpected release' "$ap/out" || { approve_show; fail "the bad release PR output $bad isn't named"; }
done
approve_case open someone/waypoint
if approve_run env PR="$pr_output"; then approve_show; fail "accepted a release PR whose head is a fork's"; fi
grep -q "^::error::#7 isn't example/waypoint's $branch" "$ap/out" || { approve_show; fail "the fork's head isn't named"; }
[[ ! -e "$ap/case/listings" && ! -e "$ap/case/approved" ]] || fail "listed or approved runs of a refused PR"

step "publish mode's checks (scripts/release-publish-check.sh)"
# A scratch repository whose main has: the 0.1.0 commit, a feature, the 0.2.0 release commit, a
# later fix, a merge of a branch that sets 0.3.0 (so the merge is the 0.3.0 release commit and the
# branch's commit only an ancestor), a commit that bumps 0.4.0 everywhere but version.ts, and one
# that fixes version.ts. Off main: the head of a 0.2.0 release PR branch. A stand-in gh answers
# from $FAKE_PUBLISH: the release by tag (release-<tag>.json, else a 404), the release list
# (releases.json, two pages), the tag ref (ref-<tag>.json), tag objects (tag-<sha>.json) and the
# release PRs labelled `autorelease: pending` (pending.json).
pub="$work/publish"
mkdir -p "$pub/bin" "$pub/repo/packages/core/src"
cat > "$pub/bin/gh" <<'GH'
#!/usr/bin/env bash
set -euo pipefail
dir="$FAKE_PUBLISH"
echo "$*" >> "$dir/gh.log"
[[ "$1" == api ]] || { echo "fake gh: unexpected $*" >&2; exit 2; }
shift
[[ "$1" != --paginate ]] || shift
case "$*" in
  "repos/example/waypoint/releases/tags/"*) f="$dir/release-${1##*/}.json" ;;
  "repos/example/waypoint/releases?per_page=100") f="$dir/releases.json" ;;
  "repos/example/waypoint/git/ref/tags/"*) f="$dir/ref-${1##*/}.json" ;;
  "repos/example/waypoint/git/tags/"*) f="$dir/tag-${1##*/}.json" ;;
  "repos/example/waypoint/issues?state=closed&labels=autorelease%3A%20pending&per_page=100") f="$dir/pending.json" ;;
  *) echo "fake gh: unexpected api $*" >&2; exit 2 ;;
esac
[[ -f "$f" ]] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
cat "$f"
GH
chmod +x "$pub/bin/gh"
pgit() { git -C "$pub/repo" -c user.name="release dry run" -c user.email=dry-run@example.test -c commit.gpgsign=false "$@"; }
set_versions() { # $1 package.json and the manifest, $2 version.ts
  printf '{ "name": "waypoint", "version": "%s" }\n' "$1" > "$pub/repo/package.json"
  printf '{ ".": "%s" }\n' "$1" > "$pub/repo/.release-please-manifest.json"
  printf 'export const WAYPOINT_VERSION: string = "%s"; // x-release-please-version\n' "$2" > "$pub/repo/packages/core/src/version.ts"
}
pcommit() { pgit add -A && pgit commit -q -m "$1" && pgit rev-parse HEAD; }
pgit init -q -b main
set_versions 0.1.0 0.1.0; pcommit "chore: 0.1.0" > /dev/null
echo a > "$pub/repo/feature.txt"; c_feat="$(pcommit "feat: a feature")"
pgit checkout -q -b release-pr
set_versions 0.2.0 0.2.0; c_branch="$(pcommit "chore(main): release 0.2.0 (the PR branch)")"
pgit checkout -q main
set_versions 0.2.0 0.2.0; c_rel="$(pcommit "chore(main): release 0.2.0")"
echo b > "$pub/repo/fix.txt"; c_later="$(pcommit "fix: after 0.2.0")"
pgit checkout -q -b side
set_versions 0.3.0 0.3.0; c_merged="$(pcommit "chore(main): release 0.3.0 (merged branch)")"
pgit checkout -q main
pgit merge -q --no-ff -m "Merge the 0.3.0 release" side
c_merge="$(pgit rev-parse HEAD)"
set_versions 0.4.0 0.3.0; c_partial="$(pcommit "chore(main): release 0.4.0 (version.ts missed)")"
set_versions 0.4.0 0.4.0; c_head="$(pcommit "fix: version.ts")"
[[ "$c_feat" != "$c_branch" ]] || fail "the scratch repository's history is wrong"
cat > "$pub/bin/curl" <<'EOF'
#!/usr/bin/env bash
case "${!#}" in
  https://ghcr.io/token*) echo '{"token":"fake"}' ;;
  https://ghcr.io/v2/*/manifests/*)
    if [[ -f "$FAKE_PUBLISH/error" ]]; then
      echo 503
    elif [[ -f "$FAKE_PUBLISH/published" && "${!#}" == */waypoint-reader-deploy/* ]]; then
      echo 200
    else
      echo 404
    fi ;;
  *) exit 2 ;;
esac
EOF
chmod +x "$pub/bin/curl"
# Fresh fake state: $1 the tag, $2 the commit it names, $3... every published release (default
# v0.1.0 and the tag's). The list spans two pages, with a draft, a prerelease and a non-version tag
# that are all newer and don't count.
pstate() {
  local tag="$1" commit="$2"; shift 2
  (( $# > 0 )) || set -- v0.1.0 "$tag"
  rm -rf "$pub/gh" && mkdir "$pub/gh"
  jq -n --arg t "$tag" '{tag_name: $t, draft: false, prerelease: false, immutable: false,
    assets: [{name: "notes.txt"}]}' > "$pub/gh/release-$tag.json"
  jq -n --arg r "refs/tags/$tag" --arg s "$commit" '{ref: $r, object: {type: "commit", sha: $s}}' > "$pub/gh/ref-$tag.json"
  { jq -n --arg t "$1" '[{tag_name: $t, draft: false, prerelease: false}, {tag_name: "v9.0.0", draft: true, prerelease: false},
      {tag_name: "v8.0.0", draft: false, prerelease: true}, {tag_name: "nightly", draft: false, prerelease: false}]'
    shift
    printf '%s\n' "$@" | jq -R . | jq -s 'map({tag_name: ., draft: false, prerelease: false})'; } > "$pub/gh/releases.json"
  echo '[]' > "$pub/gh/pending.json"
}
pedit() { jq "$2" "$pub/gh/$1" > "$pub/gh/$1.new" && mv "$pub/gh/$1.new" "$pub/gh/$1"; } # $1 file, $2 jq filter
prun() { # the job's step, from the scratch repository; extra environment as arguments
  : > "$pub/outputs"; : > "$pub/summary"
  (cd "$pub/repo" && env PATH="$pub/bin:$PATH" FAKE_PUBLISH="$pub/gh" GH_TOKEN=fake GITHUB_REPOSITORY=example/waypoint \
    GITHUB_REF=refs/heads/main GITHUB_SHA="$c_head" GITHUB_OUTPUT="$pub/outputs" GITHUB_STEP_SUMMARY="$pub/summary" \
    REPUBLISH=false "$@" bash "$repo/scripts/release-publish-check.sh") > "$pub/out" 2>&1
}
prefused() { # $1 what, $2 a pattern of the error message, then prun's arguments
  local what="$1" pattern="$2"; shift 2
  if prun "$@"; then cat "$pub/out" >&2; fail "publish mode accepted $what"; fi
  grep -q "^::error title=publish_tag refused::.*$pattern" "$pub/out" || { cat "$pub/out" >&2; fail "the refusal of $what isn't explained"; }
  [[ ! -s "$pub/outputs" ]] || fail "publish mode wrote outputs for $what"
}
paccepted() { # $1 what, $2 tag, $3 the commit the outputs must name, then prun's arguments
  local what="$1" tag="$2" commit="$3"; shift 3
  prun "$@" || { cat "$pub/out" >&2; fail "publish mode refused $what"; }
  [[ "$(cat "$pub/outputs")" == "$(printf 'release_created=true\ntag_name=%s\nversion=%s\nsha=%s' "$tag" "${tag#v}" "$commit")" ]] \
    || { cat "$pub/outputs" >&2; fail "unexpected outputs for $what"; }
}

# Valid: a lightweight tag, an annotated one (peeled through two tag objects), and a release made
# by merging a branch (the merge commit is the release commit).
pstate v0.2.0 "$c_rel"
paccepted "a valid release" v0.2.0 "$c_rel" TAG=v0.2.0
grep -q "^Publish mode: publishing v0.2.0 (0.2.0) from $c_rel$" "$pub/summary" || fail "the job summary doesn't name the release"
! grep -q '^::\(warning\|error\)' "$pub/out" || { cat "$pub/out" >&2; fail "a warning or error for a valid release"; }
tag1="$(printf 'tag object 1' | sha1sum | cut -d' ' -f1)"
tag2="$(printf 'tag object 2' | sha1sum | cut -d' ' -f1)"
jq -n --arg s "$tag1" '{ref: "refs/tags/v0.2.0", object: {type: "tag", sha: $s}}' > "$pub/gh/ref-v0.2.0.json"
jq -n --arg s "$tag2" '{object: {type: "tag", sha: $s}}' > "$pub/gh/tag-$tag1.json"
jq -n --arg s "$c_rel" '{object: {type: "commit", sha: $s}}' > "$pub/gh/tag-$tag2.json"
paccepted "an annotated tag" v0.2.0 "$c_rel" TAG=v0.2.0
pstate v0.3.0 "$c_merge"
paccepted "a release commit that merged a branch" v0.3.0 "$c_merge" TAG=v0.3.0

# Refused before GitHub is asked anything: another ref, and malformed tags or republish values.
pstate v0.2.0 "$c_rel"
prefused "a run from another branch" "runs from main only, not refs/heads/release-pr" GITHUB_REF=refs/heads/release-pr TAG=v0.2.0
prefused "a run from a tag" "runs from main only" GITHUB_REF=refs/tags/v0.2.0 TAG=v0.2.0
for bad in "" 0.2.0 v0.2 v0.2.0-rc.1 "v0.2.0 " " v0.2.0" "v0.2.0;x" $'v0.2.0\nv0.3.0' refs/tags/v0.2.0 V0.2.0; do
  prefused "the tag '$bad'" "publish_tag must be a release tag vX.Y.Z" TAG="$bad"
done
prefused "republish=yes" "republish must be true or false" TAG=v0.2.0 REPUBLISH=yes
[[ ! -e "$pub/gh/gh.log" ]] || fail "publish mode asked GitHub before refusing the ref or the input"

# The release: missing, a draft, a prerelease, immutable, or another tag's.
rm "$pub/gh/release-v0.2.0.json"
prefused "a tag without a release" "no published GitHub release for v0.2.0 (gh: Not Found (HTTP 404))" TAG=v0.2.0
for case in "draft|.draft = true|is a draft" "prerelease|.prerelease = true|is a prerelease" \
  "immutable release|.immutable = true|is immutable" "release of another tag|.tag_name = \"v0.1.0\"|another release than v0.2.0"; do
  IFS='|' read -r what filter pattern <<< "$case"
  pstate v0.2.0 "$c_rel"
  pedit release-v0.2.0.json "$filter"
  prefused "a $what" "$pattern" TAG=v0.2.0
done

# Not the newest published release (versions compared as numbers: 0.10.0 is newer than 0.2.0).
pstate v0.2.0 "$c_rel" v0.1.0 v0.2.0 v0.10.0
prefused "an older release" "v0.2.0 isn't the newest release (v0.10.0 is)" TAG=v0.2.0

# A tag whose commit isn't a commit of main: a release PR branch's head, a merged branch's commit
# (an ancestor of main, off its first-parent line), a commit GitHub has that main's history doesn't,
# a tag that names a tree, and a ref GitHub answers for another tag.
pstate v0.2.0 "$c_branch"
prefused "the release PR branch's head" "names ${c_branch::12}, which isn't a commit of main" TAG=v0.2.0
pstate v0.3.0 "$c_merged"
prefused "a merged branch's commit" "names ${c_merged::12}, which isn't a commit of main" TAG=v0.3.0
unknown="$(printf 'not in main' | sha1sum | cut -d' ' -f1)"
pstate v0.2.0 "$unknown"
prefused "an unknown commit" "which isn't in main's history" TAG=v0.2.0
pstate v0.2.0 "$c_rel"
pedit ref-v0.2.0.json '.object.type = "tree"'
prefused "a tag naming a tree" "v0.2.0 doesn't name a commit" TAG=v0.2.0
pstate v0.2.0 "$c_rel"
pedit ref-v0.2.0.json '.ref = "refs/tags/v0.2.0-evil"'
prefused "another tag's ref" "another ref than refs/tags/v0.2.0" TAG=v0.2.0
# And main is the run's commit: from an older head, the 0.2.0 release commit isn't on it yet.
pstate v0.2.0 "$c_rel"
prefused "a release after the run's commit" "isn't a commit of main" TAG=v0.2.0 GITHUB_SHA="$c_feat"

# A commit of main that isn't the version's release commit: another version, a version file left
# behind, or a later commit of the same version (its parent already had it).
pstate v0.2.1 "$c_rel"
prefused "a tag of another version" "package.json says '0.2.0', not 0.2.1" TAG=v0.2.1
pstate v0.4.0 "$c_partial"
prefused "a version.ts out of step" "packages/core/src/version.ts says '0.3.0', not 0.4.0" TAG=v0.4.0
pstate v0.2.0 "$c_later"
prefused "a later commit of the same version" "0.2.0 was already released before it" TAG=v0.2.0
pstate v0.4.0 "$c_head"
prefused "the commit after a partial bump" "0.4.0 was already released before it" TAG=v0.4.0

# Already published: refused, unless republish=true (still only for the newest release).
pstate v0.2.0 "$c_rel"
touch "$pub/gh/error"
prefused "registry unavailable" "HTTP 503" TAG=v0.2.0 REPUBLISH=true
rm "$pub/gh/error"
touch "$pub/gh/published"
prefused "existing image" "already published" TAG=v0.2.0
paccepted "republishing" v0.2.0 "$c_rel" TAG=v0.2.0 REPUBLISH=true
grep -q "^Publish mode: republishing v0.2.0" "$pub/summary" || fail "republishing isn't reported as such"
pstate v0.2.0 "$c_rel" v0.1.0 v0.2.0 v0.3.0
prefused "republishing an older release" "isn't the newest release (v0.3.0 is)" TAG=v0.2.0 REPUBLISH=true

# A merged release PR still labelled `autorelease: pending`: a warning naming it (not an open
# one's), and still published. An unreadable list is a warning too.
pstate v0.2.0 "$c_rel"
echo '[{"number": 35, "pull_request": {"merged_at": "2026-10-08T00:00:00Z"}}, {"number": 40, "pull_request": {"merged_at": null}}]' > "$pub/gh/pending.json"
paccepted "a release with a pending release PR" v0.2.0 "$c_rel" TAG=v0.2.0
grep -q "^::warning title=Release PR still pending::merged release PR(s) #35 still have the 'autorelease: pending' label.*--add-label 'autorelease: tagged'$" "$pub/out" \
  || { cat "$pub/out" >&2; fail "the pending release PR isn't named"; }
rm "$pub/gh/pending.json"
paccepted "a release whose PR labels can't be read" v0.2.0 "$c_rel" TAG=v0.2.0
grep -q "^::warning title=Release PR labels unchecked::" "$pub/out" || { cat "$pub/out" >&2; fail "the unread labels aren't reported"; }

owner='sean''cassiere'
step "the owner-string check (scripts/check-owner-strings.sh)"
# Every form of the owner's instance is refused, wherever it is; the published image, the
# upstream repository and names that merely contain the host's (agent-10) pass. (The account IDs
# it matches by hash aren't planted: that would name them.)
probe="$work/owner-probe"
for planted in "https://$owner.workers.dev" "$owner/waypoint-private" "Turso org $owner" "share.ping""stash.com" \
  "waypoint.tail7a""ca06.ts.net" "the agent""-1 host" "agent""-1.example.test" "(agent""-1)" "team.cloudflare""access.com" "$owner/waypoint.github.io"; do
  rm -rf "$probe" && mkdir -p "$probe" && printf '%s\n' "$planted" > "$probe/doc.md"
  if bash "$repo/scripts/check-owner-strings.sh" "$probe" > /dev/null 2>&1; then fail "the owner-string check passed: $planted"; fi
done
# A file passed directly, with the value before the first colon (grep prints no file name for a
# lone file unless asked to, which would shift the fields).
rm -rf "$probe" && mkdir -p "$probe" && printf '%s\n' "ping""stash.com: the reader" > "$probe/doc.md"
if bash "$repo/scripts/check-owner-strings.sh" "$probe/doc.md" > /dev/null 2>&1; then fail "the owner-string check passed a value in a file passed directly"; fi
rm -rf "$probe" && mkdir -p "$probe"
printf '%s\n' "ghcr.io/$owner/waypoint-writer:1.0.0" "https://github.com/$owner/waypoint/releases" "$owner/waypoint." \
  "git clone https://github.com/$owner/waypoint.git" "agents agent""-10 and reagent""-1" > "$probe/ok.md"
bash "$repo/scripts/check-owner-strings.sh" "$probe" > /dev/null 2>&1 || fail "the owner-string check refused the published image, the repository or another agent name"
mkdir -p "$probe/agent""-1"
if bash "$repo/scripts/check-owner-strings.sh" "$probe" > /dev/null 2>&1; then fail "the owner-string check passed a directory named for the owner's host"; fi
if bash "$repo/scripts/check-owner-strings.sh" "$work/no-such-dir" > /dev/null 2>&1; then fail "the owner-string check passed a path that doesn't exist"; fi

echo "Release dry run passed"
