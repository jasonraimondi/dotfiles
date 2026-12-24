#!/usr/bin/env bash
set -euo pipefail

# agy reads a hook's stdout as JSON, so a failure anywhere still prints this.
trap 'echo "{}"; exit 0' EXIT

[[ -n "${HC_TERMINAL_ID:-}" && -z "${HERDR_TAB_TITLE_CHILD:-}" ]] || exit 0

# agy runs this before every model call, in subagents too. Only the first call
# of a turn in the user's own conversation carries a prompt that names the tab.
request="$(jq -c '
  select(.invocationNum == 0 and .conversationId == (.rootConversationId // .conversationId))
  | select((.conversationId // "") != "" and (.lastUserInput // "") != "")
  | {session_id: .conversationId, prompt: .lastUserInput}')"
[[ -n "$request" ]] || exit 0

# In the background, so that a slow Herdr does not hold up the model call.
bash "$HOME/.claude/hooks/herdr-tab-title.sh" <<<"$request" >/dev/null 2>&1 &
