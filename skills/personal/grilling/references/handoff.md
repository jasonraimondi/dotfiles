# Handoff template

The grill's final artifact: everything needed to implement without re-deriving the thinking, and nothing more. Produce it only when every load-bearing decision is resolved. Do not write implementation until the user approves moving past the grill.

To also compact the wider conversation into a portable doc, the `handoff` skill composes with this.

---

# Implementation handoff: <topic>

## Acceptance criteria
- <observable, checkable condition of done>

## Approach
<the architectural shape in a few sentences — how the pieces fit the existing system>

## Files & patterns
- `<path>` — <its role; the existing pattern to follow>

## Interfaces
<method / type skeletons — signatures and responsibilities, not bodies>

## Constraints & non-goals
- Constraint: <what must hold>
- Non-goal: <what is explicitly out of scope>

## Tasks (ordered)
1. <task> → verify: <check>

## Tests required
- <case to cover, especially edge and failure cases>

## How Jason checks this
<the check agreed in the closing round: what he runs or looks at, and what he should see>

## Decisions for Jason
When acting as EA, check the desk's `submissions/` first so already-answered decisions are not re-asked, and put the remaining ones on `ea-page`; otherwise ask them as the first round on `grill-page`, before any other work.
1. <decision deferred to Jason, and why>

Start with: <the first command or step for the next session>
