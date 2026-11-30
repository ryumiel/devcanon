# Phase 6 Auto-Handoff Reference

Use [phase-artifacts usage](phase-artifacts-usage.md) for the guarded plan
read and [write-auto-handoff usage](write-auto-handoff-usage.md) for handoff
creation. A nonzero helper result stops Phase 6 before executor dispatch; this
workflow does not provide an inline fallback.

## Applicability

This is the reviewed-plan route only. Preparation Selection's Execution Note
route executes inline in the issue owner and emits no auto-handoff or planning
approval. It cannot use executor fallback, direct FULL, mechanical or reduced
routes. Missing planned provenance stops planned execution rather than becoming
note eligibility. Both routes share Candidate Closure and Source Freeze,
required checks and the Phase 7 Final-Review Guarantee below.

## Artifact Schema

The handoff artifact has schema `issue-priming/auto-handoff/v1`, identifies
Phase 6 auto mode, the plan path, and the parent head, and records that Phase 7
requires branch-review fix handling, rerun after branch-review commits, and a
final approval-summary notice. It is audit evidence, not a bearer token.

```json
{
  "schema": "issue-priming/auto-handoff/v1",
  "phase": "issue-priming-workflow:6",
  "mode": "auto",
  "plan_path": "<PLAN_PATH>",
  "head_sha": "<git HEAD sha>",
  "phase7_branch_review_fix_required": true,
  "phase7_rerun_after_commits": true,
  "phase7_final_approval_summary_notice_required": true
}
```

## Parent State

Phase 6 carries `ISSUE_PRIMING_AUTO_PARENT_ACTIVE=true` and a pre-handoff
`ISSUE_PRIMING_AUTO_HEAD` only as controller-local state. Reduced-route
eligibility requires both that state and a validated matching artifact.

## Planning Provenance Gate

Before creating or consuming the auto handoff, the parent validates the
controller-held planning provenance: readable guarded plan path, exact current
digest, producer identity, successful cleanup, complete combined planning review coverage, and the
exact tag `planning-review/combined-v1`. This is separate from the auto-handoff
artifact and precedes reduced-route eligibility. Missing, stale, mixed, or
legacy paired provenance stops reviewed auto dispatch; invalid auto evidence
may fall back to `spec-and-quality` only after planning provenance is valid.

## Executor Route Boundary

The executor owns route computation under
[review-routing-policy.md](../../play-subagent-execution/references/review-routing-policy.md).
Missing, malformed, stale, ambiguous, unclear, invalid, or unverified route
state uses `spec-and-quality`; it does not itself abort implementation.

## Lifecycle Before Handoff

Before executor dispatch, run the `subagent-lifecycle` cleanup gate for
completed or superseded gate and research sessions. Capture role-specific state
first; close only when automatic close is supported, otherwise record
`close-unavailable` and continue.

## Single-Task Final-Review Carve-Out

The narrow carve-out applies only to a verified auto parent, matching handoff,
and exactly one extracted task. It skips only the executor's final
whole-implementation code-quality reviewer because this workflow requires
Candidate Closure and Source Freeze followed by mandatory Phase 7 whole-branch
review. Direct or manual executor calls do not receive it. Sanitized
contract-example context may be included in terminal risk signals, but never
replaces Phase 7 review.

## Phase 7 Final-Review Guarantee

Successful execution returns here for Candidate Closure and Source Freeze, then
applicable acceptance, required validation, Phase 7, and Phase 8 unless blocked.
Phase 7 runs `branch-review --fix` on the full branch diff. A
branch-review-owned fix commit invalidates downstream evidence and returns
through candidate closure before the paired follow-up review. Phase 8 starts
only after final evidence shows zero blocking findings auto-fixed, no unresolved
blocking finding except `INVALID` or `DOWNGRADE`, and fresh final
approval-summary evidence for the current frozen candidate.

## Failure Modes

Missing plan evidence or writer failure stops Phase 6. An invalid handoff or
copied direct/manual handoff prose uses `spec-and-quality`. Successful executor
completion returns to the parent-owned candidate-closure sequence and mandatory
Phase 7 final review.
