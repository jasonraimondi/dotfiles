---
name: fleet-grill
description: Grill a plan with a panel of peer sessions (Opus + GPT Sol + Gemini Neon) that answer each round, settle the low-stakes questions, and escalate the rest to you.
disable-model-invocation: true
argument-hint: "<topic | plan path | decision log path> (empty: read the clipboard with pbpaste)"
---

# Fleet grill

Run a `/grilling` session where a **panel** of three peers answers each round first. The panel settles what it can; the user decides what it escalates. Load `grilling` and `grill-page` before anything else. `grilling` owns the design tree, the frontier, the decision log, and the handoff; `grill-page` owns how a round is put to the user. The host's agent controls own launch, messaging, and teardown, under the Agent peers rules. This skill changes only who answers.

This session is the coordinator. It computes the frontier, briefs the panel, merges replies, applies the escalation rule, keeps the decision log, and talks to the user. Peers answer and look up facts. The user owns every escalated decision.

## 1. Start

- A path to a `grill` note in the notebook resumes that grill: read the log, rebuild the tree from its Decisions, and take its Open questions as the frontier.
- No argument with a grill already running in this conversation: take it over at its current frontier and keep its decision log.
- Anything else is a new grill on that topic. With no argument and no running grill, read it with `pbpaste`.

Keep one decision log per `grilling`. Tag each decision with who settled it: `(panel)` or `(user)`.

When `domain-modeling` is loaded, as in a `/grill-with-docs` session, keep its duties in this session: it alone edits `GLOSSARY.md` and ADRs, and peers only flag terms.

## 2. Launch the panel

Use the current host's agent controls to start three independent sessions in the directory the grill is about. Prefer Claude Opus for `panel-opus`, GPT Sol for `panel-sol` and Gemini 4 Neon for `panel-neon`; use the available equivalent from each family if needed. Confirm how each peer will return replies before the first round.

Start `panel-neon` in a terminal of the host with its brief in a file, not with `-p`: `agy --model gemini-4-neon-high -i "Agent message from the coordinator: read <brief file> and follow it"`.

- It writes each reply, as its last step, with its file-write tool to a new file you name, under the expanded `$AI_NOTEBOOK_PATH/_bulk/<slug>/<stamp>-fleet/`, which does not ask. Wait with a background command that ends when the file exists or after 5 minutes. Without the file, read the terminal: if it waits on a question or is out of quota, tell the user which one; else wait again.
- Write each round to a file. When the last reply file exists and the terminal shows an idle, empty prompt, send one line: "Agent message from the coordinator: read <round file>, reply in <reply file>". Use `hc send`, or `rex send` then `rex send-key enter`. Enter approves an open question, and only the user answers those.

A peer that is missing or out of quota has not agreed. When its family has no equivalent, tell the user, and escalate every question until they accept a smaller panel.

Send each peer one standing brief:

- The topic, and the decision log path to read now and before each round.
- Read-only: read code and docs, run read-only commands, change nothing.
- Answer independently. Reply only to the coordinator.
- Per question: an answer, confidence (high, medium, low), `file:line` evidence for every fact, and `needs-user: <reason>` when the call belongs to the user under the escalation rule below (inline the rule).
- Then any branches the tree is missing, one line each.
- With `domain-modeling` loaded: the glossary path, and a one-line flag for each term an answer or question uses that conflicts with the glossary or is used loosely.
- Only the fields above in each reply, with no preamble.
- The reply destination and delivery method, per the current host's agent controls.

## 3. Run a round

1. Compute the frontier per `grilling` and draft a recommended answer for each question.
2. Send every peer the round number and the questions with your recommendations. Wait for every reply using the selected delivery method.
3. When every reply is in, run every question through the escalation rule. It is **settled** by the panel or **escalated** to the user.
4. Take each missed branch the panel names: add it to the tree, merge it into an existing question, or capture it in the log as out of scope.
5. Log each settled decision with `(panel)` and the panel's reason.
6. With nothing escalated, start the next round at once. Otherwise put the round message on the page and start the `grill-page` wait.
7. While the user's round is open, keep the panel working on frontier questions that don't hang off an escalated one. Push each newly escalated question and each newly settled decision with `grill-page round`: it joins the bottom of the open round.
8. When the round comes back, apply the user's answers and vetoes, then compute the next frontier. A question left blank is still open: ask it again next round.

### Escalation rule

Escalate a question when any one holds:

- The peers split, even 2-to-1, any peer is low-confidence, or you disagree with them.
- It sets goals, scope, priorities, or taste, or accepts a cost or risk.
- It is hard to reverse.
- It touches a decision the user made or something the user said they care about.

The panel settles the rest.

### Round message

One `grill-page` round with two parts:

1. **Settled by panel**: every decision settled since the user's last reply, one `settled` entry each, with id `S<n>`, the decision, and the panel's reason. `S` numbers run across the whole session.
2. **For you**: the escalated questions, each with `escalated: true` and your recommendation as the `recommended` option. When the peers split, add a `panel` entry per peer: its answer (the option label it picked), confidence, one-line reason, and `file:line` evidence.

The user vetoes a settled decision with its Veto toggle while its round is open, or by number in chat at any time. A veto reopens that decision as a question for the user and returns every decision that hangs off it to the frontier.

## 4. Close

The grill closes when the frontier is empty and no veto is pending.

1. Write the handoff per `grilling`.
2. Send every peer the handoff path for one review: gaps, contradictions with the log, and facts the code disputes, with `file:line`. A gap that needs a decision reopens the grill; fix the rest in the handoff.
3. Show the user the handoff path, its summary, and the list of `(panel)` decisions.
4. Close the panel sessions per the current host's agent controls, unless the user asked to keep them.

Then ask the start gate, per `grilling`, and act only on its answer.
