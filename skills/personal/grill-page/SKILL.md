---
name: grill-page
description: Put questions for the user on the local question page (`grill-page`) instead of in chat. Use for a grill's rounds, for any decision only Jason can make, for a draft he must approve before it is sent, for checks he must run on finished work, or when another skill says to.
---

# Grill page

Every agent puts each question only Jason can answer on this page, from a grill or from any other work, instead of in chat. In a grill, the grilling skill decides what to ask and keeps the record; this skill owns how each question is written and asked. Every round goes on the page, even a round of one question. When you act as the user's EA, the `ea-page` skill says which of your questions belong here.

## Ask a round

1. **Make one session folder** for this agent session and reuse it for every round: `${AI_NOTEBOOK_PATH:?AI_NOTEBOOK_PATH is unset}/_bulk/<slug>/<stamp>-grill-page/`, where `<slug>` is the notebook topic of the work and `<stamp>` is the time you made it, as `YYYY-MM-DD-HHMM`. With no topic, use `_bulk/inbox/<stamp>-grill-page/`.
2. **Write the round** to a JSON file in that folder, in the format below. Link every ticket, PR, doc, or other reference the user needs to make the decision. Use `[label](https://...)` in the round title or where the reference appears in the question text. Look up the actual URL rather than guessing from an ID. If a reference appears only in `--topic`, link it in the round title too; the sidebar topic is plain text.
3. **Show it:** `grill-page round <dir> <file> --topic "<ticket and work>"`. Pass the same `--topic` every round: it names the session in the page's sidebar. It prints each address of the page: give the user the first one. If the output says it couldn't open a browser, ask the user to open the URL.
4. **Wait for Submit** while you work:
   - Keep one `grill-page wait <dir>` active for each open round, including gates. A new round needs a new wait. An append does not.
   - In Pi, send the link as a progress message, then run `grill-page wait <dir>` in the foreground without a timeout. Do not end the turn with an open round. If a tool timeout or an interruption stops the wait, resume it for the same directory before you finish the turn. Exit 2 means wait again, not that the user must prompt you.
   - Use a background wait only if the harness wakes you on completion. Never start a second waiter for the same round.
   - Meanwhile do the work that does not need the answers. Leave the questions on the page: end each chat message with one line, `N waiting on you: <url>`, where N counts the open questions.
   - If the user says the page is gone, run `grill-page open <dir>`. The running `wait` keeps waiting on the same round, so don't push the round again.
   - If the user answers in chat instead, run `grill-page close <dir> --note "<their answer, in brief>"`. The running `wait` prints the note and exits 4: act on the chat answer.
5. **Read the answers** `wait` prints:
   - Check `round`. A submitted round that no `wait` has printed comes before a newer one; act on it, then run `wait` again for the newer one.
   - The output looks like `{ round, roundNotes, vetoes: [{ id, decision, reason }], answers: [{ id, escalated, selected, notes, skipped, unclear, attachments }] }`.
   - Notes can refine or override the selection, so read them as closely as the choice. `roundNotes` is the user's note on the whole round and can change any answer.
   - An attachment shows in the notes as a marker such as `[Image #1]` or `[File #2: notes.txt]`. Its `path` is in `attachments`: read every one before acting on that answer.
   - A question is still undecided when it is `skipped` (left blank), `unclear` (the user pressed "Explain this"), or its note is only a question. Do nothing that depends on it, your recommendation included. Ask it again next round, improved with what the other answers said, and with the explanation the user asked for. Never move it to `settled` yourself.
   - Each entry in `vetoes` reopens that settled decision; the skill that settled it says what follows.
6. **Exit 3 means the user aborted:** stop the grill there and say so in one line. Don't call `wait` or push another round.
7. **Mark the session done** once nothing more waits on the user, the start gate included: `grill-page done <dir> --handoff <absolute path>`. The page then shows the grill as finished and links the handoff. Without a handoff, run it bare.

`grill-page log <dir>` prints every answered round as markdown: the questions, choices, notes, rejected options and settled decisions.

If a new question or settled decision arrives while a round is still open, for example when a sub-agent's fact lands, push it with `round` as usual. It is added to the bottom of the open round. Whatever the user has already typed is kept.

`grill-page list --open` prints every session of the repository you run it in, worktrees included, with a round still waiting on the user.

### Round format

```json
{
  "title": "Session expiry — [ABC-123](https://linear.app/example/issue/ABC-123)",
  "questions": [
    {
      "id": "expiry",
      "header": "Expiry",
      "question": "A user who only reads is signed out after 30 minutes, because only a write keeps the session open. Must a read also keep it open?",
      "context": [
        { "path": "/abs/path/session.ts", "lines": "12-24", "highlight": "18" },
        { "label": "proposed", "code": "app.use((req, _res, next) => { touch(req.session); next(); });" },
        { "label": "The sign-out notice, at 390px", "image": "/abs/path/notice.png" }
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
- **`context`** (optional) holds any of these entries:
  - A file range, which the page reads from disk: an absolute `path`, `lines` like `40-48`, and an optional `highlight` like `42` or `42,44-45`.
  - Inline `code` with a `label`, for code that doesn't exist yet.
  - A picture: the absolute path of a png, jpg, jpeg, gif or webp file of at most 10 MB as `image`, with a `label` that says what it shows. Show every screenshot or other picture this way: the user may read on a phone, where a path in the text opens nothing. The push copies the file, so push again after you take a new one.
- **`options`:** 2–4, with exactly one marked `recommended`. Leave out "Other": every question has a notes field.
- **`settled`** (optional) lists decisions made without the user, shown above the questions with a Veto toggle each: `{ "id": "S4", "decision": "...", "reason": "..." }`. Its ids share the round with the question ids. A push of settled entries alone can only join an open round.
- **`escalated: true`** marks a question the user must decide, such as a gate: the page labels it "Your call".
- **`panel`** (optional) lists other agents' answers to a question, shown above its options: `{ "name": "panel-opus", "answer": "<option label or free text>", "confidence": "high|medium|low", "reason": "...", "evidence": ["src/a.ts:12"] }`. An `answer` that matches an option's label also tags that option with the name.
- **Inline formatting:** Backticks render as code, `**text**` as bold, and `[label](https://...)` as an HTTP(S) link that opens in a new tab. Use these in the round title, question header and text, option descriptions, settled decisions and reasons, and panel answers and reasons.

## Write each question

The user makes the call without knowing the code, so lead with the **consequence** and attach the code as evidence:

1. Say in one plain sentence what happens today to a person they can picture: "Someone who reads for 30 minutes gets signed out", not "Lines 12-24 skip `touch()`".
2. Ask the question in those same terms.
3. When code causes the problem, attach the lines as a `context` file range, trimmed to what matters, with the key line highlighted.

- **Options carry the trade-off:** one short line each, saying what changes and what it costs.
- **Keep it short:** a sentence or two per question. A question that needs a paragraph is two questions.
- **Expand only the question that turns on something the user may not know:** where it sits in the system, what rides on the choice, and a sketch of each proposal in an inline `code` context entry, labelled as an illustration.
- **Give the recommendation a one-clause reason.**

Write every word the user reads in Simplified Technical English (ASD-STE100): titles, questions, options, and each settled decision and its reason. Rewrite a peer's or sub-agent's words into it. Code, file paths and technical names stay exact, in backticks.

- One topic per sentence: at most 20 words in an instruction, 25 in a description, and six sentences in a paragraph.
- Active voice, in the simple present, past or future tense.
- One word, one meaning: use the simplest common word ("use", "start", "show"), and the same word for the same thing all session. Explain a code name the first time.
- Full sentences with their articles ("the", "a"), options included.
- At most three nouns in a cluster; break a longer one with "of" or a clause.
- -ing forms only inside technical names.

## Gate rounds

A **gate** is a question whose answer lets you act or closes a check: starting a build, sending a draft, passing a test. Mark every gate `escalated: true`, and act only on an option the user selected. Recommend the option named below, which claims and sends nothing, unless you have evidence for another.

- **Start gate**, once a handoff is written: "Start the build?" Attach the handoff's task list as a `context` file range and give its path. Options: `Build here`, `New session`, `Use a fleet`, `Not yet` (recommend by the size of the work).
- **Check round**, once work is built: one question per check that only the user can make. Run every check you can yourself first. Give the exact steps, the URL or command, the stage it must be deployed to, and what the user should see. Options: `Pass`, `Fail`, `Not tested` (recommended). Invite a screenshot in the notes. Fix each `Fail`, then ask that check again.
- **Draft round**, before you send or create anything in the user's name: one question per Slack message, ticket, comment or email. Put the exact text in an inline `code` context entry and name the destination in the question. Options: `Send`, `Edit`, `Don't send` (recommended). `Send` covers that text at that destination only. After an `Edit`, show the new text in the next round.
