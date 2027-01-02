#!/usr/bin/env bash
set -euo pipefail

if [[ $# -eq 0 ]]; then
  for repository in dotfiles agent-pages; do
    echo "== $repository"
    "$BASH" "${BASH_SOURCE[0]}" "$repository"
  done
  exit
fi
repository=$1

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
export PATH="$tmp/bin:$PATH" GH="$tmp/gh" HOME="$tmp/home" DOTFILES="$tmp/dotfiles"
mkdir "$HOME"
case "$repository" in
  dotfiles) export MAIN="$DOTFILES" ;;
  agent-pages) export MAIN="$HOME/Code/jason/agent-pages" ;;
esac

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
  "pr view")
    [ ! -e "$GH/unreadable" ] || { echo "HTTP 502" >&2; exit 1; }
    jq -r "$filter" "$GH/pr"
    [ ! -e "$GH/judged-late" ] || set_pr '.mergeable = "MERGEABLE"'
    ;;
  "api --include")
    [ ! -e "$GH/no-date" ] || { printf 'HTTP/2.0 200 OK\r\n\r\n{}\n'; exit 0; }
    printf 'HTTP/2.0 200 OK\r\nDate: %s\r\n\r\n{}\n' "$(jq -r 'strftime("%a, %d %b %Y %H:%M:%S GMT")' "$GH/clock")"
    ;;
  "pr checks")
    [ ! -e "$GH/checks-unreadable" ] || { echo "HTTP 502" >&2; exit 1; }
    [ -s "$GH/checks" ] || { echo "no checks reported on the 'feature' branch" >&2; exit 1; }
    jq -r "$filter" "$GH/checks"
    [ ! -e "$GH/moves" ] || set_pr '.headRefOid = "2222222moved"'
    ;;
  "pr ready")
    [ ! -e "$GH/ready-fails" ] || exit 1
    set_pr '.isDraft = false'
    ;;
  "pr merge")
    [ "$(jq -r .isDraft "$GH/pr")" = false ] || { echo "it is a draft" >&2; exit 1; }
    head="$(jq -r .headRefOid "$GH/pr")"
    [ "${pinned:-$head}" = "$head" ] || { echo "Head branch was modified" >&2; exit 1; }
    if [ -e "$GH/merge-fails" ]; then
      case "$(cat "$GH/merge-fails")" in
        unreadable) touch "$GH/unreadable" ;;
        merged-elsewhere) set_pr '.state = "MERGED" | .headRefOid = "another" | .mergeCommit = {oid: "x"}' ;;
      esac
      echo "HTTP 502" >&2
      exit 1
    fi
    cd "$GH/clone"
    git merge --quiet --no-ff -m "Merge pull request #7" origin/feature
    [ -e "$GH/main-lags" ] || git push --quiet origin main
    set_pr --arg oid "$(git rev-parse HEAD)" '.state = "MERGED" | .mergeCommit = {oid: $oid}'
    [ ! -e "$GH/reply-lost" ] || { rm "$GH/reply-lost"; echo "connection reset" >&2; exit 1; }
    ;;
  "run list")
    case "$* " in *" --branch main "*) ;; *) echo "runs of any branch" >&2; exit 1 ;; esac
    case "$* " in *" --event push "*) ;; *) echo "runs of any event" >&2; exit 1 ;; esac
    case "$*" in *"--commit $(jq -r .mergeCommit.oid "$GH/pr") "*) ;; *) echo "wrong commit" >&2; exit 1 ;; esac
    [ ! -e "$GH/runs-fail" ] || { rm "$GH/runs-fail"; echo "HTTP 502" >&2; exit 1; }
    jq -r "$filter" "$GH/runs"
    [ ! -e "$GH/runs.next" ] || mv "$GH/runs.next" "$GH/runs"
    ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
STUB
cat > "$tmp/bin/sleep" <<'STUB'
#!/usr/bin/env bash
echo "$1" >> "$GH/sleeps"
echo $(($(cat "$GH/clock") + $1)) > "$GH/clock"
for file in pr checks; do
  [ ! -e "$GH/$file.next" ] || mv "$GH/$file.next" "$GH/$file"
done
[ ! -e "$GH/busy" ] || { jq --slurpfile now "$GH/clock" '.updatedAt = ($now[0] | todate)' "$GH/pr" > "$GH/pr.new" && mv "$GH/pr.new" "$GH/pr"; }
STUB
chmod +x "$tmp/bin/"*

check() { jq -n --arg b "$1" --arg n "$2" --arg w "${3-$2}" '{bucket: $b, name: $n, workflow: $w}'; }
run() { jq -n --arg n "$1" --arg s "$2" --arg c "${3:-}" '{workflowName: $n, status: $s, conclusion: $c, url: "https://example.com/\($n)"}'; }
pr() { jq "$@" "$GH/pr" > "$GH/pr.new" && mv "$GH/pr.new" "$GH/pr"; }

new_case() {
  rm -rf "$tmp/origin.git" "$tmp/dotfiles" "$HOME/Code/jason/agent-pages" "$tmp/worktree" "$tmp/script" "$GH"
  mkdir "$GH"
  git init --quiet --bare "$tmp/origin.git"
  git init --quiet "$MAIN"
  cd "$MAIN"
  git remote add origin "$tmp/origin.git"
  if [ "$repository" = agent-pages ]; then
    mkdir agent-pages
    printf '#!/usr/bin/env bash\n[ ! -e "$GH/packages-fail" ] || exit 1\necho "${BASH_SOURCE[0]} $(cat "$(dirname "${BASH_SOURCE[0]}")/../touched") before $(wc -l < "$GH/setups" | tr -d " ") setups" >> "$GH/packages"\n' > agent-pages/install.sh
  fi
  echo old > touched
  echo old > other
  echo ignored > .gitignore
  [ "$repository" = dotfiles ] || git init --quiet "$DOTFILES"
  mkdir "$DOTFILES/bin"
  cp "$script" "$DOTFILES/bin/"
  printf '#!/usr/bin/env bash\n[ ! -e "$GH/setup-fails" ] || exit 1\necho "${BASH_SOURCE[0]} $(cat "$MAIN/touched")${*:+ $*}" >> "$GH/setups"\n' > "$DOTFILES/setup-home.sh"
  for checkout in "$DOTFILES" "$MAIN"; do
    git -C "$checkout" add .
    git -C "$checkout" commit --quiet --allow-empty -m init
  done
  git push --quiet origin main
  git -C "$DOTFILES" worktree add --quiet --detach "$tmp/script"
  git worktree add --quiet -b feature "$tmp/worktree"
  echo new > "$tmp/worktree/touched"
  git -C "$tmp/worktree" commit --quiet -am change
  git -C "$tmp/worktree" push --quiet origin feature
  git clone --quiet "$tmp/origin.git" "$GH/clone"
  before="$(git rev-parse HEAD)"
  head="$(git rev-parse feature)"
  jq -n --arg head "$head" '{state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: $head, mergeable: "MERGEABLE", updatedAt: "2026-01-01T00:00:00Z", mergeCommit: null}' > "$GH/pr"
  { check pass lint; check pass Scanner ""; } | jq -s . > "$GH/checks"
  run lint completed success | jq -s . > "$GH/runs"
  jq -n '"2026-01-01T01:00:00Z" | fromdate' > "$GH/clock"
  touch "$GH/calls" "$GH/setups" "$GH/packages" "$GH/sleeps"
  cd "$tmp"
}

# From a worktree's copy, in a folder outside the repository.
merge_and_install() {
  status=0
  output="$(DOTFILES_HOME="$tmp/script" GH_REPO=someone/else "$BASH" "$tmp/script/bin/merge-and-install" "$@" 2>&1)" || status=$?
}

# The agent pages need the tested commit.
merge_pr() {
  if [ "$repository" = agent-pages ]; then
    merge_and_install agent-pages 7 "$head"
  else
    merge_and_install dotfiles 7
  fi
}

says() { [[ "$output" == *"$1"* ]] || fail "$2: it does not say '$1'"; }

expect_refusal() {
  [ "$status" -ne 0 ] || fail "$1: it exited 0"
  ! grep -Eq '^pr (ready|merge)' "$GH/calls" || fail "$1: it changed the pull request"
  [ ! -s "$GH/setups" ] || fail "$1: it ran setup-home.sh"
  [ ! -s "$GH/packages" ] || fail "$1: it installed packages"
  [ "$(git -C "$MAIN" rev-parse main)" = "$before" ] || fail "$1: it moved main"
  says "$2" "$1"
  echo "PASS: refuses $1"
}

expect_installed() {
  [ "$(cat "$GH/packages")" = "$packages" ] || fail "$1: the packages of the agent pages were not installed once, from their updated main checkout and before setup-home.sh, or the dotfiles installed some"
  [ "$(cat "$GH/setups")" = "$DOTFILES/setup-home.sh new$skills_only" ] || fail "$1: setup-home.sh of the main checkout of the dotfiles did not run once, after the update"
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$(jq -r .mergeCommit.oid "$GH/pr")" ] || fail "$1: main is not at the merge"
}

skills_only=""
packages=""
report_left=" and the report of the runs on main"
if [ "$repository" = agent-pages ]; then
  skills_only=" -s"
  report_left=""
  packages="$MAIN/agent-pages/install.sh new before 0 setups"
fi

merges() { grep -c '^pr merge' "$GH/calls" || true; }

for args in "" "7" "$repository" "7 8" "7 $repository" "$repository abc" "$repository 0" "$repository -7" "$repository 7 --force" "$repository 7 abc123" "$repository 7 main" "$repository 7 abc1234 8" "notes 7" "someone/$repository 7" "https://github.com/someone/else/pull/7"; do
  new_case
  # shellcheck disable=SC2086
  merge_and_install $args
  expect_refusal "the arguments '$args'" "Usage: merge-and-install dotfiles|agent-pages PR_NUMBER"
  [ ! -s "$GH/calls" ] || fail "it called gh with the arguments '$args'"
  [ "$args" != 7 ] || says "name one: merge-and-install dotfiles 7, or merge-and-install agent-pages 7 TESTED_COMMIT" "a number alone"
done

new_case; merge_and_install "$repository" 7 ""
expect_refusal "an empty tested commit" "Usage: merge-and-install"

if [ "$repository" = agent-pages ]; then
  new_case; mv "$MAIN" "$tmp/elsewhere"; merge_pr
  [ "$status" -ne 0 ] || fail "a missing checkout exited 0"
  [ ! -s "$GH/calls" ] || fail "it called gh without a checkout of the agent pages"
  says "there is no checkout of the agent pages at $MAIN; nothing was merged" "a missing checkout"
  rm -rf "$tmp/elsewhere"
  echo "PASS: refuses a missing checkout of the agent pages"

  new_case; merge_and_install agent-pages 7
  expect_refusal "the agent pages without a tested commit" "name the commit that they passed on: merge-and-install agent-pages 7 TESTED_COMMIT"
  [ ! -s "$GH/calls" ] || fail "it called gh for the agent pages without a tested commit"
fi

new_case; pr '.state = "CLOSED"'; merge_pr
expect_refusal "a closed pull request" "#7 is CLOSED"
new_case; pr '.baseRefName = "stack"'; merge_pr
expect_refusal "another base branch" "#7 targets stack, not main"
new_case; pr '.mergeable = "CONFLICTING"'; merge_pr
expect_refusal "a pull request with conflicts" "cannot be merged (CONFLICTING)"
new_case; pr '.mergeable = "UNKNOWN"'; merge_pr
expect_refusal "a pull request that GitHub cannot judge" "cannot be merged (UNKNOWN)"

if [ "$repository" = dotfiles ]; then
  new_case; pr '.updatedAt = "2026-01-01T00:59:55Z"'
  { check pass lint; check pending page-tests; } | jq -s . > "$GH/checks.next"
  merge_pr
  expect_refusal "a check that appears after a push" "page-tests (pending)"
  says "waiting 55s for its checks to appear" "a pull request that just changed"
  new_case; pr '.updatedAt = "2026-01-01T00:59:55Z"'; touch "$GH/busy"; merge_pr
  expect_refusal "a pull request that keeps changing" "keeps changing"

  new_case; : > "$GH/checks"; merge_pr
  expect_refusal "no checks" "no checks"
  new_case; check pass Scanner "" | jq -s . > "$GH/checks"; merge_pr
  expect_refusal "checks from other apps alone" "no workflow of this repository has passed"
  new_case; check skipping lint | jq -s . > "$GH/checks"; merge_pr
  expect_refusal "skipped checks alone" "no workflow of this repository has passed"
  for bucket in pending fail cancel surprise; do
    new_case; pr '.isDraft = true'
    { check "$bucket" page-tests; check pass lint; } | jq -s . > "$GH/checks"
    merge_pr
    expect_refusal "a check in the state $bucket" "page-tests ($bucket)"
  done
else
  for bucket in fail cancel surprise; do
    new_case; pr '.isDraft = true'
    { check "$bucket" page-tests; check pending lint; } | jq -s . > "$GH/checks"
    merge_pr
    expect_refusal "a check in the state $bucket" "a check on #7 failed: page-tests ($bucket); nothing was merged"
  done
  new_case; touch "$GH/checks-unreadable"; merge_pr
  expect_refusal "checks that cannot be read" "the checks on #7 cannot be read: HTTP 502"

  new_case; pr '.updatedAt = "2026-01-01T00:59:55Z"'
  { check pending page-tests; check pass lint; } | jq -s . > "$GH/checks"
  merge_pr
  [ "$status" -eq 0 ] || fail "a check that still runs stopped the agent pages"
  expect_installed "a check that still runs"
  says "not waiting for: page-tests" "a check that still runs"
  [ ! -s "$GH/sleeps" ] || fail "it waited for a check that still runs"
  new_case; : > "$GH/checks"; merge_pr
  [ "$status" -eq 0 ] || fail "checks that have not started stopped the agent pages"
  expect_installed "checks that have not started"
  echo "PASS: checks that still run or have not started do not stop the agent pages"
fi

new_case; git -C "$MAIN" checkout --quiet -b elsewhere; merge_pr
expect_refusal "a main checkout on another branch" "is on elsewhere, not main"
new_case; git -C "$MAIN" checkout --quiet --detach; merge_pr
expect_refusal "a main checkout on no branch" "is on a detached commit, not main"
new_case; git -C "$MAIN" commit --quiet --allow-empty -m local; before="$(git -C "$MAIN" rev-parse main)"; merge_pr
expect_refusal "local commits on main" "has commits that origin does not have"

new_case; merge_pr
[ "$status" -eq 0 ] || fail "a clean merge exited $status"
grep -qx "pr merge 7 --merge --match-head-commit $head" "$GH/calls" || fail "the merge is not pinned to the checked commit"
! grep -q '^pr ready' "$GH/calls" || fail "it marked a pull request ready that was no draft"
expect_installed "a clean merge"
[ "$repository" = agent-pages ] || says "On main: lint: success" "a clean merge"
echo "PASS: merges at the checked commit and installs from the main checkout"

[ ! -s "$GH/sleeps" ] || [ "$(sort -u "$GH/sleeps")" = 10 ] || fail "it waited for the checks of an old pull request"

for length in 40 7; do
  new_case; tested="${head:0:length}"; pr '.isDraft = true'; merge_and_install "$repository" 7 "$tested"
  [ "$status" -eq 0 ] || fail "the tested commit $tested exited $status"
  grep -qx "pr merge 7 --merge --match-head-commit $head" "$GH/calls" || fail "the merge is not pinned to the tested commit"
  expect_installed "the tested commit $tested"
done
echo "PASS: merges the tested commit, given in full or short"

new_case; pr '.isDraft = true'; merge_and_install "$repository" 7 1111111
expect_refusal "a head that is not the tested commit" "the head of #7 is ${head:0:7}, not the tested commit 1111111; nothing was merged"

new_case; pr '.updatedAt = "2026-01-01T00:59:55Z" | .mergeable = "UNKNOWN"'
jq '.headRefOid = "2222222moved"' "$GH/pr" > "$GH/pr.next"
merge_and_install "$repository" 7 "$head"
expect_refusal "a push during the wait, with a tested commit" "the head of #7 is 2222222, not the tested commit ${head:0:7}"

new_case; touch "$GH/moves"; merge_and_install "$repository" 7 "$head"
[ "$status" -ne 0 ] || fail "a head that moved from the tested commit exited 0"
[ "$(jq -r .state "$GH/pr")" = OPEN ] || fail "it merged another commit than the tested one"
[ ! -s "$GH/setups" ] || fail "it installed another commit than the tested one"
echo "PASS: a head that moves from the tested commit after the checks were read is not merged"

new_case; touch "$GH/setup-fails"; merge_and_install "$repository" 7 "$head"
says "To finish, run: merge-and-install $repository 7 $head" "a failed setup-home.sh with a tested commit"
rm "$GH/setup-fails"; : > "$GH/packages"
merge_and_install "$repository" 7 1111111
[ "$status" -ne 0 ] || fail "a pull request merged at another commit exited 0"
says "#7 was merged at ${head:0:7}, not at the tested commit 1111111; nothing was installed" "a pull request merged at another commit"
[[ "$output" != *"To finish"* ]] || fail "it suggests to install a commit that was not tested"
[ ! -s "$GH/setups" ] || fail "it installed a pull request merged at another commit"
merge_and_install "$repository" 7 "$head"
[ "$status" -eq 0 ] || fail "finishing the tested commit exited $status"
[ "$(merges)" = 1 ] || fail "finishing the tested commit merged again"
expect_installed "finishing the tested commit"
echo "PASS: a second run finishes only the tested commit"

if [ "$repository" = dotfiles ]; then
  new_case; pr '.updatedAt = "2026-01-01T00:59:55Z"'
  jq '.headRefOid = "pushed" | .updatedAt = "2026-01-01T01:00:45Z"' "$GH/pr" > "$GH/pr.next"
  merge_pr
  [ "$status" -eq 0 ] || fail "a push during the wait exited $status"
  [ "$(head -n 2 "$GH/sleeps" | tr '\n' ' ')" = "55 50 " ] || fail "it did not wait again after a push"
  grep -q -- '--match-head-commit pushed$' "$GH/calls" || fail "it did not read the pull request again after the wait"
  echo "PASS: a push during the wait starts it again"
fi

new_case; pr '.mergeable = "UNKNOWN"'; touch "$GH/judged-late"; merge_pr
[ "$status" -eq 0 ] || fail "it did not ask again whether the pull request can be merged"
expect_installed "a pull request that GitHub judges late"
echo "PASS: asks again until GitHub knows whether it can be merged"

new_case; touch "$GH/reply-lost"; merge_pr
[ "$status" -eq 0 ] || fail "a lost reply to a merge exited $status"
[ "$(merges)" = 1 ] || fail "it merged again after a lost reply"
expect_installed "a lost reply"
echo "PASS: goes on when only the reply to the merge was lost"

for after in same unreadable merged-elsewhere; do
  new_case; echo "$after" > "$GH/merge-fails"; merge_pr
  [ "$status" -ne 0 ] || fail "a merge that is not confirmed ($after) exited 0"
  [ ! -s "$GH/setups" ] || fail "it installed a merge that is not confirmed ($after)"
  says "is not confirmed" "a merge that failed ($after)"
  says "look at the pull request before you run this again" "a merge that failed ($after)"
  echo "PASS: a merge that is not confirmed ($after) stops it"
done

new_case; touch "$GH/main-lags"; merge_pr
[ "$status" -ne 0 ] || fail "it accepted a main without the merge"
[ ! -s "$GH/setups" ] || fail "it installed a main without the merge"
says "origin/main does not have" "a main without the merge"
echo "PASS: does not install a main that lacks the merge"

new_case; pr '.isDraft = true'
{ check pass lint; check skipping Alerts ""; } | jq -s . > "$GH/checks"
merge_pr
[ "$status" -eq 0 ] || fail "a draft with a skipped check exited $status"
[ "$repository" = agent-pages ] || says "Skipped check, not counted as a pass: Alerts" "a skipped check"
expect_installed "a draft"
echo "PASS: marks a draft ready, and a skipped check beside a passed one does not stop it"

new_case; pr '.isDraft = true'; touch "$GH/moves"; merge_pr
[ "$status" -ne 0 ] || fail "a moved head exited 0"
[ "$(jq -r .state "$GH/pr")" = OPEN ] || fail "it merged a commit whose checks it did not read"
[ ! -s "$GH/setups" ] || fail "it installed without a merge"
says "nothing was merged (#7 is marked ready)" "a moved head"
needs="a review and an approval"
[ "$repository" = dotfiles ] || needs="local tests of its own"
says "moved from ${head:0:7} to 2222222, which needs $needs" "a moved head"
[[ "$output" != *"run"*"merge-and-install $repository 7"* && "$output" != *"run this again"* ]] || fail "it suggests another run after the head moved"
echo "PASS: a head that moves after the checks were read is not merged"

new_case; echo mine > "$MAIN/other"; merge_pr
[ "$status" -eq 0 ] || fail "an unrelated edit stopped it"
[ "$(cat "$MAIN/other")" = mine ] || fail "it lost an unrelated edit"
expect_installed "an unrelated edit"
echo "PASS: an unrelated uncommitted edit survives"

new_case; echo mine > "$MAIN/touched"; merge_pr
[ "$status" -ne 0 ] || fail "a conflicting edit exited 0"
[ "$(cat "$MAIN/touched")" = mine ] || fail "it changed a conflicting edit"
[ ! -s "$GH/setups" ] || fail "it installed an old checkout"
says "Done: #7 is merged." "a conflicting edit"
says "Left: the install$report_left. To finish" "a conflicting edit"
git -C "$MAIN" checkout --quiet touched
merge_pr
[ "$status" -eq 0 ] || fail "the second run exited $status"
[ "$(merges)" = 1 ] || fail "the second run merged again"
expect_installed "the second run"
[ "$repository" = agent-pages ] || says "On main: lint: success" "the second run"
echo "PASS: a conflicting edit stops the pull and survives, and a second run finishes without a merge"

new_case
echo theirs > "$tmp/worktree/ignored"
git -C "$tmp/worktree" add -f ignored
git -C "$tmp/worktree" commit --quiet -m "track an ignored path"
git -C "$tmp/worktree" push --quiet origin feature
git -C "$GH/clone" fetch --quiet
echo mine > "$MAIN/ignored"
merge_pr
[ "$status" -ne 0 ] || fail "an ignored file in the way exited 0"
[ "$(cat "$MAIN/ignored")" = mine ] || fail "it overwrote an ignored file"
[ ! -s "$GH/setups" ] || fail "it installed an old checkout"
echo "PASS: an ignored file that the pull request adds stops the pull and survives"

new_case; touch "$GH/setup-fails"; merge_pr
[ "$status" -ne 0 ] || fail "a failed setup-home.sh exited 0"
says "Left: the install$report_left. To finish" "a failed setup-home.sh"
echo "PASS: a failed setup-home.sh says what is left"

if [ "$repository" = agent-pages ]; then
  new_case; touch "$GH/packages-fail"; merge_pr
  [ "$status" -ne 0 ] || fail "a failed install of the packages exited 0"
  [ ! -s "$GH/setups" ] || fail "it ran setup-home.sh after a failed install of the packages"
  says "#7 is merged and $MAIN is updated, but the packages of the agent pages are not installed and setup-home.sh did not run" "a failed install of the packages"
  says "To finish, run: merge-and-install $repository 7" "a failed install of the packages"
  rm "$GH/packages-fail"
  merge_pr
  [ "$status" -eq 0 ] || fail "the run after a failed install of the packages exited $status"
  [ "$(merges)" = 1 ] || fail "the run after a failed install of the packages merged again"
  expect_installed "the run after a failed install of the packages"
  echo "PASS: a failed install of the packages says what is merged and what is not installed, and a second run finishes"
fi

if [ "$repository" = dotfiles ]; then
  for conclusion in failure cancelled timed_out; do
    new_case
    run page-tests in_progress | jq -s . > "$GH/runs"
    { run lint completed success; run page-tests completed "$conclusion"; } | jq -s . > "$GH/runs.next"
    touch "$GH/runs-fail"
    merge_pr
    [ "$status" -ne 0 ] || fail "a run on main that ended in $conclusion exited 0"
    expect_installed "a run that ended in $conclusion"
    says "Waiting for: page-tests" "a run that is not over"
    says "On main: lint: success" "a run beside a failed one"
    says "On main: page-tests: $conclusion https://example.com/page-tests" "a failed run"
    echo "PASS: a run on main that ends in $conclusion fails it, after one lost answer from GitHub"
  done

  new_case; { run lint completed neutral; run other completed skipped; } | jq -s . > "$GH/runs"; merge_pr
  [ "$status" -eq 0 ] || fail "neutral and skipped runs on main exited $status"
  says "On main: lint: neutral" "a neutral run"
  echo "PASS: neutral and skipped runs on main do not fail it"

  new_case; echo '[]' > "$GH/runs"; run lint completed failure | jq -s . > "$GH/runs.next"; merge_pr
  [ "$status" -ne 0 ] || fail "it did not wait for a run that starts late"
  echo "PASS: waits for a run that starts late"

  new_case; echo '[]' > "$GH/runs"; merge_pr
  [ "$status" -eq 0 ] || fail "no run on main exited $status"
  says "started no workflow run on main" "no run on main"
  echo "PASS: no run on main is not an error"

  new_case; run lint queued | jq -s . > "$GH/runs"; merge_pr
  [ "$status" -ne 0 ] || fail "a run that never ends exited 0"
  says "gave up after 20 minutes of waiting for: lint" "a run that never ends"
  says "Done: #7 is merged and installed." "a run that never ends"
  [ "$(awk '{s += $1} END {print s}' "$GH/sleeps")" = 1200 ] || fail "it did not wait 20 minutes"
  echo "PASS: stops after 20 minutes of waiting and says so"

  new_case; touch "$GH/no-date"; merge_pr
  expect_refusal "an answer from GitHub without a time" "GitHub gave no time"
  [ ! -s "$GH/sleeps" ] || fail "it slept without knowing the time"
else
  new_case; run page-tests in_progress | jq -s . > "$GH/runs"; merge_pr
  [ "$status" -eq 0 ] || fail "a run on main that is not over stopped the agent pages"
  expect_installed "a run on main that is not over"
  says "GitHub still tests main; to see the result, run: gh run list -R jasonraimondi/agent-pages --branch main --commit $(jq -r .mergeCommit.oid "$GH/pr")" "a run on main that is not over"
  ! grep -q '^run list' "$GH/calls" || fail "it looked at the runs on main"
  [ ! -s "$GH/sleeps" ] || fail "it waited for the runs on main"
  echo "PASS: does not wait for the runs on main of the agent pages, and says how to look"
fi

new_case; pr '.isDraft = true'; touch "$GH/ready-fails"; merge_pr
[ "$status" -ne 0 ] || fail "a draft that cannot be marked ready exited 0"
[ "$(merges)" = 0 ] || fail "it merged a draft that cannot be marked ready"
says "could not be marked ready; nothing was merged" "a draft that cannot be marked ready"
echo "PASS: says so when a draft cannot be marked ready"
