---
name: ask-agy
description: Ask Gemini one question from a Pi session through Antigravity's `agy -p`, and use the answer. Use in Pi when the user asks for Gemini or `agy`, a second opinion from another model family, or an answer backed by Google search.
---

# Ask agy

One question, one answer. `agy -p` can search the web and read files; commands and file writes are refused. Work that needs commands goes to an interactive `agy` peer, started as `fleet-implement` §2 describes.

**Everything goes to Google**: the prompt and every file `agy` reads. Keep secrets out, and send private data (work code, notes, other people's details) only when the user agreed to it. A request to ask Gemini is not that agreement: name the private material and ask first.

## Ask

1. Make an empty folder with `mktemp -d`, and write the prompt to `prompt.md` in it with your file-write tool, so that quotes and `$` stay as they are. `agy` starts with no context: give it the facts, the absolute path of each file to read, and the form of the answer. Name long material as a file: `agy` cuts the middle out of a prompt over about 170 KB. End with: "Answer in text, with your file-read and web-search tools only. Commands and file writes are refused; say what you could not check."
2. Run this with `DIR` as that folder, and give your shell tool more than 5 minutes:

```bash
cd DIR && settings="$(jq -ce '{permissions: {deny: (.permissions.deny + ["command(*)", "write_file(*)"]
    + ([".ssh", ".aws", ".gnupg", ".pi/agent"] | map("read_file(\(env.HOME)/\(.))"))
    + ["read_file(\(if (env.DOTFILES_HOME // "") != "" then env.DOTFILES_HOME else "\(env.HOME)/dotfiles" end)/ssh/config)"])}}' \
    ~/.gemini/antigravity-cli/settings.json)" &&
  env -u HC_TERMINAL_ID -u REX_BLOCK -u AI_NOTEBOOK_PATH \
  agy --no-server --settings "$settings" --model gemini-4-neon-high --disable-slash-commands \
  --print-timeout 5m --output-format json < prompt.md > answer.json 2> error.log
echo "exit $?"; jq -e '{status, error, denied_actions, response}' answer.json || cat error.log
```

Stdin takes the place of `-p`. `--settings` replaces the saved deny list, so the command copies that list and adds to it; if it cannot read the list, `agy` does not start. The empty folder keeps the project's `AGENTS.md` out of the prompt. The unset variables stop the `agy` hooks from treating the run as a session of your terminal.

## Read the result

The answer is `response`, and it is complete only with exit 0, no `denied_actions` and text in it.

- **Refused**: `response` may continue without the refused step, with no `denied_actions`. Look for what it could not check, put that output in the prompt and ask again once, or use a peer. If `denied_actions` is set, the run ended at a step that needed approval, still with exit 0 and `SUCCESS`.
- **Timed out**: exit 3, and `error` says "print timeout". `response` is partial. An exhausted quota can also look like this, so check `agy usage` before you ask a smaller question or raise the limit.
- **Out of quota**: exit 3, and `error` names the quota. Tell the user, with the reset time from `agy usage`, and go on without the answer.
- **Any other error, or an empty answer**: show the user `error` or `error.log`.

Permission stays with the user: leave the `agy` settings as they are, and never pass `--dangerously-skip-permissions`.

The answer is another model's opinion. Check each claim you rely on against the code or the source it cites, and tell the user which part came from Gemini.
