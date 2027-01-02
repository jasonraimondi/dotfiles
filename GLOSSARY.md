# Dotfiles agent workflow

The words Jason and his agents use for how work moves between sessions, grills and reviews.

## Language

**Grill**:
An interview in rounds that settles the decisions of a plan before work starts.
_Avoid_: grill-me session, Q&A

**Round**:
One set of questions in a **Grill**: every decision that can be asked now. A question left blank stays undecided and comes back in the next round.

**Draft**:
An answer Jason typed on a page and has not submitted. The page keeps it, so a reload does not lose it.
_Avoid_: unsent answer, unsaved input

**Unread answer**:
An answer Jason submitted on a page that no agent session has received yet. Once a session receives it, it is read, which does not mean the agent has acted on it.
_Avoid_: uncollected reply, undelivered, pending answer

**Grill note**:
The notebook note that records the decisions of a **Grill** and their reasons. It is the record; the page's own files are not.
_Avoid_: decision log file, transcript

**Final review**:
The one slow, thorough review of a change before it merges, run only when Jason judges the feature worth it.
_Avoid_: self-review, review along the way, "review" alone

**Session folder**:
The folder that holds one grill-page session's rounds, answers and attachments, kept in the notebook's `_bulk/` as a raw capture that the **Grill note** summarizes.
_Avoid_: grill dir, page state

**Closing round**:
The last **Round** of a **Grill**: it confirms the scope to keep and how Jason will check the result.
_Avoid_: wrap-up, sign-off

**Gate**:
A question whose answer lets an agent act or closes a check: start a build, send a draft, pass a test.
_Avoid_: approval prompt, confirmation

**Tenant**:
The repository a **Grill** or brief was first shown from, which owns it from then on. Every worktree of a repository belongs to its one tenant, and a folder outside any repository is its own tenant.
_Avoid_: workspace, space, project

**Ticket**:
A numbered record of one piece of work that outlives the brief it is worked on. It lives in Linear or on the user's Mac, and each **Tenant** has a default for which, or for none.
_Avoid_: issue, task, card

**Agent pane**:
The terminal pane, in its **Host**, where the agent of a grill-page session runs; the page links back to it.
_Avoid_: origin, home terminal, source pane

**Helper**:
An agent that does one piece of work for the EA, such as a build, a review or research, and reports back. It can be of another **Harness** and model than the EA.
_Avoid_: worker

**Harness**:
The program that runs an agent and gives it its tools: Claude Code, Pi or Antigravity (`agy`). The model that thinks in it is a separate choice.
_Avoid_: tool, provider, CLI

**Host**:
The program that holds the terminals of agents and keeps them running, such as Herdr or Rex.
_Avoid_: multiplexer, terminal app
