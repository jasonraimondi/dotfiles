#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
secrets="$repo/zsh/dot-zsh/01-secrets.zsh"
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT

cat >"$sandbox/op" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >"$(dirname "$0")/op-args"
STUB
chmod +x "$sandbox/op"
mapfile -t clis < <(grep -oE '^[a-z-]+\(\)' "$secrets" | tr -d '()')
for cli in "${clis[@]}"; do
  printf '#!/usr/bin/env bash\nexit 1\n' >"$sandbox/$cli"
  chmod +x "$sandbox/$cli"
done

fail() { echo "FAIL: $1" >&2; exit 1; }

[[ " ${clis[*]} " == *" linear "* ]] || fail "no wrappers found in $secrets"

echo "case 1: every export is a 1Password reference or the account name"
while IFS= read -r line; do
  [[ "$line" =~ ^export\ [A-Z_]+=\'(op://Private/dotfiles/[A-Z_]+|[a-z0-9.-]+\.1password\.com)\'$ ]] ||
    fail "export is not a reference: ${line%%=*}"
done < <(grep '^export ' "$secrets")

for shell in "zsh -f" "bash --norc"; do
  for cli in "${clis[@]}"; do
    echo "case: $cli in $shell runs through op run with the personal account"
    rm -f "$sandbox/op-args"
    PATH="$sandbox:$PATH" $shell -c "source '$secrets'; $cli some args" || true
    [[ -f "$sandbox/op-args" ]] || fail "$cli in $shell did not call op"
    [[ "$(cat "$sandbox/op-args")" == "run --account raimondi.1password.com -- $cli some args" ]] ||
      fail "$cli in $shell called: op $(cat "$sandbox/op-args")"
  done
done

echo "secrets: all cases passed"
