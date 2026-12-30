#!/usr/bin/env bash
set -euo pipefail

# Runs a CLI of the agent pages, once the packages that it needs are installed.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli="$1"
shift

source "$here/node.sh"
exec "$node" --import "$here/guard.mts" "$here/$cli" "$@"
