# shellcheck shell=bash

if ! command -v gitleaks > /dev/null; then
  echo "gitleaks not found; install it with 'bash setup-home.sh'" >&2
  exit 1
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root" || exit

gitleaks_config="$repo_root/.gitleaks.toml"
[ -f "$repo_root/.gitleaks.private.toml" ] && gitleaks_config="$repo_root/.gitleaks.private.toml"

run_gitleaks() {
  local mode="$1"
  shift
  gitleaks "$mode" "$@" --config "$gitleaks_config" --redact --no-banner --verbose
}
