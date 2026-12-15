---
name: grill-page
description: Ask a grill's rounds on the local question page (`grill-page`) instead of in chat. Use when another skill says to, or the user wants a round's questions on the page.
---

# Grill page

Put each round of a grill on a local web page with the `grill-page` command, instead of in chat. The round is still the whole frontier, decided by the grilling skill that loaded this one; only where it is asked changes. Every round goes on the page, even a round of one question.

## Ask a round

1. **Make one session directory** for the whole grill: a folder in your scratchpad, else `mktemp -d`. Reuse it for every round.
2. **Write the round** to a JSON file in that directory, in the format below.
3. **Show it:** `grill-page round <dir> <file> --topic "<what's being grilled>"`. Pass the same `--topic` every round. It names the session in the page's sidebar. If the output says it opened a new tab, give the user the URL in one line. If it says it couldn't open a browser, ask the user to open the URL. If the page was already open, the user gets a notification, so say nothing.
4. **Wait for Submit.**
   - If your harness wakes you when a background command exits (Claude Code's `run_in_background`), run `grill-page wait <dir>` in the background. End your turn with one line saying the round is up.
   - Otherwise, run `grill-page wait <dir> --timeout 540` in the foreground. Exit 2 means nothing was submitted yet: run it again.
   - If the user says the page is gone, run `grill-page open <dir>`. The running `wait` keeps waiting on the same round, so don't push the round again.
5. **Read the answers** `wait` prints:
   - The output looks like `{ round, vetoes: [{ id, decision, reason }], answers: [{ id, question, escalated, selected, notes, skipped, attachments }] }`.
   - Notes can refine or override the selection, so read them as closely as the choice.
   - An attachment shows in the notes as a marker such as `[Image #1]` or `[File #2: notes.txt]`. Its `path` is in `attachments`: read every one before acting on that answer.
   - A `skipped` question means "go with your recommendation". Say in one line which questions you settled that way. A skipped `escalated` question is the exception: it is still undecided, so ask it again next round.
   - Each entry in `vetoes` reopens that settled decision; the skill that settled it says what follows.
6. **Exit 3 means the user aborted:** stop the grill there and say so in one line. Don't call `wait` or push another round.

If a new question or settled decision arrives while a round is still open, for example when a sub-agent's fact lands, push it with `round` as usual. It is added to the bottom of the open round. Whatever the user has already typed is kept.

### Round format

```json
{
  "title": "Sessions and expiry",
  "questions": [
    {
      "id": "expiry",
      "header": "Expiry",
      "question": "`touch()` only runs on writes, so someone who only reads gets logged out after 30 minutes. Should line 18 also run on reads?",
      "context": [
        { "path": "/abs/path/session.ts", "lines": "12-24", "highlight": "18" },
        { "label": "proposed", "code": "app.use((req, _res, next) => { touch(req.session); next(); });" }
      ],
      "options": [
        { "label": "Touch on reads", "description": "Active readers stay in; one extra write per request.", "recommended": true },
        { "label": "Writes only", "description": "Cheaper; readers sign in again." }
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
- **Backticks** in `question`, `description`, `decision`, `reason` and `answer` render as code.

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
