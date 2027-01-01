#!/usr/bin/env bash

set -euo pipefail

REPO="$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")"
failures=0

fail() {
  echo "  FAIL: $*" >&2
  failures=$((failures + 1))
}

new_dir() {
  realpath "$(mktemp -d)"
}

setup_home() {
  local home=$1 repo=$2
  shift 2
  HOME="$home" AI_NOTEBOOK_PATH="${NOTEBOOK:-}" DOTFILES_NO_LAUNCHD=1 bash "$repo/setup-home.sh" "$@" > "$home.log" 2>&1
}

assert_links_to() {
  local home=$1 rel=$2 expected=$3 resolved
  if [[ ! -L "$home/$rel" ]]; then
    fail "$rel is not a symlink"
    return
  fi
  resolved="$(realpath "$home/$rel")"
  [[ "$resolved" == "$expected" ]] || fail "$rel resolves to $resolved, not $expected"
}

# Nix and Home Manager keep state of their own in the home they activate into.
find_outside_nix_state() {
  local home=$1
  shift
  find "$home" -mindepth 1 \
    -not -path "$home/.cache*" -not -path "$home/.local*" -not -path "$home/.nix-*" "$@"
}

links_into() {
  local home=$1 repo=$2 link
  find "$home" -type l | while read -r link; do
    [[ "$(realpath "$link" 2>/dev/null)" != "$repo"/* ]] || echo "$link"
  done | head -3 | tr '\n' ' '
}

write_skill() {
  local dir=$1 extra=${2:-}
  mkdir -p "$dir"
  printf -- '---\nname: %s\n%s---\n\nbody\n' "$(basename "$dir")" "$extra" > "$dir/SKILL.md"
}

make_fixture() {
  local src=$1
  cp -R "$REPO/flake.nix" "$REPO/flake.lock" "$REPO/nix" "$REPO/setup-home.sh" "$src/"
  echo "global instructions" > "$src/GLOBAL_AGENTS.md"
  cp -R "$REPO/agy" "$src/"
  mkdir -p "$src/skills/vendor-mattpocock" "$src/git" "$src/claude"
  echo '{"permissions": {"ask": ["Bash(shipit deploy *)", "Bash(shipit db:push *)", "Read(~/notes)"]}}' > "$src/claude/settings.json"
  echo "[user]" > "$src/git/dot-git-user"
  write_skill "$src/skills/personal/alpha"
  write_skill "$src/skills/tooling/iota"
  write_skill "$src/skills/work/epsilon"
  write_skill "$src/skills/vendor/beta"
  write_skill "$src/skills/vendor-auto/gamma" $'disable-model-invocation: true\n'
  write_skill "$src/skills/pending/delta"
}

make_agent_pages() {
  local pages=$1 name
  for name in ea ea-page grill-page; do
    write_skill "$pages/skills/personal/$name"
  done
  mkdir -p "$pages/claude/hooks"
  echo "#!/usr/bin/env bash" > "$pages/claude/hooks/agent-pages-attention.sh"
}

assert_agent_pages_linked() {
  local home=$1 pages=$2 dir name
  for dir in .claude/skills .agents/skills; do
    for name in ea ea-page grill-page; do
      assert_links_to "$home" "$dir/$name" "$pages/skills/personal/$name"
    done
  done
}

assert_agent_pages_missing() {
  local home=$1 dir name
  for dir in .claude/skills .agents/skills; do
    for name in ea ea-page grill-page; do
      [[ ! -e "$home/$dir/$name" && ! -L "$home/$dir/$name" ]] || fail "$dir/$name is linked without a checkout of the agent pages"
    done
  done
  grep -q 'warning: ~/Code/jason/agent-pages is missing' "$home.log" || { fail "no warning about the missing agent pages"; tail -5 "$home.log" >&2; }
}

run_agent_pages_case() {
  local src home name
  src="$(new_dir)"
  home="$(new_dir)"
  make_fixture "$src"
  make_agent_pages "$home/Code/jason/agent-pages"
  # The frozen copies.
  for name in ea ea-page grill-page; do
    write_skill "$src/skills/personal/$name"
  done
  mkdir "$src/claude/hooks"
  touch "$src/claude/hooks/agent-pages-attention.sh"

  echo "case: the skills and the hook of the agent pages come from their own checkout"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agent_pages_linked "$home" "$home/Code/jason/agent-pages"
  assert_links_to "$home" .claude/hooks/agent-pages-attention.sh "$home/Code/jason/agent-pages/claude/hooks/agent-pages-attention.sh"
  assert_links_to "$home" .claude/skills/alpha "$src/skills/personal/alpha"
  ! grep -q 'warning: ~/Code/jason/agent-pages' "$home.log" || fail "it warns although the agent pages are there"

  echo "case: -s links a new skill of the agent pages"
  write_skill "$home/Code/jason/agent-pages/skills/personal/theta"
  setup_home "$home" "$src" -s || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agent_pages_linked "$home" "$home/Code/jason/agent-pages"
  assert_links_to "$home" .claude/skills/theta "$home/Code/jason/agent-pages/skills/personal/theta"

  echo "case: without the checkout of the agent pages -s unlinks their skills and warns"
  mv "$home/Code/jason/agent-pages" "$home/elsewhere"
  setup_home "$home" "$src" -s || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agent_pages_missing "$home"
  assert_links_to "$home" .claude/skills/alpha "$src/skills/personal/alpha"

  echo "case: without the checkout of the agent pages a full run unlinks the hook and warns"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agent_pages_missing "$home"
  [[ ! -L "$home/.claude/hooks/agent-pages-attention.sh" ]] || fail "the hook is still linked"

  echo "case: -D does not warn about the agent pages"
  setup_home "$home" "$src" -D || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  ! grep -q 'warning: ~/Code/jason/agent-pages' "$home.log" || fail "-D warns about the agent pages"
  rm -rf "$src" "$home" "$home.log"
}

run_repo_case() {
  local home dangling left profile
  home="$(new_dir)"
  echo "case: a real run links this repository into an empty home"
  setup_home "$home" "$REPO" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agent_pages_missing "$home"

  assert_links_to "$home" .zshrc "$REPO/zsh/dot-zshrc"
  assert_links_to "$home" .zsh "$REPO/zsh/dot-zsh"
  assert_links_to "$home" .config/herdr/config.toml "$REPO/config/herdr/config.toml"
  assert_links_to "$home" .config/herdr-app/keys.json "$REPO/config/herdr-app/keys.json"
  assert_links_to "$home" .claude/settings.json "$REPO/claude/settings.json"
  assert_links_to "$home" .pi/agent/settings.json "$REPO/pi/settings.json"
  assert_links_to "$home" .claude/CLAUDE.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .config/opencode/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .pi/agent/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .gemini/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .claude/skills/dotfiles "$REPO/skills/personal/dotfiles"
  assert_links_to "$home" .agents/skills/dotfiles "$REPO/skills/personal/dotfiles"
  assert_links_to "$home" .gemini/config/hooks.json "$REPO/agy/hooks.json"
  jq -r '.[][][].command' "$REPO/agy/hooks.json" | while read -r _ path; do
    [[ -f "${path/#\~/$home}" ]] || echo "$path"
  done > "$home.log"
  [[ ! -s "$home.log" ]] || fail "hooks.json runs a file that is not linked: $(cat "$home.log")"
  [[ -f "$home/.gemini/antigravity-cli/settings.json" && ! -L "$home/.gemini/antigravity-cli/settings.json" ]] || fail "the agy settings are not a real file"

  [[ "$(ls -A "$home/.config/herdr" | tr '\n' ' ')" == "config.toml " ]] || fail ".config/herdr holds more than config.toml"
  [[ -d "$home/.claude/skills" && ! -L "$home/.claude/skills" ]] || fail ".claude/skills is not a real directory"
  [[ -n "$(find "$home/.ssh" -maxdepth 0 -perm 700)" ]] || fail ".ssh mode is not 700"
  [[ -n "$(find "$home/.gnupg" -maxdepth 0 -perm 700)" ]] || fail ".gnupg mode is not 700"

  [[ -f "$home/.zprezto/init.zsh" ]] || fail ".zprezto holds no init.zsh"
  [[ -f "$home/.zprezto/modules/autosuggestions/external/zsh-autosuggestions.zsh" ]] || fail ".zprezto is missing its own submodules"
  [[ -f "$home/.vim/pack/themes/start/dracula/colors/dracula.vim" ]] || fail "the dracula vim theme is missing"

  dangling="$(find_outside_nix_state "$home" -type l ! -exec test -e {} \; -print | head -3 | tr '\n' ' ')"
  [[ -z "$dangling" ]] || fail "links to a path that does not exist: $dangling"

  profile="$home/.nix-profile/bin"
  "$profile/rg" --version > /dev/null 2>&1 || fail "ripgrep does not run from the profile"
  if [[ "$(uname)" == Darwin ]]; then
    assert_links_to "$home" .config/karabiner "$REPO/config/karabiner"
    compgen -G "$home/Applications/Home Manager Apps/*.app" > /dev/null || fail "no app was copied into ~/Applications/Home Manager Apps"
    [[ -n "$(find -L "$home/Library/Fonts/HomeManager" -name '*.[ot]tf' -print -quit 2> /dev/null)" ]] || fail "no font was linked into ~/Library/Fonts/HomeManager"
    [[ ! -e "$home/Library/LaunchAgents/org.nix-community.home.herdr-core-serve.plist" ]] || fail "a test run installed the herdr-core LaunchAgent"
    assert_links_to "$home" Library/Spelling/LocalDictionary "$REPO/dictionary/LocalDictionary"
    assert_links_to "$home" .gnupg/gpg-agent.conf "$REPO/gnupg/gpg-agent.conf"
    grep -q 'GNU sed' < <("$profile/gsed" --version 2> /dev/null) || fail "gsed is not GNU sed"
    grep -q 'GNU grep' < <("$profile/ggrep" --version 2> /dev/null) || fail "ggrep is not GNU grep"
    [[ -x "$profile/gls" ]] || fail "coreutils is not installed with the g prefix"
    [[ ! -e "$profile/sed" && ! -e "$profile/grep" && ! -e "$profile/ls" ]] || fail "a GNU tool shadows the one macOS ships"
    [[ ! -L "$home/.profile" && ! -L "$home/.bashrc" ]] || fail "a Linux-only shell profile is linked on macOS"
  else
    [[ ! -e "$home/.config/karabiner" && ! -e "$home/Library" ]] || fail "a macOS-only path is linked on Linux"
    grep -q '^pinentry-program /nix/store/.*/bin/pinentry-curses$' "$home/.gnupg/gpg-agent.conf" || fail "gpg-agent.conf does not name pinentry-curses on Linux"
    "$profile/gpg" --version > /dev/null 2>&1 || fail "gpg does not run from the profile on Linux"
    grep -qx 'default-cache-ttl 28800' "$home/.gnupg/gpg-agent.conf" || fail "gpg-agent.conf lost its cache settings on Linux"
    grep -q 'GNU sed' < <("$profile/sed" --version 2> /dev/null) || fail "sed is not GNU sed"
    grep -q 'GNU grep' < <("$profile/grep" --version 2> /dev/null) || fail "grep is not GNU grep"
    [[ -x "$profile/ls" && ! -e "$profile/gsed" ]] || fail "GNU tools are installed with the g prefix on Linux"
    assert_links_to "$home" .profile "$REPO/bash/dot-profile"
    assert_links_to "$home" .bashrc "$REPO/bash/dot-bashrc"
    # The distribution's /etc files may load Nix too, so DOTFILES_HOME is the
    # proof that the linked file ran. BASH_ENV stands in for sshd running a
    # command, the one case where a non-interactive bash reads ~/.bashrc. Only
    # the last line counts, since /etc/profile.d scripts may print a banner.
    for shell in "bash -l" "bash -i" "BASH_ENV=$home/.bashrc bash" "sh -l"; do
      shell_env="$(env -i HOME="$home" PATH=/usr/bin:/bin $shell -c 'echo "$DOTFILES_HOME $PATH"' 2> /dev/null | tail -n 1)" || true
      [[ "$shell_env" == "$home/dotfiles "* ]] || fail "$shell does not read the linked profile: $shell_env"
      [[ ":${shell_env#* }:" == *":$profile:"* ]] || fail "$shell does not put ~/.nix-profile/bin on PATH: $shell_env"
    done
  fi

  echo "case: -D removes what the real run linked"
  setup_home "$home" "$REPO" -D || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  left="$(links_into "$home" "$REPO")"
  [[ -z "$left" ]] || fail "-D left: $left"
  [[ -f "$home/.gemini/antigravity-cli/settings.json" ]] || fail "-D removed the agy settings, which hold agy's own state"
  [[ ! -e "$home/.zprezto" && ! -e "$home/.vim/pack/themes/start/dracula" ]] || fail "-D left a pinned dependency linked"
  [[ -z "$(ls -A "$home/.claude/skills" 2>/dev/null)" ]] || fail "-D left skills linked"
  [[ -x "$profile/rg" ]] || fail "-D uninstalled the packages"
  rm -rf "$home" "$home.log"
}

run_dry_run_case() {
  local home created
  home="$(new_dir)"
  echo "case: -n links nothing"
  setup_home "$home" "$REPO" -n || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  created="$(find_outside_nix_state "$home" | head -3 | tr '\n' ' ')"
  [[ -z "$created" ]] || fail "-n created: $created"
  [[ ! -e "$home/.local/state/dotfiles" ]] || fail "-n recorded agy rules"
  rm -rf "$home" "$home.log"
}

run_skills_case() {
  local src home dir
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: skills are linked per package with their invocation policy"
  make_fixture "$src"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }

  for dir in .claude/skills .agents/skills; do
    assert_links_to "$home" "$dir/alpha" "$src/skills/personal/alpha"
    assert_links_to "$home" "$dir/iota" "$src/skills/tooling/iota"
    assert_links_to "$home" "$dir/epsilon" "$src/skills/work/epsilon"
    grep -qx 'disable-model-invocation: true' "$home/$dir/beta/SKILL.md" || fail "$dir/beta is still model-invocable"
    ! grep -q 'disable-model-invocation' "$home/$dir/gamma/SKILL.md" || fail "$dir/gamma is still user-invoked only"
    [[ ! -e "$home/$dir/delta" ]] || fail "$dir/delta was linked from pending/"
  done
  ! grep -q 'disable-model-invocation' "$src/skills/vendor/beta/SKILL.md" || fail "vendor/beta was rewritten in the checkout"
  grep -q 'disable-model-invocation' "$src/skills/vendor-auto/gamma/SKILL.md" || fail "vendor-auto/gamma was rewritten in the checkout"

  assert_links_to "$home" .git-user "$src/git/dot-git-user"
  [[ ! -L "$home/.ssh/config" ]] || fail ".ssh/config was linked although ssh/config does not exist"
  rm -rf "$src" "$home" "$home.log"
}

run_skills_only_case() {
  local src home dir
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: -s links the skills and nothing else"
  make_fixture "$src"
  setup_home "$home" "$src" -s || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  for dir in .claude/skills .agents/skills; do
    assert_links_to "$home" "$dir/alpha" "$src/skills/personal/alpha"
    grep -qx 'disable-model-invocation: true' "$home/$dir/beta/SKILL.md" || fail "$dir/beta is still model-invocable"
  done
  [[ ! -e "$home/.claude/CLAUDE.md" && ! -e "$home/.git-user" && ! -e "$home/.gemini" ]] || fail "-s linked more than the skills"

  echo "case: -s links a new skill and unlinks a removed one"
  write_skill "$src/skills/personal/zeta"
  rm -rf "$src/skills/personal/alpha"
  setup_home "$home" "$src" -s || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  for dir in .claude/skills .agents/skills; do
    assert_links_to "$home" "$dir/zeta" "$src/skills/personal/zeta"
    [[ ! -L "$home/$dir/alpha" ]] || fail "$dir/alpha is still linked"
  done

  echo "case: a full run takes over the links -s made"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_links_to "$home" .claude/skills/zeta "$src/skills/personal/zeta"
  assert_links_to "$home" .claude/CLAUDE.md "$src/GLOBAL_AGENTS.md"

  echo "case: -s stops on a real directory where a skill goes"
  write_skill "$src/skills/personal/eta"
  mkdir -p "$home/.claude/skills/eta"
  ! setup_home "$home" "$src" -s || fail "exit zero"
  grep -q 'skills/eta is in the way' "$home.log" || { fail "the directory in the way is not named"; tail -5 "$home.log" >&2; }
  [[ -d "$home/.claude/skills/eta" && ! -L "$home/.claude/skills/eta" ]] || fail "the directory was replaced"
  rm -rf "$src" "$home" "$home.log"
}

assert_agy() {
  jq -e --arg home "$1" "$2" "$1/.gemini/antigravity-cli/settings.json" > /dev/null || fail "$3"
}

run_agy_broken_settings_case() {
  local src home settings
  src="$(new_dir)"
  home="$(new_dir)"
  settings="$home/.gemini/antigravity-cli/settings.json"
  echo "case: invalid agy settings in a fresh home stop only the merge"
  make_fixture "$src"
  mkdir -p "${settings%/*}"
  echo '{"model": ' > "$settings"
  ! setup_home "$home" "$src" || fail "exit zero"
  grep -qF "$settings" "$home.log" || { fail "the file is not named"; tail -5 "$home.log" >&2; }
  assert_links_to "$home" .claude/CLAUDE.md "$src/GLOBAL_AGENTS.md"
  [[ -x "$home/.nix-profile/bin/rg" ]] || fail "the packages were not installed"
  if [[ "$(uname)" == Darwin ]]; then
    [[ -n "$(find -L "$home/Library/Fonts/HomeManager" -name '*.[ot]tf' -print -quit 2> /dev/null)" ]] || fail "no font was linked into ~/Library/Fonts/HomeManager"
    compgen -G "$home/Applications/Home Manager Apps/*.app" > /dev/null || fail "no app was copied into ~/Applications/Home Manager Apps"
  fi
  rm -rf "$src" "$home" "$home.log"
}

run_agy_settings_case() {
  local src home settings first
  src="$(new_dir)"
  home="$(new_dir)"
  settings="$home/.gemini/antigravity-cli/settings.json"
  make_fixture "$src"
  mkdir -p "${settings%/*}"
  cat > "$settings" <<'EOF'
{
  "trustedWorkspaces": ["/some/project"],
  "toolPermission": "always-proceed",
  "permissions": {"allow": ["command(make test)", "command(ls)"], "deny": ["command(rm)"]}
}
EOF
  chmod 644 "$settings"

  echo "case: the agy settings are merged into the file agy keeps"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agy "$home" '.trustedWorkspaces == ["/some/project"]' "a local key was lost"
  assert_agy "$home" '.toolPermission == "request-review" and .agentMode == "accept-edits" and .enableTerminalSandbox == false' "a managed key did not win"
  assert_agy "$home" '.permissions.allow | index("command(make test)") and (map(select(. == "command(ls)")) | length == 1)' "the allow rules were not merged"
  assert_agy "$home" '.permissions.deny | index("command(rm)") and (["ssh", "aws", "gnupg", "pi/agent"] - map(ltrimstr("read_file(\($home)/.") | rtrimstr(")")) == [])' "the deny rules were not merged with the home directory filled in"
  jq -e --arg src "$src" '.permissions.deny | index("read_file(\($src)/ssh/config)")' "$settings" > /dev/null || fail "the dotfiles ssh/config deny rule was not filled in with the checkout path"
  assert_agy "$home" '.permissions.deny | any(startswith("command(regex:") and contains("ssh/+config"))' "the ssh/+config command regex deny rule was not merged"
  assert_agy "$home" '[.permissions[][]] | any(contains("DOTFILES_HOME")) | not' "an unexpanded DOTFILES_HOME rule was written"
  assert_agy "$home" '.permissions.ask | index("command(shipit deploy)") and index("command(shipit db:push)")' "the Claude ask rules were not converted"
  assert_agy "$home" '.permissions.ask | all(contains("notes") or contains("Bash") | not)' "a rule was copied in Claude's form"
  assert_agy "$home" '[.permissions[][]] | any(contains("topics") or contains("AI_NOTEBOOK_PATH")) | not' "a notebook rule was written without a notebook"
  [[ -n "$(find "$settings" -perm 600)" ]] || fail "the agy settings mode is not 600"
  [[ "$(ls "${settings%/*}")" == settings.json ]] || fail "a temporary file was left beside the agy settings"

  echo "case: a second run leaves the agy settings the same"
  first="$(cat "$settings")"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  [[ "$(cat "$settings")" == "$first" ]] || fail "the second run changed the agy settings"

  echo "case: the notebook is filled in where a rule names it"
  NOTEBOOK="/some/note book" setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agy "$home" '.permissions.allow | index("write_file(/some/note book/topics)") and (index("write_file(/some/note book)") | not)' "the notebook rules were not filled in"

  echo "case: a rule removed from the tracked files leaves the agy settings"
  echo '{"permissions": {"ask": ["Bash(shipit deploy *)"]}}' > "$src/claude/settings.json"
  jq '.permissions.allow -= ["command(cat)"]' "$REPO/agy/settings.json" > "$src/agy/settings.json"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agy "$home" '.permissions.ask | index("command(shipit deploy)") and (index("command(shipit db:push)") | not)' "the removed ask rule is still there"
  assert_agy "$home" '.permissions.allow | index("command(make test)") and (index("command(cat)") | not)' "the removed allow rule is still there, or a local one was lost"

  echo "case: a Claude rule agy cannot express stops the run"
  first="$(cat "$settings")"
  echo '{"permissions": {"ask": ["Bash(shipit * now)"]}}' > "$src/claude/settings.json"
  ! setup_home "$home" "$src" || fail "exit zero"
  grep -q 'no agy form for this ask rule of claude/settings.json' "$home.log" || { fail "the rule is not named"; tail -5 "$home.log" >&2; }
  [[ "$(cat "$settings")" == "$first" ]] || fail "the agy settings changed"
  echo '{}' > "$src/claude/settings.json"

  echo "case: invalid agy settings stop the run and are left in place"
  printf '{}\n{}\n' > "$settings"
  ! setup_home "$home" "$src" || fail "exit zero for two JSON documents"
  echo '{"model": ' > "$settings"
  ! setup_home "$home" "$src" || fail "exit zero"
  grep -qF "$settings" "$home.log" || { fail "the file is not named"; tail -5 "$home.log" >&2; }
  [[ "$(cat "$settings")" == '{"model": ' ]] || fail "the invalid settings were replaced"

  echo "case: an empty agy settings file is filled in"
  echo > "$settings"
  setup_home "$home" "$src" || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_agy "$home" '.agentMode == "accept-edits"' "the empty file was not filled in"
  rm -rf "$src" "$home" "$home.log"
}

run_server_case() {
  local home left profile path
  home="$(new_dir)"
  echo "case: -p server links the core dotfiles and leaves out the desktop ones"
  setup_home "$home" "$REPO" -p server || { fail "exit nonzero"; tail -5 "$home.log" >&2; }

  assert_links_to "$home" .zshrc "$REPO/zsh/dot-zshrc"
  assert_links_to "$home" .zsh "$REPO/zsh/dot-zsh"
  assert_links_to "$home" .zprofile "$REPO/zprezto/dot-zprofile"
  assert_links_to "$home" .gitconfig "$REPO/git/dot-gitconfig"
  assert_links_to "$home" .tmux.conf "$REPO/tmux/dot-tmux.conf"
  assert_links_to "$home" .vimrc "$REPO/vim/dot-vimrc"
  assert_links_to "$home" .config/gh/config.yml "$REPO/config/gh/config.yml"
  assert_links_to "$home" .config/nix/nix.conf "$REPO/config/nix/nix.conf"
  assert_links_to "$home" .claude/CLAUDE.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .config/opencode/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .pi/agent/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .gemini/AGENTS.md "$REPO/GLOBAL_AGENTS.md"
  assert_links_to "$home" .claude/skills/dotfiles "$REPO/skills/personal/dotfiles"
  assert_links_to "$home" .agents/skills/dotfiles "$REPO/skills/personal/dotfiles"
  [[ -f "$home/.zprezto/init.zsh" ]] || fail ".zprezto holds no init.zsh"
  [[ -f "$home/.vim/pack/themes/start/dracula/colors/dracula.vim" ]] || fail "the dracula vim theme is missing"
  [[ -n "$(find "$home/.gnupg" -maxdepth 0 -perm 700)" ]] || fail ".gnupg mode is not 700"
  if [[ "$(uname)" != Darwin ]]; then
    grep -q '^pinentry-program /nix/store/.*/bin/pinentry-curses$' "$home/.gnupg/gpg-agent.conf" || fail "gpg-agent.conf does not name pinentry-curses on Linux"
  fi

  for path in .config/zed .config/herdr .config/herdr-app .config/mise .config/atuin .claude/settings.json .claude/hooks .pi/agent/settings.json .pi/agent/extensions .gemini/antigravity-cli .gemini/config .gemini/hooks .config/karabiner Library/Spelling; do
    [[ ! -e "$home/$path" ]] || fail "$path is linked on a server"
  done
  [[ -z "$(links_into "$home" "$REPO/skills/work")" ]] || fail "a work skill is linked on a server"

  profile="$home/.nix-profile/bin"
  "$profile/rg" --version > /dev/null 2>&1 || fail "ripgrep does not run from the profile"
  [[ ! -e "$profile/atuin" && ! -e "$profile/ffmpeg" ]] || fail "a desktop package is installed on a server"

  echo "case: -p server -D removes what the server run linked"
  setup_home "$home" "$REPO" -p server -D || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  left="$(links_into "$home" "$REPO")"
  [[ -z "$left" ]] || fail "-D left: $left"
  [[ -x "$profile/rg" ]] || fail "-D uninstalled the packages"
  [[ ! -e "$profile/atuin" ]] || fail "-D installed the desktop packages on a server"
  rm -rf "$home" "$home.log"
}

run_server_skills_case() {
  local src home dir
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: -p server links every skill package but work"
  make_fixture "$src"
  setup_home "$home" "$src" -p server || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  for dir in .claude/skills .agents/skills; do
    assert_links_to "$home" "$dir/alpha" "$src/skills/personal/alpha"
    [[ -f "$home/$dir/beta/SKILL.md" ]] || fail "$dir/beta from vendor/ is missing"
    [[ -f "$home/$dir/gamma/SKILL.md" ]] || fail "$dir/gamma from vendor-auto/ is missing"
    [[ ! -e "$home/$dir/epsilon" ]] || fail "$dir/epsilon was linked from work/"
  done
  rm -rf "$src" "$home" "$home.log"
}

run_unknown_profile_case() {
  local home
  home="$(new_dir)"
  echo "case: an unknown profile is rejected before anything is built"
  ! setup_home "$home" "$REPO" -p unlinked || fail "exit zero"
  grep -q 'unknown profile: unlinked' "$home.log" || { fail "the profile is not named"; tail -5 "$home.log" >&2; }
  [[ -z "$(find_outside_nix_state "$home" | head -3)" ]] || fail "created files for an unknown profile"
  rm -rf "$home" "$home.log"
}

run_duplicate_skill_case() {
  local src home
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: a skill name in two packages fails the build"
  make_fixture "$src"
  write_skill "$src/skills/vendor/alpha"
  ! setup_home "$home" "$src" || fail "exit zero"
  grep -q 'conflicting definition values' "$home.log" || { fail "no conflict reported"; tail -5 "$home.log" >&2; }
  [[ ! -e "$home/.claude" ]] || fail "linked despite the conflict"
  rm -rf "$src" "$home" "$home.log"
}

run_existing_file_case() {
  local src home
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: a real CLAUDE.md stops the run and is left in place"
  make_fixture "$src"
  mkdir -p "$home/.claude"
  echo mine > "$home/.claude/CLAUDE.md"
  ! setup_home "$home" "$src" || fail "exit zero"
  grep -q '\.claude/CLAUDE\.md' "$home.log" || { fail "the file in the way is not named"; tail -5 "$home.log" >&2; }
  [[ ! -L "$home/.claude/CLAUDE.md" && "$(cat "$home/.claude/CLAUDE.md")" == mine ]] || fail "CLAUDE.md was replaced"
  [[ ! -e "$home/.claude/skills" ]] || fail "linked skills despite the file in the way"
  rm -rf "$src" "$home" "$home.log"
}

run_backup_case() {
  local src home
  src="$(new_dir)"
  home="$(new_dir)"
  echo "case: -b moves a real CLAUDE.md aside and links"
  make_fixture "$src"
  mkdir -p "$home/.claude"
  echo mine > "$home/.claude/CLAUDE.md"
  setup_home "$home" "$src" -b || { fail "exit nonzero"; tail -5 "$home.log" >&2; }
  assert_links_to "$home" .claude/CLAUDE.md "$src/GLOBAL_AGENTS.md"
  [[ "$(cat "$home/.claude/CLAUDE.md.hm-backup" 2>/dev/null)" == mine ]] || fail "CLAUDE.md was not backed up"
  rm -rf "$src" "$home" "$home.log"
}

run_zshrc_tail_case() {
  echo "case: zsh/dot-zshrc ends with the line that sources the zsh config"
  [[ "$(tail -n 1 "$REPO/zsh/dot-zshrc")" == 'source "${HOME}/.zsh/_main.zsh"' ]] ||
    fail "zsh/dot-zshrc has lines after the _main.zsh source line; an installer probably appended to the linked ~/.zshrc, so move them into zsh/dot-zsh/"
}

run_zshrc_tail_case
run_repo_case
run_dry_run_case
run_skills_case
run_skills_only_case
run_agent_pages_case
run_agy_settings_case
run_agy_broken_settings_case
run_server_case
run_server_skills_case
run_unknown_profile_case
run_duplicate_skill_case
run_existing_file_case
run_backup_case

if (( failures > 0 )); then
  echo "$failures failure(s)" >&2
  exit 1
fi
echo PASS
