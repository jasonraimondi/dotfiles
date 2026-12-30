#!/usr/bin/env bash
set -euo pipefail

# Installs the packages that the agent pages need when they run, unless they are all there.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

source "$here/node.sh"

exit_unless_missing() {
  local said status=0
  said="$("$node" "$here/guard.mts" 2>&1)" || status=$?
  if [ "$status" = 78 ]; then return; fi
  if [ "$status" != 0 ]; then echo "$said" >&2; fi
  exit "$status"
}

exit_unless_missing
cd "$here/.."
PATH="$(dirname "$(command -v "$node")"):$PATH"

# One install at a time. The lock is on the open folder, which npm inherits, so
# it also holds while an npm lives on after a kill of this script, and no longer.
exec 9< "$here"
perl -MFcntl=:flock -e '
  exit if flock(STDIN, LOCK_EX | LOCK_NB);
  print STDERR "Waiting for another install in this checkout\n";
  flock(STDIN, LOCK_EX) or die "cannot lock: $!\n";
' <&9
exit_unless_missing

# npm takes a package that it unpacked halfway for a complete one, so it always
# starts in an empty folder, and only a complete result takes the place of the old one.
stage=node_modules.new
trap 'rm -rf "$stage"' EXIT
rm -rf "$stage"
mkdir "$stage"
cp package.json package-lock.json .npmrc "$stage"
(cd "$stage" && npm ci --omit=dev)
if [ -e node_modules ]; then mv node_modules "$stage/old"; fi
mv "$stage/node_modules" node_modules
"$node" "$here/guard.mts"
