---
name: play-branch-finish
description: Explicit-invocation workflow for closing out a development branch via squash merge, push and PR, or discard cleanup. Use only when the user explicitly invokes `play-branch-finish` or an owning workflow explicitly requires branch completion.
requires:
  - issue-worktree-setup
  - issue-priming-workflow
  - play-review
  - play-validate-review-artifacts
  - pr-authoring
codex_sidecar:
  policy:
    allow_implicit_invocation: false
---

# Finishing a Development Branch

Use the adjacent [branch-review-approval-gate usage](references/branch-review-approval-gate-usage.md) and [play-review review-artifacts usage](../play-review/references/review-artifacts-usage.md) for helper mechanics; this workflow owns approval and posting decisions.

## Invocation Policy

Do not select this workflow from ordinary discussion, review-shaped text, possible behavior-change wording, or implementation-adjacent language; the explicit-invocation rule itself is owned by this skill's frontmatter (`description` and `codex_sidecar` policy).

## Overview

Guide completion of development work by presenting clear options and handling chosen workflow.

**Core principle:** Verify tests → Present options → Execute choice → Clean up.

**Announce at start:** "I'm using the play-branch-finish skill to complete this work."

## The Process

### Step 1: Verify Tests

**Before presenting options, verify tests pass:**

```bash
# Run project's test suite
npm test / cargo test / pytest / go test ./...
```

**If tests fail:**

```
Tests failing (<N> failures). Must fix before completing:

[Show failures]

Cannot proceed with merge/PR until tests pass.
```

Stop. Don't proceed to Step 2.

**If tests pass:** Continue to Step 2.

### Step 2: Determine Base Branch

```bash
# Resolve the default branch from the remote, falling back to main then master
# if origin/HEAD is unset (legacy clones).
if symbolic_ref=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null); then
  DEFAULT_BRANCH="${symbolic_ref#origin/}"
elif git show-ref --verify --quiet refs/remotes/origin/main; then
  DEFAULT_BRANCH=main
elif git show-ref --verify --quiet refs/remotes/origin/master; then
  DEFAULT_BRANCH=master
else
  DEFAULT_BRANCH=main
fi
git merge-base HEAD "$DEFAULT_BRANCH"
```

Or ask the user, substituting the resolved value of `$DEFAULT_BRANCH`: "This branch split from `<default-branch>` - is that correct?"

### Step 3: Present Options

When the caller supplies a current, explicitly authorized Option 2 choice,
proceed to that option with its existing validation and publication gates.
Present exactly these 4 options when the finish action is undecided:

```
Implementation complete. What would you like to do?

1. Merge back to <base-branch> locally
2. Push and create a Pull Request
3. Keep the branch as-is (I'll handle it later)
4. Discard this work

Which option?
```

**Don't add explanation** - keep options concise.

### Step 4: Execute Choice

#### Option 1: Merge Locally

Tests must pass on the merged commit before deleting the feature branch or
continuing to cleanup.

```bash
# Switch to base branch
git checkout <base-branch>

# Pull latest
git pull

# Merge feature branch
git merge <feature-branch>

# Verify tests on merged result
WORKTREE_PATH=$(git rev-parse --show-toplevel)
<test command> || {
  echo "Tests failing on merged result. Halting before cleanup." >&2
  echo "Worktree preserved at '$WORKTREE_PATH'. Feature branch preserved at <feature-branch>." >&2
  echo "Base branch remains checked out at the failed merged result. Recover it manually before retrying." >&2
  exit 1
}

# Only reached when tests pass on the merged commit
git branch -d <feature-branch>
```

Then: Cleanup worktree (Step 5) on the green path only.

#### Option 2: Push and Create PR

For a scoped issue-closing PR, consume the caller's current repository
closeout evidence. When it is missing and the issue is milestone-linked,
check whether the PR would close the last open issue and resolve applicable
repository workflow instructions before push. If an applicable same-PR
requirement is unfulfilled or its proof is unavailable, return to the issuing
owner for the candidate correction or evidence; rerun affected checks and
review after a changed candidate. No extra deliverable or confirmation applies
when the repository has no such requirement.

For DevCanon, verify the local evidence against the checkout's
`docs/guidelines/pr-guideline.md` section **Local Validation Before Publication**.
Both DevCanon validation routes require independent prepublication review.
For other repositories, use their applicable validation requirements and the
review gate of the calling workflow.

**PR publication state.** Create a ready-for-review (non-draft) PR by default
once implementation, required local validation and independent prepublication
review required by the calling workflow are complete. Ordinary pending
post-push CI or Connector review alone does not justify a draft; those remain
merge gates. Provider ready-for-review state does not assert independent-review
approval or merge readiness.

Use a draft only for a concrete, explicitly stated reason with a clearing
condition in the existing handoff context, such as an authorized early design
handoff or qualification that requires a published PR. Respect applicable
explicit human instructions and repository requirements. Draft status does not
waive publication prerequisites: an early-publication exception needs the
applicable human decision and owning workflow. Otherwise incomplete required
implementation, local validation or prepublication review stops publication.
Do not weaken the explicit branch-review approval gate to create a draft.
Expose the draft reason and clearing condition in sanitized reviewer-facing
handoff context; keep title/body composition with `pr-authoring`.

Optional review and assumptions comments are separate effects. Before acting
on either posting input, verify that the caller has supplied current authority
for that specific effect. If authority is missing, leave the affected
comments unposted and report that result while continuing authorized PR
creation.

**Optional input — review nits.** Callers (e.g., `issue-priming-workflow` Phase 8, invoked via `github-issue-priming` or `linear-issue-priming`) may pass a `nits_file` argument: a repo-relative path to a file containing a `play-review/findings/v3` envelope. The detailed envelope, transport, and derived nits-file contract lives in `skills/play-review/references/findings-envelope-contract.md`; `skills/play-review/SKILL.md` owns the workflow and `Findings written to <path>.` notice. When `nits_file` is set, this skill consumes the validated presentation projection, partitions anchorable from unanchorable, and posts them as PR review comments after `{{tool:github-cli}} pr create` succeeds — they MUST NOT be embedded in the PR description body.

The shared `project-nits` helper validates the checked PR head and projects
`findings[]`, applying presentation overrides and DOWNGRADE bodies while
preserving canonical evidence. Partition that projection into inline and
top-level comments; omit both posting surfaces when it is empty. Callers that
need a subset supply a derived envelope, such as Phase 7’s remaining-nits file.
Recheck the PR head immediately before each posting surface and stop on drift.

`branch-review` remains owned outside this skill. Option 2 does not invoke
`branch-review`, produce branch-review artifacts, judge branch-review findings,
or decide review completeness. It validates caller-supplied
`approval_summary_file` evidence only through the explicit
`branch_review_required=true` gate described below, and delegates pass/block
interpretation to `play-validate-review-artifacts`. It validates the
caller-supplied `nits_file` separately as a PR review comment posting input, and
only at posting time for path, readability, and envelope schema.

**Optional input — auto-mode assumptions.** Callers may pass an `assumptions_comment_file` argument: a repo-relative `.ephemeral/*-assumptions-comment.md` Markdown file that is a direct child of `.ephemeral/`. When set, this skill posts that file as a regular top-level PR comment after `{{tool:github-cli}} pr create` succeeds. It MUST NOT be embedded in the PR description body, and it is independent of `nits_file`. Because this file becomes a shared PR comment, callers must prepare it under the `Agent-Local Evidence Reuse Boundary` in `docs/specs/afds-workflow-routing.md`: sanitized summary-only outcomes and evidence pointers only, with no raw `.ephemeral` paths or contents, transcripts, prompts, logs, validation-log dumps, stack traces, internal decision trails, or session chronology. This skill validates path and shape before posting; it does not sanitize caller-provided comment prose.

**Optional input — assignee.** Callers may pass an `assignee=<value>` argument
to assign the new PR, for example `issue-priming-workflow` passes
`assignee=@me`. When set, bind the caller's `assignee` argument to `ASSIGNEE`
before running `{{tool:github-cli}} pr create`, then append `--assignee "$ASSIGNEE"` to the
command.

**Optional input — branch-review approval gate.** Callers may pass
`branch_review_required=true|false`. When `branch_review_required` is absent,
empty, or `false`, the gate is disabled and Option 2 preserves the existing
push/PR behavior without requiring approval evidence. Callers may also pass
`approval_summary_file`; it is required only when
`branch_review_required=true`. Callers that required branch review with a
configured full-review path pattern must also pass that same pattern so the
gate can revalidate linked scope-decision evidence with the original scope
policy.

The gate is explicit only and must not be inferred from repository contents,
branch names, issue links, private controller state, review-shaped prose, or
the existence of `.ephemeral` files. Option 2 still does not invoke
`branch-review`; `branch-review` production stays outside this skill. The
adapter delegates approval-summary interpretation to
`play-validate-review-artifacts`. Option 2 must not parse findings,
scope-decision JSON, branch-review field schemas, or approval-summary terminal
state.

**Optional pre-push autosquash checkpoint.** This checkpoint lives inside
Option 2; do not add a fifth top-level option. Offer it only after tests pass,
after the base branch is resolved, and before `git push`. Autosquash is
opt-in, never the default, and requires exact affirmative approval to proceed.
Declines, unclear answers, ineligible branches, or missing markers continue to
the plain push/PR flow without autosquash.

Before offering autosquash, inspect the local commit range against the resolved
base branch:

```bash
git log --oneline <base-branch>..HEAD
```

Offer autosquash only when every commit to be rewritten is local to the feature
branch, the range contains explicit `fixup!` or `squash!` markers, and the
granular commits do not carry review/audit value. If commits preserve distinct
review evidence, durable decisions, generated review-fix traceability, or any
other useful audit context, skip autosquash.

Refuse default autosquash for shared, already-pushed, open PR, reviewed, or
otherwise non-local branches. Shared-branch rewrites are outside the default
path unless the user separately gives explicit shared-branch rewrite approval;
do not suggest force-push or force-with-lease as part of this autosquash
checkpoint.

Use this neutral prompt only when the branch is eligible:

```text
Optional: local autosquash is available before pushing this branch.

This rewrites only local feature-branch commits and is not required.
Proceed with autosquash? (yes/no)
```

Only `yes` proceeds. Any other response leaves the branch as-is and continues
to push/PR creation. When approved, require a clean worktree, capture the
pre-autosquash commit and tree, compute the merge-base for the resolved base,
run autosquash noninteractively against that local commit range, and verify the
post-autosquash tree is unchanged before push:

Autosquash must preserve both the reviewed-tree invariant and any required
approval-summary evidence. When `branch_review_required=true`, approval
evidence is head-bound; accepting an autosquash after branch review rewrites
`HEAD`, makes the prior approval summary stale even when the tree is unchanged,
and requires a new branch review outside this skill before re-entering Option 2
with a fresh `approval_summary_file`. Any post-review tree change also requires
a new branch review.

```bash
test -z "$(git status --porcelain)" || {
  echo "worktree must be clean before autosquash" >&2
  exit 1
}
AUTOSQUASH_BASE=$(git merge-base <base-branch> HEAD)
PRE_AUTOSQUASH_HEAD=$(git rev-parse HEAD)
PRE_AUTOSQUASH_TREE=$(git rev-parse HEAD^{tree})
AUTOSQUASH_NOOP_EDITOR='node -e "process.exit(0)"'
if ! GIT_SEQUENCE_EDITOR="$AUTOSQUASH_NOOP_EDITOR" GIT_EDITOR="$AUTOSQUASH_NOOP_EDITOR" git rebase -i --autosquash "$AUTOSQUASH_BASE"; then
  echo "autosquash failed; run git rebase --abort before push" >&2
  echo "if you resolve and continue instead, rerun the tree and marker checks before push" >&2
  exit 1
fi
REMAINING_AUTOSQUASH_MARKERS=$(
  git log --format=%s "$AUTOSQUASH_BASE"..HEAD | sed -n -e '/^fixup!/p' -e '/^squash!/p'
)
[ -z "$REMAINING_AUTOSQUASH_MARKERS" ] || {
  git reset --hard "$PRE_AUTOSQUASH_HEAD"
  echo "autosquash could not match all markers in the local range; branch restored, stop before push" >&2
  exit 1
}
POST_AUTOSQUASH_TREE=$(git rev-parse HEAD^{tree})
[ "$POST_AUTOSQUASH_TREE" = "$PRE_AUTOSQUASH_TREE" ] || {
  git reset --hard "$PRE_AUTOSQUASH_HEAD"
  echo "post-autosquash tree changed; branch restored, stop before push" >&2
  exit 1
}
```

The PR title and description remain final-state oriented. Do not add
commit-history narration, autosquash chronology, review-history notes, or
originally/now wording to the PR body.

Run the adapter helper after autosquash handling and tree-invariant checks and
before `git push`. Bind `BRANCH_REVIEW_REQUIRED` from the caller's
`branch_review_required` argument and, when set, bind `APPROVAL_SUMMARY_FILE`
from the caller's `approval_summary_file` argument. When the caller supplied a
configured branch-review full-review path pattern, bind it to
`BRANCH_REVIEW_FULL_REVIEW_PATH_PATTERN` for the helper as well. The helper
reports `GATE_REQUIRED=false` when the gate is disabled; continue to the
existing push/PR flow in that case.

```bash
PLAY_BRANCH_FINISH_DIR="<installed-play-branch-finish-skill-bundle>"
BRANCH_REVIEW_APPROVAL_GATE_HELPER="$PLAY_BRANCH_FINISH_DIR/scripts/branch-review-approval-gate.sh"
GATE_OUTPUT="$(
  BRANCH_REVIEW_REQUIRED="${BRANCH_REVIEW_REQUIRED:-}" \
  APPROVAL_SUMMARY_FILE="${APPROVAL_SUMMARY_FILE:-}" \
  BRANCH_REVIEW_FULL_REVIEW_PATH_PATTERN="${BRANCH_REVIEW_FULL_REVIEW_PATH_PATTERN:-}" \
    bash "$BRANCH_REVIEW_APPROVAL_GATE_HELPER"
)" || exit 1
printf '%s\n' "$GATE_OUTPUT"
APPROVED_HEAD_SHA="$(printf '%s\n' "$GATE_OUTPUT" | sed -n 's/^APPROVED_HEAD_SHA=//p')"
```

A failing gate stops before push or PR creation and preserves the branch and
worktree for review follow-up. When the gate succeeds and the adapter reports
`APPROVED_HEAD_SHA`, retain that value for post-create verification.

```bash
# Push branch
git push -u origin <feature-branch>
```

**Before composing the PR title and description**, invoke `pr-authoring` in
`compose` mode. Provide the branch name, base branch, issue identifier or
`No issue: <reason>` rationale, verification evidence, commit headlines and
bodies for `<base-branch>..HEAD`, and diff file list for
`<base-branch>..HEAD`. Include any already-read PR policy contents from
`**/pr-guideline*.md`, `docs/guidelines/pr-guideline.md`,
`.github/pull_request_template.md`, `CONTRIBUTING.md`, and `{{file:workflow-guide}}` when
available; otherwise `pr-authoring` discovers those surfaces itself.

`pr-authoring` owns the title/body policy: title format, required sections,
anti-patterns, and content-vs-diff validation. It returns a final-state PR title
and body for `{{tool:github-cli}} pr create`. Do not embed assumptions comments, unaddressed
nits, commit-history narration, autosquash chronology, review-history notes,
originally/now wording, or file-by-file diff restatement in the PR body.
`pr-authoring` still owns PR title/body policy and is invoked before
`{{tool:github-cli}} pr create`; do not duplicate PR body policy in Option 2.

Option 2 accepts an optional `assignee` argument. When set, pass it through to
`{{tool:github-cli}} pr create --assignee`; callers such as `issue-priming-workflow` pass
`assignee=@me` so the PR is assigned to the active operator. Set `ASSIGNEE`
from the caller's `assignee` argument before running the PR creation snippet.

Write the body returned by `pr-authoring` to a temporary file, then create the
PR with `--body-file` so markdown, newlines, quotes, backticks, and `$` remain
literal. The normal command below creates a non-draft PR. Add `--draft` only
for the concrete applicable exception established above:

```bash
# Create PR with the title/body produced by pr-authoring compose mode
PR_BODY_FILE=$(mktemp)
trap 'rm -f "$PR_BODY_FILE"' EXIT
# write the exact PR body returned by pr-authoring to "$PR_BODY_FILE"

# If the optional assignee argument was provided, bind ASSIGNEE to that value.
# Set ASSIGNEE from the caller's assignee argument before running gh pr create.
ASSIGNEE_FLAG=()
[ -z "${ASSIGNEE:-}" ] || ASSIGNEE_FLAG=(--assignee "$ASSIGNEE")

gh pr create --title "<title>" --body-file "$PR_BODY_FILE" "${ASSIGNEE_FLAG[@]}"
```

After creation, read the provider PR state and verify it matches the selected
non-draft or justified draft state. A mismatch or unavailable state is unresolved,
not verified publication readiness; preserve the created PR and reconcile through
the existing owner without creating a duplicate. Report the PR URL, current head,
observed draft state and any remaining draft reason/clearing condition. Creation
and state verification do not authorize merge.

**After `{{tool:github-cli}} pr create` succeeds, verify the approved head when the gate was enabled.** Skip this step entirely when the gate was disabled or the adapter did not report `APPROVED_HEAD_SHA`. When `APPROVED_HEAD_SHA` is present, compare it to the created PR's `headRefOid` and report the result as a match, mismatch, or unavailable:

```bash
if [ -n "${APPROVED_HEAD_SHA:-}" ]; then
  if ! PR_HEAD_SHA=$(gh pr view --json headRefOid --jq '.headRefOid // empty'); then
    PR_HEAD_SHA=""
  fi
  if [ -z "$PR_HEAD_SHA" ]; then
    echo "Post-create approved-head verification unavailable: GitHub headRefOid was unavailable."
  elif [ "$PR_HEAD_SHA" = "$APPROVED_HEAD_SHA" ]; then
    echo "Post-create approved-head verification matched: $PR_HEAD_SHA."
  else
    echo "Post-create approved-head verification mismatch: approved $APPROVED_HEAD_SHA, PR head $PR_HEAD_SHA."
  fi
fi
```

Unavailable GitHub head SHA is not verification success. A mismatch means the
created PR head differs from the approved head and must be reported distinctly.
Do not automatically close or delete the PR on mismatch. The PR remains an
external side effect; preserve the branch and worktree for follow-up.

**After `{{tool:github-cli}} pr create` succeeds, post caller-supplied assumptions as a top-level PR comment.** Skip this step entirely if the `assumptions_comment_file` input was unset. An `assumptions_comment_file` that is set but missing or unreadable is a contract failure — surface the path and stop.

1. Resolve the new PR number if needed:

   ```bash
   PR_NUMBER=$(gh pr view --json number --jq .number)
   ```

2. Set `$ASSUMPTIONS_COMMENT_FILE` to the caller-supplied `assumptions_comment_file` path, then validate it with the canonical `issue-priming-workflow` helper command `validate-read`. `ISSUE_PRIMING_WORKFLOW_DIR` must resolve to the installed `issue-priming-workflow` skill bundle, not the repository under review; invoke it from the target repository root. Treat any nonzero exit as a contract failure and stop before posting:

   ```bash
   ISSUE_PRIMING_WORKFLOW_DIR="<installed-issue-priming-workflow-skill-bundle>"
   node "$ISSUE_PRIMING_WORKFLOW_DIR/scripts/phase-artifacts.mjs" validate-read assumptions-comment "$ASSUMPTIONS_COMMENT_FILE"
   ```

3. Post the comment:

   ```bash
   gh pr comment "$PR_NUMBER" --body-file "$ASSUMPTIONS_COMMENT_FILE"
   ```

4. If `{{tool:github-cli}} pr comment` fails after `{{tool:github-cli}} pr create` succeeded, surface the error and the unposted assumptions to the user, and stop before cleanup while preserving the branch and worktree. Do **not** delete or edit the PR — the PR is authoritative; missing comments are recoverable by re-running posting or pasting the assumptions manually.

**After `{{tool:github-cli}} pr create` succeeds, route caller-supplied nits to PR review comments.** Skip this step entirely if the `nits_file` input was unset. A `nits_file` that is set but missing or unreadable is a contract failure (not a "no nits" signal) — surface the path and stop. If `nits_file` is set, points at a readable file, and the file's `findings[]` array is empty, also skip — posting an empty review is noise.

1. Resolve the new PR number. The most robust form works regardless of whether `{{tool:github-cli}} pr create`'s stdout was captured:

   ```bash
   PR_NUMBER=$(gh pr view --json number --jq .number)
   ```

2. Validate `$NITS_FILE` and read the envelope. With `$NITS_FILE` set to the caller-supplied `nits_file` path, run the canonical `play-review` helper command `validate-nits-file` before partitioning. `PLAY_REVIEW_DIR` must resolve to the installed `play-review` skill bundle, not the repository under review; bind `PLAY_REVIEW_HELPER="$PLAY_REVIEW_DIR/scripts/review-artifacts.sh"` and invoke it from the target repository root. The helper enforces that the path MUST be a direct child of `.ephemeral/`, MUST NOT contain `..`, MUST end in `-findings.json` or `-nits-pending.json`, MUST NOT be a symlink, MUST be a readable regular file, and MUST carry schema `play-review/findings/v3` with `review_head_sha` equal to the checked PR head. Treat any nonzero exit as a contract failure and stop before posting:

   ```bash
   PLAY_REVIEW_DIR="<installed-play-review-skill-bundle>"
   PLAY_REVIEW_HELPER="$PLAY_REVIEW_DIR/scripts/review-artifacts.sh"
   NITS_HEAD_SHA=$(gh pr view "$PR_NUMBER" --json headRefOid --jq .headRefOid) || exit 1
   HEAD_SHA="$NITS_HEAD_SHA" NITS_FILE="$NITS_FILE" \
     bash "$PLAY_REVIEW_HELPER" validate-nits-file || exit 1
   NITS=$(HEAD_SHA="$NITS_HEAD_SHA" NITS_FILE="$NITS_FILE" \
     bash "$PLAY_REVIEW_HELPER" project-nits) || exit 1
   ```

   Use the helper’s `$NITS` presentation projection (including validated overrides and DOWNGRADE bodies) and partition the entries against the PR diff's HEAD-side line ranges (derivable from `{{tool:github-cli}} pr diff "$PR_NUMBER"`). "Anchorable" here means `path` + `line` falls inside the PR diff — re-derived now against the current diff, not taken from the schema's `anchor` field, which was determined at review time and may be stale. Hold the anchorable subset as a JSON array in `$ANCHORABLE_NITS` and the unanchorable subset as a JSON array in `$UNANCHORABLE_NITS` (step 4 streams `$UNANCHORABLE_NITS` directly to `{{tool:github-cli}} pr review --comment --body-file -`). The agent running this skill implements the partition; the prose does not prescribe one mechanism because `{{tool:github-cli}} pr diff` parsing varies by environment (awk, python, jq, {{tool:github-cli}} built-ins). Before serialization, validate the anchorable entries expose only the field types needed by GitHub review comments, then build each API comment from an allowlist (`path`, `line`, optional `start_line`, `body`) and force `"side": "RIGHT"` on every comment; only ranged anchorable nit comments add `start_side: "RIGHT"` when `start_line` is present. Never pass through unexpected envelope fields such as `side`, `start_side`, or GitHub API keys. Drop any `start_line` key whose value is `null` (the GitHub Reviews API rejects `start_line: null`; the schema permits the field to be `null` for shape uniformity, but consumers MUST omit the key entirely when there is no range). Serialize into `$ANCHORABLE_NITS_JSON`:

   ```bash
   jq -e 'all(.[]; (.path | type == "string") and (.body | type == "string") and (.line | type == "number") and ((has("start_line") | not) or .start_line == null or (.start_line | type == "number")))' <<<"$ANCHORABLE_NITS" >/dev/null || { echo "invalid nits payload fields" >&2; exit 1; }
   ANCHORABLE_NITS_JSON=$(jq -c 'map({path, line, start_line, body, side: "RIGHT"} | if .start_line == null then del(.start_line) else . + {start_side: "RIGHT"} end)' <<<"$ANCHORABLE_NITS")
   ```

3. Post anchorable nits as a single review with `event: "COMMENT"`. Skip this step entirely if `$ANCHORABLE_NITS_JSON` is empty or `[]` — posting an empty review is noise.

   For the `{{tool:github-cli}} api` flag conventions used here, see [docs/guidelines/gh-api-hygiene.md](../../docs/guidelines/gh-api-hygiene.md).

   `{{tool:github-cli}} api` reads the request body from `--input`; sibling `-f` flags become URL query parameters in that mode, not body fields. Build the entire review payload inside `jq` so `commit_id`, `event`, `body`, and `comments` all land in the JSON body:

   ```bash
   [ "$(gh pr view "$PR_NUMBER" --json headRefOid --jq .headRefOid)" = "$NITS_HEAD_SHA" ] || { echo "PR head changed; stop before posting nits" >&2; exit 1; }
   gh api repos/{owner}/{repo}/pulls/"$PR_NUMBER"/reviews \
     --method POST \
     --silent \
     --input <(jq -n \
       --arg commit_id "$NITS_HEAD_SHA" \
       --argjson comments "$ANCHORABLE_NITS_JSON" \
       '{commit_id: $commit_id, event: "COMMENT", body: "branch-review nits — see inline comments", comments: $comments}')
   ```

   Each single-line comment object: `{ "path": "<file>", "line": <int>, "side": "RIGHT", "body": "<text>" }`. Ranged comments add both `start_line` and `start_side: "RIGHT"`. This pattern matches the review-posting flow in `pr-review/SKILL.md` Phase 6: Post.

4. Post unanchorable nits (file outside the diff or line outside the changed range) as a single top-level review comment so the description body stays clean. A top-level review comment is chosen over `{{tool:github-cli}} pr comment` so all branch-review feedback lives in the Reviews tab.

   Render `$UNANCHORABLE_NITS` directly into a single review-comment body and pipe it to `{{tool:github-cli}} pr review --comment --body-file -`. Each entry produces a `- path:line` header followed by its rendered `body` field, separated by blank lines. The schema's `body` field is multi-line markdown (`**<severity> | <category>** — <why>\n\n**Recommendation:** <recommendation>`), so going through a bash array would split each entry across multiple elements at the embedded `\n\n`; piping `jq -r` directly to `{{tool:github-cli}}` keeps the bytes intact:

   ```bash
   [ "$(gh pr view "$PR_NUMBER" --json headRefOid --jq .headRefOid)" = "$NITS_HEAD_SHA" ] || { echo "PR head changed; stop before posting nits" >&2; exit 1; }
   jq -r '.[] | "- \(.path):\(.line)\n\n\(.body)\n"' <<<"$UNANCHORABLE_NITS" \
     | gh pr review "$PR_NUMBER" --comment --body-file -
   ```

   Nit bodies may contain backticks, `$`, embedded newlines, and `"` — passing through `--body-file -` (rather than a `-b` argument) prevents the shell from expanding command substitutions or word-splitting before `{{tool:github-cli}}` sees the bytes.

5. If anchorable nit posting through `{{tool:github-cli}} api` or unanchorable nit posting through `{{tool:github-cli}} pr review --comment --body-file -` fails after `{{tool:github-cli}} pr create` succeeded, surface the command error and the relevant unposted nit content to the user, and stop before cleanup while preserving the branch and worktree. Do **not** delete or edit the PR — the PR is authoritative; missing comments are recoverable by re-running posting or pasting nits manually.

Report: "Created PR <url>. Branch <name> and worktree <path> preserved for review follow-up."

#### Option 3: Keep As-Is

Report: "Keeping branch <name>. Worktree preserved at <path>."

**Don't cleanup worktree.**

#### Option 4: Discard

**Confirm first:**

```
This will permanently delete:
- Branch <name>
- All commits: <commit-list>
- Worktree at <path>

Type 'discard' to confirm.
```

Wait for exact confirmation.

If confirmed:

```bash
git checkout <base-branch>
git branch -D <feature-branch>
```

Then: Cleanup worktree (Step 5)

### Step 5: Cleanup Worktree

**For Options 1 and 4 after their success-only cleanup points:**

- Option 1 reaches Step 5 only after the merged-result test command passes.
- Option 4 reaches Step 5 only after discard is confirmed and branch deletion
  succeeds.

Option 2 preserves the branch and worktree after PR creation. The PR worktree is
the review follow-up workspace for CI fixes, review findings, assumptions
comments, nits, and `.ephemeral/` artifacts. Post-merge cleanup belongs to
`pr-merge`; manual cleanup remains available through explicit discard.

Use provenance-aware cleanup. [`skills/issue-worktree-setup/SKILL.md`](../issue-worktree-setup/SKILL.md)
defines repo-managed issue worktrees as `<MAIN_ROOT>/.worktrees/<leaf>`.
Only those worktrees are eligible for automatic removal here.

```bash
WORKTREE_PATH=$(git rev-parse --show-toplevel)
MAIN_ROOT=$(git -C "$(git rev-parse --git-common-dir)/.." rev-parse --show-toplevel)

case "$WORKTREE_PATH" in
  "$MAIN_ROOT"/.worktrees/*)
    cd "$MAIN_ROOT" || {
      echo "Failed to leave target worktree: $MAIN_ROOT"
      exit 1
    }
    git worktree remove "$WORKTREE_PATH"
    git worktree prune
    ;;
  *)
    echo "Worktree at $WORKTREE_PATH is harness-managed; leaving it in place."
    ;;
esac
```

**For Options 2 and 3:** Keep worktree.

## Quick Reference

| Option           | Merge | Push | Keep Worktree | Cleanup Branch |
| ---------------- | ----- | ---- | ------------- | -------------- |
| 1. Merge locally | ✓     | -    | -             | ✓              |
| 2. Create PR     | -     | ✓    | ✓             | -              |
| 3. Keep as-is    | -     | -    | ✓             | -              |
| 4. Discard       | -     | -    | -             | ✓ (force)      |

Option 2 preserves the branch and worktree for review follow-up. Cleanup after
merge belongs to `pr-merge`; cleanup before merge requires explicit discard.

## Common Mistakes

See [`references/common-mistakes.md`](references/common-mistakes.md) for failure modes (skipping test verification, open-ended questions, PR creation cleanup, local merge/discard cleanup mistakes, no discard confirmation, ignoring shared PR authoring policy, putting nits in description body).

## Red Flags

See [`references/red-flags.md`](references/red-flags.md) for the "Never" and "Always" lists.

## Integration

**Called by:**

- **play-subagent-execution** - After tasks complete and review status is resolved

**Pairs with:**

- **pr-merge** - For CI-gated merge after PR creation (Option 2)
