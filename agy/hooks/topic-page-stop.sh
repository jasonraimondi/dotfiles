#!/usr/bin/env bash
set -euo pipefail

# The agy form of claude/hooks/topic-page-stop.sh: a session that picks up a
# topic's handoff may not stop until the topic page has changed.

# agy reads a hook's stdout as JSON, so a failure anywhere still prints this.
result='{}'
trap 'printf "%s\n" "$result"; exit 0' EXIT

[[ -n "${AI_NOTEBOOK_PATH:-}" ]] || exit 0

# Only a finished turn of the user's own conversation is held, and only once:
# a turn that this hook continued, or that the user canceled, may stop.
transcript="$(jq -r '
  select(.continuationActive == false and .terminationReason == "NO_TOOL_CALL")
  | select(.conversationId == (.rootConversationId // .conversationId))
  | .transcriptPath // empty')"
[[ -n "$transcript" && -r "$transcript" ]] || exit 0

started="$(jq -n 'first(inputs | .created_at // empty) | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601' "$transcript")"
[[ -n "$started" ]] || exit 0

# transcript.jsonl holds each argument as a JSON string literal, and
# transcript_full.jsonl holds it plain. The match stops at a quote, so it finds
# the path in both.
slugs="$(jq -r '
    select(.type == "PLANNER_RESPONSE") | .tool_calls[]?
    | if .name == "read_file" then .args.Path
      elif .name == "run_command" then .args.CommandLine
      else empty end' "$transcript" |
  grep -oE 'topics/[A-Za-z0-9_-][A-Za-z0-9._-]*/[^/[:space:]"'"'"']*handoff[^/[:space:]"'"'"']*\.md' |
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

result="$(jq -cn --arg pages "${stale[*]}" '{
  decision: "continue",
  reason: "This session read a topic handoff, but the topic page has not changed since the session started: \($pages). Update it through the notebook skill with what this session decided, built and left open, then stop."
}')"
