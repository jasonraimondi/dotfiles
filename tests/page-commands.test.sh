#!/usr/bin/env bash
set -euo pipefail

bin="$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $1" >&2
  echo "$output" >&2
  exit 1
}

run() {
  local name=$1
  shift
  status=0
  output="$(HOME="$tmp" "$bin/$name" "$@" 2>&1)" || status=$?
}

for name in ea-page grill-page ea-helper; do
  rm -rf "$tmp/Code/jason/agent-pages"
  run "$name" wait desk
  [ "$status" -ne 0 ] || fail "$name without a checkout of the agent pages exited 0"
  [[ "$output" == "$name: "*"~/Code/jason/agent-pages is missing"*"git clone https://github.com/jasonraimondi/agent-pages.git ~/Code/jason/agent-pages"* ]] ||
    fail "$name does not say how to get the agent pages"
  echo "PASS: $name says how to get a missing checkout"

  mkdir -p "$tmp/Code/jason/agent-pages/bin"
  printf '#!/usr/bin/env bash\nprintf "<%%s>" "${0##*/}" "$@"\nexit 7\n' > "$tmp/Code/jason/agent-pages/bin/$name"
  chmod +x "$tmp/Code/jason/agent-pages/bin/$name"
  run "$name" wait "a desk" ""
  [ "$status" -eq 7 ] || fail "$name did not pass on the exit status 7, but $status"
  [ "$output" = "<$name><wait><a desk><>" ] || fail "$name did not pass on its arguments"
  echo "PASS: $name runs the command of the checkout"
done
