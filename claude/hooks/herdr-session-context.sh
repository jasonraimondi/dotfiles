#!/usr/bin/env bash
set -euo pipefail

[[ -n "${HC_TERMINAL_ID:-}" ]] || exit 0

pane=$(herdr-app ls 2>/dev/null |
  jq -r --arg t "$HC_TERMINAL_ID" '.spaces[].tabs[].terminals[] | select(.terminal == $t) | .pane' 2>/dev/null |
  head -n 1) || true

if [[ -n "$pane" ]]; then
  pane_line="Your pane is $pane. To open a pane beside your own, split it by id: \`herdr-app do pane.split --direction down --pane $pane --argv '[\"cmd\"]'\`."
else
  pane_line="To open a pane beside your own, look up your pane id in \`herdr-app ls\` (the entry with terminal $HC_TERMINAL_ID) and pass it as \`--pane\` to \`herdr-app do pane.split\`."
fi

cat <<EOF
You're running in a Herdr pane (terminal $HC_TERMINAL_ID).
- Terminals: \`hc ls\`, \`hc read <t>\`, \`hc send <t> <text>\`, \`hc wait <t>\`, \`hc kill <t>\`. Start a peer in its own worktree with \`hc run --cwd <worktree> ...\`.
- $pane_line A split or \`terminal.open --place\` without a pane lands beside whichever pane the user has focused, often in another space.
- Load \`hc --skill\` before starting or briefing another agent, and \`herdr-app --skill\` before changing spaces, tabs, focus, zoom or layout.
EOF
