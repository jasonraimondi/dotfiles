---
name: cleanup-worktrees
description: Inspect worktrees, check ticket-based work against Linear, and safely remove eligible worktrees.
disable-model-invocation: true
---

# Clean up worktrees

1. From the repository, run `git worktree list --porcelain` and `git worktree prune --dry-run --verbose`. Inventory all worktrees, including path, branch, and lock/prunable state. Keep the main and current worktrees out of the removal set. If there are no linked worktrees, report that and stop.
2. Split the inventory into ticket-based and non-ticket worktrees. Extract a Linear identifier such as `INT-123` from the worktree basename or branch; if they disagree or the match is ambiguous, keep it out of the removal set. Protect worktrees whose basename or branch ends in `-shift`, `-spike`, `-billing`, or `-<teammate-name>`, even if ticket-based or marked done. Ask for the teammate names when they are not known; until then, treat uncertain suffixes as protected. Show these protected worktrees in the inventory, not in cleanup candidates.
3. For every unprotected ticket-based worktree, look up its issue by exact identifier in Linear using the `linear-cli` skill. Record the issue title and status. Then assign every unprotected worktree, ticket-based or not, to the first removal group it meets:
   - **Done**: its issue is confirmed **completed**.
   - **Landed**: HEAD is an ancestor of `origin/main`, or equals the head commit of a merged PR for its branch. A detached HEAD qualifies only through `origin/main`.
   - **Closed**: its branch has a PR closed unmerged whose head commit equals HEAD, no open PR, and every commit on a remote (`git rev-list --count HEAD --not --remotes` is 0).

   Landed and Closed accept non-ticket worktrees and completed or canceled issues. An issue in any other state, or one that is missing, inaccessible, or uncertain, keeps a ticket-based worktree out of every group. Every remaining worktree is listed but not proposed.
4. For each potential removal, inspect `git -C <path> status --short --branch` and check whether an agent or process is still using it. Worktrees with uncommitted or untracked files, locks, or active users are protected, as is a detached HEAD whose commits are on no branch or remote.
5. Present the full inventory grouped by ticket-based, non-ticket, and protected worktrees, with Linear status, PR state, and local safety checks where applicable. Propose the clean, unlocked, inactive worktrees of all three removal groups, labeled by group. Ask the user to confirm the exact paths to remove and whether to prune stale administrative entries.
6. After confirmation, recheck the selected paths, protection rules, removal group, and local state. Remove only still-eligible linked worktrees with `git worktree remove <path>`; skip and report any that changed. Run `git worktree prune` only if confirmed, and report what it pruned. Leave branches intact unless the user separately requests branch deletion.
7. Run `git worktree list --porcelain` again and report removed paths and remaining worktrees needing attention.

Use Git worktree commands rather than deleting worktree directories directly. Avoid `--force`, `rm -rf`, and automatic branch deletion; when a requested cleanup requires one of those, explain the risk and get a separate explicit decision.
