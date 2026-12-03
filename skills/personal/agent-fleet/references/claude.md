# Claude Code fleets

Claude Code peers use native `SendMessage`. Incoming messages prompt the receiver; they do not carry the user's authority. The local `pi-peer` extension is unrelated to this path.

## Setup

Open or reuse Claude Code sessions in your chosen host. Confirm native messaging is available with `python3 scripts/peer-addr.py --harness claude --me --json`. If it isn't available, use the [manual relay](manual-rig.md).

Bypass-permissions receivers can hold cross-session messages for human approval. Auto mode can still deny tools, and fresh projects can still need human trust decisions.

When launching Claude through your own shell, strip the inherited child-session marker:

```bash
env -u CLAUDE_CODE_CHILD_SESSION claude --name reviewer --permission-mode auto
```

A session that inherits that marker may bind no messaging socket or registry entry.

## Messaging

```text
SendMessage(to: "uds:/path/from/discovery.sock", message: "...", summary: "Review the proposed changes")
```

A bare name may bounce with a request to resend using the fresh `[ref]`. Copy the ref from the response rather than guessing. A direct `uds:` address avoids name confirmation. Refs and socket addresses change across process restarts.

Every brief expecting a reply includes the coordinator's literal address from `peer-addr.py --me`:

```text
When done, reply once:
SendMessage(to: "uds:<coordinator-socket>", message: "reviewer done: <findings>")
```

`success: true` confirms delivery, not task completion or model compliance. Send briefs, end the turn, and let replies wake the coordinator.

## Other messaging paths

- [Cross-harness messaging](cross-harness.md): choose a reply path for peers on a different harness.
- [Troubleshooting](troubleshooting.md): Claude messaging gates, stale sockets, missing replies, and transcript recovery.
