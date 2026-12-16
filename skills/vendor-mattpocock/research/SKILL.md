---
name: research
description: Investigate a question against high-trust primary sources and capture the findings as a Markdown note in the notebook. Use when the user wants a topic researched, docs or API facts gathered, or reading legwork delegated to a background agent.
---

Spin up a **background agent** to do the research, so you keep working while it reads. Start it with a fresh context window.

Its job:

1. Grep the notebook (`$AI_NOTEBOOK_PATH`) for the link, PR number or ticket the question names. A note it finds is a lead, not an answer: check each claim you reuse against its source.
2. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
3. Write the findings to a single Markdown file, citing each claim's source.
4. File it as a `research` note through the notebook skill, and say where.
