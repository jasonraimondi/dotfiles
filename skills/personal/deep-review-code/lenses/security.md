# Lens: `security`

Find the exploitable vulnerabilities the change introduces, by running the diff review of Cloudflare's `security-audit` skill. That skill owns the method: the reviewer rules, the attack classes, the threat model, the severity and confidence scales. This lens owns how it plugs into the review: the scope, the gate policy, and the mapping into this report.

`SKILL_DIR` is `~/.claude/skills/security-audit`. Read `$SKILL_DIR/DIFF-REVIEW.md` → *Steps* before step 1; it documents every option and exit status used below.

## Step 1 — Build the packet

`OUT="$(mktemp -d)"`, outside the repository: with `--head WORKTREE` an untracked file in the checkout becomes part of the change.

Map the resolved scope to the builder's range:

| Scope | Arguments |
|---|---|
| Dirty working tree | `--base HEAD --head WORKTREE` |
| Branch against its base | `--base <base> --head HEAD` |
| Pull request | `--base origin/<base> --head refs/review/pr-<n>` |
| File paths | the branch range; report only on the named files |

```bash
node "$SKILL_DIR/diff-review/build-packet.cjs" <range> \
  --out "$OUT/review-packet.md" --meta "$OUT/review-meta.json"
```

Exit 10 means the change holds only docs, tests, lockfiles, or generated files: report `No security-relevant changes.` and stop. Exit 2 is a failure: report the lens as not run.

## Step 2 — Review

Read `$OUT/review-packet.md` and follow it as the reviewer, with read-only tools: read and search files, and nothing else. Its rules replace this skill's *Common rules* while you review. Write the JSON reply to `$OUT/review-output.txt`.

## Step 3 — Gate

```bash
node "$SKILL_DIR/diff-review/gate.cjs" --input "$OUT/review-output.txt" --meta "$OUT/review-meta.json" --repo . \
  --fail-on never --markdown "$OUT/review-comment.md" --json "$OUT/review-result.json"
```

`--fail-on never` keeps severity out of the exit status, so the status says only whether the review is sound:

- **0** — read the findings from `$OUT/review-result.json`.
- **2** — the reply was missing or malformed. Report the lens as not run, never as clean.
- **4** — the packet left changed lines out. Report the findings, and list the missing files and lines from `summary.coverage` under *Could not verify*.

## Step 4 — Report

Each gate finding maps onto the template below: `title`, `severity`, `confidence`, `file:line`; `missing_control` is the Issue, `impact` the Impact, `path` the Evidence, `fix` the Fix. Carry `holds_if` into the Issue when set.

- **Dispatched by `full`** — emit every finding with its confidence; the verifier filters.
- **Invoked directly** — `high` confidence goes under *Findings*, `medium` under *Needs Verification*, `low` is dropped.

Put the gate's `threat_model_updates` and `notes` after the findings when present. With no threat model in the repository, say so in one line: `$SKILL_DIR/THREAT-MODEL.md` → *Write the first version* drafts one.

## Output

```
## Security Review: <scope>

### Summary
- **Findings**: X (Y Critical, Z High, ...)
- **Risk Level**: Critical/High/Medium/Low
- **Coverage**: <the builder's one-line summary, and the gate's exit status>

### Findings

#### [VULN-001] <title> (Severity)
- **Location**: `file.py:123`
- **Confidence**: High
- **Issue**: <missing_control>
- **Impact**: <impact>
- **Evidence**: <path>
- **Fix**: <fix>

### Needs Verification
- **Location**: `file.py:456`
- **Question**: <what needs to be verified>
```

If nothing found: "No high-confidence vulnerabilities identified."

Shared rules in `../SKILL.md` apply.
