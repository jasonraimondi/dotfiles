#!/usr/bin/env bash
set -euo pipefail

# Tells the agent pages what this session asks permission for, and when it goes on.
# It must not decide the request or hold up the session, so it prints nothing and
# does its work in the background, and it never starts the server.

action="${1:-}"
home="${AGENT_PAGES_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/grill-page}"
server="$home/server.json"
marks="$home/attention"

# `claude -p` runs this hook for a request that nobody can answer.
[[ "${CLAUDE_CODE_ENTRYPOINT:-}" != sdk-cli ]] || exit 0
command -v jq >/dev/null && command -v curl >/dev/null || exit 0
if [[ "$action" == set ]]; then
  [[ -r "$server" ]] || exit 0
else
  # Most tool calls had no request, so they stop here.
  compgen -G "$marks/*" >/dev/null || exit 0
fi

input=$(cat)

post() {
  local url
  url=$(jq -r '"http://127.0.0.1:\(.port)/\(.token)/api/attention"' "$server")
  # The address holds the token, and other users of the machine can read arguments.
  curl --silent --max-time 2 --noproxy '*' --data-binary @- --config <(printf 'url = "%s"\n' "$url")
}

send_clear() { jq -cn --arg id "$1" '{id: $id, action: "clear"}' | post || true; }

clear_mark() {
  [[ -e "$marks/$1" ]] || return 0
  rm -f "$marks/$1"
  send_clear "$1"
}

work() {
  local session call mark
  session=$(jq -r '.session_id // empty | gsub("[^A-Za-z0-9_-]"; "")' <<<"$input")
  [[ -n "$session" ]] || return 0
  # Another tool of the session can finish while this one waits, so a request goes by its tool and input.
  call=$(jq -cS '[.tool_name, .tool_input]' <<<"$input" | cksum | cut -d' ' -f1)
  case "$action" in
    set)
      mkdir -p "$marks"
      # A session that was killed leaves its marks.
      find "$marks" -type f -mtime +1 -delete
      touch "$marks/$session.$call"
      jq -c --arg id "$session.$call" --arg herdr "${HC_TERMINAL_ID:-}" --arg rex "${REX_BLOCK:-}" '{
        id: $id, action: "set", kind: "permission", agent: "claude-code", tool: .tool_name, cwd,
        summary: (.tool_input | (.command? // .file_path? // .url? // tojson) | tostring[:1000]),
        agentPane: (if $herdr != "" then {host: "herdr", id: $herdr} elif $rex != "" then {host: "rex", id: $rex} else null end)
      }' <<<"$input" | post || true
      # An answer can come while the request is still on its way.
      [[ -e "$marks/$session.$call" ]] || send_clear "$session.$call"
      ;;
    clear) clear_mark "$session.$call" ;;
    clear-all)
      for mark in "$marks/$session".*; do clear_mark "${mark##*/}"; done
      ;;
  esac
}

work </dev/null >/dev/null 2>&1 &
disown 2>/dev/null || true
