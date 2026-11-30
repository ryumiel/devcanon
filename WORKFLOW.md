# Contributor Workflow

This document is the procedural guide for contributing to the repository. For policies and rules, see [CONTRIBUTING.md](CONTRIBUTING.md). For repository orientation, see [AGENTS.md](AGENTS.md). For autonomy boundaries, see [AGENTS.md](AGENTS.md#decision-matrix).

## Quick Reference Table

| I want to...                                | Go to                                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Pick my next task                           | [Picking Work](#picking-work)                                                                            |
| Report a bug or draft a concrete proposal   | [Creating an Issue](#creating-an-issue)                                                                  |
| Report a shared-skill or shared-agent issue | [docs/guidelines/shared-skill-reporting-workflow.md](docs/guidelines/shared-skill-reporting-workflow.md) |
| Implement a change                          | [Implementing](#implementing)                                                                            |
| Open a pull request                         | [Opening a PR](#opening-a-pr)                                                                            |
| Know what I can do freely                   | [AGENTS.md § Decision Matrix](AGENTS.md#decision-matrix)                                                 |
| Review code                                 | [docs/guidelines/code-review-guideline.md](docs/guidelines/code-review-guideline.md)                     |

## Picking Work

1. Check open issues in the external issue tracker. For GitHub Issues, run
   `gh issue list --state open`; Linear-backed projects use the team's Linear
   workspace.
2. Do not start an issue whose blocker dependencies are still open
3. If no suitable issue exists and you found a problem, create one first (next section)

## Creating an Issue

- **Concrete proposal**: For a user-confirmed feature or behavior change, use
  the [`issue-slicing` Procedure](skills/issue-slicing/SKILL.md#procedure) and
  [Draft Shape](skills/issue-slicing/SKILL.md#draft-shape). Its proposal route
  preserves current and proposed behavior, any unresolved decision, verification
  and evidence, and the pending appropriate documentation owner or destination.
  It produces a draft only; it does not authorize implementation or publication.
- **Title**: Use a Conventional Commits-style prefix: `type(scope): short summary` or `type: short summary`
- **Generic bug or issue report body structure**:
  - Problem statement: what is wrong or missing
  - Expected behavior: what should happen instead
  - Acceptance criteria: observable conditions that mean "done"
  - Reproduction: the minimum safe summary or sanitized excerpt
  - Environment and provenance: tool version, OS, and install mode if relevant
  - Affected areas: source-of-truth paths involved (e.g. `src/`, `docs/`, `skills/`, `agents/`); if the exact area is unknown, say that explicitly
  - Dependencies or blockers: related issues and blocker relationships
  - Notes: anything the implementer needs that does not fit above
- **Dependencies**: If this issue cannot start until another closes, set the
  equivalent blocker relationship in the external issue tracker.
- **Workflow path**: Use the [AI-assisted product workflow guideline](docs/guidelines/ai-assisted-product-workflow-guideline.md) to choose between shaping an owning durable AFDS artifact, drafting a concrete confirmed proposal, and implementing an already-sliced issue.
- **Labels**: `bug` for defects, `enhancement` for features, `tech-debt` for structural debt

### When the issue is about a shared skill or agent

- Do not edit installed managed outputs under `~/.agents/skills/`, `~/.claude/skills/`, `~/.codex/agents/*.toml`, or `~/.claude/agents/*.md` -- these are disposable outputs.
- Draft an upstream issue for DevCanon in `ryumiel/devcanon` first using `report-devcanon-issue`.
- For the full playbook including the local retest loop, see [`docs/guidelines/shared-skill-reporting-workflow.md`](docs/guidelines/shared-skill-reporting-workflow.md).

## Implementing

1. Branch from `main` using the branch naming convention from [CONTRIBUTING.md](CONTRIBUTING.md#branch-naming): `<type>/<scope>-<short-description>` or `<type>/<short-description>`
2. Read the issue body and any linked docs before writing code
3. Confirm the workflow path and spec need using [docs/guidelines/ai-assisted-product-workflow-guideline.md](docs/guidelines/ai-assisted-product-workflow-guideline.md). If no spec is needed, record the reason in the PR body or documentation review checklist.
4. Run checks for the current change while implementing. Before publication,
   follow the [PR guideline's local validation policy](docs/guidelines/pr-guideline.md#local-validation-before-publication).
   For staged pre-commit checks, default passing output stays concise. Set
   `DEVCANON_PRECOMMIT_VERBOSE=1` when invoking `pnpm run check:staged` to show
   full child-tool output while debugging. See
   [CONTRIBUTING.md § Pre-commit Checks](CONTRIBUTING.md#pre-commit-checks) for
   shell-specific command forms.
5. Commit using Conventional Commits (see [CONTRIBUTING.md § Commit Policy](CONTRIBUTING.md#commit-policy))
6. Keep scope tight: one issue, one PR. Do not bundle unrelated changes.

## Opening a PR

1. Title and description must follow the [PR Guideline](docs/guidelines/pr-guideline.md)
2. Reference the external issue. For GitHub Issues, include `Closes #N`,
   `Resolves #N`, or `Part of #N`; for Linear, include the team issue key or
   link. Use `No issue: <reason>` only when the PR is intentionally not tied to
   an external issue.
3. Apply the [PR publication-state policy](docs/guidelines/pr-guideline.md#publication-state):
   ready for review by default, with a concrete reason and clearing condition
   for any draft exception. Pending remote checks still gate merge.
4. For batch delivery, follow
   [covered same-owner continuation](skills/issue-batch-routing/SKILL.md#covered-same-owner-delivery)
   only under a validated controller handoff covering publication and conditional
   merge. Refresh per-effect evidence; preserve independent review and merge
   gates, controller-owned facts and required reporting. Other gates return to
   coordination.
5. Run the self-review checklist from the [code review guideline](docs/guidelines/code-review-guideline.md#7-self-review-checklist)
6. Answer every item in the [CONTRIBUTING.md](CONTRIBUTING.md#pull-request-policy) PR policy checklist

## Post-Merge

1. Verify the issue is closed
2. Create follow-up issues for gaps identified during review -- do not expand the merged PR's scope retroactively
