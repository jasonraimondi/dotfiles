---
name: grill-with-docs
description: A relentless interview to sharpen a plan or design, which also creates docs (ADR's and glossary) as we go.
---

Call the Skill tool twice, for "grilling" and "domain-modeling". Run them as written, with three changes: each round goes on the question page instead of in chat, each question is written snippet-first, and the glossary is updated between rounds.

## Ask each round on the question page

The round is still the whole frontier, but you put it on a local web page with `grill-page` instead of in chat. Every round goes on the page, even a round of one question.

1. **Make one session directory** for the whole grill: a folder in your scratchpad, else `mktemp -d`. Reuse it for every round.
2. **Write the round** to a JSON file in that directory, in the format below.
3. **Show it:** `grill-page round <dir> <file> --topic "<what's being grilled>"`. Pass the same `--topic` every round. It names the session in the page's sidebar. If the output says it opened a new tab, give the user the URL in one line. If it says it couldn't open a browser, ask the user to open the URL. If the page was already open, the user gets a notification, so say nothing.
4. **Wait for Submit.**
   - If your harness wakes you when a background command exits (Claude Code's `run_in_background`), run `grill-page wait <dir>` in the background. End your turn with one line saying the round is up.
   - Otherwise, run `grill-page wait <dir> --timeout 540` in the foreground. Exit 2 means nothing was submitted yet: run it again.
   - If the user says the page is gone, run `grill-page open <dir>`. The running `wait` keeps waiting on the same round, so don't push the round again.
5. **Read the answers** `wait` prints:
   - The output looks like `{ round, answers: [{ id, question, selected, notes, skipped, attachments }] }`.
   - Notes can refine or override the selection, so read them as closely as the choice.
   - An attachment shows in the notes as a marker such as `[Image #1]` or `[File #2: notes.txt]`. Its `path` is in `attachments`: read every one before acting on that answer.
   - A `skipped` question means "go with your recommendation". Say in one line which questions you settled that way.
6. **Exit 3 means the user aborted:** stop the grill there and say so in one line. Don't call `wait` or push another round.

If a new question joins the frontier while a round is still open, for example when a sub-agent's fact lands, push it with `round` as usual. It is added to the bottom of the open round. Whatever the user has already typed is kept.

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
- **Backticks** in `question` and `description` render as code.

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

## Update the glossary between rounds

When a round's answers settle a term, write it to `GLOSSARY.md` before you build the next round, and use the settled word in the questions that follow. A term you challenge (it clashes with the glossary, or it's vague) goes into the next round as a question, with the glossary entry attached as a `context` file range.
