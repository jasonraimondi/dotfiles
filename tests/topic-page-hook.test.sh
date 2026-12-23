#!/usr/bin/env bash
set -euo pipefail

hook="$(cd "$(dirname "${BASH_SOURCE[0]}")/../claude/hooks" && pwd)/topic-page-stop.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export AI_NOTEBOOK_PATH="$tmp/notebook"
mkdir -p "$AI_NOTEBOOK_PATH/topics/demo"
page="$AI_NOTEBOOK_PATH/topics/demo/demo.md"
handoff="$AI_NOTEBOOK_PATH/topics/demo/2026-01-01-0900-handoff-demo.md"
echo page > "$page"
echo handoff > "$handoff"
started="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"

fail() {
  echo "FAIL: $1" >&2
  echo "$output" >&2
  exit 1
}

transcript() {
  local tool="$1" input="$2"
  jq -cn --arg t "$started" '{type: "user", timestamp: $t, message: {content: "go"}}' > "$tmp/t.jsonl"
  jq -cn --arg t "$started" --arg tool "$tool" --argjson input "$input" \
    '{type: "assistant", timestamp: $t, message: {content: [{type: "tool_use", name: $tool, input: $input}]}}' >> "$tmp/t.jsonl"
}

run_hook() {
  local active="${1:-false}"
  output="$(jq -cn --arg p "$tmp/t.jsonl" --argjson a "$active" '{transcript_path: $p, stop_hook_active: $a}' | bash "$hook")"
}

touch -t 202001010000 "$page"
transcript Read "$(jq -cn --arg f "$handoff" '{file_path: $f}')"
run_hook
[ "$(jq -r .decision <<<"$output")" = block ] || fail "no block after reading a handoff with a stale page"
grep -q "topics/demo/demo.md" <<<"$output" || fail "the reason does not name the topic page"
echo "PASS: blocks when a handoff was read and the page did not change"

transcript Bash "$(jq -cn --arg c "sed -n '1,40p' \"$handoff\"" '{command: $c}')"
run_hook
[ "$(jq -r .decision <<<"$output")" = block ] || fail "no block after reading a handoff through Bash"
echo "PASS: blocks when Bash read the handoff"

run_hook true
[ -z "$output" ] || fail "blocked again while the stop hook is already active"
echo "PASS: stays quiet when the stop hook is already active"

touch "$page"
run_hook
[ -z "$output" ] || fail "blocked although the page changed"
echo "PASS: stays quiet when the page changed"

touch -t 202001010000 "$page"
transcript Write "$(jq -cn --arg f "$handoff" '{file_path: $f, content: "x"}')"
run_hook
[ -z "$output" ] || fail "blocked after writing a handoff without reading one"
echo "PASS: stays quiet when no handoff was read"

transcript Read "$(jq -cn --arg f "$handoff" '{file_path: $f}')"
input="$(jq -cn --arg p "$tmp/t.jsonl" '{transcript_path: $p, stop_hook_active: false}')"
output="$(unset AI_NOTEBOOK_PATH; bash "$hook" <<<"$input")"
[ -z "$output" ] || fail "blocked without a notebook"
echo "PASS: stays quiet when AI_NOTEBOOK_PATH is unset"
