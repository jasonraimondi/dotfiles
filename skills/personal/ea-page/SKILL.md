---
name: ea-page
description: Show Jason a status brief on the local EA page (`ea-page`), and collect his answers. Use when you act as his EA, at the start of the session and whenever you have status, questions, concerns or actions for him.
---

# EA page

Show Jason one **brief** covering every workstream: current state, actions only he can take, decisions, drafts, gates, checks and concerns. Put everything the EA needs from him here, even for one workstream. Use `grill-page` only for an interview such as a grill, and answer chat questions in chat.

## Session loop

1. **Find or create the desk.** Run `ea-page next` (resolves this repo's newest desk; run `ea-page list` to see all desks for this repo, with `<dir>` as the last tab-separated field). Unless it prints `note nothing to do` or reports no desk registered for this repo, reuse that desk: read `note latest brief:`, verify `in work` tasks still have someone on them, and work through `do read` and `do act` lines in order (check each against the latest brief in case it is partly done). If `next` reports `note a wait already runs on this desk: pid <pid>` (with `(<paneId>)` when detected) for another live session, leave that desk to it; if that session is dead, take over and pass `--replace` in step 4. Otherwise create `${AI_NOTEBOOK_PATH:?AI_NOTEBOOK_PATH is unset}/_bulk/ea/<stamp>-ea-page/` (`YYYY-MM-DD-HHMM`) and reuse it all session.
2. **Write the brief** to `<desk>/brief.json` using [`references/schema.md`](references/schema.md) and [`../grill-page/references/questions-and-gates.md`](../grill-page/references/questions-and-gates.md). `asOf` is optional (auto-stamped when omitted). Split drafts by sender: messages Jason copies and sends himself (Slack, Linear, email) go in `action.message` (Markdown, Copy + Edit, natural voice); anything you send or create in his name goes in an `escalated: true` Draft gate question (`Send` / `Edit` / `Don't send`). List active terminal agents in `sessions` so the page links their open grills, and omit their grill questions from the brief.
3. **Push it** from the target repository (or pass `--repo <path>`; pushes from `$AI_NOTEBOOK_PATH` without `--repo` and cross-tenant pushes fail): `ea-page brief <desk> <desk>/brief.json [--base <n>] [--handled N[,N...]] [--repo <path>]`. Pass `--base <n>` (`0` for the first brief) to guard against concurrent updates, and `--handled N` (auto-claims an unclaimed submission `N`) when closing submissions. Give the user line 1 of stdout (the URL); stdout prints `Brief <n>` after the URL(s), followed by the browser-tab status.
4. **Wait** with `ea-page wait <desk> [--replace] [--timeout <sec>]`:
   - **Claude Code / Antigravity (`agy`)** (reactive wakeup): start `ea-page wait <desk>` in the background, then start authorized tasks (step 6).
   - **Pi** (foreground wait): start authorized tasks (step 6) *first*, send `N waiting on you: <url>` as a progress message, then run `ea-page wait <desk>` in the foreground without a timeout.
   - One live waiter per desk (`wait` refuses duplicates without `--replace`, which cleanly stops the old waiter). Exit 2 means timeout — wait again. If interrupted, run `ea-page next <desk>`, finish any `do read`/`do act`, and resume `wait` before ending the turn.
5. **Act on the submission.** `ea-page wait` returns `{ n, brief, submittedAt, notes, workstreams, ... }`. Read every `attachments[].path` before acting. Push the updated brief with `--handled <n>` (or `--handled 3,4`) and `--base <current>`, then resume `wait`. Done when every submitted item is acted on, asked again or recorded in the brief.
6. **Start authorized tasks.** Run `ea-page next <desk>` after pushing, because answers change ready tasks. Start a `do start task` line only when Jason authorized that work (in a submission or in chat); otherwise add `waitsOn` and ask him. Push the task as `doing` before starting it.

## Authorization guardrails

- **Only a selected option on an `escalated: true` question authorizes an action**, and only the action its words name.
- **Absent or unclear items stay undecided.** Absent questions never default to the recommendation. `unclear: true` ("Explain this") clears `selected` to `[]` and authorizes nothing — explain in the question text from his note and ask again. Notes can refine or override a pick; a note with no pick stays undecided.
- **`Agree` on a concern agrees with the proposal as a plan and never authorizes mutations.** Put any mutating mitigation (send, create, merge, close, start) in an `escalated: true` question on the next brief.
- **`vetoes` reopen a `settled` decision and authorize nothing** (not even undoing work): stop dependent work, follow his `reason` or ask in `questions`, and put any mutating undo in an `escalated: true` question. Remove a `settled` entry only after a submission touching that workstream on a brief that showed it.
- **`action.message` edits** replace your text word for word in the next brief and anywhere else you use it, and never authorize you to send the message.

## Reference

Read [`references/schema.md`](references/schema.md) for full brief and submission JSON schemas, optional fields, carry-over and rewording rules, HTTP 409 conflict recovery, and lookup commands (`ea-page open`, `ea-page log`, `ea-page list --open`).
