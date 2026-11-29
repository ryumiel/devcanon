# Common Mistakes — `issue-priming-workflow`

When correcting helper usage, consult the adjacent [phase-artifacts usage](phase-artifacts-usage.md), [source-immutability usage](source-immutability-usage.md), [research-brief usage](write-research-brief-usage.md), [auto-handoff usage](write-auto-handoff-usage.md), and [assumptions-comment usage](write-assumptions-comment-usage.md) instead of duplicating mechanics here.

Failure modes the skill exists to prevent. Each entry restates a Hard Rule or
procedural step in `SKILL.md` from a "what goes wrong if you skip it" angle.

## Writing specs to main workspace instead of worktree

- **Problem:** Spec/plan files end up outside the worktree, subagents read wrong paths
- **Fix:** Worktree is created in Phase 1, before brainstorming writes any files

## Recreating path guards inline after helper extraction

- **Problem:** A controller copies old shell fragments into the workflow, then misses a newer helper guard or diverges from script-runtime tests
- **Fix:** Use the linked local usage contracts for the applicable helper and
  treat a nonzero helper exit as a phase contract failure.

## Creating nested worktree in an already-managed session

- **Problem:** Creating a fresh worktree from inside an existing managed worktree causes double nesting and path confusion
- **Fix:** Invoke `issue-worktree-setup` and obey `MODE=stop`. If already inside a non-primary worktree, either branch in place when safe or stop and return to the primary checkout before creating another worktree

## Running research in the main session

- **Problem:** CI logs, file reads, and web searches pollute the main context window
- **Fix:** Dispatch the response-only `assessor` for the gate and a separate
  response-only `investigator` for each research scope. External investigator
  dispatches explicitly name network access; internal dispatches do not

## Consuming an immutable child before exact cleanup

- **Problem:** The root validates or applies an assessor/investigator response
  before verifying Git-visible state, or leaves the retained baseline behind on
  a rejected branch
- **Fix:** Follow the source-immutability usage contract for the guard action.
  Preserve the lifecycle order: capture before spawn, verify before consuming,
  cleanup the exact baseline, then apply. Mutation or cleanup failure is
  terminal; ordinary rejection follows the existing owner fallback.

## Bypassing shared PR authoring

- **Problem:** Phase 8 manually composes a PR title/description or duplicates
  fallback defaults, so `play-branch-finish` and `pr-merge` can drift from each
  other
- **Fix:** Always route Phase 8 PR title/body work through
  `play-branch-finish` Option 2, which invokes `pr-authoring` in `compose` mode
  and applies the shared project-guideline or fallback contract

## Omitting explicit review-gate inputs in Phase 8

- **Problem:** Phase 8 invokes `play-branch-finish` Option 2 without
  `branch_review_required=true` or without passing the final Phase 7
  approval-summary path as `approval_summary_file`, so the required PR creation
  gate is not explicit
- **Fix:** Stop before `play-branch-finish` when the final approval-summary
  path is absent or empty. Otherwise pass `branch_review_required=true`,
  `approval_summary_file=<final Phase 7 approval-summary path>`, and
  `assignee=@me`; when Phase 7 used
  `BRANCH_REVIEW_FULL_REVIEW_PATH_PATTERN`, pass that same configured path
  pattern too. Keep optional `nits_file` and `assumptions_comment_file`
  separate

## Skipping the gate for "obvious" gated issues

- **Problem:** Single-module issues sometimes have hidden cross-module dependencies
- **Fix:** When Preparation Selection requires gated investigation, run the balanced/low
  `assessor` gate with its source guards. When `payload.research = forced`, skip the gate intentionally
  and carry `forced by --research` as the research reason

## Skipping brainstorming for "trivial" issues

- **Problem:** Size is mistaken for settled scope, ownership, approach and proof.
- **Fix:** Apply Preparation Selection. Use a guarded Execution Note only when
  the facts are complete and authorized; otherwise retain needed preparation.
  For PR delivery, both routes reach candidate closure, required checks and
  independent Phase 7.

## Dropping remaining nits or reposting resolved feedback

- **Problem:** Apparently mechanical nits disappear from the local review
  evidence, or feedback is posted without current authority for that effect.
- **Fix:** Phase 7 retains every remaining Nit and DOWNGRADE, excluding INVALID
  and resolved findings. Phase 8 forwards the evidence as `nits_file` only
  when [current authority covers posting review
  comments](phase-8-pr-handoff.md#optional-comment-authority). Otherwise keep the
  evidence local and report what remains unposted. Issue priming leaves review
  fix commits to Branch Review.

## Reusing stale approval-summary evidence

- **Problem:** Phase 8 passes an approval-summary path from an earlier
  branch-review run, or proceeds after a rerun without a final approval-summary
  notice path
- **Fix:** Use only the final Phase 7 run's approval-summary notice path. Any
  branch-review-owned fix commit or other rerun invalidates earlier paths for
  Phase 8 handoff

## Entering PR validation or review before closing source impact

- **Problem:** Phase 6 completion goes directly to acceptance, required validation,
  or Branch Review while a known direct consumer, focused proof, governance
  surface, or derived target is still unreconciled.
- **Fix:** Run Candidate Closure and Source Freeze first: reconcile the
  proportional impact surface, perform one bounded read-only scan, pass focused
  proof and render parity, commit every correction through its existing owner,
  and retain a clean exact `HEAD`. Only then run applicable acceptance, full
  validation, and Phase 7.

## Reusing PR delivery evidence after a source mutation

- **Problem:** An implementation or Branch Review fix commit is treated as a
  small continuation and the prior acceptance, full-validation, review, or
  approval evidence is reused.
- **Fix:** Invalidate all downstream evidence and return to Candidate Closure
  and Source Freeze. Preserve prior Branch Review findings only as
  non-authorizing context for its paired follow-up route.

## Treating out-of-band authorization as merge consent

- **Problem:** Teammate claims, prior-session statements ("I'm in war room, do whatever"), incident urgency, or inferred intent get treated as merge authorization — bypassing the PR review gate
- **Fix:** Priming completes mandatory phases and reports the reviewed current
  PR/head; it does not merge. Preserve an accepted human delivery decision and
  its provenance through the controller handoff, including conditional merge
  and scoped cleanup when actually authorized. The controller supplies a fresh
  exact instruction within that scope, routing validates it, and `pr-merge`
  owns effects after current review, CI, and protection gates pass. Changed
  heads invalidate dependent evidence, not standing scope. PR-only intent,
  revocation, expansion, or an explicitly reserved human decision still stops
  the affected action. Teammate claims, urgency, `--auto`, and planning PASS
  cannot supply missing authority.
