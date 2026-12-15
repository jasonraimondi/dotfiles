# mattpocock

- **Repo:** https://github.com/mattpocock/skills
- **Branch:** main
- **Local package:** `vendor-mattpocock/`
- **Last synced:** `8497ce4` (2026-12-12)

## Invocation

`nix/skills.nix` links `vendor-mattpocock/` live with its frontmatter as written, so each skill keeps the invocation choice it has locally. User-invoked skills (`grill-me`, `retro`, `teach`, `to-questionnaire`, `wait-what`, `wizard`) carry `disable-model-invocation: true` in `SKILL.md` and `policy.allow_implicit_invocation: false` in `agents/openai.yaml`. The rest carry neither.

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
| `vendor-mattpocock/grill-with-docs` | `skills/engineering/grill-with-docs` | asks each round on the `grill-page` question page, writes questions snippet-first, and updates the glossary between rounds; keep the upstream load line and add upstream changes around these sections |
| `vendor-mattpocock/handoff` | `skills/productivity/handoff` | files a `handoff` note through the notebook skill, not the OS temp dir |
| `vendor-mattpocock/teach` | `skills/productivity/teach` | none |
| `vendor-mattpocock/to-questionnaire` | `skills/productivity/to-questionnaire` | none |
| `vendor-mattpocock/wait-what` | `skills/productivity/wait-what` | none |
| `vendor-mattpocock/wizard` | `skills/engineering/wizard` | none |
| `vendor-mattpocock/codebase-design` | `skills/engineering/codebase-design` | none |
| `vendor-mattpocock/diagnosing-bugs` | `skills/engineering/diagnosing-bugs` | Phase 1's "Be aggressive. Be creative. Refuse to give up." replaced with: try at least two more loops from the list before falling back to reading code |
| `vendor-mattpocock/domain-modeling` | `skills/engineering/domain-modeling` | none |
| `vendor-mattpocock/implement` | `skills/engineering/implement` | model-invoked locally: upstream's `disable-model-invocation` dropped. Review step, after the commit, calls the Skill tool with `deep-review-code` in `quick` mode, passing the spec path, fixes every Blocker and Major finding, and commits the fixes on top |
| `vendor-mattpocock/prototype` | `skills/engineering/prototype` | none |
| `vendor-mattpocock/tdd` | `skills/engineering/tdd` | `code-review` reference renamed to `review-code` |
| `vendor-mattpocock/grilling` | `skills/productivity/grilling` | extended with "Frame the questions that need it", "Keep a decision log" (`references/decision-log.md`) and "Close with a handoff" (`references/handoff.md`). The decision log is filed as a `grill` note through the notebook skill, not the repo. Upstream's "Word each question so \"yes\" accepts your recommended answer." stays out on every sync: the user takes recommendations by saying "accept recommendations", so questions keep whatever wording fits them |
| `vendor-mattpocock/review-code` | `skills/engineering/code-review` | renamed: frontmatter `name` is `review-code`. Upstream's `/setup-matt-pocock-skills` line and its tracker-doc reference stay out: issue references are fetched from the issue tracker directly |
| `vendor-mattpocock/writing-for-agents` | `skills/productivity/writing-for-agents` | none |
| `vendor-mattpocock/research` | `skills/engineering/research` | files a `research` note through the notebook skill, not the repo (description and step 3) |
| `vendor-mattpocock/retro` | `skills/engineering/retro` | none |

## Related, not tracked

- `vendor/show-me`: credited to humanlayer, not upstream. Upstream's `skills/engineering/pr` adapts its Summary visuals and overlaps `personal/pr-template`. Compare for ideas.
