# shellcheck shell=bash

if ! command -v gitleaks > /dev/null; then
  echo "gitleaks not found; install it with 'bash setup-home.sh'" >&2
  exit 1
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root" || exit

gitleaks_config="$repo_root/.gitleaks.toml"
# The private file is git-ignored, so a worktree seldom has one. Git lists the main checkout first.
# Its relative extend.path resolves from the current directory, so it extends the worktree's .gitleaks.toml.
main_checkout="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
for checkout in "$repo_root" "$main_checkout"; do
  if [ -f "$checkout/.gitleaks.private.toml" ]; then
    gitleaks_config="$checkout/.gitleaks.private.toml"
    break
  fi
done

run_gitleaks() {
  local mode="$1"
  shift
  gitleaks "$mode" "$@" --config "$gitleaks_config" --redact --no-banner --verbose
}
