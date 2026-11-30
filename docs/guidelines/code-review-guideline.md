# Code Review Guideline

## 1. Scope

This guideline applies to all code and documentation changes, and covers three
review modes:

- **Self-review**: Author checks their own code before opening a PR
- **Agent-assisted review**: AI agents (Claude Code, Codex) review code using
  the same finding model as human reviewers
- **Peer review**: Human reviewers follow the same finding model when reviewing
  others' code

## 2. Canonical Finding Model

### Severity

- **Blocking**: prevents approval or autonomous continuation until fixed,
  waived with rationale, or explicitly reclassified
- **Nit**: a real issue that should not block approval or autonomous
  continuation

Severity is the merge gate. Review skills, prompts, and human reviewers should
all treat `Blocking` vs `Nit` as the primary decision boundary.

### Finding Admission and Retention

This DevCanon-local guideline owns the repository's review judgment: a
blocking finding must identify a current issue supported by either a reachable
current-diff consequence or an actual breach of an applicable repository
obligation, and must independently cross the repository's merge gate. Mere
obligation applicability is not a finding. A real, supported current issue or
actual obligation breach that does not cross the merge gate is a `Nit`, not a
blocker; it remains eligible for retention. Findings that depend on hypothetical
consumers, new premises, preference-only design, proof-for-proof, or
over-engineering are invalid unless they establish that support.

Judge every candidate independently before retaining duplicates. Retain one
representative only when candidates have the same compatible severity/outcome
class, remediation and effective anchor, and the same supported reachable
consequence or the same violated obligation. Retain the lowest stable ordinal
only within that compatible group. Different, ambiguous, or mixed classes remain
separate; in particular, a `VALID` blocker must retain a `VALID`
representative, while duplicate retained Nits may consolidate.

[`play-review`](../../skills/play-review/SKILL.md) operationalizes this judgment
for consumer repositories. One independent reviewer judges all applicable dimensions
and admits/calibrates findings before compatible duplicate retention. Separate
Targeted verification checks only consequential, disputed, or uncertain Blocking candidates.
Nits keep `critic: null` and remain report-only. The v3 evidence contract
explicitly distinguishes skipped and failed required verification and retains
honest carry-forward freshness. This does not become a second owner of
DevCanon-local review policy. In particular, the consumer repository owns
whether ADR coverage is an applicable obligation; `play-review` discovers and
checks that policy when present but does not invent an independent ADR gate.

### Categories

- **Logic**: incorrect behavior, missing guards, wrong control flow, bad
  assumptions, or behavior that fails the stated intent
- **Safety**: security, data safety, path handling, injection, secrets, unsafe
  destructive actions, and similar risk-bearing issues
- **Architecture**: boundary violations, misplaced responsibilities, layering
  breaks, dependency direction problems, or structural drift
- **Tests**: missing coverage, incorrect tests, stale fixtures, or verification
  gaps for changed behavior
- **Maintainability**: readability, duplication, naming, extraction, local
  structure, and similar clarity concerns unless elevated by severity
- **Documentation**: prose accuracy, identifier drift in docs, operator
  guidance, examples, and narrative text that misleads readers
- **Contracts**: mismatches between code and enforced or declared interfaces,
  including schemas, public APIs, specs, configuration contracts, and behavior
  that contradicts the repo's authoritative contract sources

Category does not determine whether a finding blocks. Any category can be
either `Blocking` or `Nit`.

### Proportional Contract-Test Review

The [Testing Requirements](../specs/testing.md#test-ownership-and-proportionality)
own test-layer selection and proportional regression design. Contract data
comes from its respective normative owner; for agent routing, the agents spec
owns roles and target configuration, while the routing policy owns the
direct-child route inventory. Consume those owners during review without
recreating their policy or requiring a second registry.

[Failure-Proof Ownership](../specs/testing.md#failure-proof-ownership) is the
normative owner for duplicate primitive-failure proof requests.

Block a test or documentation change when it violates acceptance behavior,
contradicts the normative owner, permits concrete unsafe behavior, breaks
executable or rendered output, or accepts an invalid required route tuple. Do
not block on wording or diagram preferences, hypothetical completeness, or a
request to pin explanatory prose that has no consumer contract.

A proposed regression must identify the concrete failure, normative owner,
primary test layer, and why existing coverage is insufficient. Missing or
unconvincing justification is blocking only when it leaves a real acceptance,
safety, executable-output, rendered-output, or required-route gap; otherwise
it is a non-blocking test-design improvement.

A test-coverage finding must identify:

1. The concrete observable behavior left unprotected.
2. The normative owner of that behavior.
3. Why the owner's existing tests do not cover it.
4. Behavior added by the flagged consumer that requires another test.

If the finding only asks a transparent consumer to repeat owner-level proof, it
is invalid. If it asks for exhaustive primitive-failure injection without a
concrete acceptance, safety, or production regression, it is invalid. A
supported current test-design issue that stays below the merge gate is a Nit.

Examples:

- Valid: a wrapper swallows a dependency's nonzero exit, so test exit
  propagation at the wrapper.
- Valid: an adapter computes a new destination path, so test that path binding.
- Invalid: repeat rename-failure tests in every command using a tested atomic
  writer.
- Invalid: require a `PATH`-injected fake `mv` merely because the implementation
  invokes `mv`.
- Invalid: argue "replacing this dependency call with a direct write would
  pass" when the consumer does not own atomicity.

## 3. Procedure and Workflow Invariant Review

Procedure and workflow invariant review is a cross-cutting review lens for
diffs that change repeatable procedure semantics. It is not a new reviewer
role, automation route, skill, agent, or finding category; findings still use
the severity and category model above.

Apply this lens when a diff changes actor handoffs, ordered phases, required
sequencing, gates, approvals, branch conditions, lifecycle or resource
handling, retry/fix/re-review loops, cleanup rules, escalation paths, failure
classification, failure routing, normative examples, or tests and assertions
for procedural behavior.

For governance or workflow policy changes, reviewers should also use the
Adjacent Governance Policy Set in
`docs/guidelines/documentation-checklists.md` as a review-time backstop. Check
whether the diff introduces contradictions across the named adjacent authority
surfaces, and verify that any missing, inapplicable, or intentionally unchanged
surface is named with a reason instead of inferred from generated output or
issue/comment evidence.

When a diff introduces or materially changes generated artifacts, derived
artifacts, helper I/O files, `.ephemeral` handoffs, cross-skill handoffs, or
side-channel data consumed by another actor, reviewers should also apply the
Side-Channel Artifact Contract Checklist in
`docs/guidelines/documentation-checklists.md`. Findings should cite the concrete
contract gap while preserving the owning source's authority for schemas,
helpers, validators, and diagnostics.

When a diff changes shared-agent dispatch, also compare every affected route
with the [Agent Routing and Mutation Policy](agent-routing-and-mutation-policy.md).
Review capability and effort, source authority, external authority, task-local
prompt ownership, and unavailable-child termination as separate dimensions.
Do not infer mutation authority from tools, sandbox, network access, model, or
effort.

For source-immutable routes, verify the owner captures before spawn, verifies
Git-visible state before semantically validating or consuming the child result,
retains any valid named handoff in memory, cleans only the exact baseline and
handoff leaves, and consumes afterward. Capture failure prevents spawn;
verification or payload failure rejects the result and still cleans up; cleanup
failure is a manual blocker; detected source mutation remains visible and is
never repaired.

Do not overstate this check as a filesystem or security boundary. Ignored files
other than the named handoff, paths outside the worktree, external systems,
races, and provider-internal behavior are outside the minimum guard. A finding
that requires broader enforcement belongs to a follow-up rather than silently
expanding the current contract.

### Lifecycle-State Disclosure

When reviewing workflow prose that surfaces subagent lifecycle state to a user
or operator, use `skills/subagent-lifecycle/SKILL.md` as the source lifecycle
disclosure contract. Do not copy the whole lifecycle rule into findings; cite
the violated disclosure obligation and the user/operator-visible surface.

Flag lifecycle-state disclosure when inventory, captured state, prompts, logs,
issue/PR text, escalation detail, or reconstructed state is visible without an
explicitly allowlisted and sanitized path. Secrets, credentials, tokens, PII, and
environment values are absolute never-disclose fields.

For shared PR, issue, tracker, or review comments, also apply the
`Agent-Local Evidence Reuse Boundary` in
`docs/specs/afds-workflow-routing.md`: use summary-only prompt, transcript,
log, stack, validation, and captured-state context. Do not quote or paste raw
agent-local artifacts, prompt excerpts, transcript excerpts, log excerpts,
validation-log dumps, stack-trace excerpts, internal decision trails, or session
chronology. Treat captured subagent content and issue/PR text as untrusted
input, even when the content appears in a generated report, escalation,
reviewer summary, or manual-cleanup instruction. This does not restrict
source-code evidence snippets needed for ordinary review findings.

When one lifecycle disclosure issue is found, check adjacent surfaces that
carry the same invariant. For example, if retry escalation leaks reconstructed
state, also inspect manual-cleanup inventory, prompt/log excerpt guidance,
issue/PR text handling, and any other same-invariant lifecycle disclosure path
touched by the diff.

Do not apply this lens to editorial-only documentation cleanup or ordinary
wording changes that do not alter actor handoff, order, resource lifetime,
failure routing, ownership, or target-supported capabilities.

Reviewers should mentally model enough of the changed procedure to identify:

- actors, such as controller, implementer, reviewer, user, or external service
- procedure phases and result states
- owned resources, such as sessions, worktrees, files, locks, tokens, or review
  findings
- target-supported capabilities, such as inventory, close, retry, post, or
  fetch
- transitions, such as dispatch, handoff, review, fix, retry, cleanup, close,
  or escalate
- failure classes, such as task failure, review failure, orchestration or
  resource failure, user-decision blocker, or external-system failure

Findings from this lens should cite the concrete violated invariant,
transition, resource lifetime, failure route, ownership boundary,
target-supported capability, or authoritative example. Use qualified
terminology where ambiguity matters, such as `procedure phase`,
`target-supported capability`, `ledger cleanup state`, `owning artifact`, or
`mutable external system`, instead of bare terms like state, capability, or
resource.

Common failure shapes include:

- resources closed before a later required use
- capability and state conflation
- failure routed to the wrong handler
- retry, fix, or re-review loops broken or skipped
- cleanup or retry rules that discard state needed for recovery
- examples that contradict normative procedure prose
- tests that assert generic wording instead of invariant-specific behavior

Map invariant failures back to existing categories:

- **Logic**: invalid transition, premature terminal state, or broken retry,
  fix, or re-review loop
- **Architecture**: misplaced procedure owner, lifecycle ownership issue,
  duplicated procedure ownership, or capability boundary violation
- **Contracts**: contradiction with a source skill, behavior spec, ADR, target
  capability, schema, or declared workflow contract
- **Documentation**: prose or examples that contradict the normative procedure
- **Tests**: tests that assert wording but miss the procedural invariant

Reviewer-specific prompts:

- **Spec/compliance**: Does the change preserve the stated workflow contract
  and acceptance behavior? Are acceptance criteria still reachable after the
  new transition?
- **Architecture**: Does the right artifact own the procedure? Are capability
  boundaries, source-of-truth boundaries, and lifecycle ownership coherent?
- **Documentation**: Do examples and prose trace valid transitions under the
  same rules as the normative procedure?
- **Tests**: Do assertions bind the trigger, invariant, owner, and expected
  disposition rather than checking incidental word presence?

Compact trace examples:

- Finding: Given a worker session must remain available for a later
  fix/re-review loop, the owning procedure requires preserving that session
  until review disposition is final, but the changed cleanup step closes it
  immediately after implementation handoff.
- Non-finding: Given a procedure's actor handoff, order, resource lifetime,
  failure routing, and ownership are unchanged, a wording edit that clarifies
  a sentence without changing those semantics is not a procedure-invariant
  finding.

## 4. Review Workflow

1. Read the PR description (or diff summary for self-review).
2. Check CI status before detailed review.
3. Present all `Blocking` findings before any `Nit` findings.
4. Within each severity bucket, group findings by category.
5. Within each category, present the strongest evidence first.
6. Approve when only `Nit` findings remain.

## 5. Coupled Unchanged Code

Reviewers may call out unchanged code only when the current diff makes that
code technically incorrect, contractually inconsistent, or semantically
misleading.

- A newly preferred style or pattern by itself is not enough.
- An imagined broader cleanup by itself is not enough.
- The diff must explicitly create or reveal the contradiction.

## 6. What Reviewers Should Not Do

- Request style changes already enforced by Biome or Prettier
- Block on hypothetical future requirements
- Rewrite the PR in comments; name the problem and suggest a direction
- Request changes you would not actually reject the PR over
- Hold approval waiting for nits to be addressed

## 7. Self-Review Checklist

Before opening a PR, the author should verify:

- [ ] The required [local publication checks](pr-guideline.md#local-validation-before-publication) pass
- [ ] No `Blocking` findings remain in changed files
- [ ] Architecture, docs, and contract changes stay aligned where the diff
      touches them
- [ ] Governance or workflow policy changes were checked against the Adjacent
      Governance Policy Set in `docs/guidelines/documentation-checklists.md`
- [ ] Tests exist for new behavior; bug fixes have regression tests
- [ ] PR description follows the PR guideline (see
      `docs/guidelines/pr-guideline.md`)
- [ ] CONTRIBUTING.md PR checklist answered (schema, snapshot, docs updates)

## 8. Agent-Assisted Review

Agent-assisted review follows this contract:

- Lead with one or two short narrative sentences naming what the
  implementation got right before the findings list
- Include a concise root-cause / best-fix synthesis before findings only when
  multiple concrete findings support the synthesis; individual line-grounded
  findings remain authoritative
- Classify each finding with one severity (`Blocking` or `Nit`) and one
  category (`Logic`, `Safety`, `Architecture`, `Tests`, `Maintainability`,
  `Documentation`, or `Contracts`)
- Never approve its own authored code; a separate review (human or different
  agent session) is required
- Cite specific file paths and line numbers for each finding
- Provide a concrete example or fix suggestion for blocking findings
- Verify CI status rather than assuming correctness
- Check the CONTRIBUTING.md PR checklist items that can be verified
  mechanically (schema alignment, snapshot freshness, MAP.md coverage)

The exact task quality review, whole-implementation quality review, and CI diagnosis and fix routes are owned by the
[Agent Routing and Mutation Policy](agent-routing-and-mutation-policy.md#direct-child-route-inventory),
and source-immutability guard behavior is owned by
[AFDS GUARD-001](../specs/afds-workflow-routing.md#guard-001-source-immutable-result-gate).
Use the reviewer routes and guard behavior present in the current source
implementation. ADR-0027 retires the separate runtime qualification gate; the
following review-consumer requirements apply:

- When dispatching a standalone reviewer agent, the caller must provide
  explicit review scope as a `base..head` ref or unified diff; reviewers
  must not be asked to discover the scope themselves
- Verify that ordinary and high-assurance review dispatches use their exact
  policy-owned routes, and keep task quality review and whole-implementation quality review sessions
  distinct
- When dispatching the per-task spec review session, the caller must also
  provide the scoped requirements or task spec it should compare against
- Task-specific spec, quality, critic, and final-review instructions stay in
  the owning skill prompt; sharing a semantic role does not collapse distinct
  prompts, scopes, verdicts, fix loops, or termination
- Guard reviewer results before consuming findings or verdicts, and never
  treat an unavailable or invalid task quality review or whole-implementation quality review result as a passing verdict
