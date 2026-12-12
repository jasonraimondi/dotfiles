# cloudflare

- **Repo:** https://github.com/cloudflare/security-audit-skill
- **Branch:** main
- **Local package:** `vendor/`
- **Last synced:** `b76cf16` (2026-12-09)

## Invocation

`nix/skills.nix` adds `disable-model-invocation: true` to the store copy of every `vendor/` skill, so the tracked `SKILL.md` stays exactly as upstream wrote it.

## Classify

The skill's scripts run on this machine whenever `deep-review-code`'s security lens runs. Read the diff of every script (`*.cjs`, `*.py`) and name in the report any change that adds network access, writes outside the output paths it is given, or starts processes.

## Apply

- The upstream repo's root `LICENSE` is copied into the skill folder with it.
- `personal/deep-review-code/lenses/security.md` drives `diff-review/build-packet.cjs` and `diff-review/gate.cjs` by their options and exit statuses, and maps the finding fields of `prompt-parts.md` → `FINDING`. When drift touches any of those, update the lens in the same PR.

## Tracked

| Local | Upstream | Kept divergence |
|---|---|---|
| `vendor/security-audit` | `skills/security-audit`, plus the root `LICENSE` | none |
