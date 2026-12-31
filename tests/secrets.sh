#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
secrets="$repo/zsh/dot-zsh/01-secrets.zsh"
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT

cat >"$sandbox/secret" <<'STUB'
#!/usr/bin/env bash
[[ -e "$(dirname "$0")/locked" ]] && exit 1
printf 'value-of-%s\n' "$1"
STUB
mapfile -t clis < <(grep -oE '^[a-z-]+\(\)' "$secrets" | tr -d '()')
for cli in "${clis[@]}"; do
  cat >"$sandbox/$cli" <<'STUB'
#!/usr/bin/env bash
dir="$(dirname "$0")"
printf '%s\n' "$*" >"$dir/cli-args"
env | grep -E '^[A-Z_]+=value-of-' >"$dir/cli-env" || true
STUB
  chmod +x "$sandbox/$cli"
done
chmod +x "$sandbox/secret"

fail() { echo "FAIL: $1" >&2; exit 1; }

[[ " ${clis[*]} " == *" linear "* ]] || fail "no wrappers found in $secrets"
! grep -q '^export ' "$secrets" || fail "$secrets exports a variable into every shell"

for shell in "zsh -f" "bash --norc"; do
  for cli in "${clis[@]}"; do
    echo "case: $cli in $shell gets its key from secret for that one command"
    rm -f "$sandbox/cli-args" "$sandbox/cli-env" "$sandbox/locked"
    leaked="$(PATH="$sandbox:$PATH" $shell -c "source '$secrets'; $cli some args; env | grep -c value-of- || true")"
    [[ "$(cat "$sandbox/cli-args")" == "some args" ]] || fail "$cli in $shell ran with: $(cat "$sandbox/cli-args")"
    grep -qxE '([A-Z_]+)=value-of-\1' "$sandbox/cli-env" || fail "$cli in $shell got no key named for its variable"
    [[ "$leaked" == "0" ]] || fail "$cli in $shell left the key in the shell's environment"

    echo "case: $cli in $shell does not run when secret fails"
    rm -f "$sandbox/cli-args"
    touch "$sandbox/locked"
    ! PATH="$sandbox:$PATH" $shell -c "source '$secrets'; $cli some args" || fail "$cli in $shell exited 0 without a key"
    [[ ! -e "$sandbox/cli-args" ]] || fail "$cli in $shell ran without a key"
  done
done

echo "case: bin/secret reads the Agents vault with the Keychain's service account token"
stubs="$sandbox/stubs"
mkdir "$stubs"
printf '#!/usr/bin/env bash\necho ops_token\n' >"$stubs/security"
cat >"$stubs/op" <<'STUB'
#!/usr/bin/env bash
printf '%s|%s\n' "$OP_SERVICE_ACCOUNT_TOKEN" "$*" >"$(dirname "$0")/op-call"
STUB
chmod +x "$stubs/security" "$stubs/op"
PATH="$stubs:$PATH" "$repo/bin/secret" SOME_KEY
[[ "$(cat "$stubs/op-call")" == "ops_token|read op://Agents/dotfiles/SOME_KEY" ]] || fail "bin/secret called: op $(cat "$stubs/op-call")"

echo "case: bin/secret --touch-id reads the Private vault through the app, with no token of the agents"
cat >"$stubs/op" <<'STUB'
#!/usr/bin/env bash
printf '%s|%s\n' "${OP_SERVICE_ACCOUNT_TOKEN-}${OP_CONNECT_HOST-}${OP_CONNECT_TOKEN-}" "$*" >"$(dirname "$0")/op-call"
STUB
printf '#!/usr/bin/env bash\ntouch "$(dirname "$0")/security-call"\n' >"$stubs/security"
OP_SERVICE_ACCOUNT_TOKEN=inherited OP_CONNECT_HOST=inherited OP_CONNECT_TOKEN=inherited PATH="$stubs:$PATH" "$repo/bin/secret" --touch-id some-item/SOME_KEY
[[ "$(cat "$stubs/op-call")" == "|read --account raimondi.1password.com op://Private/some-item/SOME_KEY" ]] || fail "bin/secret --touch-id called: op $(cat "$stubs/op-call")"
[[ ! -e "$stubs/security-call" ]] || fail "bin/secret --touch-id read the token of the agents from the Keychain"

echo "secrets: all cases passed"
