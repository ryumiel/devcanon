# PR Guideline

## 1. Title Format

- Format: `<type>(<scope>): <short summary>` or `<type>: <short summary>`
- Use lowercase throughout
- Summary describes the result, not implementation steps
- No period at end
- Keep under 80 characters
- Use `!` only for breaking changes; both `feat(config)!: remove legacy format` and `feat!: remove legacy format` are valid
- Types and scopes match CONTRIBUTING.md Commit Policy

## 2. Description Structure

Expanded PR descriptions are the default. Use this structure unless the PR
qualifies for the minimal PR body exception below:

- **Summary**: 1-3 outcome bullets. Summarize by behavior or subsystem, NOT
  file-by-file.
- **Why**: Why the change is needed. Explain what was broken, missing, risky, or
  inadequate.
- **Implementation Notes / Behavior Changes**: Major implementation notes or
  observable behavior changes, grouped by subsystem (`render`, `install`,
  `validate`, etc.). Do not duplicate the diff.
- **Impact and Risk**: User-facing impact, schema impact, performance impact
  when relevant, risk level, and mitigation.
- **Verification**: Concrete commands, manual checks, or review evidence.
- **Breaking Changes**: `None` or the migration impact and required operator
  action.
- **Related Issues**: Use `Closes #N`, `Resolves #N`, `Part of #N`, a Linear
  issue key or link, or `No issue: <reason>`.

### Minimal PR Bodies

A minimal PR body is allowed only for low-risk changes with no behavior, schema,
or workflow impact:

- typo fixes;
- comment-only changes;
- generated-output-only updates;
- package metadata-only updates that are not security or audit remediation;
- mechanical documentation maintenance.

Even a minimal PR body must identify verification performed and use a supported
related issue form: `Closes #N`, `Resolves #N`, `Part of #N`, a Linear issue key
or link, or `No issue: <reason>`.
Dependency, security, or audit remediation must follow
[dependency-audit-guideline.md](dependency-audit-guideline.md), including its
evidence and lockfile-scope review expectations.

### Publication State

Open PRs ready for review after implementation, required local validation and
independent prepublication review are complete. Use a draft only for a concrete,
explicitly stated reason with a clearing condition. Ordinary pending GitHub CI
or Connector review alone does not justify a draft; all merge gates still apply.
Draft status does not waive publication prerequisites. Follow the reusable
[PR publication-state contract](../specs/afds-workflow-routing.md#route-007-publication-pr-publication-state)
and the creation owner's
[Option 2 procedure](../../skills/play-branch-finish/SKILL.md#option-2-push-and-create-pr).

### Local Validation Before Publication

Classify the clean, frozen candidate against its verified base. Inspect the
full path list and diff, including removed or renamed material. Use focused
documentation validation only when the candidate changes Markdown prose or
guidance and the diff establishes that every executable contract is preserved.
Treat ambiguous changes and changes to runtime behavior, configuration, tests,
or verification policy as full validation. Run `pnpm run check` for those
candidates and include issue-specific acceptance checks where required.

For a focused documentation candidate, record the classified paths and
complete these checks.

1. `pnpm run format:markdown:check -- <paths>` and
   `pnpm run lint:markdown -- <paths>` for the affected Markdown files.
2. `node scripts/check-doc-links.mjs <paths>` for affected repository-relative
   links and heading fragments. The checker uses exact path spelling in the
   committed candidate. Include inbound links when removing, renaming, or
   moving a target or heading. Verify changed external links against the
   resources they cite.
3. Verify the affected rendered Markdown. For installed skill prose,
   run `pnpm run build:runtime` and `node dist/cli/source.js render`, then compare
   the affected target output. Use a local preview for repository-only prose.
4. Check each changed command example against its option, input, output, and
   exit-status contract using help, a dry run, or a controlled fixture.
   Record which examples were checked and the results.

For example, Windows relay usage guidance can use this path when the
examples use existing supported inputs and the relay, runtime, configuration
and tests are untouched. A skill that changes the commands agents execute, a
test fixture change, or an edit to these validation rules requires full local
validation. Aim for about one minute of focused checks with dependencies
installed. Bind results and elapsed time to the frozen candidate. Independent
prepublication review is required for both paths.

[Hosted CI](../specs/testing.md#required-validation-budget) classifies paths
conservatively and can require the runtime matrix for a candidate that qualified
for focused local checks. See the [Testing and Validation Guide](testing-and-validation.md)
for command examples and evidence to retain.

### Reviewer / Assignee Expectations

- Assign yourself when you are actively responsible for carrying the PR through
  review. Use the GitHub assignee field, not the PR description body.
- Request review when the PR is ready for another person or agent to evaluate.
  Use GitHub review requests, not the PR description body.
- Leave assignees unset for drive-by, draft, or handoff PRs where ownership is
  not yet claimed.
- Put handoff notes or reviewer-specific context in PR comments unless the
  information changes the durable rationale, impact, or verification for the
  PR.
- Handoff PR comments that reuse agent-local workflow evidence must follow the
  `Agent-Local Evidence Reuse Boundary` in
  `docs/specs/afds-workflow-routing.md`: use sanitized summary-only outcomes
  and evidence pointers, not raw `.ephemeral` paths or contents, copied
  retrospectives, internal decision trails, session chronology, transcripts,
  prompts, logs, validation-log dumps, or stack traces.

### Breaking Changes

- Use `!` in the PR title when the PR introduces a breaking change.
- Describe migration impact and required operator action in the
  `Breaking Changes` section.
- If no breaking change exists, write `None`.

## 3. Anti-Patterns

The description body MUST NOT contain:

- **Commit-SHA references or commit-by-commit changelogs.** Describe the final state, not the history.
- **"Originally / now" or "we tried X, then Y" chronology.** The PR is the durable record of what merges, not the path that got there.
- **"Notes from review" or review-history sections.** Review chatter is ephemeral; it does not belong in the permanent record.
- **File-by-file changelogs that just restate the diff.** Group by behavior or subsystem, not by file.
- **Diff restatement.** The description should add context beyond what `gh pr diff` already shows, not re-narrate it.

Unaddressed review feedback belongs in PR review comments, not in the
description body. Anchor feedback inline when it maps to relevant diff lines;
otherwise post it as a top-level PR review comment.

## 4. Key Rules

- One PR per issue (keep scope tight)
- Explain rationale and impact, do not restate the diff
- Call out breaking changes explicitly in both title (`!`) and
  `Breaking Changes` section
- Answer the CONTRIBUTING.md PR checklist (schema, snapshots, docs)
