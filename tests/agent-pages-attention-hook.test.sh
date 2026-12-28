#!/usr/bin/env bash
set -euo pipefail

hook="$(cd "$(dirname "${BASH_SOURCE[0]}")/../claude/hooks" && pwd)/agent-pages-attention.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# A stub records what the hook would send, and `sleeps` makes the server hang.
mkdir -p "$tmp/bin" "$tmp/home"
cat > "$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/args"
while (($#)); do [[ "$1" == --config ]] && cat "$2" >> "$STUB_DIR/config"; shift; done
body=$(cat)
[[ ! -e "$STUB_DIR/sleeps" ]] || sleep 3
echo "$body" >> "$STUB_DIR/sent"
[[ ! -e "$STUB_DIR/fails" ]] || exit 28
STUB
chmod +x "$tmp/bin/curl"
export PATH="$tmp/bin:$PATH" STUB_DIR="$tmp" AGENT_PAGES_HOME="$tmp/home"
export HC_TERMINAL_ID=t7 REX_BLOCK='' CLAUDE_CODE_ENTRYPOINT=cli

fail() {
  echo "FAIL: $1" >&2
  cat "$tmp/sent" "$tmp/out" >&2 2>/dev/null || true
  exit 1
}

call() { jq -cn --arg c "$1" '{session_id: "s1", cwd: "/projects/shop", tool_name: "Bash", tool_input: {command: $c}}'; }

run_hook() {
  local code=0
  bash "$hook" "$1" <<<"$2" > "$tmp/out" 2>&1 || code=$?
  [[ "$code" == 0 ]] || fail "$1 ended with $code"
  [[ ! -s "$tmp/out" ]] || fail "$1 printed something, which Claude Code could read as a decision"
}

sent() { [[ -e "$tmp/sent" ]] && wc -l < "$tmp/sent" | tr -d ' ' || echo 0; }

wait_sent() {
  for _ in {1..100}; do
    [[ "$(sent)" != "$1" ]] || return 0
    sleep 0.05
  done
  fail "expected $1 messages, got $(sent)"
}

run_hook set "$(call 'make deploy')"
sleep 0.3
[[ "$(sent)" == 0 && ! -e "$tmp/args" ]] || fail "sent something although no server ever ran"
echo "PASS: does nothing without a server"

echo '{"port": 1234, "token": "t0ken"}' > "$tmp/home/server.json"
run_hook clear "$(call 'ls')"
sleep 0.3
[[ ! -e "$tmp/args" ]] || fail "sent a clear for a tool call that asked nothing"
echo "PASS: sends nothing for a tool call that asked nothing"

run_hook set "$(call 'make deploy')"
wait_sent 1
jq -e '.action == "set" and .kind == "permission" and .tool == "Bash" and .summary == "make deploy"
  and .cwd == "/projects/shop" and .agentPane == {host: "herdr", id: "t7"}' "$tmp/sent" >/dev/null || fail "wrong message"
id=$(jq -r .id "$tmp/sent")
grep -q 'http://127.0.0.1:1234/t0ken/api/attention' "$tmp/config" || fail "wrong address"
! grep -q t0ken "$tmp/args" || fail "the token is in the arguments"
echo "PASS: reports a request, and keeps the token out of the arguments"

run_hook clear "$(call 'another tool of the session')"
sleep 0.3
[[ "$(sent)" == 1 ]] || fail "another tool cleared the request"
run_hook clear "$(call 'make deploy')"
wait_sent 2
jq -se --arg id "$id" '.[1] == {id: $id, action: "clear"}' "$tmp/sent" >/dev/null || fail "wrong clear"
echo "PASS: only the tool that asked clears its request"

run_hook set "$(call one)"
run_hook set "$(call two)"
wait_sent 4
run_hook clear-all '{"session_id": "other"}'
sleep 0.3
[[ "$(sent)" == 4 ]] || fail "another session cleared the requests"
run_hook clear-all '{"session_id": "s1"}'
wait_sent 6
echo "PASS: the end of a turn clears every request of its session"

CLAUDE_CODE_ENTRYPOINT=sdk-cli run_hook set "$(call one)"
sleep 0.3
[[ "$(sent)" == 6 ]] || fail "reported a request of claude -p"
echo "PASS: stays quiet in claude -p"

rm "$tmp/sent"
touch "$tmp/sleeps" "$tmp/fails"
run_hook set "$(call quick)"
for _ in {1..100}; do compgen -G "$tmp/home/attention/*" >/dev/null && break; sleep 0.02; done
rm "$tmp"/home/attention/* "$tmp/sleeps"
wait_sent 2
rm "$tmp/fails"
jq -se '.[0].action == "set" and .[1] == {id: .[0].id, action: "clear"}' "$tmp/sent" >/dev/null || fail "an early answer left the request"
echo "PASS: an answer that comes while the request is on its way still clears it, also when the request fails"

touch "$tmp/sleeps"
SECONDS=0
run_hook set "$(call slow)"
((SECONDS < 2)) || fail "waited for the server"
run_hook set 'not json'
echo "PASS: does not wait for a server that hangs, and survives damaged input"
