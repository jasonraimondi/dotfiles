#!/usr/bin/env bash
set -euo pipefail

# Runs a CLI of the agent pages with the global Node of this repository, because
# the Node that the current folder pins can be too old to run TypeScript.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli="$1"
shift

node=node
if command -v mise > /dev/null; then
  # From /, mise reads no config of a project. It installs a Node that is missing,
  # and without MISE_ENABLE_TOOLS it looks up every other missing tool on the network.
  node="$(MISE_ENABLE_TOOLS=node MISE_GLOBAL_CONFIG_FILE="$here/../config/mise/config.toml" \
    mise -q -C / exec node -- sh -c 'command -v node')" || node=node
fi
exec "$node" "$here/$cli" "$@"
