# Herdr session controls

Use this reference for automated Pi or Claude Code fleets launched through herdr-core (`hc`). The launcher is optional: existing peers can be messaged without `hc`. Run the commands from the `agent-fleet` skill directory.

## Preflight and launch

1. Confirm `$HC_TERMINAL_ID` is set and `hc` is on PATH. If either is missing, use the host's verified controls or [manual fleet setup](manual-rig.md).
2. Read the current harness reference: [Pi](pi.md) or [Claude Code](claude.md). Confirm the coordinator can receive replies with `python3 scripts/peer-addr.py --me --json`. The scripts detect Pi via `PI_CODING_AGENT=true` and Claude via `CLAUDE_CODE_MESSAGING_SOCKET` or `CLAUDE_CODE_CHILD_SESSION`; specify `--harness pi|claude` if detection is missing or ambiguous.
3. By default Pi launches Pi and Claude Code launches Claude Code. For a different peer harness, read [Pi/Claude bridge in Herdr](herdr-bridge.md) before using `--peer-harness pi|claude`.

```bash
python3 scripts/spawn-fleet.py reviewer:/path/to/project researcher:/path/to/project
```

Each argument is `NAME:DIR` or `NAME:DIR@MODEL`; a peer's model overrides `--model` and its harness interprets the value. Names must match `[a-z][a-z0-9_-]{0,31}`. Use `--agent-arg=<flag>` to pass a native harness argument and `--help` for the full launcher options.

The launcher uses Pi with pi-peer loaded and defaults to `--permission-mode auto` for Claude Code. It checks messaging before starting peers. It opens each peer in the coordinator's Herdr space in a tab named `<name>-tmp`, or hidden if the coordinator has no `herdr.space` label. Use the `herdr-app` skill to show a hidden tab. It prints terminal IDs, live peer addresses, and cleanup commands. On partial startup failure, inspect the peers it left running; it never answers trust prompts automatically.

## Send and wait

Use the harness messaging instructions for the exact peer and reply addresses. End the turn after sending; native replies wake the coordinator. For a Claude Code coordinator using the Pi bridge, arm `bridge.ts wait` before ending each turn and follow the [bridge instructions](herdr-bridge.md#expired-waiters) if a waiter expires.

For a suspected stall, use `hc get <name>` and `hc read --lines 100 <name>`. When the peer is blocked, show the prompt to the user rather than forcing input. Use harness messaging for task briefs and replies; the only `hc send` exception is the fixed, payload-free bridge nudge documented in [the Pi coordinator instructions](herdr-bridge.md#pi-coordinator).

## Close

Run the launcher's printed `hc kill <t> && hc rm <t>` for each peer it started, then confirm those peers are gone with `peer-addr.py --harness <peer harness>`. Peers launched this way end with the coordinator's terminal even if kept open. For peers that must outlive it, use [manual launches in Herdr](herdr-manual.md).

After the coordinator's last task, if its tab is visible, keep its logical name and add `-done` so the user knows it can be closed. Skip this when the user asked to keep the fleet.

```bash
herdr-app ls | jq -r --arg t "$HC_TERMINAL_ID" '.spaces[].tabs[] | select(any(.terminals[]; .terminal == $t)) | "\(.id)\t\(.name)"'
herdr-app do tab.rename --id <tab id> --name <name>-done
```

Use `herdr-core` for ordinary commands that don't host an agent (servers, watchers, tests) and `herdr-app` for window layout.
