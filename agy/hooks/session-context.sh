#!/usr/bin/env bash
set -euo pipefail

# agy reads a hook's stdout as JSON, so a failure anywhere still prints this.
result='{}'
trap 'printf "%s\n" "$result"; exit 0' EXIT

# agy starts subagents with this hook too, and they have no pane of their own.
jq -e '.conversationId == (.rootConversationId // .conversationId)' >/dev/null 2>&1 || exit 0

context=
if [[ -n "${HC_TERMINAL_ID:-}" ]]; then
  context="$(bash "$HOME/.claude/hooks/herdr-session-context.sh" 2>/dev/null)" || true
fi
if [[ -n "${REX_BLOCK:-}" ]]; then
  rex="$(command -v rex)" || rex="/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"
  context+="${context:+$'\n\n'}$("$rex" --autostart=false --timeout 2s __internal session-start --agent agy --feature-session-naming=false 2>/dev/null)" || true
fi
[[ -n "$context" ]] || exit 0

result="$(jq -cn --arg context "$context" '{injectSteps: [{systemMessage: {systemMessage: $context}}]}')"
