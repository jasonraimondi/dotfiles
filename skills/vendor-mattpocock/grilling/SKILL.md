---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers before the next round.

Format a round like so:

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

When `grill-page` is on PATH, ask every round for the user on the page with the grill-page skill, not in chat. Panel agents still get their rounds, and answer them, in text.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (filesystem, tools, etc.), dispatch a sub-agent with a fresh context window to find it; don't ask the user for anything you could look up yourself. The _decisions_ are the user's: put each to them and wait.

## Frame the questions that need it

Don't assume the user recognises every library, pattern, or term. When a question turns on something they may not know, or carries a tradeoff worth seeing, expand its body before asking them to choose: where it sits in the existing system, what rides on the choice, the realistic options with their costs, and a minimal sketch of each proposal: likely files, interfaces, responsibilities, and where they plug in. Label a sketch as illustration, not final code.

Expand only the questions that earn it. Framing every question identically buries the ones that matter.

## Write rounds in Simplified Technical English

Write every word the user reads in a round in Simplified Technical English (ASD-STE100): each question's title and body, its options, your recommended answer and its reason, and each settled decision and its reason. Rewrite a peer's or sub-agent's words into it before they reach the user. Code, file paths and technical names stay exact, in backticks.

- One topic per sentence: at most 20 words in an instruction, 25 in a description, and six sentences in a paragraph.
- Active voice, in the simple present, past or future tense.
- One word, one meaning: use the simplest common word ("use", "start", "show"), and the same word for the same thing all session.
- Full sentences with their articles ("the", "a"), options included.
- At most three nouns in a cluster; break a longer one with "of" or a clause.
- -ing forms only inside technical names.

## Keep a decision log

Start a **decision log** once the first decision lands and append to it every round: decisions and their reasons, rejected alternatives and why not, open questions, assumptions to validate, research findings, and captured ideas. Follow [`references/decision-log.md`](references/decision-log.md). It lives outside the repo; never commit it. Keep it tight enough to paste into a future session as context.

When a round surfaces something valuable but out of scope, capture it in the log: motivation, constraints, open questions, enough to start a future grill cold, and return to the frontier. Don't let it annex the session.

## Close with a closing round and a handoff

The frontier is empty when every branch of the design tree is visited, every fact looked up, and nothing left silently assumed. Then ask one **closing round**: keep, reduce or cancel the scope, and how the user will check the result once it is built.

Produce an implementation-ready **handoff** following [`references/handoff.md`](references/handoff.md): acceptance criteria, approach, files and patterns, interface skeletons, constraints and non-goals, ordered tasks, required tests, how Jason checks the result, the decisions still needing him, and the line to start with.

Then stop. Do not act on it until the user confirms you have reached a shared understanding and approves moving past the grill.
