#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
secrets="$repo/zsh/dot-zsh/01-secrets.zsh"
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT

cat >"$sandbox/op" <<'STUB'
#!/usr/bin/env bash
dir="$(dirname "$0")"
printf '%s\n' "$*" >"$dir/op-args"
env | grep -E '=op://(Private|Agents)/dotfiles/[A-Z_]+$' >"$dir/op-refs" || true
STUB
chmod +x "$sandbox/op"
mapfile -t clis < <(grep -oE '^[a-z-]+\(\)' "$secrets" | tr -d '()')
for cli in "${clis[@]}"; do
  printf '#!/usr/bin/env bash\nexit 1\n' >"$sandbox/$cli"
  chmod +x "$sandbox/$cli"
done

fail() { echo "FAIL: $1" >&2; exit 1; }

[[ " ${clis[*]} " == *" linear "* ]] || fail "no wrappers found in $secrets"
! grep -q '^export ' "$secrets" || fail "$secrets exports a variable into every shell"

for shell in "zsh -f" "bash --norc"; do
  for cli in "${clis[@]}"; do
    echo "case: $cli in $shell runs through op run with a 1Password reference"
    rm -f "$sandbox/op-args" "$sandbox/op-refs"
    PATH="$sandbox:$PATH" $shell -c "source '$secrets'; $cli some args" || true
    [[ -f "$sandbox/op-args" ]] || fail "$cli in $shell did not call op"
    [[ "$(cat "$sandbox/op-args")" == "run --account raimondi.1password.com -- $cli some args" ]] ||
      fail "$cli in $shell called: op $(cat "$sandbox/op-args")"
    [[ -s "$sandbox/op-refs" ]] || fail "$cli in $shell passed op no reference"
  done
done

echo "secrets: all cases passed"
