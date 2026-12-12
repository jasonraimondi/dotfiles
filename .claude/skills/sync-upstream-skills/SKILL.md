---
name: sync-upstream-skills
description: Pull upstream changes into the vendored skills in this repo, keeping local divergences, and open one PR per upstream.
argument-hint: "[<upstream>...]"
disable-model-invocation: true
---

Each file in [upstreams/](upstreams/) is one upstream: where it lives, which local skills it feeds, the divergences kept on purpose, and the instructions only it needs. This file owns the steps every upstream shares.

Sync the upstreams named in the arguments, matched by file name without `.md`. With no arguments, sync every file in `upstreams/`.

## Upstream file

`upstreams/<name>.md` has these parts, in this order:

- **Header list**: `Repo` (clone URL), `Branch`, `Local package` (the directory under `skills/` its skills live in), `Last synced` (short SHA and date).
- `## Invocation`: the invocation choice each skill carries locally, and how `nix/skills.nix` links the package. Upstream's own choice never overrides it.
- `## Fetch`, `## Classify`, `## Apply` *(optional)*: what only this upstream needs. The step of the same name follows them.
- `## Tracked`: a table of `Local` (relative to `skills/`), `Upstream` (relative to the upstream repo root), and `Kept divergence`.
- `## Related, not tracked` *(optional)*: local skills that overlap the upstream, kept for comparison.

**Adding an upstream** is a new file in this shape plus the first vendored copy at the commit its `Last synced` names, in its own PR.

## 1. Fetch

For each upstream, `git clone --filter=blob:none <Repo> <scratchpad>/upstream-<name>`, then follow its `## Fetch`.

## 2. Classify drift

For each `## Tracked` row, `diff -r` the upstream path against the local one, then subtract the row's kept divergence and the upstream's `## Invocation`. What remains is **drift**. Read `git log <Last synced>..origin/<Branch>` for the intent behind each drift, then follow the upstream's `## Classify`.

Also report, without acting:

- **Removed** upstream skills still held locally.
- **New** upstream skills added since `Last synced` (`git log --diff-filter=A <Last synced>..origin/<Branch>`) with no row, each with its one-line description.
- **Moved or renamed** skills.

Stop here and present one report, a section per upstream: per skill, the drift and the upstream reason. The user picks what to take from each.

## 3. Apply

Each upstream with something taken gets its own worktree off `origin/main`, so its sync lands as its own branch and PR, and the main checkout's uncommitted work stays out of it:

```bash
git fetch origin main
git worktree add .claude/worktrees/sync-<name> -b jason/chore/sync-<name>-<short-sha> origin/main
```

In that worktree, for each skill taken, apply upstream's own change rather than copying its files, so the kept divergences survive: `git diff --relative=<upstream path> <Last synced> origin/<Branch> -- <upstream path>`, applied in the local folder with `patch -p1 -r -`. Resolve each rejected hunk by hand against the row's kept divergence, empty a deleted file with `git rm`, then check the upstream's `## Invocation` still holds and follow its `## Apply`. A divergence that landed upstream comes out of its row. A new skill taken goes in the local package with its invocation set per `## Invocation`, and gets a row.

## 4. Record

In the worktree, update the upstream file: `Last synced`, new rows, retired divergences. `git add` new files before verifying: a flake sees only tracked files. Done when a second diff pass shows drift only for skills the user declined, and `bash setup-home.sh -n` run from the worktree reports no conflicting definitions or errors.

## 5. Submit

For each worktree, commit as `chore(skills): sync <name> skills to <short-sha>`, push the branch, and open the PR with the `pr-template` skill. Then `git worktree remove .claude/worktrees/sync-<name>`.

Done when every upstream with something taken has a PR. Report the PR URLs, and the upstreams where nothing was taken.
