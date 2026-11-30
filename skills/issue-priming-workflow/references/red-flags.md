# Red Flags — `issue-priming-workflow`

Behavioral signals that this skill is being violated.

- You bypassed Preparation Selection or required investigation and its source guards
- You ran the research agent in the main session instead of a dedicated agent
- You started implementing without a current guarded Execution Note or valid planned handoff
- You dumped raw research output instead of passing the synthesized brief
- You selected a note because of size or green checks while behavior, custody, ownership or proof remained unresolved
- You represented an Execution Note as combined planning review approval, a plan, reviewed tier or auto-handoff
- You wrote spec/design/plan files outside the worktree
- You created a nested worktree inside an already-managed worktree
- You bypassed an issue-priming helper with hand-written path logic after
  Phase 1 adopted the worktree
- You auto-merged a PR in `--auto` mode for any reason — including incident urgency, claimed pre-authorization, or green CI (the PR is the user's review gate)
- You passed branch-review-resolved or fixable feedback to Phase 8 instead of
  leaving it inside the `branch-review --fix` loop
- You silently picked an option when two approaches had genuinely different trade-offs in `--auto` mode
- On a PR delivery route, you treated Phase 6 implementation as terminal instead
  of entering Candidate Closure and Source Freeze before downstream evidence
  and eventually continuing to Phase 7 branch review and Phase 8 PR creation
  unless a concrete blocker stops delivery
- You ran PR delivery acceptance, required validation, or Branch Review while known source
  impact reconciliation, focused proof/render parity, a required commit, or a
  clean exact candidate `HEAD` was still missing
- You reused PR delivery acceptance, validation, review, or approval evidence after any
  source mutation instead of returning through Candidate Closure and Source
  Freeze
- You composed a PR title/description directly in Phase 8 instead of relying on `play-branch-finish` to invoke `pr-authoring`
- You invoked `play-branch-finish` Option 2 without explicit
  `branch_review_required=true` and `approval_summary_file` inputs
- Phase 7 used `BRANCH_REVIEW_FULL_REVIEW_PATH_PATTERN`, but Phase 8 did not
  pass the same configured path pattern to `play-branch-finish`
- You reused a stale approval-summary path or proceeded when the final Phase 7
  approval-summary path was missing or empty
- You treated `nits_file` or `assumptions_comment_file` as approval-summary
  evidence

**All of these mean: STOP. Go back to the workflow.**
