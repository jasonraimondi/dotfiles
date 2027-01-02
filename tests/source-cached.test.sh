#!/usr/bin/env bash
set -euo pipefail

setup="$(cd "$(dirname "${BASH_SOURCE[0]}")/../zsh/dot-zsh" && pwd)/02-setup.zsh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"

install_mise() {
  local version=$1 mtime=$2
  printf '#!/bin/sh\necho run >> "%s/runs"\necho "echo completion %s"\n' "$tmp" "$version" > "$tmp/bin/mise"
  chmod +x "$tmp/bin/mise"
  touch -t "$mtime" "$tmp/bin/mise"
}

assert_shell_prints() {
  local output
  output="$(env -u XDG_CACHE_HOME HOME="$tmp" PATH="$tmp/bin:/usr/bin:/bin" "$(command -v zsh)" -f "$setup" 2>&1)"
  [ "$output" = "$1" ] || { echo "FAIL: $2: $output" >&2; exit 1; }
}

install_mise one 202601010000
assert_shell_prints "completion one" "the first shell does not load the completion"
assert_shell_prints "completion one" "the second shell does not load the cached completion"
[ "$(wc -l < "$tmp/runs")" -eq 1 ] || { echo "FAIL: an unchanged binary ran again" >&2; exit 1; }
echo "PASS: an unchanged binary is not run again"

install_mise two 202602010000
assert_shell_prints "completion two" "a binary replaced in place keeps its old completion"
echo "PASS: a binary replaced in place gets a new completion"

mkdir "$tmp/store"
mv "$tmp/bin/mise" "$tmp/store/old"
install_mise three 202602010000
mv "$tmp/bin/mise" "$tmp/store/new"
ln -s "$tmp/store/new" "$tmp/bin/mise"
assert_shell_prints "completion three" "a link moved to another binary with the same mtime keeps its old completion"
echo "PASS: a link moved to another binary gets a new completion"
