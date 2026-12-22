---
name: atuin
description: Search Jason's shell history and past coding-agent threads with atuin. Use when asked how he ran, deployed, or set up something before, what he ran in a directory or on a day, or to recover a lost command; before guessing at an undocumented project command (deploy, seed, release, one-off script); or to find, read, or resume an earlier Claude Code or Pi conversation.
---

# Atuin

Atuin records every interactive shell command in a local SQLite database with its directory, time, duration, host, and exit code. Treat it as the lab notebook: the most recent successful run of a command is better evidence than any guess or README. It also captures coding-agent conversations as **threads**: for what an agent said, decided, or ran, go to [Threads](#threads).

## Steps

1. **Query** with the base command, adding filters from the table below:

   ```bash
   atuin search --search-mode fulltext --limit 20 \
     --format '{time}\t{exit}\t{duration}\t{directory}\t{command}' WORDS | cut -c1-200
   ```

   Agent launch lines in history carry inline JSON settings thousands of characters long; the cut keeps a match readable.

2. **Widen** when results are thin: drop the directory filter, swap in fewer or shorter words, raise `--limit`. Narrow when they're noisy: add `--exit 0`, a date bound, or more words.
3. **Answer** with the command verbatim plus its time, directory, and exit code. Prefer the most recent exit-0 run; say when the only matches failed. Done when you've cited a run, or listed the searches that came up empty.

## Filters

| Want | Flag |
|---|---|
| exactly one directory | `--cwd DIR` (exact match; subdirectories excluded) |
| anywhere in the current git repo | `--filter-mode workspace`, run from inside the repo |
| a time window | `--after '3 days ago'`, `--before 2026-01-01` (natural language and ISO dates both parse) |
| runs that worked | `--exit 0` |
| runs that failed | `--exclude-exit 0` |
| oldest matches instead of newest | `-r` |
| commands that start with the words | `--search-mode prefix` |
| most-run commands | `atuin stats --count 20 [PERIOD]` |

## Reading results

- **Fulltext, always.** The configured default is fuzzy, where `git` matches `STAGE=bill devbox stop`. Fuzzy results are noise for an agent.
- **Order.** Without `-r` you get the newest N matches, printed oldest first: the latest run is the last line.
- **Exit `-1`** means no end was recorded: a dev server killed with Ctrl-C, a closed shell, or a command still running (the current `claude` session shows as `-1`). `--exit 0` hides all of these, so drop it when hunting for a long-running command.
- **Multiline commands** (pasted blocks) span several output lines. Add `--print0` when piping results into another tool.
- **Paste junk** shows up too: a prompt pasted with its command (`~/C/a/app ❯❯❯ git push`, exit 127). Skip it.
- **Worktrees.** Jason works in Herdr worktrees under `~/.herdr/worktrees/<org>/<name>/…`, so one repo's history is spread across many directories that neither `--cwd` nor `workspace` joins. Search without a directory filter and read the directory column.
- **Secrets.** History and threads can hold tokens and passwords inline. Quote the command's shape and replace the secret with a placeholder.

## Threads

1. **Find** the thread. Every word must appear; quote words to match them as a phrase.

   ```bash
   atuin threads search --limit 10 WORDS | cut -c1-200
   atuin threads list --workspace DIR --exclude-subagents --limit 20 | cut -c1-200
   ```

   `search` takes `--harness claude-code` or `--harness pi`, but has no directory or date filter: add `--style json` and read `.session.cwd` and `.session.updated_at`. `list` takes `--workspace DIR` (subdirectories included) and `--since` (RFC 3339 only).

2. **Read** it through a file, since one thread can run to tens of thousands of characters: `atuin threads show ID --style plain > FILE`, then grep `FILE` for the part you need.
3. **Answer** with the thread's ID, title, and date. Done when you've cited a thread, or listed the searches that came up empty.

- **Your own session is captured live**, so it often ranks first in `search` and is usually what `latest` means. Skip it and pass explicit IDs.
- **Resuming** is Jason's to run, because it launches an interactive agent. Give him the output of `atuin threads resume --print ID`; always pass the ID, since without one it opens a picker.
- **`no daemon is running`** means capture has stopped too. `atuin daemon start` brings it back.

## Read-only

This skill only reads. `--delete`, `--delete-it-all`, `history prune`, and `history dedup` destroy history and any captured output irreversibly; run them only when Jason asks for that exact deletion. Threads hold work conversations and `auto_sync` is off, so `atuin sync` and `atuin hub` also wait for him to ask.

## Setup

These change config, so offer them; run only on a yes. `~/.config/atuin/config.toml` is `~/dotfiles/config/atuin/config.toml`, so each one leaves a dotfiles diff to review.

- **Threads on a new machine.** `atuin setup --only --threads --mcp --daemon --agents claude-code --agents pi`, then `atuin threads import --harness claude-code` and again with `--harness pi` for older conversations. Setup also switches `search_mode` to `daemon-fuzzy`. Leave out `--mods`: the nixpkgs build ships without Atuin's mod, and the flag fails the whole setup. `atuin threads setup`, which the docs recommend, needs 18.29.0.
- **Agent attribution.** `atuin setup --only --agent-history --agents claude-code` adds hooks to `~/.claude/settings.json` so the Bash commands an agent runs land in history tagged with its name. Until then every entry is Jason's own, and agent commands are absent. Once installed: `--author '$all-user'` for his commands, `--author '$all-agent'` or `--author claude-code` for agents'.
- **Output search.** `atuin output search WORDS` searches what commands printed, but only after `atuin setup --only --output-capture --daemon` (starts the daemon and pty-proxy; needs a new shell). Before that it errors with `output capture is disabled`.
