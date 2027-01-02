# Changelog

## 2027-01-02: `merge-and-install agent-pages` needs the tested commit

`merge-and-install agent-pages 3` is now refused. Name the commit that the local tests passed on: `merge-and-install agent-pages 3 abc1234`. It no longer waits for GitHub, before or after the merge: only a check that already failed stops it, and at the end it prints the command that shows the runs on main. Nothing changes for `dotfiles`. After the pull there is nothing to run.

## 2027-01-01: the `ask-agy` skill is removed

The `ask-agy` skill, with which a Pi session asked Gemini one question, was removed. An EA with a desk gives such a question to Gemini with `ea-helper`. A session without a desk has no replacement.

From the checkout, run `bash setup-home.sh -s` to unlink the removed skill, then restart your coding agent.

## 2027-01-01: the fleet skills are removed

The `fleet-grill` and `fleet-implement` skills were removed, with the option "Use a fleet" at the end of a grill. An EA now gives work to Claude, GPT or Gemini with `ea-helper`, which picks by its table and by what is left of each plan. `GLOBAL_AGENTS.md` no longer makes Opus the default for subagents and peers.

Finish any fleet run before updating. From the checkout, run `bash setup-home.sh -s` to unlink the removed skills, then restart your coding agent.

## 2027-01-01: a field for the usage counts of the agent pages

New rules in `claude/settings.json` refuse the field `AGENT_PAGES_TELEMETRY_AUTH` of `Agents/dotfiles` to Claude Code, in the same forms as `SLACK_USER_TOKEN`. The agent pages read it only once you turn on "Usage" in their settings. Pull and install this change before you save the field, so that the rules are there first. The README says what goes into it.

## 2027-01-01: mise comes from its own installer again

`mise` left `nix/packages.nix`, for every profile and for Linux too. `setup.sh` installs the official binary into `~/.local/bin` when it is missing there, and `mise self-update` upgrades it. No version is pinned, so machines can differ.

On macOS, the nixpkgs build uses Apple's TLS library, which has no TLS 1.3. The Sigstore server requires it, so mise could not check signatures, and new versions of uv, pnpm and cosign did not install.

`setup-home.sh` now removes mise and does not install it. On a machine that is already set up, install the new one and move the shims to it first. `merge-and-install` runs `setup-home.sh` too, so run the first two lines before it:

```bash
curl -fsSL https://mise.run | sh
PATH="$HOME/.local/bin:$PATH" mise reshim
cd ~/dotfiles
git pull
bash setup-home.sh   # with -p server on a headless machine
exec zsh -l
whence -p mise
```

Done when `whence` prints `~/.local/bin/mise` with your home directory in place of `~`. The installed tools stay. Skip the hint of the installer to add `mise activate` to `.zshrc`, because the shims are already on PATH.

If `setup-home.sh` ran first, the shims point at a file that is gone, and `node`, `python` and the other tools from mise are not found, or a copy from macOS runs in their place. The `curl` and `reshim` lines repair that.

A machine that has not yet taken the steps of 2026-11-13 takes the ones above instead, which cover them. Do not run the `rm ~/.local/bin/mise` of that entry: it deletes the only mise.

## 2027-01-01: the old copy of the agent pages is gone

`agent-pages/`, its tests, its skills and its hook left this repository, with `package.json`, `package-lock.json`, `tsconfig.json` and `.npmrc`. The agent pages run only from `~/Code/jason/agent-pages`.

A machine that took the steps of the entry below needs nothing more. On any other machine, take them first: a server that still runs the old copy shows empty pages once its files are gone. The folder `node_modules/` at the root of this checkout has no use now and can be deleted.

## 2026-12-31: the agent pages move to a repository of their own

`ea-page`, `grill-page`, the skills `ea`, `ea-page` and `grill-page`, and the Claude Code hook of the agent pages now come from a checkout of [agent-pages](https://github.com/jasonraimondi/agent-pages) at `~/Code/jason/agent-pages`. Without it, the two commands stop and print how to get it, and `setup-home.sh` warns and links neither the skills nor the hook. The copy in `agent-pages/` is frozen and goes soon.

`merge-and-install` now takes the repository first: `merge-and-install dotfiles 190` or `merge-and-install agent-pages 3`. It refuses a number alone.

On each machine, after the pull, from the checkout of the dotfiles:

```bash
git clone https://github.com/jasonraimondi/agent-pages.git ~/Code/jason/agent-pages
bash ~/Code/jason/agent-pages/agent-pages/install.sh
bash setup-home.sh
```

A running server keeps running the old copy. Run `ea-page stop`, then `ea-page open` with a folder that `ea-page list` names.

## 2026-12-31: the key of your own Slack app moves to the `Agents` vault

The agent pages now read `SLACK_USER_TOKEN` from `Agents/dotfiles` through the service account, without Touch ID, and no longer from the item `agent-pages` in `Private`. `secret --touch-id` is gone. New rules in `claude/settings.json` refuse this one name to Claude Code, and `op item get dotfiles`, which shows every key of the item. A script gets around them, and Pi and `agy` do not have them.

If you use the key check in the settings of the pages:

1. Pull and install this change first, so that the rules are there before the key is.
2. In the 1Password app, add the "User OAuth Token" of your Slack app to the item `dotfiles` in the vault `Agents`, as a password field named `SLACK_USER_TOKEN`.
3. Run `ea-page stop`, and then `ea-page open` with a folder that `ea-page list` names, from a terminal on the Mac: a server that still runs the old code cannot find the key.
4. Open the settings of a repository that has Slack on, and press "Check the key".
5. Once it works, delete the item `agent-pages` from `Private`, if you made it.

## 2026-12-31: "All tenants" is gone from the agent pages

The circle "All" and the pages that showed the briefs, grills and Slack of all repositories together are gone. The first link in the bar now leads to the page at the bare address (`/`), which lists what is open in every repository. It also counts the blocked agents that work in no repository on that list.

An old link or bookmark to "All" leads to that page. To open a repository directly, bookmark its own page. Notifications now come from all repositories while Briefs, Grills or Slack of any of them is open in a tab. The settings and the page at `/` send none.

## 2026-12-30: Slack on the agent pages is set for each repository

The one switch for Slack in the settings of the agent pages is now one for each repository, off at first. The old switch named no repository, so Slack is off everywhere after the update, also where it was on.

Open a repository on the pages, then its settings, and turn on "Show who waits on me here". Every repository that has it on shows the same list.

## 2026-12-30: the agent pages need an install

`ea-page` and `grill-page` now use a package from npm. `merge-and-install` installs it. After a pull by hand, or in a new worktree whose own commands you run, install it yourself. Until then the commands stop and print this command, and a running server keeps running.

```bash
bash agent-pages/install.sh
```

The install leaves out the development packages and removes those that are there. `npm ci` brings them back.

## 2026-12-29: Herdr core gets a PATH with `node` and `pi`

The `herdr-core-serve` launchd agent now sets a PATH, so `hc run pi` works without a shell around it and finds the tools from Nix and Homebrew, like `gh` and `rg`. A core that is already running keeps its old PATH, also after a plain `hc server restart`.

From the checkout, run `bash setup-home.sh`. The next login starts the core with the new PATH. To change a running core before that, run `hc server restart --fresh` in a terminal outside Herdr, which gives the core that terminal's environment.

## 2026-12-27: the agent pages show which agents are blocked

Briefs and Grills show a banner while an agent waits for a permission, an answer or a sign-in, and a count on its tenant. Agents in Herdr appear without any setup. For Claude Code, `claude/settings.json` also runs the new `claude/hooks/agent-pages-attention.sh`, which sends the command that waits and covers other terminals. Until the hook is linked, it does nothing.

From the checkout, run `bash setup-home.sh` to link the hook.

## 2026-12-27: `ea`, `grilling` and `handoff` move to `skills/personal/`

The `ea`, `grilling` and `handoff` skills moved from `skills/vendor-mattpocock/` to `skills/personal/` because their local workflows diverged from upstream. Their names stay the same, but their symlink targets changed.

From the checkout, run `bash setup-home.sh -s` to relink the skills, then restart your coding agent.

## 2026-12-25: six skills removed

The `image-magick`, `tailwind`, `documentation`, `best-practices-rust`, `best-practices-better-auth` and `to-questionnaire` skills were removed. The `imagemagick` package stays installed.

From the checkout, run `bash setup-home.sh -s` to relink the skills, then restart your coding agent.

## 2026-12-23: the `pi-peer` extension is removed, and `agy` gets settings and hooks

The Pi extension in `pi/extensions/pi-peer/` is gone, with its `peer_sessions` tool and `bridge.ts`. Agent sessions message each other through the terminal host, Herdr or Rex. The other Pi extensions stay.

On the desktop profile, `setup-home.sh` now links hooks for Antigravity (`agy`) at `~/.gemini/config/hooks.json` and `~/.gemini/hooks/`. It merges `agy/settings.json` into `~/.gemini/antigravity-cli/settings.json` instead of linking it, because `agy` replaces that file on save and keeps private state in it. With these settings, `agy` asks before each command that is not on a short list of read-only ones, so `agy -p` cannot run the others.

### Migrating

Close `agy`. From the checkout, apply the links and settings, then delete what git leaves of the extension, its ignored `node_modules`:

```bash
bash setup-home.sh
rm -rf pi/extensions/pi-peer
```

If you have your own `~/.gemini/config/hooks.json`, the run stops and names it: move it aside and run again. Then restart the Pi sessions that are open, so that they drop the `peer_sessions` tool.

## 2026-12-23: the Inbox page is removed

The Inbox tab and its page at `inbox/` are gone, so a bookmark of it answers 404. The tenant menu now opens the newest brief of a tenant, or its grills when it has no brief. "All tenants" does the same.

### Migrating

Replace a bookmark of the Inbox: delete `inbox/` from the end of its URL to open Grills, or change it to `ea/` to open the newest brief. The next `grill-page` or `ea-page` command that needs the server restarts it without the Inbox.

## 2026-12-22: the agent pages move to port 7420

The Grill, Brief and Inbox pages now always use port 7420, so a reverse proxy can name it. Before, the server kept whatever free port it got first. If the server cannot take the port, it does not start and writes the error to `~/.cache/grill-page/serve.log`. On macOS, a program that holds the port only on `127.0.0.1` causes no error: the server starts, but requests to that address reach the other program. To see what holds the port, run `lsof -nP -iTCP:7420 -sTCP:LISTEN`.

Set `AGENT_PAGES_PORT` to use another port. A server that is already running keeps its port, so run `ea-page stop` first.

### Migrating

The next `grill-page` or `ea-page` command that needs the server restarts it on the new port. Tabs on the old port stop working, so open each page again:

```bash
ea-page open <desk>
grill-page open <dir>
```

## 2026-12-22: `node` skill removed, `best-practices-stripe` is now `stripe`

The `node` skill was removed: agents almost never loaded it. The `best-practices-stripe` skill is now `stripe`, so call it by the new name.

From the checkout, run `bash setup-home.sh -s` to relink the skills, then reload or restart your coding agent to refresh its skill list.

## 2026-12-22: `cos-page` is now `ea-page`

The page takes the name of the `ea` skill that drives it. The command, the skill and `agent-pages/cos/` are renamed, and the page's URL moves from `cos/` to `ea/`. The arguments, the brief format and the saved desks stay the same, so a desk in a `*-cos-page/` folder still works.

### Migrating

Relink the skills, then push the last brief again to get the new URL. A tab on the old URL stops working, and an agent session that already loaded `cos-page` must use the new command:

```bash
bash setup-home.sh -s
ea-page brief <desk> <desk>/brief.json
```

## 2026-12-21: `grill-page` and `cos-page` share one server in `agent-pages/`

The code in `grill-page/` moves to `agent-pages/grill/`, and `cos-page` joins it as `agent-pages/cos/`. Both commands keep their names and arguments, and the grill page keeps its URL and sessions. The URL of `cos-page` changes, `AGENT_PAGES_HOME` replaces `GRILL_PAGE_HOME` and `COS_PAGE_HOME`, and the server now listens on every network instead of only `127.0.0.1`.

### Migrating

The next `grill-page round` or `cos-page brief` replaces the running grill server. If `cos-page` ran before this change, stop its old server and push the brief again to get the new URL:

```bash
bash setup-home.sh -s
kill "$(jq .pid ~/.cache/cos-page/server.json)"
cos-page brief <desk> <desk>/brief.json
```

## 2026-12-21: The Herdr notebook opens as a popup, and the `notebook-main` layout is removed

`alt-shift-n` opens the notebook over any Herdr layout instead of toggling a column in `notebook-main`, a clone of `main` that no longer got its updates. The vault path comes from `AI_NOTEBOOK_PATH` in the launchd session instead of the layout file, and the popup reopens on the last note and folders. Relinking drops the link to the layout.

### Migrating

If Herdr shows `notebook-main`, switch to another layout first (`cmd-shift-l`). Then:

```bash
bash setup-home.sh
bin/launchd-env-sync
```

## 2026-12-16: `AI_NOTEBOOK_PATH` is required, and a Stop hook guards topic pages

The notebook skill no longer falls back to `~/Notebook`: it stops when `AI_NOTEBOOK_PATH` is unset. Export it from the private `~/.zsh/env-custom.zsh`, which every zsh sources, interactive or not, rather than from `01.5-custom.zsh`, which only interactive shells read. Claude Code gets a Stop hook, `~/.claude/hooks/topic-page-stop.sh`: when a session read a topic handoff and the topic page did not change, it tells the agent to update the page before stopping. `settings.json` names the hook at once, but the hook's link appears only after `setup-home.sh`, so each stop errors until you run it.

### Migrating

Move the `export AI_NOTEBOOK_PATH=...` line from `zsh/dot-zsh/01.5-custom.zsh` to `zsh/dot-zsh/env-custom.zsh`, then:

```bash
bash setup-home.sh
bin/launchd-env-sync
exec zsh
```

## 2026-12-15: CLI skills moved to `skills/tooling/`

Skills that drive one CLI moved out of `personal/`, `vendor/` and `vendor-auto/` into a new live package, `skills/tooling/`: `agent-browser`, `atuin`, `copy-to-clipboard`, `datadog-logs`, `gh-stack`, `image-magick`, `jev`, `linear-cli`, `mdlr`, `pnpm` and `sentry-cli`. They now link to the checkout, not a store copy. Each keeps its invocation policy, since the `vendor/` ones already carry `disable-model-invocation: true` in their tracked `SKILL.md`. The `context7-cli` skill is removed, and relinking drops its link. Until you relink, the old links to `personal/atuin` and `personal/copy-to-clipboard` dangle.

### Migrating

```bash
bash setup-home.sh -s
```

## 2026-12-14: `bin/agent-secret` is now `bin/secret`, and the shell wrappers use it

`bin/agent-secret` is renamed `bin/secret` and is now the only file that names 1Password. The `linear`, `sentry-cli` and `sentry` wrappers fetch their keys through it in place of `op run`, so they use the service account and no longer prompt for Touch ID. Their keys were already in the `Agents` vault, which the service account can read. Output from those CLIs is no longer masked by `op run`.

### Migrating

```bash
bash setup-home.sh   # the jev skill is a store copy
exec zsh
```

Anything outside this repository that calls `agent-secret` needs to call `secret` instead.

## 2026-12-13: Agent skills read their keys through a 1Password service account

The kagi and jev skills fetched their keys with `op read`, and Touch ID approves only the one shell that asks, so every agent call prompted again. They now call `bin/agent-secret NAME`, which reads `op://Agents/dotfiles/NAME` with a read-only service account whose token sits in the login Keychain. The service account cannot open `Private`, so `linear`, `sentry-cli` and `sentry` still resolve through Touch ID.

### Migrating

Create the vault and a read-only service account in a terminal of your own, since the token is printed once and should stay out of an agent's transcript:

```bash
op vault create Agents --account raimondi.1password.com
op service-account create agents --vault Agents:read_items --account raimondi.1password.com
```

Copy the `ops_` token it prints, save it to 1Password, and move the two keys into `Agents/dotfiles`:

```bash
op item create --account raimondi.1password.com --vault Private --category "Secure Note" \
  --title agents-service-account "credential[password]=$(pbpaste)" >/dev/null && pbcopy </dev/null
op item create --account raimondi.1password.com --vault Agents --category "Secure Note" --title dotfiles \
  "KAGI_API_KEY[password]=$(op read --account raimondi.1password.com op://Private/dotfiles/KAGI_API_KEY)" \
  "TYPESAFE_API_KEY[password]=$(op read --account raimondi.1password.com op://Private/dotfiles/TYPESAFE_API_KEY)"
bash setup-home.sh   # the jev skill is a store copy
```

Then run the Keychain block under Configure secrets in `README.md`, and delete `KAGI_API_KEY` and `TYPESAFE_API_KEY` from `Private/dotfiles`.

## 2026-12-13: GUI apps and fonts that nixpkgs packages for macOS moved from Homebrew to Nix

`nix/desktop/packages.nix` now installs AppCleaner, Ice, Inkscape, iTerm2, JetBrains Toolbox, KeepingYouAwake, Linear, Obsidian, OpenSCAD, Postman, QLMarkdown, Slack, Stats, Syncthing, Thaw, VS Code and Zed, plus codex, ngrok, the AWS session-manager-plugin and mas. Every font in `brew/Fontfile` moved too, so that file is gone. curl moved to `nix/packages.nix`. Home Manager copies the apps into `~/Applications/Home Manager Apps` and links the fonts into `~/Library/Fonts/HomeManager`. The apps no longer update themselves: they move with `nix flake update nixpkgs`. The unfree ones are listed in `unfreePackages` in `flake.nix`. `setup-dock.sh` points at the new app paths, and iTerm's bundle is now named `iTerm2.app`.

From the checkout, quit the moved apps and run:

```bash
bash setup-home.sh
brew uninstall --cask appcleaner codex font-bad-script font-caskaydia-cove-nerd-font font-fira-mono-nerd-font font-go font-jetbrains-mono-nerd-font font-lato font-victor-mono-nerd-font inkscape iterm2 jetbrains-toolbox jordanbaird-ice keepingyouawake linear linear-linear ngrok obsidian postman qlmarkdown session-manager-plugin slack stats syncthing-app thaw visual-studio-code zed
brew uninstall mas
brew uninstall --cask openscad openscad@snapshot  # whichever is installed; it was optional
bash setup-dock.sh
```

Then grant Accessibility again to Ice and Thaw if macOS asks, and add `~/Applications/Home Manager Apps` to Alfred's search scope. Homebrew's curl stays installed as a dependency of php.

## 2026-12-13: Shell secrets resolve per command through op run

The shell no longer holds secret values. `bin/secrets-sync`, its test and the rendered `zsh/dot-zsh/00-SECRETS.zsh` are gone, and so are the exports of `LINEAR_API_KEY`, `SENTRY_AUTH_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_SUMMARIZE_CHANNEL_ID`, `SLACK_DESTINATION_CHANNEL_ID`, `DD_APP_KEY`, `KAGI_API_KEY`, `TYPESAFE_API_KEY` and `MYSQL_READONLY_PASSWORD`. The template is now `zsh/dot-zsh/01-secrets.zsh`, which wraps `linear`, `sentry-cli` and `sentry`: each wrapper sets its variable to a 1Password reference for that one command and runs the CLI through `op run`, which resolves it behind Touch ID. The kagi and jev skills fetch their key with `op read` at the curl call. pi sources the file before each bash command through `shellCommandPrefix`, since its bash tool skips zsh startup. `pup` needs no key: it uses its own `pup auth login`.

### Migrating

```bash
rm ~/dotfiles/zsh/dot-zsh/00-SECRETS.zsh   # the plaintext copy; nothing renders it anymore
exec zsh
```

Turn on the 1Password app's CLI integration (Settings → Developer → Integrate with 1Password CLI) if it is off, then restart your coding agents so they pick up the new environment. A script or tool of your own that read one of the removed variables needs a wrapper like the ones in `01-secrets.zsh`, or `op read` where it uses the value.

## 2026-12-02: agent-fleet and the Herdr skills replaced by session-start context

The `agent-fleet`, `peer-sessions`, `herdr-core` and `herdr-app` skills were removed, along with the fleet scripts (`spawn-fleet.py`, `peer-addr.py`, `peer-inbox.py`). Each host now introduces itself when a session starts: Rex and T3 Code already do this, and the new `claude/hooks/herdr-session-context.sh` SessionStart hook points Claude Code at `hc --skill` and `herdr-app --skill` when `$HC_TERMINAL_ID` is set. The rules for briefing, collecting from and closing peer agents moved to the "Agent peers" section of `GLOBAL_AGENTS.md`, and `/fleet-grill` and `/fleet-implement` use whichever host's controls the session has. The pi-peer extension and its `bridge.ts` are unchanged. Pi and other harnesses no longer get a Herdr pointer, since the hook is Claude Code's.

Finish any fleet run that uses the removed scripts before updating. From the checkout, run `bash setup-home.sh` to link the new hook and unlink the removed skills, then restart your coding agent to refresh its skill list.

## 2026-12-02: gh-cli, code-simplifier and writing-strip-ai skills removed

The `gh-cli`, `code-simplifier` and `writing-strip-ai` skills were removed. `gh-cli` repeated what `gh <command> --help` prints, the built-in `/simplify` covers `code-simplifier`, and `unslop` covers `writing-strip-ai`. The parked `interrogate` and `root-cause` skills were removed too, along with the `vendor-pending/` package.

From the checkout, run `bash setup-home.sh -s` to unlink the removed skills, then reload or restart your coding agent to refresh its skill list.

## 2026-12-02: Fleet skills work across session hosts

`agent-fleet`, `/fleet-grill`, and `/fleet-implement` use the selected host's session controls or a manual relay. The Herdr launcher still works and has its own reference. `/fleet-lead` was removed; use `/fleet-implement` for an implementation fleet or `agent-fleet` to coordinate peers directly.

Finish any active `/fleet-lead` run before updating. From the checkout, run `bash setup-home.sh -s` to unlink the removed skill, then reload or restart your coding agent to refresh its skill list.

## 2026-11-25: Linux links ~/.profile and ~/.bashrc

On Linux, Home Manager links `bash/dot-profile` to `~/.profile` and `bash/dot-bashrc` to `~/.bashrc`, so bash and sh shells, login or not, source Nix's profile script and get `~/.nix-profile/bin` on PATH. macOS is unchanged.

### Migrating a Linux machine

The distribution's own `~/.profile` and `~/.bashrc` are in the way, so the next plain `bash setup-home.sh` stops and names them. Move them aside and link:

```bash
cd ~/dotfiles
git pull
bash setup-home.sh -b
bash -lc 'echo $DOTFILES_HOME; command -v rg'
```

`-b` keeps the old files as `~/.profile.hm-backup` and `~/.bashrc.hm-backup`. Done when the last command prints `~/dotfiles` and a path under `~/.nix-profile/bin`.

## 2026-11-13: command-line tools move from Homebrew to Nix

Home Manager now installs the command-line tools, from the list in `nix/packages.nix`, into `~/.nix-profile`. Every machine gets the versions `flake.lock` pins. Homebrew keeps the apps, fonts and a short list of formulae.

### Changed

- 54 formulae left `brew/Brewfile` and `brew/Requirefile` for `nix/packages.nix`. Three have another name there: `yq` is `yq-go`, `stripe` is `stripe-cli`, and `vim` is `vim-darwin`.
- `mise` comes from `nix/packages.nix` in place of the `mise.run` installer in `setup.sh`, so the lock pins it with the other tools and `mise self-update` no longer applies. mise still installs and upgrades the language runtimes. Its shims point at `~/.nix-profile/bin/mise`, which stays put across upgrades.
- `zprezto/dot-zprofile` sources Nix's profile script and puts `~/.nix-profile/bin` on PATH after the personal bin directories and before Homebrew, so a tool from Nix wins over a formula that is still installed.
- Zsh completions for these tools come from `~/.nix-profile/share/zsh/site-functions`.
- The atuin, direnv and mise init scripts cached in `~/.cache/zsh` are rebuilt when the tool's resolved path changes, not when its binary looks newer than the cache. Every file in the Nix store is dated 1970, so the old check never rebuilt them, and a cache made from a Homebrew binary kept calling it after `brew uninstall`. That error was `_direnv_hook:5: no such file or directory: /opt/homebrew/bin/direnv`. The first shell after the pull rebuilds all three, so nothing needs doing.
- Upgrading is `nix flake update nixpkgs && bash setup-home.sh`. `brew upgrade` no longer touches these tools.
- The flake follows `nixpkgs-unstable` and Home Manager's main branch, because the stable channel trails Homebrew by months for these tools.
- `bash setup-home.sh -D` removes the links and leaves the tools installed.

### Still in Homebrew

| Formula | Why |
|---|---|
| `playwright-cli`, `vet`, `schpet/tap/linear` | not in nixpkgs |
| `gnupg` | nixpkgs ships the 2.4 line, Homebrew 2.5 |
| `libpq`, `mysql@8.0`, `cmake`, `php` | native gem and extension builds link against them |
| `pipx` | the environments it creates point at its own Python, which a Nix upgrade would remove |
| `curl` | keg-only, so it was never on PATH |

### Migrating a machine

```bash
cd ~/dotfiles
git pull
bash setup-home.sh
rm ~/.local/bin/mise
exec zsh -l
mise reshim
whence -p rg git gh mise
```

The `rm` removes the binary the `mise.run` installer put in `~/.local/bin`, which comes before `~/.nix-profile/bin` on PATH. `mise reshim` points the shims at the Nix copy. Done when `whence` prints four paths under `~/.nix-profile/bin`. The first run downloads about 1.3 GB.

The old formulae stay installed and are shadowed. To remove them:

```bash
brew uninstall bash coreutils gnu-sed grep rsync vim zsh atuin tmux direnv asciinema dockutil fd fzf jq moreutils mtr overmind ripgrep safe-rm switchaudio-osx go-task tree watch wget yq agent-browser fdupes mkcert nmap docker-compose gitleaks shellcheck stripe trufflehog usage diff-so-fancy difftastic gh git git-extras git-lfs lazygit ffmpeg imagemagick jhead librsvg exiftool gifsicle tesseract fastfetch immich-go rclone yt-dlp
```

Homebrew refuses to remove a formula that another installed formula depends on and names it. Leave those in place.

## 2026-11-13: Home Manager replaces GNU Stow

Home Manager now links the dotfiles and agent skills into `$HOME`, in place of GNU Stow and the two setup scripts built on it. The files keep their paths and `dot-` names, and the links still point at the checkout, so editing a file works as before. Homebrew, mise and the macOS scripts are unchanged.

### Changed

| Before | After |
|---|---|
| `setup-stow.sh`, `setup-skills.sh` | `setup-home.sh`, with the same `-n` and `-D` flags, plus `-b` to back up a file in the way |
| `.stowrc` and stow's walk of each package | `nix/links.nix`, one line per link |
| `stow!`, `reskill!` aliases | `relink!` |
| `zprezto/dot-zprezto` submodule | `prezto` flake input, linked to `~/.zprezto` from the Nix store |
| `vim/dot-vim/pack/themes/start/dracula` submodule | `dracula-vim` flake input, linked into a real `~/.vim` |
| `git submodule update --init --recursive` | `nix flake update prezto dracula-vim` |
| `tests/setup-stow.test.sh`, `tests/setup-skills.test.sh` | `tests/setup-home.test.sh`, which needs Nix |

- `bash setup.sh` installs Nix when it is missing, then runs `setup-home.sh`.
- A new file is linked only once it has a line in `nix/links.nix`. Stow linked whatever a package directory held.
- `~/.git-user.gpg`, `~/.git-user.template` and `~/.ssh/config.gpg` are no longer linked. Nothing read them there.
- The `vendor/` and `vendor-auto/` skills are linked from the Nix store with their invocation policy applied to the store copy. The tracked `SKILL.md` files are no longer rewritten, and a change to one of those skills reaches `$HOME` on the next `bash setup-home.sh`.
- A regular file where a link belongs stops the whole run before anything is linked. `setup-skills.sh` skipped such a file with a warning.
- Each app config is linked the same way on every machine: `~/.config/atuin`, `~/.config/karabiner` and `~/.config/mise` as whole directories, the rest as single entries. Stow chose per machine, depending on which directories already existed.

### Removed

- `stow` from `brew/Requirefile` and `brew/Brewfile`.
- `.gitmodules` and both submodules.

### Migrating a machine

Stow removes links by walking the package directories, so the old links have to come down before the pull removes the stow scripts.

Quit Herdr, Zed and Karabiner first. Once its link is gone, a running app writes its settings back as a regular file within seconds, and that file stops `setup-home.sh`. If an app has to stay open, run `bash setup-home.sh -b` in place of `bash setup-home.sh`: it moves each file in the way to `FILE.hm-backup` and links in the same step.

```bash
cd ~/dotfiles
bash setup-stow.sh -D && bash setup-skills.sh -D
git pull
rm -rf zprezto/dot-zprezto vim/dot-vim
find ~/.config/herdr-app ~/.config/zed -type d -empty -delete
curl -fsSL https://nixos.org/nix/install | sh -s -- --daemon --yes
bash setup-home.sh -n
bash setup-home.sh
exec zsh
```

The `rm` clears what the two submodules leave behind, and the `find` clears the empty directories stow leaves where Home Manager now puts a link. Done when `bash setup-home.sh` ends without an error and `readlink ~/.zshrc` prints a `/nix/store` path. If the run names an existing file or directory that would be clobbered, move it aside and run it again.

From the `rm` on, the shell running these commands has lost prezto, so its prompt prints errors such as `prompt-pwd: function definition file not found` until the `exec zsh`.

#### A machine with an earlier Nix install

The install line is for a machine without Nix. If `/nix` exists but `/nix/var/nix/profiles/default/bin/nix` does not, an earlier install is there with its store volume locked. Skip the install line and load its daemons:

```bash
sudo launchctl bootstrap system /Library/LaunchDaemons/org.nixos.darwin-store.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/org.nixos.nix-daemon.plist
```

If `setup-home.sh` then fails with `error: the user '_nixbld1' in the group 'nixbld' does not exist`, a macOS upgrade took the UIDs of Nix's build users. Nix's migration script recreates them at free UIDs:

```bash
curl --proto '=https' --tlsv1.2 -sSfL https://github.com/NixOS/nix/raw/master/scripts/sequoia-nixbld-user-migration.sh -o /tmp/nixbld-migrate.sh
bash /tmp/nixbld-migrate.sh
```

Both steps prompt for a sudo password, so run them in a terminal, not through an agent.

Going back to stow:

```bash
cd ~/dotfiles
bash setup-home.sh -D
git switch --detach 87abaa9
git submodule update --init --recursive
bash setup-stow.sh && bash setup-skills.sh
```

Nix stays installed after that. Removing it follows the uninstall section of the Nix manual.

## 2026-11-13: skills folded into the dotfiles layout

The merge left the old skills repo intact under `skills/`, with its own setup script, ignore file, gitleaks config and agent files. Those now sit where the rest of the dotfiles keep them, and `skills/` holds only skill packages.

### Changed

| Before | After |
|---|---|
| `skills/claude/` | `claude/`, stowed into `~/.claude` by `setup-stow.sh` |
| `skills/pi/` | `pi/`, stowed into `~/.pi/agent` by `setup-stow.sh` |
| `skills/setup.sh` | `setup-skills.sh`, which links only the skills and the global agent instructions |
| `skills/AGENTS.md` | `GLOBAL_AGENTS.md` |
| `skills/GLOSSARY-MAP.md` | `GLOSSARY-MAP.md` |
| `skills/.gitleaks.toml` | `.gitleaks.toml` |
| `skills/.gitignore` | folded into `.gitignore` |
| `skills/.claude/skills/sync-mattpocock-skills/` | `.claude/skills/sync-mattpocock-skills/` |
| `skills/skills/` | `skills/personal/` |
| `skills/skills-for-work/` | `skills/work/` |
| `skills/skills-pending/` | `skills/pending/` |

- `bash setup.sh` runs `setup-skills.sh` right after `setup-stow.sh`. Re-linking everything is `bash setup-stow.sh && bash setup-skills.sh`.
- `.gitleaks.toml` is read again. Under `skills/` gitleaks never loaded it, so its allowlist for the OAuth RFC texts did nothing. A `.gitleaks.private.toml` has to extend it to keep that allowlist: replace `useDefault = true` under `[extend]` with `path = ".gitleaks.toml"`.

### Added

- The `reskill!` alias runs `setup-skills.sh`.
- `tests/setup-skills.test.sh` covers the skills linker, and `tests/setup-stow.test.sh` covers the `claude` and `pi` packages.

### Removed

- `skills/add-skill.sh` and the `skills` alias that ran it.
- `skills/.serena/`, the Serena project config of the old repo.

### Migrating a machine

For a machine already on the merged layout. Stow removes links by walking the package directories, so the old links have to come down before the pull moves those directories.

```bash
cd ~/dotfiles
bash skills/setup.sh -D
git pull
bash setup-stow.sh && bash setup-skills.sh
find ~/.claude ~/.agents ~/.pi/agent ~/.config/opencode -maxdepth 2 -type l ! -exec test -e {} \; -print
```

Done when the `find` prints nothing. If the pull already happened, the same `find` with `-delete` in place of `-print` clears the dangling links, and the last setup line puts the new ones in.

## 2026-11-13: the skills repo now lives in dotfiles

The separate `jasonraimondi/skills` repo was merged into this one under `skills/`, with its full history. The old repo is archived and read-only, and its README points here.

### Changed

- Everything from the skills repo sits under `skills/`: the skill packages (`skills/skills`, `skills-for-work`, `vendor`, `vendor-auto`, `vendor-mattpocock`, plus the two `-pending` ones), the Claude and Pi settings (`skills/claude`, `skills/pi`), the global `skills/AGENTS.md`, `skills/setup.sh` and `skills/add-skill.sh`.
- `bash setup.sh` runs `skills/setup.sh` right after `setup-stow.sh`. `setup-stow.sh` itself leaves `skills/` alone, so re-linking agent config is `bash skills/setup.sh` (`-n` dry-run, `-D` delete).
- The `skills` shell alias runs `$DOTFILES_HOME/skills/add-skill.sh`.
- The Claude auto-mode settings name `~/dotfiles` and `jasonraimondi/dotfiles` as the trusted repo, with `macos` as the default branch.
- Skill changes are committed to `macos` in this repo.

### Added

- `skills/setup.sh` links `skills/AGENTS.md` to `~/.config/opencode/AGENTS.md`. opencode already reads `~/.claude/skills` and `~/.agents/skills`, so its skills need no extra links.

### Removed

- `skills/setup.sh` no longer links `AGENTS.md` for Cursor, Windsurf or Junie. `AGENTS.md` is linked for Claude, opencode and Pi.
- The Mixpanel tool allowlist in `skills/claude/settings.json`.

### Reading the old history

The 331 skills commits keep their original hashes, and their paths have no `skills/` prefix. `git blame` and `git log --follow -- <file>` trace a file back through the merge. `git log -- skills/<directory>` only reaches back to the merge.

### Migrating a machine

For a machine that still has its own clone of the skills repo. A machine that never had one only needs `git pull` and `bash setup-stow.sh && bash setup-skills.sh`. The commands below follow the layout from the entry above.

Run the steps in order. The old clone's `setup.sh -D` is the only thing that cleanly removes the old links, so it has to run before the clone is deleted.

1. **Find the old clone.**

   ```bash
   OLD="$(dirname "$(readlink ~/.claude/CLAUDE.md)")"
   echo "$OLD"
   ```

   Done when `$OLD` is the skills clone and `$OLD/setup.sh` exists. If it already prints a path ending in `dotfiles`, this machine is migrated and there is nothing to do.

2. **Carry over local-only work.** The old repo is archived, so nothing can be pushed to it.

   ```bash
   git -C "$OLD" fetch
   git -C "$OLD" status --short
   git -C "$OLD" log --oneline origin/main..HEAD
   git -C "$OLD" stash list
   git -C "$OLD" worktree list
   ```

   Save anything those show before going further:

   ```bash
   git -C "$OLD" format-patch origin/main --stdout > /tmp/skills-commits.patch
   git -C "$OLD" diff > /tmp/skills-wip.patch
   ```

   Two git-ignored files exist only on disk; keep them if they matter on this machine: `claude/settings.json.bak` and `.serena/project.local.yml`. Remove any extra worktree with `git -C "$OLD" worktree remove <path>` once its work is saved, because deleting the clone orphans it.

   Done when every line of output above is either saved to a patch or known to be disposable.

3. **Update dotfiles.**

   ```bash
   git -C ~/dotfiles checkout macos && git -C ~/dotfiles pull
   ```

   Done when `~/dotfiles/setup-skills.sh` exists.

4. **Apply the saved work**, if step 2 produced any.

   ```bash
   cd ~/dotfiles
   [ -s /tmp/skills-commits.patch ] && git am --directory=skills /tmp/skills-commits.patch
   [ -s /tmp/skills-wip.patch ] && git apply --directory=skills /tmp/skills-wip.patch
   ```

   The patches carry the old repo's paths, so `--directory=skills` only places changes to the `vendor*` packages. Apply anything else by hand to its new path from the table in the entry above.

   Done when `git status` shows the carried-over changes.

5. **Switch the links.**

   ```bash
   bash "$OLD/setup.sh" -D
   bash ~/dotfiles/setup-stow.sh -n && bash ~/dotfiles/setup-skills.sh -n
   bash ~/dotfiles/setup-stow.sh && bash ~/dotfiles/setup-skills.sh
   ```

   A conflict in the dry run means a real file sits where a link belongs. Stop and look at that file; `--adopt` would overwrite the repo copy with it. If the new setup fails after the old links are gone, `bash "$OLD/setup.sh"` puts them back.

   Done when the last command exits 0.

6. **Reinstall the Pi extension dependencies**, on machines that use Pi. `node_modules` is git-ignored, so it does not come with the pull.

   ```bash
   cd ~/dotfiles/pi/extensions/pi-peer && npm ci
   ```

7. **Verify.**

   ```bash
   readlink ~/.claude/CLAUDE.md ~/.claude/settings.json ~/.config/opencode/AGENTS.md
   find ~/.claude ~/.agents ~/.pi ~/.config/opencode -maxdepth 3 -type l -lname "*${OLD#"$HOME"/}*" 2>/dev/null
   find ~/.claude/skills ~/.agents/skills -maxdepth 1 -type l ! -exec test -e {} \; -print
   ```

   Done when the three links resolve into `dotfiles`, and both `find` commands print nothing.

8. **Delete the old clone**, from the same shell that set `$OLD` in step 1.

   ```bash
   echo "$OLD" && rm -rf "$OLD"
   ```

9. **Clear leftovers from dropped tools**, where those tools are not installed: `~/.junie`, `~/.cursor` and `~/.codeium` held only links from older setups. Look inside before deleting; on a machine that uses Cursor or Windsurf they hold live config.
