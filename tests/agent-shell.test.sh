#!/usr/bin/env bash
set -euo pipefail

agent_shell="$(cd "$(dirname "${BASH_SOURCE[0]}")/../zsh/dot-zsh" && pwd)/98-agent-shell.zsh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $1" >&2
  echo "$output" >&2
  exit 1
}

run_zsh() {
  { echo "alias b=bower; source '$agent_shell'"; cat; } > "$tmp/script.zsh"
  output="$(env -u AI_AGENT -u CLAUDECODE -u ANTIGRAVITY_CONVERSATION_ID "$@" zsh -f "$tmp/script.zsh" 2>&1)" || true
}

for agent in AI_AGENT=x CLAUDECODE=1 ANTIGRAVITY_CONVERSATION_ID=x; do
  run_zsh "$agent" <<'ZSH'
b() { echo "from the function"; }
b
ZSH
  [ "$output" = "from the function" ] || fail "${agent%=*}: an alias broke a function with the same name"

  run_zsh "$agent" <<'ZSH'
cli="echo one"
$cli two
ZSH
  [ "$output" = "one two" ] || fail "${agent%=*}: a command held in a variable ran as one word"
done
echo "PASS: an agent's shell has no aliases and splits a command held in a variable"

run_zsh CLAUDECODE=1 <<ZSH
source '${agent_shell%/*}/05-functions-gifs.zsh'
gifsicle() { print -rl -- "\$@"; }
bc() { cat; }
gifspeedchange "my cat.gif" 5
ZSH
[[ $output == *$'\nmy cat.gif\n'* ]] || fail "gifspeedchange split a file name with a space, and it edits files in place"
echo "PASS: gifspeedchange edits only the file it is given in an agent's shell"

run_zsh <<'ZSH'
alias b
words="one two"
print -l $words
setopt
ZSH
person="$output"
output="$(printf '%s\n' "alias b=bower" "alias b" 'words="one two"' 'print -l $words' setopt > "$tmp/plain.zsh"; zsh -f "$tmp/plain.zsh" 2>&1)"
[ "$person" = "$output" ] || fail "a person's shell changed: $person"
echo "PASS: a person's shell keeps its aliases and options"
