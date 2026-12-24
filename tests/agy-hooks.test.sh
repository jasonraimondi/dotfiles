#!/usr/bin/env bash
set -euo pipefail

hooks="$(cd "$(dirname "${BASH_SOURCE[0]}")/../agy/hooks" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# The host this test runs in must not answer for the stubs.
unset HC_TERMINAL_ID REX_BLOCK HERDR_TAB_TITLE_CHILD
export HOME="$tmp/home" AI_NOTEBOOK_PATH="$tmp/notebook"
mkdir -p "$HOME/.claude/hooks" "$tmp/bin" "$tmp/empty"
export PATH="$tmp/bin:$PATH"
bash="$(command -v bash)"

fail() {
  echo "FAIL: $1" >&2
  echo "${output:-}" >&2
  exit 1
}

# Every run must exit 0 and print one JSON object, or agy drops the result.
run_hook() {
  local hook=$1 input=$2
  shift 2
  output="$(env "$@" "$bash" "$hooks/$hook" <<<"$input" 2>/dev/null)" || fail "$hook exited nonzero"
  jq -es 'length == 1 and (.[0] | type == "object")' <<<"$output" >/dev/null || fail "$hook did not print one JSON object"
}

expect_empty() { [[ "$output" == '{}' ]] || fail "$1"; }

# --- topic-page-stop.sh

mkdir -p "$AI_NOTEBOOK_PATH/topics/demo"
page="$AI_NOTEBOOK_PATH/topics/demo/demo.md"
handoff="$AI_NOTEBOOK_PATH/topics/demo/2026-01-01-0900-handoff-demo.md"
echo page > "$page"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

transcript() {
  local tool=$1 args=$2
  jq -cn --arg t "$started" '{type: "USER_INPUT", created_at: $t, content: "go"}' > "$tmp/t.jsonl"
  jq -cn --arg t "$started" --arg tool "$tool" --argjson args "$args" \
    '{type: "PLANNER_RESPONSE", created_at: $t, tool_calls: [{name: $tool, args: $args}]}' >> "$tmp/t.jsonl"
}

stop_input() {
  jq -cn --arg p "$tmp/t.jsonl" --argjson extra "${1:-null}" '{
    conversationId: "c1", rootConversationId: "c1", transcriptPath: $p, executionNum: 0,
    terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true } + $extra'
}

expect_continue() {
  [[ "$(jq -r .decision <<<"$output")" == continue ]] || fail "$1"
  [[ "$(jq -r .reason <<<"$output")" == *topics/demo/demo.md* ]] || fail "the reason does not name the topic page"
}

touch -t 202001010000 "$page"
transcript read_file "$(jq -cn --arg f "$handoff" '{Path: $f}')"
run_hook topic-page-stop.sh "$(stop_input)"
expect_continue "no continue after reading a handoff with a stale page"
echo "PASS: continues when a handoff was read and the page did not change"

transcript read_file "$(jq -cn --arg f "$handoff" '{Path: ($f | tojson)}')"
run_hook topic-page-stop.sh "$(stop_input)"
expect_continue "no continue for an argument held as a JSON string literal"
transcript run_command "$(jq -cn --arg c "sed -n '1,40p' \"$handoff\"" '{CommandLine: ($c | tojson)}')"
run_hook topic-page-stop.sh "$(stop_input)"
expect_continue "no continue after reading a handoff through a command"
echo "PASS: reads both transcript forms and commands"

transcript read_file "$(jq -cn --arg f "$handoff" '{Path: $f}')"
sed -i.bak 's/Z"/.123456Z"/' "$tmp/t.jsonl"
grep -q '\.123456Z' "$tmp/t.jsonl" || fail "the transcript has no fractional seconds"
run_hook topic-page-stop.sh "$(stop_input)"
expect_continue "no continue for a start time with fractional seconds"
rm "$page"
run_hook topic-page-stop.sh "$(stop_input)"
expect_continue "no continue when the topic has no page"
touch -t 202001010000 "$page"
echo "PASS: continues for a start time with fractional seconds and for a missing page"

run_hook topic-page-stop.sh "$(stop_input '{"continuationActive": true, "executionNum": 1}')"
expect_empty "continued a turn that it had already continued"
run_hook topic-page-stop.sh "$(stop_input '{"terminationReason": "USER_CANCELED"}')"
expect_empty "continued a turn the user canceled"
run_hook topic-page-stop.sh "$(stop_input '{"rootConversationId": "c0"}')"
expect_empty "held a subagent"
run_hook topic-page-stop.sh "$(stop_input | jq -c 'del(.continuationActive)')"
expect_empty "continued without knowing whether the turn was already continued"
echo "PASS: lets a continued, canceled or subagent turn stop"

run_hook topic-page-stop.sh "$(stop_input)" -u AI_NOTEBOOK_PATH
expect_empty "continued without a notebook"
run_hook topic-page-stop.sh "$(stop_input '{"transcriptPath": "/nonexistent"}')"
expect_empty "continued without a transcript"
run_hook topic-page-stop.sh 'not json'
expect_empty "input that is not JSON was used"
run_hook topic-page-stop.sh "$(stop_input)" PATH="$tmp/empty"
expect_empty "a result was printed without jq"
echo "PASS: prints {} without a notebook, transcript, valid input or jq"

transcript run_command "$(jq -cn --arg c "cat topics/\$(touch $tmp/injected)/handoff.md topics/;touch\${IFS}$tmp/injected;/handoff.md topics/../x-handoff.md" '{CommandLine: $c}')"
run_hook topic-page-stop.sh "$(stop_input)"
expect_empty "a path outside a topic folder was used"
[[ ! -e "$tmp/injected" ]] || fail "text from the transcript ran as a command"
echo "PASS: runs nothing from the transcript"

transcript write_file "$(jq -cn --arg f "$handoff" '{Path: $f, Content: "x"}')"
run_hook topic-page-stop.sh "$(stop_input)"
expect_empty "continued after writing a handoff without reading one"
transcript read_file "$(jq -cn --arg f "$handoff" '{Path: $f}')"
touch "$page"
run_hook topic-page-stop.sh "$(stop_input)"
expect_empty "continued although the page changed"
echo "PASS: stays quiet when no handoff was read or the page changed"

# --- session-context.sh

message() { jq -r '.injectSteps[0].systemMessage.systemMessage' <<<"$output"; }

run_hook session-context.sh '{}'
expect_empty "context outside Herdr and Rex"
echo 'echo "herdr says \"hi\""' > "$HOME/.claude/hooks/herdr-session-context.sh"
printf '#!/bin/sh\necho "rex $*"\n' > "$tmp/bin/rex"
chmod +x "$tmp/bin/rex"
run_hook session-context.sh '{}' HC_TERMINAL_ID=t1
[[ "$(message)" == 'herdr says "hi"' ]] || fail "the Herdr context was not injected"
run_hook session-context.sh '{}' REX_BLOCK=b1
[[ "$(message)" == rex*"session-start --agent agy"* ]] || fail "the Rex context was not injected"
run_hook session-context.sh '{}' HC_TERMINAL_ID=t1 REX_BLOCK=b1
[[ "$(message)" == *herdr*rex* ]] || fail "one of the two contexts is missing"
run_hook session-context.sh '{"conversationId": "c1", "rootConversationId": "c1"}' HC_TERMINAL_ID=t1
[[ "$(message)" == 'herdr says "hi"' ]] || fail "the user's own conversation got no context"
run_hook session-context.sh '{"conversationId": "c1", "rootConversationId": "c0"}' HC_TERMINAL_ID=t1 REX_BLOCK=b1
expect_empty "a subagent was told that it runs in the pane"
echo "PASS: injects the context of the host it runs in, except into a subagent"

printf '#!/bin/sh\nexit 1\n' > "$tmp/bin/rex"
run_hook session-context.sh '{}' REX_BLOCK=b1
expect_empty "context from a rex that failed"
run_hook session-context.sh '{}' HC_TERMINAL_ID=t1 REX_BLOCK=b1
[[ "$(message)" == 'herdr says "hi"'* ]] || fail "a failing rex lost the Herdr context"
rm "$HOME/.claude/hooks/herdr-session-context.sh"
run_hook session-context.sh '{}' HC_TERMINAL_ID=t1
expect_empty "context without the Herdr hook"
run_hook session-context.sh '{}' HC_TERMINAL_ID=t1 PATH="$tmp/empty"
expect_empty "context without any tool"
echo "PASS: prints {} when the host or jq does not answer"

# --- tab-title.sh

title_input() {
  jq -cn --argjson extra "${1:-null}" '{conversationId: "c1", rootConversationId: "c1", invocationNum: 0,
    lastUserInput: "fix \"it\" $(touch '"$tmp"'/injected)"} + $extra'
}
seen="$tmp/seen"
echo "cat > '$seen.part'; mv '$seen.part' '$seen'" > "$HOME/.claude/hooks/herdr-tab-title.sh"

run_hook tab-title.sh "$(title_input)" HC_TERMINAL_ID=t1
expect_empty "the hook printed a result"
for _ in {1..50}; do [[ ! -e "$seen" ]] || break; sleep 0.1; done
[[ "$(jq -r .session_id "$seen")" == c1 ]] || fail "the conversation was not passed on"
[[ "$(jq -r .prompt "$seen")" == "fix \"it\" \$(touch $tmp/injected)" ]] || fail "the prompt changed on the way"
[[ ! -e "$tmp/injected" ]] || fail "text from the prompt ran as a command"
echo "PASS: passes the first prompt of a turn to the Herdr hook"

rm "$seen"
run_hook tab-title.sh "$(title_input '{"invocationNum": 1}')" HC_TERMINAL_ID=t1
run_hook tab-title.sh "$(title_input '{"rootConversationId": "c0"}')" HC_TERMINAL_ID=t1
run_hook tab-title.sh "$(title_input '{"lastUserInput": ""}')" HC_TERMINAL_ID=t1
run_hook tab-title.sh "$(title_input)"
run_hook tab-title.sh "$(title_input)" HC_TERMINAL_ID=t1 HERDR_TAB_TITLE_CHILD=1
run_hook tab-title.sh 'not json' HC_TERMINAL_ID=t1
run_hook tab-title.sh "$(title_input)" HC_TERMINAL_ID=t1 PATH="$tmp/empty"
sleep 0.5
[[ ! -e "$seen" ]] || fail "the tab was named for a call that carries no new prompt, or outside Herdr"
echo "PASS: names no tab for later calls, subagents or outside Herdr"

echo 'sleep 5' > "$HOME/.claude/hooks/herdr-tab-title.sh"
SECONDS=0
run_hook tab-title.sh "$(title_input)" HC_TERMINAL_ID=t1
((SECONDS < 3)) || fail "a slow Herdr held up the model call"
echo "PASS: does not wait for a slow Herdr"
