#!/usr/bin/env bash
set -euo pipefail

[[ -n "${HC_TERMINAL_ID:-}" ]] || exit 0

cat <<EOF
You're running in a Herdr pane (terminal $HC_TERMINAL_ID). Herdr ships its manuals inside its binaries; load the matching one before running either command:
- \`hc --skill\`: start, message, read, wait on, or clean up other agents and terminals (herdr-core).
- \`herdr-app --skill\`: change what the user sees in the Herdr window: spaces, tabs, panes, focus, zoom, layout.
EOF
