#!/usr/bin/env bash
set -euo pipefail

hooks="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.githooks" && pwd)"
tmp="$(realpath "$(mktemp -d)")"
trap 'rm -rf "$tmp"' EXIT

export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.email test@example.com
git config --global user.name test
git config --global init.defaultBranch main

# Without a key the Jev check skips itself, so no test asks the network.
mkdir "$tmp/bin"
printf '#!/bin/sh\nexit 1\n' > "$tmp/bin/secret"
chmod +x "$tmp/bin/secret"
export PATH="$tmp/bin:$PATH"

fail() {
  echo "FAIL: $1" >&2
  echo "$output" >&2
  exit 1
}

run() {
  status=0
  output="$("$@" 2>&1)" || status=$?
}

blocked_by() {
  local rule="$1" what="$2"
  shift 2
  run "$@"
  [ "$status" -ne 0 ] || fail "$what went through"
  grep -q "RuleID: *$rule" <<< "$output" || fail "$what was not stopped by the rule $rule"
}

passes() {
  local what="$1"
  shift
  run "$@"
  [ "$status" -eq 0 ] || fail "$what was stopped"
}

rule() { printf '[[rules]]\nid = "%s"\nregex = "%s"\n' "$1" "$2"; }

stage() {
  echo "$1" > file
  git add file
}

git init --quiet --bare "$tmp/origin.git"
git init --quiet "$tmp/main"
cd "$tmp/main"
git remote add origin "$tmp/origin.git"
{ printf '[extend]\nuseDefault = true\n'; rule committed plumwhistle; } > .gitleaks.toml
echo .gitleaks.private.toml > .gitignore
git add .
git commit --quiet -m init
git push --quiet origin main
git config core.hooksPath "$hooks"
git worktree add --quiet -b feature "$tmp/worktree"
cd "$tmp/worktree"

stage quincemarble
passes "a private term without a private file" git commit -m "add quincemarble"
passes "its push" git push origin feature
stage plumwhistle
blocked_by committed "a committed rule without a private file" git commit -m change
echo "PASS: without a private file only the committed rules count"

{ printf '[extend]\npath = ".gitleaks.toml"\n'; rule private quincemarble; } > "$tmp/main/.gitleaks.private.toml"

stage "quincemarble again"
blocked_by private "a private term in a commit from a worktree" git commit -m change
stage clean
blocked_by private "a private term in a commit message from a worktree" git commit -m "add quincemarble"
passes "a clean commit from a worktree" git commit -m change
passes "a clean push from a worktree" git push origin feature
echo "PASS: a commit from a worktree meets the private rules of the main checkout"

stage "quincemarble again"
git commit --quiet --no-verify -m change
blocked_by private "a private term in a push from a worktree" git push origin feature
git reset --quiet --hard origin/feature
git commit --quiet --no-verify --allow-empty -m "add quincemarble"
blocked_by private "a private term in a pushed message from a worktree" git push origin feature
git reset --quiet --hard origin/feature
echo "PASS: a push from a worktree meets the private rules of the main checkout"

rule branch figlantern >> .gitleaks.toml
stage figlantern
blocked_by branch "a rule that only the worktree commits" git commit -m change
echo "PASS: the private rules extend the .gitleaks.toml of the worktree"

rule own pearthimble > .gitleaks.private.toml
stage pearthimble
blocked_by own "a term in the private file of the worktree" git commit -m change
echo "PASS: a private file in the worktree comes first"
