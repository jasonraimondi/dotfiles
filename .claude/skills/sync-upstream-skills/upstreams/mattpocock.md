# mattpocock

- **Repo:** https://github.com/mattpocock/skills
- **Branch:** main
- **Local package:** `vendor-mattpocock/`
- **Last synced:** `8497ce4` (2026-12-12)

## Invocation

`nix/skills.nix` links `vendor-mattpocock/` live with its frontmatter as written, so each skill keeps the invocation choice it has locally. User-invoked skills (`grill-me`, `retro`, `teach`, `wait-what`, `wizard`) carry `disable-model-invocation: true` in `SKILL.md` and `policy.allow_implicit_invocation: false` in `agents/openai.yaml`. The rest carry neither.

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
| `vendor-mattpocock/teach` | `skills/productivity/teach` | none |
| `vendor-mattpocock/wait-what` | `skills/productivity/wait-what` | none |
| `vendor-mattpocock/wizard` | `skills/engineering/wizard` | none |
| `vendor-mattpocock/codebase-design` | `skills/engineering/codebase-design` | none |
| `vendor-mattpocock/diagnosing-bugs` | `skills/engineering/diagnosing-bugs` | Phase 1's "Be aggressive. Be creative. Refuse to give up." replaced with: try at least two more loops from the list before falling back to reading code |
| `vendor-mattpocock/domain-modeling` | `skills/engineering/domain-modeling` | none |
| `vendor-mattpocock/implement` | `skills/engineering/implement` | model-invoked locally: upstream's `disable-model-invocation` dropped. Review step, after the commit, asks the user on the grill page (`escalated: true`) whether to run `deep-review-code` `quick`, `full` or not at all, recommending from the change's size and risk; `deep-review-code` keeps `disable-model-invocation`, so a chosen mode is run by reading `~/.agents/skills/deep-review-code/SKILL.md`. Fixes every Blocker and Major finding and commits the fixes on top. Ends with an `escalated: true` check round when the user must check the result, finishes cleanup before waiting, and closes the grill session with `grill-page done <dir>`. `fleet-implement` tracks skip both asks |
| `vendor-mattpocock/prototype` | `skills/engineering/prototype` | none |
| `vendor-mattpocock/tdd` | `skills/engineering/tdd` | `code-review` reference renamed to `review-code` |
| `vendor-mattpocock/review-code` | `skills/engineering/code-review` | renamed: frontmatter `name` is `review-code`. Upstream's `/setup-matt-pocock-skills` line and its tracker-doc reference stay out: issue references are fetched from the issue tracker directly |
| `vendor-mattpocock/writing-for-agents` | `skills/productivity/writing-for-agents` | none |
| `vendor-mattpocock/research` | `skills/engineering/research` | files a `research` note through the notebook skill, not the repo (description and step 4). Step 1, added, greps the notebook for the link, PR or ticket first and treats a found note as a lead to verify. An added paragraph lets an EA with a desk pick the helper through the `ea-page` skill |
| `vendor-mattpocock/retro` | `skills/engineering/retro` | none |

## Related, not tracked

- `skills/in-progress/ea`: moved to `personal/ea` because its `ea-page` workflow and notebook wiki conventions diverged too far from upstream. Compare for ideas only.
- `skills/productivity/grilling`: moved to `personal/grilling` because its decision log, closing round, `grill-page` integration, settled-with-veto model and start gate diverged too far from upstream. Compare for ideas only.
- `skills/productivity/handoff`: moved to `personal/handoff` because its notebook filing, check section and `ea-page`/`grill-page` decision routing are local. Compare for ideas only.
- `skills/productivity/to-questionnaire`: removed here because it was never used. Do not add it back unless the user asks.
- `vendor/show-me`: credited to humanlayer, not upstream. Upstream's `skills/engineering/pr` adapts its Summary visuals and overlaps `personal/pr-template`. Compare for ideas.
