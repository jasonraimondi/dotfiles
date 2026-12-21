---
name: grill-page
description: Put questions for the user on the local question page (`grill-page`) instead of in chat. Use for a grill's rounds, for any decision only Jason can make, or when another skill says to.
---

# Grill page

The page is the user's **inbox**: every agent puts each question only Jason can answer there, from a grill or from any other work, instead of in chat. A grill's round is still the whole frontier, decided by the grilling skill that loaded this one; only where it is asked changes. Every round goes on the page, even a round of one question.

## Ask a round

1. **Make one session folder** for this agent session and reuse it for every round: `${AI_NOTEBOOK_PATH:?AI_NOTEBOOK_PATH is unset}/_bulk/<slug>/<stamp>-grill-page/`, where `<slug>` is the notebook topic of the work and `<stamp>` is the time you made it, as `YYYY-MM-DD-HHMM`. With no topic, use `_bulk/inbox/<stamp>-grill-page/`.
2. **Write the round** to a JSON file in that folder, in the format below. Link every ticket, PR, doc, or other reference the user needs to make the decision. Use `[label](https://...)` in the round title or where the reference appears in the question text. Look up the actual URL rather than guessing from an ID. If a reference appears only in `--topic`, link it in the round title too; the sidebar topic is plain text.
3. **Show it:** `grill-page round <dir> <file> --topic "<ticket and work>"`. Pass the same `--topic` every round: it names the session in the page's sidebar. If the output says it couldn't open a browser, ask the user to open the URL.
4. **Wait for Submit** while you work:
   - If your harness wakes you when a background command exits (Claude Code's `run_in_background`), run `grill-page wait <dir>` in the background. Otherwise run `grill-page wait <dir> --timeout 540` between other steps; exit 2 means nothing was submitted yet.
   - Meanwhile do the work that does not need the answers. Leave the questions on the page: end each chat message with one line, `N waiting on you: <url>`, where N counts the open questions.
   - If the user says the page is gone, run `grill-page open <dir>`. The running `wait` keeps waiting on the same round, so don't push the round again.
   - If the user answers in chat instead, run `grill-page close <dir> --note "<their answer, in brief>"`. The running `wait` prints the note and exits 4: act on the chat answer.
5. **Read the answers** `wait` prints:
   - The output looks like `{ round, roundNotes, vetoes: [{ id, decision, reason }], answers: [{ id, escalated, selected, notes, skipped, unclear, attachments }] }`.
   - Notes can refine or override the selection, so read them as closely as the choice. `roundNotes` is the user's note on the whole round and can change any answer.
   - An attachment shows in the notes as a marker such as `[Image #1]` or `[File #2: notes.txt]`. Its `path` is in `attachments`: read every one before acting on that answer.
   - A question is still undecided when it is `unclear` (the user pressed "Explain this") or its note is only a question. Explain it, and ask it again next round.
   - A `skipped` question means "go with your recommendation". Say in one line which questions you settled that way. A skipped `escalated` question is the exception: it is still undecided, so ask it again next round.
   - Each entry in `vetoes` reopens that settled decision; the skill that settled it says what follows.
6. **Exit 3 means the user aborted:** stop the grill there and say so in one line. Don't call `wait` or push another round.
7. **Record the grill:** at the end, run `grill-page log <dir>`. It prints every answered round as markdown: the questions, choices, notes, rejected options and settled decisions. Paste it into the grill note and add the reasons; the grill note is the record, not the session folder.
8. **Mark the session done** once the handoff is written: `grill-page done <dir> --handoff <absolute path>`. The page then shows the grill as finished and links the handoff. Without a handoff, run it bare.

If a new question or settled decision arrives while a round is still open, for example when a sub-agent's fact lands, push it with `round` as usual. It is added to the bottom of the open round. Whatever the user has already typed is kept.

`grill-page list --open` prints every session with a round still waiting on the user.

### Round format

```json
{
  "title": "Session expiry — [ABC-123](https://linear.app/example/issue/ABC-123)",
  "questions": [
    {
      "id": "expiry",
      "header": "Expiry",
      "question": "`touch()` runs only on writes, so the app signs out a user who only reads after 30 minutes. Must line 18 also run on reads?",
      "context": [
        { "path": "/abs/path/session.ts", "lines": "12-24", "highlight": "18" },
        { "label": "proposed", "code": "app.use((req, _res, next) => { touch(req.session); next(); });" }
      ],
      "options": [
        { "label": "Touch on reads", "description": "Active readers stay signed in. Each request adds one write.", "recommended": true },
        { "label": "Writes only", "description": "This costs less, but readers must sign in again." }
      ],
      "multiSelect": false
    }
  ]
}
```

- **`id`:** must be unique within the round. The page numbers questions Q1, Q2, … across the whole session.
- **`context`** (optional) holds either kind of entry:
  - A file range, which the page reads from disk: an absolute `path`, `lines` like `40-48`, and an optional `highlight` like `42` or `42,44-45`.
  - Inline `code` with a `label`, for code that doesn't exist yet.
- **`options`:** 2–4, with exactly one marked `recommended`. Leave out "Other": every question has a notes field.
- **`settled`** (optional) lists decisions made without the user, shown above the questions with a Veto toggle each: `{ "id": "S4", "decision": "...", "reason": "..." }`. Its ids share the round with the question ids. A push of settled entries alone can only join an open round.
- **`escalated: true`** marks a question the user must decide: the page labels it "Your call".
- **`panel`** (optional) lists other agents' answers to a question, shown above its options: `{ "name": "panel-opus", "answer": "<option label or free text>", "confidence": "high|medium|low", "reason": "...", "evidence": ["src/a.ts:12"] }`. An `answer` that matches an option's label also tags that option with the name.
- **Inline formatting:** Backticks render as code, `**text**` as bold, and `[label](https://...)` as an HTTP(S) link that opens in a new tab. Use these in the round title, question header and text, option descriptions, settled decisions and reasons, and panel answers and reasons.

## Write each question snippet-first

Most questions come from code that stands in the way of the plan, so lead with the code:

1. Attach the lines that cause the problem as a `context` file range, trimmed to what matters, with the key line highlighted.
2. Say in one plain sentence what goes wrong.
3. Ask the question by pointing at the snippet ("Should line 42…").

Leave out the snippet only when the question isn't about code, such as a product call.

The user makes the call without knowing the code, so write for them:

- **Frame a trade-off they can picture:** what happens today, what each option changes, and what it costs. "Readers stay signed in, at one extra write per request" says more than a description of the session store.
- **Keep it short:** a sentence or two per question and one short line per option. A question that needs a paragraph is two questions.
- **Use plain words and an example:** "someone reading for 30 minutes gets signed out" instead of "idle TTL eviction". When a code name has to appear, explain it the first time.
- **Put the recommendation first, with a one-clause reason,** so skipping the question is always safe.

When a question still needs grilling's fuller framing (options with costs, a sketch of each proposal), put the sketch in an inline `code` context entry and keep the question text short.
