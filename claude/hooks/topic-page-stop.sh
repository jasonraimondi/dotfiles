#!/usr/bin/env bash
set -euo pipefail

# A session that picks up a topic's handoff learns things the topic page should
# carry to the next session, so it may not stop until that page has changed.

[[ -n "${AI_NOTEBOOK_PATH:-}" ]] || exit 0

input="$(cat)"
[[ "$(jq -r '.stop_hook_active // false' <<<"$input")" == false ]] || exit 0
transcript="$(jq -r '.transcript_path // empty' <<<"$input")"
[[ -r "$transcript" ]] || exit 0

started="$(jq -n 'first(inputs | .timestamp // empty) | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601' "$transcript")"
[[ -n "$started" ]] || exit 0

slugs="$(jq -r '
    select(.type == "assistant") | .message.content[]? | select(.type == "tool_use")
    | if .name == "Read" then .input.file_path
      elif .name == "Bash" then .input.command
      else empty end' "$transcript" |
  grep -oE 'topics/[A-Za-z0-9._-]+/[^/[:space:]"'"'"']*handoff[^/[:space:]"'"'"']*\.md' |
  cut -d/ -f2 | sort -u)" || true

mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }

stale=()
for slug in $slugs; do
  page="$AI_NOTEBOOK_PATH/topics/$slug/$slug.md"
  [[ -d "$(dirname "$page")" ]] || continue
  if [[ ! -e "$page" ]] || (($(mtime "$page") < started)); then
    stale+=("topics/$slug/$slug.md")
  fi
done
((${#stale[@]})) || exit 0

jq -cn --arg pages "${stale[*]}" '{
  decision: "block",
  reason: "This session read a topic handoff, but the topic page has not changed since the session started: \($pages). Update it through the notebook skill with what this session decided, built and left open, then stop."
}'
