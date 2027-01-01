---
name: grill-page
description: Put questions for the user on the local question page (`grill-page`) instead of in chat. Use for a grill's rounds, for any decision only Jason can make, for a draft he must approve before it is sent, for checks he must run on finished work, or when another skill says to.
---

# Grill page

Put every question only Jason can answer on `grill-page` instead of in chat, even a round of one question. In a grill, `grilling` owns the design tree and record; this skill owns how each round is written and asked. When acting as Jason's EA, `ea-page` decides what belongs here.

## Ask a round

1. **Create one session folder** and reuse it for every round: `${AI_NOTEBOOK_PATH:?AI_NOTEBOOK_PATH is unset}/_bulk/<slug>/<stamp>-grill-page/` (`YYYY-MM-DD-HHMM`), using `inbox` when there is no notebook topic.
2. **Write the round** to a JSON file in that folder using [`references/questions-and-gates.md`](references/questions-and-gates.md) for "Write each question" prose clarity, `context` (`lines` optional, `1-60` default capped at `400`; inline code; pictures, sounds, videos and HTML files), `panel`, inline formatting and Gate rounds (Start gate, Check round, Draft gate). Link every ticket, PR or doc with its real looked-up URL in the title or question text (including references from `--topic`, since the sidebar topic is plain text).
3. **Push it:** `grill-page round <dir> <file> --topic "<ticket and work>"` from the target repository (or add `--repo <path>`), reusing `--topic` each round. Pushing while the latest round is open appends new questions or `settled` entries to the bottom while keeping Jason's typed drafts. A `warning:` line names what the page ignored in a round that is already up. Put a missing file in place at its path and the page shows it; for any other warning about a question, a dropped `escalated` or `multiSelect` included, push the corrected question once under a new `id` (the old one is taken) and say in it which question it replaces and that he can leave that one blank. The old question stays open but counts as withdrawn: whatever step 5 returns for it, act only on the answer to the new one. Give him the first URL printed (and ask him to open it if the output says no browser opened).
4. **Wait** with `grill-page wait <dir> [--replace] [--timeout <sec>]`:
   - **Claude Code / Antigravity (`agy`)** (reactive wakeup): run `grill-page wait <dir>` in the background while continuing independent work.
   - **Pi** (foreground wait): finish any independent cleanup or setup *first*, send `N waiting on you: <url>` as a progress message, then run `grill-page wait <dir>` in the foreground without a timeout.
   - One live waiter per open round, gates included (`wait` refuses duplicates without `--replace`, which stops the old waiter cleanly). A new round needs a new `wait`; an append does not. Each submitted, aborted or closed round is claimed atomically at most once (`.delivered`), so a repeat `wait` waits for the next round rather than replaying. An abort that no `wait` has printed still ends the next `wait` with exit 3 when a newer round is open, until a later round is submitted.
   - End chat messages with `N waiting on you: <url>`. Exit 2 means timeout — wait again before ending the turn. If Jason says the page is gone, run `grill-page open <dir>` without re-pushing. If he answers in chat instead, run `grill-page close <dir> --note "<brief answer>"` (the waiter prints the note and exits 4, but only while no newer round exists; act on the chat answer). `close` and that waiter also print `notSubmitted` when he had entered something on the page: his drafts, in the shape of step 5. A `notSubmitted` pick authorizes nothing, even on an escalated question; raise its notes and vetoes with him in chat before you act on what they touch.
5. **Read the answers** `wait` prints: `{ round, roundNotes, vetoes: [{ id, decision, reason }], answers: [{ id, escalated, selected, notes, skipped, unclear, attachments }] }`.
   - Check `round`: an unclaimed older submitted round arrives before a newer one; act on it, then run `wait` again.
   - Read `roundNotes`, `notes` (which can refine or override `selected`) and every `attachments[].path` before acting.
   - A question stays undecided when `skipped: true`, `unclear: true` ("Explain this" — `selected` is always stripped to `[]`) or its note is only a question. Act on nothing that depends on it (your recommendation included), keep it out of `settled`, and ask again next round with the explanation Jason asked for.
   - Each `vetoes` entry reopens that `settled` decision; follow the calling skill.
6. **Exit 3 means aborted:** stop the grill and say so in one line, without waiting or pushing another round.
7. **Mark the session done** once nothing waits on Jason (start gate and check rounds included): `grill-page done <dir> [--handoff <absolute path>]`. It refuses while a submitted round is unread; run `wait` first.

## Round envelope

```json
{
  "title": "Session expiry — [ABC-123](https://linear.app/example/issue/ABC-123)",
  "questions": [
    {
      "id": "expiry",
      "header": "Expiry",
      "question": "A reader who stays on the page for 30 minutes is signed out because only writes refresh the session. Should reads also keep it open?",
      "context": [{ "path": "/abs/path/session.ts", "lines": "12-24", "highlight": "18" }],
      "options": [
        { "label": "Touch on reads", "description": "Active readers stay signed in; adds one write per request.", "recommended": true },
        { "label": "Writes only", "description": "Avoids extra writes, but readers must sign in again." }
      ]
    }
  ],
  "settled": [{ "id": "S1", "decision": "Keep the 30-minute timeout", "reason": "Matches security policy." }]
}
```

- `questions` and `settled` share one `id` uniqueness namespace on both round 1 and appends. Pushing `settled` alone can only append to an open round.
- `grill-page log <dir>` prints answered and closed rounds as markdown, including user attachments. `grill-page list --open` lists every session of this repository (worktrees included) with an open round.
