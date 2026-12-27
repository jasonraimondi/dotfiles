# mattpocock

- **Repo:** https://github.com/mattpocock/skills
- **Branch:** main
- **Local package:** `vendor-mattpocock/`
- **Last synced:** `8497ce4` (2026-12-12)

## Invocation

`nix/skills.nix` links `vendor-mattpocock/` live with its frontmatter as written, so each skill keeps the invocation choice it has locally. User-invoked skills (`ea`, `grill-me`, `retro`, `teach`, `wait-what`, `wizard`) carry `disable-model-invocation: true` in `SKILL.md` and `policy.allow_implicit_invocation: false` in `agents/openai.yaml`. The rest carry neither.

## Fetch

Upstream nests skills by bucket and moves them when they graduate, so resolve each row by skill name when its upstream path is missing.

## Classify

Read the `.changeset/` and `CHANGELOG.md` entries alongside the log. Group new upstream skills by upstream bucket.

## Apply

Rewrite operative skill-to-skill references to local names where they differ (upstream `code-review` is `review-code` here).

## Tracked

| Local | Upstream | Kept divergence |
|---|---|---|
| `vendor-mattpocock/grill-me` | `skills/productivity/grill-me` | none |
| `vendor-mattpocock/grill-with-docs` | `skills/engineering/grill-with-docs` | also loads the personal `grill-page` skill, which puts each round on the question page, and updates the glossary between rounds; keep both and add upstream changes around them |
| `vendor-mattpocock/handoff` | `skills/productivity/handoff` | files a `handoff` note through the notebook skill, not the OS temp dir. Ends with a "How Jason checks this" section when a grill agreed one, a numbered "Decisions for Jason" list asked as the next session's first grill-page round, and a `Start with:` line |
| `vendor-mattpocock/teach` | `skills/productivity/teach` | none |
| `vendor-mattpocock/wait-what` | `skills/productivity/wait-what` | none |
| `vendor-mattpocock/wizard` | `skills/engineering/wizard` | none |
| `vendor-mattpocock/codebase-design` | `skills/engineering/codebase-design` | none |
| `vendor-mattpocock/diagnosing-bugs` | `skills/engineering/diagnosing-bugs` | Phase 1's "Be aggressive. Be creative. Refuse to give up." replaced with: try at least two more loops from the list before falling back to reading code |
| `vendor-mattpocock/domain-modeling` | `skills/engineering/domain-modeling` | none |
| `vendor-mattpocock/implement` | `skills/engineering/implement` | model-invoked locally: upstream's `disable-model-invocation` dropped. Review step, after the commit, asks the user on the grill page whether to run `deep-review-code` `quick`, `full` or not at all, recommending from the change's size and risk; `deep-review-code` keeps `disable-model-invocation`, so a chosen mode is run by reading its `SKILL.md`. Fixes every Blocker and Major finding and commits the fixes on top. Ends with a check round when the user must check the result. `fleet-implement` tracks skip both asks |
| `vendor-mattpocock/prototype` | `skills/engineering/prototype` | none |
| `vendor-mattpocock/tdd` | `skills/engineering/tdd` | `code-review` reference renamed to `review-code` |
| `vendor-mattpocock/grilling` | `skills/productivity/grilling` | extended with "Keep a decision log" (`references/decision-log.md`) and "Close with a closing round and a handoff" (`references/handoff.md`): a closing round on scope (keep, reduce, cancel) and how the user checks the result, and a template ending with "How Jason checks this", a numbered "Decisions for Jason" list and a `Start with:` line in place of "Still needs a human". One line loads the grill-page skill, which owns how a question is written and, when `grill-page` is on PATH, puts every round for the user on the page; panel agents still answer in text. Only a live decision becomes a question; the rest are listed as settled with a veto, where upstream puts every decision to the user. Ends by asking the start gate instead of stopping. The decision log is filed as a `grill` note through the notebook skill, not the repo. Upstream's "Word each question so \"yes\" accepts your recommended answer." stays out on every sync: the user takes recommendations by saying "accept recommendations", so questions keep whatever wording fits them |
| `vendor-mattpocock/review-code` | `skills/engineering/code-review` | renamed: frontmatter `name` is `review-code`. Upstream's `/setup-matt-pocock-skills` line and its tracker-doc reference stay out: issue references are fetched from the issue tracker directly |
| `vendor-mattpocock/writing-for-agents` | `skills/productivity/writing-for-agents` | none |
| `vendor-mattpocock/research` | `skills/engineering/research` | files a `research` note through the notebook skill, not the repo (description and step 4). Step 1, added, greps the notebook for the link, PR or ticket first and treats a found note as a lead to verify |
| `vendor-mattpocock/retro` | `skills/engineering/retro` | none |
| `vendor-mattpocock/ea` | `skills/in-progress/ea` | added at `6634aff`, after the last full sync. The wiki is the notebook, reached through the notebook skill, with standing knowledge in the topic `ea`; upstream's search for a shared wiki and its `index.md` and page-layout bullets stay out. The "Large chunks of work" procedure and the `implement-spec` mention in Retro stay out while `to-spec`, `to-tickets` and `implement-spec` are not installed. Retro candidates are offered to the user, where upstream has the agent pursue them itself. The "Brief the user" section, which loads the personal `ea-page` skill and holds the session loop, is local; keep it |

## Related, not tracked

- `skills/productivity/to-questionnaire`: removed here because it was never used. Do not add it back unless the user asks.
- `vendor/show-me`: credited to humanlayer, not upstream. Upstream's `skills/engineering/pr` adapts its Summary visuals and overlaps `personal/pr-template`. Compare for ideas.
