---
name: fleet-implement
description: "Implement a spec with an agent fleet: parallel tracks, cross-family audits, and one final review."
disable-model-invocation: true
argument-hint: "<spec path | ticket id | pasted spec> (empty: read the clipboard with pbpaste)"
---

# Fleet implement

Implement the spec with this session coordinating peer sessions, `/implement` on each implementation track, and a cross-family adversarial audit of every track. The spec is the argument; with none, read it from the clipboard with `pbpaste`. A ticket id is fetched from the tracker and its title stated before anything else.

This session is the coordinator. It plans, briefs, relays, decides, and reports. Peers and subagents do the work.

## Roster

Claude model preferences:

- `fable` — ambiguous specs, cross-module design, work where the shape of the interface is still open.
- `opus` — default implementer for tracks with design judgment.
- `sonnet` — well-specified mechanical tracks: a known pattern applied to new files, DTO and schema work, test fixtures.
- `haiku` — trivial one-file changes and renames. Implementer only.

GPT model preferences:

- `gpt-6-astra:high` — deepest adversarial auditor: plan critique, intent audit of the riskiest track.
- `gpt-6.1-sol:high` — default auditor: feasibility and fact-checks against the code, 500k context for large diffs, catches invented behaviour and unverified claims.
- `gpt-5.6-terra` — previous-generation mid tier, the fallback when sol is unavailable.
- `gpt-6-luna` — cheapest: checklist sweeps, log and output summarising. Implementer-side chores only.

Gemini (`agy`) model preferences, as implementer for tracks with few commands (§2):

- `gemini-4-neon-xhigh` — deepest adversarial auditor, ambiguous cross-module design.
- `gemini-4-neon-high` — default Gemini implementer, auditor, and final reviewer.
- `gemini-4-carbon-high` — well-specified mechanical tracks, like `sonnet`.
- `gemini-4-hydrogen-high` — cheapest: chores, summaries, and single-file edits.

These roles are working assignments from price tier and past runs, not benchmarks. Adjust when a run shows a model doing better or worse than its line.

Rules:

- An auditor comes from a different model family than its implementer: a Claude track gets sol, astra or neon, a GPT track gets opus or neon, a Gemini track gets opus, sol or astra.
- Tracks skip the final-review ask at the end of `/implement`: the cross-family audit (§3) checks each track, and §6 is the fleet's final review.
- An implementer that can't load `/implement` and `/tdd` gets those instructions in its brief: pre-agreed seams, red before green, one slice at a time, the project's lint and test commands, and the commit step.

## Subagents

Use a peer for cross-family or back-and-forth work. Use native one-shot subagents for chores when available; otherwise give the same scoped task to a peer. Ask for summaries, not logs.

- Reading a large spec, handoff, or ticket before planning: return candidate tracks with branch, tip SHA and status, write scopes, open defects per track with `file:line`, hard constraints, and the docs still to open, in ≤600 words.
- Integrating track branches, and applying the triage fixes: a write-capable subagent that commits and returns the commits.
- Repo-wide lint and full test runs: return pass or fail and only the failing excerpts.

Wait for each summary using the selected delivery method before acting on it.

## 1. Plan

- Split the spec into independent tracks with disjoint write scopes. Serialize anything that cannot be made disjoint.
- Assign each track an implementer and an auditor from the roster, one line of reasoning each.
- Per `/tdd`, propose the seams each track tests at, one line on what each catches and misses. Agreeing them here keeps every peer from stopping to ask separately.
- End the plan with **standing orders** and a **cost limit**. Standing orders say whether tracks push, when the PR opens (§5), whether triage fixes push, and which staging (§4a) is allowed. The cost limit names the most peers you start and the spend you expect.
- Show the user the tracks, assignments, seams, standing orders and cost limit once, and launch when they approve. Inside the standing orders, act without asking again; stop and ask before a step goes past them or the cost limit.
- Plan from the spec and handoffs; implementers explore their own tracks. A feasibility question goes to an Explore subagent with a ≤25-line return.

## 2. Launch

Use the current host's agent controls to confirm how to launch peers and collect replies. Name peers for their track and role: `<track>-impl`, `<track>-audit`, `final-review-claude`, `final-review-gpt`, `final-review-gemini`, `triage`.

Start each Gemini peer in a terminal of the host with its brief in a file, not with `-p`: `agy --model <model> -i "Agent message from the coordinator: read <brief file> and follow it"`.

- It writes each reply, as its last step, with its file-write tool to a new file you name, under the expanded `$AI_NOTEBOOK_PATH/_bulk/<slug>/<stamp>-fleet/`, which does not ask. Wait with a background command that ends when the file exists or after 5 minutes. Without the file, read the terminal: if it waits on a question or is out of quota, tell the user which one; else wait again.
- Write each later message to a file. When the last reply file exists and the terminal shows an idle, empty prompt, send one line: "Agent message from the coordinator: read <message file>, reply in <reply file>". Use `hc send`, or `rex send` then `rex send-key enter`. Enter approves an open question, and only the user answers those.
- For a Gemini auditor, final reviewer or triage peer, write the commit list and the diff to a file, and name that file in the brief in place of git commands, which ask.
- A Gemini implementer needs git and tests, and the user answers each question: give a track with many commands to another family.

Launch only the implementers here. Start each auditor when its implementer replies (§3), and start the final reviewers and triage peer in their own phases.

The current worktree's branch is the top of the gh-stack, and the fleet's work lands there. Before spawning, confirm with `gh stack view --json` that it is the topmost branch; when it sits mid-stack or outside a stack, ask the user before going on.

Peers writing to the same checkout each get their own worktree and a track branch cut from that top, initialized the way the project's `AGENTS.md` says. Track branches are scaffolding: they merge back into the top in §4 and stay out of the stack, with no PRs of their own.

Setting up a worktree is slow, so reuse one wherever you can:

- Only writers get a worktree. Auditors, final reviewers and triage are read-only and work in the implementer's worktree or the current one.
- Before adding a worktree, list them with `git worktree list`. Reuse one that is clean (`git status --porcelain` is empty), has no live peer in it, and whose branch is already merged into the top. Cut the track branch in place with `git switch -C <track branch> <top>`.
- Rerun the project's install only when the dependency manifests or lockfile differ between the worktree's old HEAD and the top (`git diff --quiet <old HEAD> <top> -- <lockfile>`). Otherwise the installed dependencies are still valid.
- Create a new worktree only when none qualifies, and leave every worktree in place after the run for the next one to reuse.

## 3. Brief

Implementer brief:

- The track's extract, inlined: scope, acceptance, and the grill decisions that bind it, with the plan path for reference only.
- Directory, branch, and exact write scope.
- The agreed seams.
- Delegate discovery and design to a read-only agent when available.
- Context budget: when it writes its handoff, it asks the coordinator to respawn it.
- Run `/implement`: tdd, typecheck and single-file tests as it goes, commit. Skip its final-review ask.
- Reply format: commits, files touched, test results, anything skipped or blocked.
- The reply destination and delivery method, per the current host's agent controls.

When an implementer replies, start its auditor and send it this brief:

- The spec slice and the commit range.
- The intent question: did the diff deliver what the spec promised, what did it invent, what did it skip.
- Read-only. Every finding, ranked Blocker, Major, Minor with `file:line`, and no method notes. Reply once.

Confirmed Blocker and Major findings go back to the implementer for one fix round. After that the coordinator decides and records the decision in the report.

Wait for completed replies using the selected delivery method. A delivery receipt is not a result.

## 4. Integrate

Done here means every track is implemented, audited, and integrated:

1. A subagent integrates the track branches onto the stack top, the current branch.
2. A subagent runs the project's repo-wide lint and full test suite.
3. Stage (§4a) before teardown only when the user requests live verification.
4. Close the implementer and auditor sessions per the current host's agent controls, unless the user asked to keep them.

## 4a. Stage on request

Give the agent or person doing the staging the exact base and tip SHAs, diff range, target, relevant reload or migration steps, and known failures. Get the observed result before closing implementer sessions. Send a confirmed defect to its implementer for one fix round, then restage the updated tips and record the outcome. Ask the user before any staging action outside their authorization.

If triage changes served code, restage once more at the resulting tips.

## 5. Open the PR when authorized

When the standing orders allow a push and PR, open it before the final review so CI runs alongside it. A subagent loads `gh-stack` and `pr-template`, submits the stack from the current worktree with its branch as the top, and returns the PR URLs. Otherwise leave the branches local and continue to final review.

## 6. Final review

The final review runs once per implementation. It is slow and expensive, so never rerun it: not after the triage fixes, not after a failing test, not to confirm a fix. Fixes made after it are checked by lint and tests alone.

Three fresh peers review the combined diff with `deep-review-code`, one from each family:

- `opus` reviewer.
- `gpt-6.1-sol:high` reviewer.
- `gemini-4-neon-high` reviewer.

When a family is unavailable, go on with the others and name the missing review in the final report.

Pick the mode once and give every reviewer the same one. `full` when the diff is large, crosses module boundaries, or touches auth, data, migrations, or a public API. `quick` otherwise. State the choice and the reason in one line.

Reviewer brief:

- Follow `deep-review-code` in `<mode>` mode. Give the reviewer a readable path to the skill when it can't load it directly.
- The resolved scope, verbatim: `git diff <merge-base>...HEAD` at head `<sha>`, and the spec path for the intent lens. For Gemini, the scope is the diff file (§2); it skips lens steps that need a command and names them in the report.
- Read-only. Write the full report to `<scratchpad>/final-review-<family>.md` (`claude` or `gpt`; all Gemini files go in the §2 folder) and reply with its path and a 10-line verdict.

While they run, the coordinator waits for every path; the reports go to triage by path and stay unread here.

## 7. Triage

When all the reports are in, spawn one triage peer from the available family that implemented the fewest tracks: `gpt-6-astra:high`, `fable` or `gemini-4-neon-xhigh`. On a tie, take the first of those in that order. Send it the spec, the scope, and every report path.

Triage brief:

- Merge findings that share a root cause.
- Recommend **Fix now**, **Make a ticket** or **Drop** for each finding. Fix now a defect a user or caller would hit, or a spec promise the diff does not keep. Make a ticket for a real defect outside this spec's scope. Drop speculative hardening, new abstractions or configuration, tests for states the code cannot reach, and style the repo's standards do not require.
- For each Fix now, name the smallest change at `file:line`. For each of the others, one line of why.
- Read-only. Reply once.

Put the triage on the page with the grill-page skill: one question per finding, options Fix now / Make a ticket / Drop, with triage's choice as the recommendation and its smallest change or reason in the question. While the round waits, close the review peers. File a ticket in the project's tracker for each Make a ticket answer.

A subagent applies the Fix now answers, reruns lint and the full test suite, and pushes fixes only if §5 opened a PR and the standing orders allow it. Restage when §4a calls for it. Do not send the fixes back to the reviewers or the triage peer.

## 8. Finish

1. Report the PR URLs or local branches, what landed, what was skipped, commits by track, each auditor's verdict, each final review verdict, and what the user chose to fix, ticket or drop.
2. When the spec says how the user checks the result, or the change has behavior only they can judge, ask a **check round** with the grill-page skill. A subagent fixes each `Fail`.
3. Close the final review and triage sessions per the current host's agent controls, unless the user asked to keep them.
