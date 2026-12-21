---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it (and its spec, if any) from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and the full test suite once at the end.

Once done, commit your work to the current branch.

Then ask the user in the inbox whether to run the final review: one question on the grill page with the grill-page skill (in chat when `grill-page` is not on PATH). Options: run `deep-review-code` in `quick` mode, in `full` mode, or skip it. Recommend from the size and risk of the change: `full` when it is large, crosses module boundaries, or touches auth, data, migrations or a public API; `quick` for a smaller change with real risk; skip for a small, low-risk one. Keep working while the question waits.

If the user picks a mode, read `~/.claude/skills/deep-review-code/SKILL.md` and follow it in that mode, passing the spec or ticket path if you have one. Fix every Blocker and Major finding, re-run the affected tests, and commit the fixes on top.

Last, when the spec or handoff says how the user checks the result, or the change has behavior only they can judge, ask a **check round** with the grill-page skill (in chat when `grill-page` is not on PATH). The work is finished when no check is `Fail`; report any left `Not tested`.

A track of `fleet-implement` skips both asks: the fleet runs its own final review and check round.
