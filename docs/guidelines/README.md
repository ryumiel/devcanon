# Guidelines

Guideline docs own repeatable contributor, review, documentation, pull request,
dependency-audit, skill, and agent procedures for DevCanon.

They must not own product requirements, product behavior specs, live issue
status, PR review state, or agent-local execution logs. Use
`docs/product-requirements/` for product intent, `docs/specs/` for durable
behavior, the external issue tracker for live work, pull requests for review
state, and active agent sessions for temporary execution detail.

The [agent spec](../specs/agents.md#semantic-role-catalog) owns the exact role
envelope. The
[AFDS workflow spec](../specs/afds-workflow-routing.md) owns observable routing
and guard behavior. [ADR-0027](../adr/adr-0027-semantic-agent-routing-and-mutation-authority.md)
owns the decision rationale, historical runtime evidence, and exclusions.

## Guideline Index

- [Agent Authoring Guide](agent-authoring-guide.md) - when to create agent
  roles instead of skills, and how to promote prompt templates.
- [Agent Routing and Mutation Policy](agent-routing-and-mutation-policy.md) -
  closed mutation vocabulary plus the complete 33-skill and active route set
  direct-child route inventories.
- [AFDS Setup and Migration](afds-setup-and-migration.md) - how new and
  existing projects can adopt AFDS entry points, navigation, tracker
  boundaries, contract authority, and DevCanon sync incrementally.
- [AFDS Pilot Checklist](afds-pilot-checklist.md) - shared readiness,
  evidence, validation, and follow-up checklist for GitHub Issues-backed and
  Linear-backed AFDS pilot repositories.
- [AFDS Workflow Capability Governance](afds-workflow-capability-governance.md)
  - how reusable workflow needs are classified as existing-asset updates, new
    skills, new agents, source/runtime support, deferrals, or rejections.
- [AI-Assisted Product Workflow Guideline](ai-assisted-product-workflow-guideline.md)
  - how DevCanon applies AFDS to product, documentation, issue, and PR work.
- [Behavior Spec Evidence Routing](behavior-spec-evidence-routing.md) -
  behavior-spec evidence pointers, readiness-review handoff, and issue-slicing
  boundaries.
- [Capability Profiles v2 Migration](capability-profiles-v2-migration.md) -
  manual v1-to-v2 configuration cutover, verification, and rollback procedure.
- [Code Review Guideline](code-review-guideline.md) - review finding model,
  workflow, and self-review checklist.
- [Commit Guideline](commit-guideline.md) - commit message format, body, and
  footer expectations.
- [Dependency Audit Guideline](dependency-audit-guideline.md) - audit-fix PRs,
  `pnpm why`, overrides, exposure, and lockfile review expectations.
- [DevCanon Terminology](devcanon-terminology.md) - canonical human-language
  vocabulary for bounded shared terms and their executable owners.
- [Documentation Checklists](documentation-checklists.md) - fast documentation
  review, gardening, and validation checks.
- [Documentation Standard](documentation-standard.md) - AFDS document profiles,
  ownership boundaries, and anti-rot rules.
- [Implementation Proportionality](implementation-proportionality.md) -
  bounded hardening and test-ownership guidance.
- [gh api Hygiene Guideline](gh-api-hygiene.md) - context-safe `gh api`
  invocation rules for authored snippets.
- [PR Guideline](pr-guideline.md) - pull request title, body, issue linkage,
  review, and breaking-change guidance.
- [Project Management Model](project-management-model.md) - systems of record
  for product requirements, behavior specs, issues, PRs, and agent-local plans.
- [Portable AFDS User Procedure Map](portable-afds-user-procedure-map.md) -
  user-facing Portable AFDS procedures, flow graphs, work origins, and persona
  journeys.
- [Shared Skill Reporting Workflow](shared-skill-reporting-workflow.md) - how
  to report reusable shared-skill or shared-agent needs upstream.
- [Testing and Validation Guide](testing-and-validation.md) - local check
  selection, test boundaries, and verification evidence.
- [Writing Skills](writing-skills.md) - source skill authoring and rendering
  guidance.
