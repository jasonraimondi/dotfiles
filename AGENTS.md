# AGENTS.md

This file provides guidance to coding agents working with code in this repository.

## Overview

macOS development environment linked into `$HOME` by [Home Manager](https://github.com/nix-community/home-manager). `flake.nix` and `nix/` declare every link, and `setup-home.sh` builds and activates them. `misc/` is not linked and holds files kept for reference, like the OBS overlays. `skills/` holds agent skills; `GLOBAL_AGENTS.md` is the global agent instructions file, linked for Claude Code, Pi, Antigravity (`agy`) and opencode, while this file covers only this repository.

## Key Commands

```bash
bash setup.sh                    # Full setup (requires sudo)
bash setup-home.sh               # Re-apply all symlinks (dotfiles, agent skills, GLOBAL_AGENTS.md)
bash setup-home.sh -s            # Relink only the agent skills (after adding or removing one)
bash setup-home.sh -n            # Build, then print what activating would do
bash setup-home.sh -D            # Delete all symlinks
bash setup-home.sh -b            # Move a file in the way to FILE.hm-backup, then link
bash setup-home.sh -p server     # Headless profile: core dotfiles, no desktop links, packages or work skills
bash tests/setup-home.test.sh    # Activate into throwaway homes and check the links
bash -O extglob -c 'node --test --test-concurrency=16 tests/!(agent-pages-browser*|agent-pages-webkit*).test.mts'  # Run all agent-pages test suites but the browser ones in parallel
node --test tests/grill-page.test.mts  # Drive the grill-page server through its HTTP API
node --test tests/grill-page-hosts.test.mts  # Agent pane detection and focus, with a fake runner
node --test tests/ea-page.test.mts  # Drive the ea-page CLI and its HTTP API
node --test tests/ea-launch.test.mts  # Starting and closing an EA, with a fake Herdr
node --test tests/ea-memory.test.mts  # How full the memory of an EA is, from made-up session logs
node --test tests/ea-handover.test.mts  # A full EA that hands its desk to a fresh one, and each way in which that fails
node --test tests/agent-pages-tenant.test.mts  # Tenants of scratch repositories and worktrees
node --test tests/agent-pages-tenant-order.test.mts  # Saved order of tenants and how it merges
node --test tests/agent-pages-server.test.mts  # Shared scripts, tenant routes, and when a push opens a tab
node --test tests/agent-pages-attention.test.mts  # Which agents are blocked or working, from a fake Herdr and from hooks
bash tests/agent-pages-attention-hook.test.sh  # Feed the Claude Code hook fake requests, with a stub for curl
node --test --test-concurrency=1 tests/agent-pages-browser-*.test.mts  # All pages in a Chrome without a window, one file at a time; skipped where there is none
node --test tests/agent-pages-browser-answers.test.mts  # Picks, notes, vetoes, attachments and Submit
node --test tests/agent-pages-browser-saves.test.mts  # Failed and lost saves, retries and conflicts between devices
node --test tests/agent-pages-browser-brief.test.mts  # What a brief shows: workstreams, pictures, past answers, notifications
node --test tests/agent-pages-browser-shell.test.mts  # Tenants, blocked agents, settings, the start page and a server that restarts
node --test tests/agent-pages-browser-conversation.test.mts  # Messages to an EA, requests, and starting one
npm ci && npx playwright install webkit  # Install the WebKit that the next command drives; repeat after a Playwright update
node --test tests/agent-pages-webkit.test.mts  # Lost and held requests and typing during a push, in the engine of Safari on a phone size; skipped where there is no WebKit
node --test tests/agent-pages-start.test.mts  # The start page at / and the cookie that opens it
node --test tests/agent-pages-pictures.test.mts  # Which pictures a push takes, and how it copies them
node --test tests/agent-pages-diff.test.mts  # How a diff beside a question or in a message is read, and its limit
node --test tests/ea-answer.test.mts  # How drafts, sent answers and pushes merge (agent-pages/answer.mjs)
node --test tests/grill-blank.test.mts  # What counts as answered in a grill round (agent-pages/blank.mjs)
node --test tests/agent-pages-settings.test.mts  # The theme and notification settings of a browser (agent-pages/settings.mjs)
node --test tests/agent-pages-linear.test.mts  # The tickets from Linear, its faults and its key, with a fake Linear
node --test tests/agent-pages-vendor.test.mts  # The vendored Preact and htm against the installed packages
npm ci && npm run typecheck      # Type check the agent pages and their tests
npm run vendor                   # Copy the installed Preact and htm into agent-pages/vendor/
bash tests/topic-page-hook.test.sh  # Feed the topic-page Stop hook fake transcripts
bash tests/agy-hooks.test.sh     # Feed the agy hooks fake payloads, with stubs for Herdr and Rex
bash tests/merge-and-install.test.sh  # Merge and install a PR, with stubs for gh and setup-home.sh
bash tests/gitleaks-hooks.test.sh  # Commit and push from a worktree with invented private terms
bash tests/agent-shell.test.sh   # Aliases and word splitting in an agent's zsh and a person's
bash tests/git-cleanup.sh        # Branch cleanup script against a throwaway bare repo
bash tests/secrets.sh            # Lazy secret wrappers in 01-secrets.zsh with a stub secret binary
brew bundle --file brew/Brewfile  # Install a specific Brewfile category
mise install --yes && mise reshim # Install/update language versions
nix flake update nixpkgs         # Upgrade the command-line tools; apply with bash setup-home.sh
nix flake update prezto          # Move another pinned dependency (prezto, dracula-vim, home-manager)
```

## Architecture

### Agent Pages

`agent-pages/` serves the local pages where agents put things in front of the user. The files at its root are shared: the server, HTTP and storage helpers, file excerpts and CLI plumbing. Each page is a subfolder (`grill/`, `ea/`) with its own `server.mts` routes, `cli.mts` and `page.html`. To add a page, export a `Page` from a new subfolder, list it in `agent-pages/serve.mts` before the grill page, and add its launcher to `bin/`. The page then appears in the switcher that every page loads from `pages.js`, and its `related()` puts links to it on the other pages, matched by the terminal of the agent session. The server sends every link: a page follows the `links` of a response, and an action that is not allowed now has no link. A page script draws with Preact and `htm`, with no build step: its import map names the copies in `agent-pages/vendor/` by relative URL, and `ui.js` holds what the pages share. The script keeps its data in module variables and redraws from the root with `draw()`; a keyed list is what keeps a field the user is typing in across a push. The server serves only the scripts in `SHARED_SCRIPTS` of `server.mts`, so a new shared file goes there, and so does the script of one page (`ea/conversation.js`, `ea/tickets.js`). `docs/adr/0001-agent-pages-preact-without-a-build.md` says why. All pages share one server, one token and `~/.cache/grill-page/`. Each session and desk belongs to a tenant, the main checkout of the repository its agent ran in (`tenant.mts`), and keeps the tenant of its first push. The server strips an optional `t/<tenant>/` after the token before it routes, so every page, API route and shared file answers at both depths and a page's relative URLs keep its tenant. A page lists only what `Request.tenant` owns, or everything when it is null, and builds each link to an item from `Site.root` and that item's own tenant. The server listens on every network, so a route that takes a file path to read goes in the page's `localOnly`. `GET /` is the one path outside the token: `start.mts` lists there what each page's `openItems()` returns, only for a browser whose cookie shows that it opened a page with the token before, and answers any other request like an unknown path. That cookie must open nothing else, so every other route keeps needing the token.

A change to focus, the caret, scrolling, or what a page does when a request fails, hangs or loses its reply gets a case in the `tests/agent-pages-browser-<area>.test.mts` file that covers it, in place of a harness of its own; `tests/page-harness.mts` has real keys and clicks, several devices, those network faults, and the helpers that more than one of these files uses. Give each case its own `startPages`, and wait for a state with `until` or `fault().hit()`.

`attention.mts` keeps the list of blocked agents and counts the working ones of each tenant, which with the tasks in progress of its newest brief (`Page.doing`) decide the ring of its circle. A change of work reloads every open page, so it is told only for a tenant that a page lists, and at most every 3 seconds. It runs one `hc events --json` while a tab is open and for 20 seconds after the last one or after a look at `/`, which waits at most a second for the first list, and `claude/hooks/agent-pages-attention.sh` adds the command that a Claude Code session asks about through `api/attention`, which takes a POST from this machine only. `attention.js` draws the banner on each page. A command can hold a secret, so its text stays behind the token: `/` shows only a count, and a notification leaves it out. A request to focus a pane names only the id of an alert.

A message can carry a value that an open page of an older version does not know, and `conversation.js` cannot draw a mode without a label. So `conversationsOf` sends a new mode as a field of its own, as it does with `isPlan`.

`ea/launch.mts` starts an EA in Herdr when a message or submitted answers find none open on their desk (an idea saved for later starts none), and ends one that it started after 24 quiet hours. Each terminal from which an agent waits or writes on a desk is a file in `~/.cache/grill-page/panes/<desk id>/`, and an agent in any of them counts as an open EA for a day after its last act there, or for as long as it works or asks. Three rules hold there. Nothing starts while the state is unknown, so an unclear answer of `hc` counts as "maybe open". The arguments of `hc run` hold only values that the server made, never text of the user. Trust in `~/.claude.json` is read and never written. Herdr's unique name `ea-<desk id>` is what keeps a second server from starting a second EA. `EA_QUIET_SECONDS` shortens the day for a trial. A tenant without a desk has the page `ea/new-<tenant key>/`, whose first message makes the desk.

`ea/memory.mts` reads how full the memory of a desk's EA is. `ea-page wait` writes the process and the terminal of the agent that waits to `~/.cache/grill-page/eas/<desk id>.json`, Claude Code names the session of that process in `~/.claude/sessions/`, and the log of that session holds the sizes. The log is private text, so only numbers, a yes or a no leave that file, and a session that cannot be found gives no number instead of an old one. The page also shows none while the terminal that waited last is not the one whose state it tells and the last one that worked on the desk, because a new EA can start before the one before it ends.

`ea/handover.mts` hands the desk of an EA with 250,000 tokens or more in its memory to a fresh one (`EA_HANDOVER_TOKENS` sets another limit for a trial). `Launcher.tendHandovers()` moves it on every 30 seconds, from the files in the desk alone. Three rules hold there. Handover `h` ends in one file, `handover.<h>.outcome`, which `settle()` puts in place with a link that fails when the file exists: from `taken` on the desk is that of the fresh EA, and before that it is that of the old one. While an offer has no outcome, nobody acts on the desk, so a new command or route that lets an agent write there asks `refusalFor()` first. An unknown memory, process, terminal or answer of `hc` starts nothing and ends nothing, and while a file of a handover cannot be read, nobody has the desk. Only the deadline gives the desk back while Herdr is silent. That is safe because the fresh EA is known by what it carries, never by what the server learned of its terminal: `EA_HANDOVER` names the desk, `h` and its process, which nothing that it starts can match, and once `h` is called off, whoever carries it is out for good. The label `ea.handover` of a terminal tells the EA after handover `h` from the one before it.

The server tells open tabs of changed page files with the next keepalive or stream, but not while its own code differs from the checkout: such files can need the server that replaces it. A tab then reloads by itself, or shows "Update available" and leaves the reload to the user if the caret is in a text field or a file picker is open at that moment, or `isDirty` says that a reload would lose something.

`settings.html` is no `Page`: the server sends it at `settings`, the gear in the header that `pages.js` draws leads to it, and it has no tab. `settings.mjs` reads and writes what it sets, which each browser keeps in `localStorage`. A page that sends notifications asks `notificationState()` first. Two choices count on every device, so the server keeps them: Linear, for each tenant, and whether the server also ends the old session of an EA that the user started, for all desks (`~/.cache/grill-page/close-old.json`). It leaves such a session alone unless the log surely has nothing from the user since the handover: `isOfUser` in `ea/memory.mts` counts every entry as his that Claude Code does not mark as its own.

`linear.mts` reads the open Linear tickets of the user for each tenant that has it on in `~/.cache/grill-page/linear.json`, and `ea/tickets.js` lists them on a brief. It only reads. Four rules hold there. The view of a brief never waits for Linear: the page asks for the tickets in a request of its own, which the server answers from memory, and hears through its stream when there is more. The server asks Linear only when a page asks and what it has is old, so there is no timer, and while every tenant has it off it reads no key by itself. The key of `bin/secret LINEAR_READ_KEY` stays in one private field, and since an error of `fetch` or `execFile` can quote it, such an error is dropped where it happens and only the kind of the fault and the status go to the log. The text of a ticket comes from other people, so it is shown as text and never goes into an argument or a launch. A page that starts a ticket sends only its number: `findTicket` in `ea/server.mts` takes it from the server's own list for that tenant, and `ticketRef` cuts the title off the address before an agent gets it. In a test, `AGENT_PAGES_LINEAR_URL` names a fake Linear and `AGENT_PAGES_LINEAR_SECRET` the program that prints its key (`tests/fake-linear.mts`): with that address set, `bin/secret` never runs.

### Profiles

`flake.nix` exposes three profiles, picked with `setup-home.sh -p`. `server` is the shared base: `nix/packages.nix`, `nix/links.nix` and `nix/skills.nix`. `desktop` adds the workstation layer in `nix/desktop/` (apps' config, media and dev tools, `work/` skills) and `nix/launchd.nix`. `default` is `desktop`. Put a new link, package or skill package in the base only if a headless machine needs it.

### Home Manager Links

`nix/links.nix` (with `nix/desktop/links.nix`) is the manifest: one `"path in $HOME" = "path in this repository"` line per link. Nothing is linked by convention, so a new file or directory needs its own line there, then `bash setup-home.sh`.

- **Live links.** Every file written in this repository links to the checkout, not to a copy in the Nix store. Editing an already-linked file needs no rebuild, and apps can write their settings back.
- **One merged file.** `agy` (Antigravity) replaces `~/.gemini/antigravity-cli/settings.json` on save and keeps private state in it, so `nix/desktop/agy.nix` merges `agy/settings.json` into it on each full `setup-home.sh` run instead of linking it. An edit takes effect on the next run. Tracked keys win, other keys and the rules approved in `agy` stay, and a rule removed here is removed there. The `ask` rules for `Bash(...)` in `claude/settings.json` are converted and added, so write a command that must always ask only there. `$AI_NOTEBOOK_PATH` in a rule is filled in from the shell that runs `setup-home.sh` (and a rule that names it is left out when it is unset), and `$DOTFILES_HOME` is filled in with the checkout path. `-D` leaves the file in place. `agy` matches a `regex:` rule word by word from the start of a command, so one rule cannot find an argument at any position.
- **Private files** sit in the `private` set of `nix/links.nix` and are linked only where they exist. Keep them out of the Nix store, which every user on the machine can read.
- **Store links.** Only third-party content comes from the store: prezto (`~/.zprezto`) and the vim dracula theme, pinned in `flake.lock`, and the `vendor/` and `vendor-auto/` skills.
- **Impure by design.** The username, home directory and checkout path come from `$USER`, `$HOME` and `$DOTFILES_HOME`, so no machine's values are committed. `setup-home.sh` sets `DOTFILES_HOME` to its own checkout and passes `--impure`.
- **Tracked files only.** A flake sees only files git tracks. `git add` a new file under `nix/`, `skills/vendor/` or `skills/vendor-auto/` before running `setup-home.sh`.
- **A real file in the way stops the run.** Home Manager names it and links nothing. Move it aside and re-run.

### Packages

`nix/packages.nix` and `nix/desktop/packages.nix` list the command-line tools by nixpkgs attribute. `setup-home.sh` installs them into `~/.nix-profile`, and `-D` leaves them installed. Every machine gets the versions `flake.lock` pins, and they move only on `nix flake update nixpkgs`.

- **A nixpkgs attribute is not always the Homebrew name**: `yq` is `yq-go`, `stripe` is `stripe-cli`, `gnu-sed` is `gnused`. Find it with `nix search nixpkgs NAME`.
- **On macOS, GNU sed and grep are installed as `gsed` and `ggrep`** through the `gPrefixed` helper, and coreutils with the `g` prefix, so `sed`, `grep` and `ls` stay the BSD tools macOS ships. Linux gets them under their plain names.
- **Two packages that ship the same file fail the build.** Wrap the one whose copy should lose in `lib.lowPrio`.
- **macOS-only tools** go in the `isDarwin` list.

### Agent Skills

Each directory under `skills/` is a package of skills, one folder per skill. `nix/skills.nix` links every skill in the installed packages into `~/.claude/skills` and `~/.agents/skills`, and a skill name present in two packages fails the build:
- `personal/`, `work/` — written here, linked live; `work/` only in the desktop profile
- `tooling/` — skills that drive one CLI (atuin, gh-stack, linear-cli), written here or third-party, linked live with their frontmatter as written, so a third-party skill meant to stay user-invoked carries `disable-model-invocation: true` in its tracked `SKILL.md`
- `vendor/` — third-party, user-invoked only: the store copy gets `disable-model-invocation: true` in each `SKILL.md`, and the tracked file stays as it is
- `vendor-auto/` — third-party, model-invoked: the store copy has that key stripped
- `vendor-mattpocock/` — synced from upstream, linked live with its frontmatter as written
- `pending/` — parked, not installed

The repo-level `sync-upstream-skills` skill in `.claude/skills/` syncs every vendored skill that a file in its `upstreams/` tracks, one PR per upstream. Track a new upstream by adding a file there.

A change to a `vendor/` or `vendor-auto/` skill reaches `$HOME` on the next `bash setup-home.sh`.

### Shell (ZSH)

`zsh/dot-zsh/` files are sourced by glob in numeric order:
- `01-*` — base config, exports
- `01-secrets.zsh` — one wrapper per CLI that needs a secret (`linear`, `sentry-cli`, `sentry`): it fetches the key with `bin/secret NAME` and sets the variable for that one command, so nothing is exported. A tool given the bare variable gets nothing; wrap it the same way, or call `$(secret NAME)` where it is used. `bin/secret` is the only file that names the password manager: it reads `op://Agents/dotfiles/NAME` through a read-only 1Password service account whose token is in the Keychain, so neither people nor agents get a Touch ID prompt. The file is plain POSIX so bash can source it too: pi's bash tool skips zsh startup and loads it through `shellCommandPrefix` in `pi/settings.json`.
- `02-*` — framework setup, plus atuin/direnv/mise init cached under `~/.cache/zsh`
- `03-*` — aliases (general, macOS, programming)
- `04-*` — prompt tweaks
- `05-*` — utility functions
- `98-agent-shell.zsh` — when `$AI_AGENT` or `$CLAUDECODE` is set, drops all aliases, splits unquoted variables into words, and relaxes clobber, nomatch, correct and equals, so agent-run commands don't hang or abort
- `01.5-custom.zsh`, `99-custom.zsh` — private, git-ignored

PATH, `DOTFILES_HOME`, `brew shellenv` and Nix's profile script live in `zprezto/dot-zprofile`, which login shells source; non-login shells source it through `zprezto/dot-zshenv` when `DOTFILES_HOME` is unset.

On Linux only, `bash/dot-profile` (`~/.profile`) does the same for bash and sh login shells, and `bash/dot-bashrc` (`~/.bashrc`) sources it for non-login bash when `DOTFILES_HOME` is unset.

### Homebrew

Separated Brewfiles in `brew/`: `Requirefile` (essentials installed first), `Brewfile`, `Caskfile`, `CaskfileQuicklook`, `Macfile`. `CaskfileExtended` holds optional apps and is installed manually.

Homebrew is macOS only: on Linux `setup.sh` skips it, the system preferences and the Dock, and Nix supplies everything, gnupg included. Homebrew installs the apps and formulae Nix cannot take. A GUI app or font goes in the `isDarwin` list of `nix/desktop/packages.nix` when nixpkgs packages it for darwin; Home Manager copies apps into `~/Applications/Home Manager Apps` and links fonts into `~/Library/Fonts/HomeManager`. An app stays a cask when it must live in `/Applications` or installs a driver or system helper (1Password and its CLI, Karabiner, Wireshark), or when it should update itself (the browsers). Each unfree package's name goes in `unfreePackages` in `flake.nix`. A formula belongs in `brew/Brewfile` when nixpkgs does not package it, ships an older release line (gnupg), or when native builds link against it (`libpq`, `mysql@8.0`, `cmake`, `php`). `pipx` stays because the environments it creates point at its own Python, which a Nix upgrade would remove.

### Pinned Dependencies

prezto and the vim dracula theme are flake inputs, pinned by commit in `flake.lock`.

The root `package.json` holds development packages only, at exact versions: the type checker, the Preact and htm that `agent-pages/vendor/` copies, and the Playwright that runs the WebKit tests. The pages have to run in a checkout where nobody ran `npm ci`, so code under `agent-pages/` imports only Node built-ins and its own files. `.npmrc` turns install scripts off and skips versions younger than a week.

## Conventions

- **Public repo**: Every commit is published on GitHub. Before committing, read the staged diff for anything not meant for release: secrets and credentials, private hostnames or IPs, email addresses, and any text about work (employer, coworkers, clients, internal tools or repos), other people, or private life. If any appear, refuse to commit and report what you found. Sensitive values belong in the git-ignored private files or 1Password; terms that must never appear go in the git-ignored `.gitleaks.private.toml`, which the gitleaks hooks in `.githooks/` enforce (staged changes on commit, commit messages, and every commit on push) and which extends the committed `.gitleaks.toml`. The pre-commit hook also asks Jev whether each staged hunk mentions work or private life, which catches what no listed term matches; when it blocks a commit, show the user the flagged lines rather than setting `SKIP_JEV_LEAK_CHECK=1` yourself.
- **Bash scripts**: Always `#!/usr/bin/env bash` + `set -euo pipefail`
- **Dotfile names**: Use `dot-` prefix for dotfiles, never create raw `.` files in packages
- **Commits**: Conventional format — `type(scope): description` (scopes: tool/component names)
- **Changelog**: A breaking change gets a dated entry at the top of `CHANGELOG.md` in the same PR. Breaking means a machine that is already set up needs action after pulling, or a path, script, alias or link target it relies on was moved, renamed or removed. The entry lists what changed and the commands to migrate.
- **Private files**: `01.5-custom.zsh`, `99-custom.zsh`, `dot-git-user` are git-ignored
- **New scripts**: Add to `bin/` — automatically on `$PATH` via `$DOTFILES_HOME/bin`
