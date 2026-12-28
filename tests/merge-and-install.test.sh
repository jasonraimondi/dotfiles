#!/usr/bin/env bash
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/merge-and-install"
tmp="$(realpath "$(mktemp -d)")"
trap 'rm -rf "$tmp"' EXIT

export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.email test@example.com
git config --global user.name test
git config --global init.defaultBranch main
git config --global merge.autostash true

fail() {
  echo "FAIL: $1" >&2
  echo "$output" >&2
  exit 1
}

mkdir "$tmp/bin"
export PATH="$tmp/bin:$PATH" GH="$tmp/gh" MAIN="$tmp/main"

cat > "$tmp/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$GH/calls"
[ "$PWD" = "$MAIN" ] && [ -z "${GH_REPO:-}" ] || { echo "gh ran for another repository" >&2; exit 1; }
filter=.
args=("$@")
for ((i = 0; i < $#; i++)); do
  case "${args[i]}" in
    --jq) filter="${args[i + 1]}" ;;
    --match-head-commit) pinned="${args[i + 1]}" ;;
  esac
done
set_pr() { jq "$@" "$GH/pr" > "$GH/pr.new" && mv "$GH/pr.new" "$GH/pr"; }
case "$1 $2" in
  "pr view") jq -r "$filter" "$GH/pr" ;;
  "pr checks")
    [ -s "$GH/checks" ] || { echo "no checks reported on the 'feature' branch" >&2; exit 1; }
    jq -r "$filter" "$GH/checks"
    [ ! -e "$GH/moves" ] || set_pr '.headRefOid = "moved"'
    ;;
  "pr ready") set_pr '.isDraft = false' ;;
  "pr merge")
    [ "$(jq -r .isDraft "$GH/pr")" = false ] || { echo "it is a draft" >&2; exit 1; }
    head="$(jq -r .headRefOid "$GH/pr")"
    [ "${pinned:-$head}" = "$head" ] || { echo "Head branch was modified" >&2; exit 1; }
    cd "$GH/clone"
    git merge --quiet --no-ff -m "Merge pull request #7" origin/feature
    git push --quiet origin main
    set_pr --arg oid "$(git rev-parse HEAD)" '.state = "MERGED" | .mergeCommit = {oid: $oid}'
    ;;
  "run list")
    case "$*" in *"--commit $(jq -r .mergeCommit.oid "$GH/pr") "*) ;; *) echo "wrong commit" >&2; exit 1 ;; esac
    [ ! -e "$GH/runs-fail" ] || { rm "$GH/runs-fail"; echo "HTTP 502" >&2; exit 1; }
    jq -r "$filter" "$GH/runs"
    [ ! -e "$GH/runs.next" ] || mv "$GH/runs.next" "$GH/runs"
    ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
STUB
printf '#!/bin/sh\necho "$1" >> "$GH/sleeps"\n' > "$tmp/bin/sleep"
chmod +x "$tmp/bin/"*

check() { jq -n --arg b "$1" --arg n "$2" --arg w "${3-$2}" '{bucket: $b, name: $n, workflow: $w}'; }
run() { jq -n --arg n "$1" --arg s "$2" --arg c "${3:-}" '{workflowName: $n, status: $s, conclusion: $c, url: "https://example.com/\($n)"}'; }
pr() { jq "$@" "$GH/pr" > "$GH/pr.new" && mv "$GH/pr.new" "$GH/pr"; }

new_case() {
  rm -rf "$tmp/origin.git" "$MAIN" "$tmp/worktree" "$GH"
  mkdir "$GH"
  git init --quiet --bare "$tmp/origin.git"
  git init --quiet "$MAIN"
  cd "$MAIN"
  git remote add origin "$tmp/origin.git"
  mkdir bin
  cp "$script" bin/
  printf '#!/usr/bin/env bash\n[ ! -e "$GH/setup-fails" ] || exit 1\necho "${BASH_SOURCE[0]} $(cat "$(dirname "${BASH_SOURCE[0]}")/touched")" >> "$GH/setups"\n' > setup-home.sh
  echo old > touched
  echo old > other
  git add .
  git commit --quiet -m init
  git push --quiet origin main
  git worktree add --quiet -b feature "$tmp/worktree"
  echo new > "$tmp/worktree/touched"
  git -C "$tmp/worktree" commit --quiet -am change
  git -C "$tmp/worktree" push --quiet origin feature
  git clone --quiet "$tmp/origin.git" "$GH/clone"
  before="$(git rev-parse HEAD)"
  head="$(git rev-parse feature)"
  jq -n --arg head "$head" '{state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: $head, mergeable: "MERGEABLE", mergeCommit: null}' > "$GH/pr"
  { check pass lint; check pass Scanner ""; } | jq -s . > "$GH/checks"
  run lint completed success | jq -s . > "$GH/runs"
  touch "$GH/calls" "$GH/setups"
  cd "$tmp"
}

# From a worktree's copy, in a folder outside the repository.
merge_and_install() {
  status=0
  output="$(DOTFILES_HOME="$tmp/worktree" GH_REPO=someone/else "$BASH" "$tmp/worktree/bin/merge-and-install" "$@" 2>&1)" || status=$?
}

says() { [[ "$output" == *"$1"* ]] || fail "$2: it does not say '$1'"; }

expect_refusal() {
  [ "$status" -ne 0 ] || fail "$1: it exited 0"
  ! grep -Eq '^pr (ready|merge)' "$GH/calls" || fail "$1: it changed the pull request"
  [ ! -s "$GH/setups" ] || fail "$1: it ran setup-home.sh"
  [ "$(git -C "$MAIN" rev-parse main)" = "$before" ] || fail "$1: it moved main"
  says "$2" "$1"
  echo "PASS: refuses $1"
}

expect_installed() {
  [ "$(cat "$GH/setups")" = "$MAIN/setup-home.sh new" ] || fail "$1: setup-home.sh of the updated main checkout did not run once"
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$(jq -r .mergeCommit.oid "$GH/pr")" ] || fail "$1: main is not at the merge"
}

merges() { grep -c '^pr merge' "$GH/calls" || true; }

for args in "" "7 8" "abc" "0" "-7" "7 --force" "https://github.com/someone/else/pull/7"; do
  new_case
  # shellcheck disable=SC2086
  merge_and_install $args
  expect_refusal "the arguments '$args'" "Usage: merge-and-install PR_NUMBER"
  [ ! -s "$GH/calls" ] || fail "it called gh with the arguments '$args'"
done

new_case; pr '.state = "CLOSED"'; merge_and_install 7
expect_refusal "a closed pull request" "#7 is CLOSED"
new_case; pr '.baseRefName = "stack"'; merge_and_install 7
expect_refusal "another base branch" "#7 targets stack, not main"
new_case; pr '.mergeable = "CONFLICTING"'; merge_and_install 7
expect_refusal "a pull request with conflicts" "cannot be merged (CONFLICTING)"
new_case; pr '.mergeable = "UNKNOWN"'; merge_and_install 7
expect_refusal "a pull request that GitHub cannot judge" "cannot be merged (UNKNOWN)"

new_case; : > "$GH/checks"; merge_and_install 7
expect_refusal "no checks" "no checks"
new_case; check pass Scanner "" | jq -s . > "$GH/checks"; merge_and_install 7
expect_refusal "checks from other apps alone" "no workflow of this repository has passed"
new_case; check skipping lint | jq -s . > "$GH/checks"; merge_and_install 7
expect_refusal "skipped checks alone" "no workflow of this repository has passed"
for bucket in pending fail cancel surprise; do
  new_case; pr '.isDraft = true'
  { check "$bucket" page-tests; check pass lint; } | jq -s . > "$GH/checks"
  merge_and_install 7
  expect_refusal "a check in the state $bucket" "page-tests ($bucket)"
done

new_case; git -C "$MAIN" checkout --quiet -b elsewhere; merge_and_install 7
expect_refusal "a main checkout on another branch" "is on elsewhere, not main"
new_case; git -C "$MAIN" checkout --quiet --detach; merge_and_install 7
expect_refusal "a main checkout on no branch" "is on a detached commit, not main"
new_case; git -C "$MAIN" commit --quiet --allow-empty -m local; before="$(git -C "$MAIN" rev-parse main)"; merge_and_install 7
expect_refusal "local commits on main" "has commits that origin does not have"

new_case; merge_and_install 7
[ "$status" -eq 0 ] || fail "a clean merge exited $status"
grep -qx "pr merge 7 --merge --match-head-commit $head" "$GH/calls" || fail "the merge is not pinned to the checked commit"
! grep -q '^pr ready' "$GH/calls" || fail "it marked a pull request ready that was no draft"
expect_installed "a clean merge"
says "On main: lint: success" "a clean merge"
echo "PASS: merges at the checked commit, installs from the main checkout and reports main"

new_case; pr '.isDraft = true'
{ check pass lint; check skipping Alerts ""; } | jq -s . > "$GH/checks"
merge_and_install 7
[ "$status" -eq 0 ] || fail "a draft with a skipped check exited $status"
says "Skipped check, not counted as a pass: Alerts" "a skipped check"
expect_installed "a draft"
echo "PASS: marks a draft ready, and a skipped check beside a passed one does not stop it"

new_case; pr '.isDraft = true'; touch "$GH/moves"; merge_and_install 7
[ "$status" -ne 0 ] || fail "a moved head exited 0"
[ "$(jq -r .state "$GH/pr")" = OPEN ] || fail "it merged a commit whose checks it did not read"
[ ! -s "$GH/setups" ] || fail "it installed without a merge"
says "Done: #7 is marked ready" "a moved head"
echo "PASS: a head that moves after the checks were read is not merged"

new_case; echo mine > "$MAIN/other"; merge_and_install 7
[ "$status" -eq 0 ] || fail "an unrelated edit stopped it"
[ "$(cat "$MAIN/other")" = mine ] || fail "it lost an unrelated edit"
expect_installed "an unrelated edit"
echo "PASS: an unrelated uncommitted edit survives"

new_case; echo mine > "$MAIN/touched"; merge_and_install 7
[ "$status" -ne 0 ] || fail "a conflicting edit exited 0"
[ "$(cat "$MAIN/touched")" = mine ] || fail "it changed a conflicting edit"
[ ! -s "$GH/setups" ] || fail "it installed an old checkout"
says "Done: #7 is merged." "a conflicting edit"
says "Left: the install and the report" "a conflicting edit"
git -C "$MAIN" checkout --quiet touched
merge_and_install 7
[ "$status" -eq 0 ] || fail "the second run exited $status"
[ "$(merges)" = 1 ] || fail "the second run merged again"
expect_installed "the second run"
says "On main: lint: success" "the second run"
echo "PASS: a conflicting edit stops the pull and survives, and a second run finishes without a merge"

new_case; touch "$GH/setup-fails"; merge_and_install 7
[ "$status" -ne 0 ] || fail "a failed setup-home.sh exited 0"
says "Left: the install and the report" "a failed setup-home.sh"
echo "PASS: a failed setup-home.sh says what is left"

for conclusion in failure cancelled timed_out; do
  new_case
  run page-tests in_progress | jq -s . > "$GH/runs"
  { run lint completed success; run page-tests completed "$conclusion"; } | jq -s . > "$GH/runs.next"
  touch "$GH/runs-fail"
  merge_and_install 7
  [ "$status" -ne 0 ] || fail "a run on main that ended in $conclusion exited 0"
  expect_installed "a run that ended in $conclusion"
  says "Waiting for: page-tests" "a run that is not over"
  says "On main: lint: success" "a run beside a failed one"
  says "On main: page-tests: $conclusion https://example.com/page-tests" "a failed run"
  echo "PASS: a run on main that ends in $conclusion fails it, after one lost answer from GitHub"
done

new_case; echo '[]' > "$GH/runs"; run lint completed failure | jq -s . > "$GH/runs.next"; merge_and_install 7
[ "$status" -ne 0 ] || fail "it did not wait for a run that starts late"
echo "PASS: waits for a run that starts late"

new_case; echo '[]' > "$GH/runs"; merge_and_install 7
[ "$status" -eq 0 ] || fail "no run on main exited $status"
says "started no workflow run on main" "no run on main"
echo "PASS: no run on main is not an error"

new_case; run lint queued | jq -s . > "$GH/runs"; merge_and_install 7
[ "$status" -ne 0 ] || fail "a run that never ends exited 0"
says "gave up after 10 minutes of waiting for: lint" "a run that never ends"
says "Done: #7 is merged and installed." "a run that never ends"
[ "$(awk '{s += $1} END {print s}' "$GH/sleeps")" = 600 ] || fail "it did not wait 10 minutes"
echo "PASS: stops after 10 minutes of waiting and says so"
