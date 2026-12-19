# Writing Skills

This guide covers how to author or edit skills under `skills/` in this
repository: the project-specific layer that the
[skill spec](../specs/skills.md) and the
[`play-skill-authoring`](../../skills/play-skill-authoring/SKILL.md) skill
do not cover.

For general skill-writing discipline (TDD with subagent pressure scenarios,
rationalization tables, anti-patterns), use `play-skill-authoring`. For the
authoritative frontmatter schema, see `docs/specs/skills.md`. This guide
focuses on the dual-target rendering pipeline and the local authoring loop.

## 1. Skill, Agent, or Project Doc?

Default to a skill for reusable operational knowledge — workflows,
checklists, reference material, and methods that apply across projects.

Choose differently when:

- You need a role wrapper with tool, sandbox, model-capability, or explicit
  effort constraints. Create
  an agent. See [`agent-authoring-guide.md`](agent-authoring-guide.md).
- The content is a project rule or convention specific to this repo. Put it
  in [`AGENTS.md`](../../AGENTS.md) or a `docs/guidelines/` doc.
- The constraint is mechanically enforceable (regex, schema, validator).
  Automate it; reserve documentation for judgment calls.

## 2. Authoring Loop

Skills in this repo render to two targets (Claude Code and Codex). The
local loop is:

1. Scaffold: `pnpm run dev -- new skill <name>`.
2. Edit `skills/<name>/SKILL.md`, plus optional `assets/`, `examples/`,
   `references/`, or `scripts/` subdirectories. These mirror per target
   into `generated/<target>/skills/<name>/` as-is. Anything else at the
   skill root (other than hidden entries) is flagged by `validate`; move
   supporting material under `references/`.
3. Validate: `pnpm run dev -- validate`. Use `validate --strict` to
   promote strictable warnings, including drift and unknown root entries, into errors before
   committing. Oversized `SKILL.md` prompt diagnostics remain advisory
   warnings even in strict mode.
4. Render: `pnpm run dev -- render`. Inspect both
   `generated/claude/skills/<name>/` and `generated/codex/skills/<name>/`
   to confirm each target receives the expected frontmatter and body.
5. Diff: `pnpm run dev -- diff` against installed home directories.
6. Sync: `pnpm run dev -- sync` writes to `~/.claude/skills/<name>/` and
   `~/.agents/skills/<name>/`. Install mode (symlink vs. copy) determines
   whether subsequent renders are picked up automatically; see
   [`shared-skill-reporting-workflow.md`](shared-skill-reporting-workflow.md)
   § 5 for the install-mode note.

## 3. Dual-Target Frontmatter

Frontmatter is strict: unknown top-level keys are rejected. Three optional
override blocks (`claude:`, `codex:`, `codex_sidecar:`) host
target-specific fields; everything else is shared and emitted to both
targets. Reach for an override block only when the shared default is
inadequate.

### Shared-only (default)

Most skills need only `name`, `description`, and optionally
`allowed-tools`. Examples: `branch-review`, `pr-merge`,
`play-verification`.

### `claude:` for model and effort

Use when a Claude run benefits from a specific model capability or explicit
target-native effort.
The `claude:` block accepts `model`, `effort`, `when_to_use`,
`argument-hint`, `arguments`, `disable-model-invocation`,
`user-invocable`, `context`, `agent`, `paths`, and `shell`.

```yaml
claude:
  model: "{{model:frontier}}"
```

Shipped example: `skills/issue-priming-workflow/SKILL.md` uses
`{{model:frontier}}` because its workflow orchestrates gate, research,
planning, and execution. The `skills/github-issue-priming/SKILL.md` and
`skills/linear-issue-priming/SKILL.md` entrypoints that hand off to it
also pin `{{model:frontier}}` so the source-specific fetch runs on the same
model capability.

Skill model placeholders choose only the target model. Set `claude.effort`
explicitly when the skill requires an effort constraint; otherwise omit it and
allow ambient Claude behavior. Do not infer effort, tools, context, authority,
or workflow policy from model capability.

#### `user-invocable: false` vs `disable-model-invocation: true`

Both fields affect discoverability, but they control different surfaces.
Pick the right one when deciding whether a skill should be user-facing,
model-selected from ambient context, or invoked only by explicit user
request.

- **`claude.user-invocable: false`** — hides the skill from the
  slash-command menu, but sibling skills can still invoke it through
  the Skill tool. Description-based auto-routing still applies, so the
  description should be written to discourage incidental matches. Use
  this for shared internal procedures that other skills delegate to —
  for example, `skills/play-review/SKILL.md`, called by both
  `branch-review` and `pr-review`.
- **`claude.disable-model-invocation: true`** — prevents Claude from
  invoking the skill through the Skill tool. Use this only for skills
  that must be manual slash commands and are not delegated to by other
  skills.

The wrapper pattern (a public skill thin-delegating to a shared
internal skill) requires `user-invocable: false`. Setting
`disable-model-invocation: true` is not a substitute for
`user-invocable: false` on an internal shared skill: the skill would
remain user-facing instead of being hidden behind its wrappers. See
[issue #149](https://github.com/ryumiel/agent-manager/issues/149)
for the wrapper-visibility precedent.

Public workflows that must be user-explicit while still allowing owning
workflow hand-offs should rely on restrictive description wording and
Codex `policy.allow_implicit_invocation: false`; do not set
`disable-model-invocation: true` on those delegated workflows.

### `codex:` for license and metadata

Use to set Codex-specific frontmatter that ships in the rendered Codex
`SKILL.md`. Accepts `license` and `metadata`.

```yaml
codex:
  license: MIT
  metadata:
    short-description: Adaptively prepare or implement a GitHub issue
```

### `codex_sidecar:` for Codex UI

The sidecar emits a separate
`generated/codex/skills/<name>/agents/openai.yaml` for the Codex target
only — it is not inlined into the Codex `SKILL.md`. Use it when the skill
benefits from a Codex UI label, description, or brand color. Accepts
`interface`, `policy`, and `dependencies`.

If `targets.codex.skillDisplayNameSuffix` is configured, the renderer appends that
suffix to `interface.display_name`. When no display name is declared, the
renderer derives one from the skill name before appending the suffix. Keep
source `display_name` values focused on the human-readable label; use config
for library or distribution suffixes such as `(devcanon)`.

`skills/pr-review/SKILL.md` uses `codex_sidecar:` without a `codex:`
block: it needs a UI label but no extra Codex frontmatter.

```yaml
codex_sidecar:
  interface:
    display_name: PR Review
    short_description: Run a multi-agent review of a GitHub pull request
    brand_color: "#0969da"
```

## 4. Description Style

The `description` field is what both Claude and Codex pre-load into context to
decide whether a skill applies. The shared `description` is rendered identically
into both targets, so it must satisfy both upstream conventions — which agree on
the same shape.

**Rule:** name the capability, then name the trigger. Third person.

```yaml
description: <Capability — what the skill does>. Use when <triggering conditions, symptoms, artifacts, or user phrases>.
```

- Lead with the capability — a third-person declarative clause naming what the
  skill does (verb-first: "Executes…", "Reviews…", "Generates…").
- Follow with `Use when…` — concrete triggers: situations, artifacts, user
  phrases, error symptoms.
- For sibling-prone skills, add `Do not use when…` or a contrastive cue.
- Do **not** encode procedural detail — step counts, ordered sequences, or
  decision branches. The description is pre-loaded unconditionally; a procedural
  one-liner can substitute for the body and cause the model to skip nuance the
  body owns.

Run this command from the root of your source checkout to inspect its catalog
before rendering or installing a change.

```sh
devcanon --config ./devcanon.config.yaml list --descriptions
```

Under `Skills:`, find the `branch-review` entry. Compare the name before the
colon and the text after it with the `name` and `description` fields in
[`skills/branch-review/SKILL.md`](../../skills/branch-review/SKILL.md).

For the full rule, examples, red flags, and mechanical constraints, see
[`../specs/skills.md`](../specs/skills.md) § Description style.

## 5. Placeholders

Four placeholder namespaces resolve at render time against
glossaries in
[`devcanon.config.yaml`](../../devcanon.config.yaml):

- `{{model:efficient}}`, `{{model:balanced}}`, `{{model:frontier}}` for
  target-native model-capability references.
- `{{model-codex:efficient}}`, `{{model-codex:balanced}}`,
  `{{model-codex:frontier}}` for prose passed to an explicit Codex execution
  primitive, regardless of the rendered artifact target.
- `{{model-opencode:balanced}}` for explicit OpenCode execution. Even in a
  Claude artifact, this selects the OpenCode model and its configured variant.
- `{{tool:<key>}}` for tool names that differ across targets, e.g.
  `{{tool:task-tracker}}` → `TodoWrite` (Claude) / `update_plan`
  (Codex).
- `{{file:<key>}}` for artifact files, e.g.
  `{{file:project-instructions}}` → `CLAUDE.md` (Claude) /
  `AGENTS.md` (Codex).

Rules:

- The renderer rejects namespaces outside the
  [skills specification's list](../specs/skills.md#placeholders).
- Escape with a leading backslash: `\{{tool:task-tracker}}`.
- Placeholders inside fenced code blocks (backtick or tilde) are
  not substituted.
- Override-block top-level string values are substituted; nested
  values (for example `codex.metadata.*`) pass through unchanged.

`modelProfiles` has four required model profiles. `toolNames`
and `fileArtifacts` remain configurable glossaries. Capability names are not
customizable and do not carry effort.

## 6. Shared-Prose Conventions

Shared body prose must read sensibly under both targets.

1. Use placeholders (`{{model:*}}`, `{{tool:*}}`, `{{file:*}}`)
   for target-specific names whenever a glossary entry exists or
   can be added.
2. Use intent-based language (e.g. "task tracker", "project
   instructions file") when no concrete spelling adds value or
   when the prose is conceptual rather than operational.
3. Avoid hard-coded product-specific home paths.
4. Avoid project-internal references in shared body prose: ADR
   numbers (`ADR-NNNN`), GitHub issue/PR shorthand (`#NNN`), and
   `github.com/<owner>/<repo>` links. Skills render user-wide and
   must read coherently outside this repo. Replace such references
   with self-contained prose or within-skills cross-links. (ADR
   files themselves are project documentation and may reference each
   other freely. Absolute repo URLs may be retained when the skill's
   purpose is to point external consumers at this repo — e.g., a
   skill that helps users open issues against this repo.)

Drift diagnostics flag literal target-specific tokens (configured model IDs,
tool names, artifact files, and target paths). Token sets for
models, tools, and files are auto-derived from
`devcanon.config.yaml`; the path check covers `.claude/`,
`.codex/`, and `.agents/`.

`pnpm run dev -- validate` reports drift as a warning.
`validate --strict` treats it as a failure; run that before
opening a PR.

### Prompt-size advisory

`SKILL.md` is the always-loaded prompt for the skill. Keep it focused on the
trigger, authority rules, required workflow steps, safety constraints, and
short decision criteria that the model needs immediately. Do not compress
important material into vague prose just to reduce size; use progressive
disclosure instead.

Use these size guidelines for the main `SKILL.md`:

- Keep the main `SKILL.md` under `500` lines.
- Target `1,500`-`3,500` estimated GPT tokens.
- Treat about `5,000` estimated GPT tokens as the soft upper bound.
- Keep critical instructions, safety rules, and output contracts before token
  `5,000`.

`pnpm run dev -- validate` warns when raw `SKILL.md` source is estimated above
the `5,000` GPT-token soft upper bound using the `o200k_base` encoding, or when
the file reaches `500` lines. The count is an authoring estimate, not a
billing-accurate or cross-provider exact count, and may differ from the final
rendered or host-wrapped prompt. This diagnostic is warning-only for now,
including under `validate --strict`; configurable thresholds, strict
enforcement, and baseline mechanics are deferred.

Move non-eager material into the bundled subdirectories when the model can load
it only after the skill is selected:

- `examples/` for worked examples, sample inputs and outputs, and edge-case
  walkthroughs.
- `references/` for rationale, long policy background, branch-specific or
  project-local policy, comparison tables, and lookup material.
- `assets/` for images, fixtures, templates, or other non-prose inputs the
  skill may need.
- `scripts/` for deterministic mechanics, helper programs, validation probes,
  and repeatable transformations.

Prefer moving coherent supporting sections over deleting nuance. A smaller
`SKILL.md` is useful only when the remaining prompt still tells the agent when
to use the skill, what contract it must preserve, and which supporting file or
script to open when more detail is needed.

### Eager footprint and phase-conditional loading

["Prompt-size advisory"](#prompt-size-advisory) measures only `SKILL.md`
itself. This subsection extends that concept to the supporting files a
skill loads, and defines the phrasing a conditional read needs to stay
genuinely conditional rather than disguised-eager.

**Eager footprint**

A skill's eager footprint is every file — `SKILL.md` itself, plus its
bundled `references/`, `examples/`, `assets/`, or `scripts/` files
(including a sibling skill's `SKILL.md` or support file) — that the skill
is guaranteed to read into its prompt at some point in any run, regardless
of which phase, route, or condition applies. A read still counts as eager
even when the instruction defers it to later in the run; only gating the
read behind a condition that can go unmet makes it conditional. Moving
detail out of `SKILL.md` into a bundled file does not lower the eager
footprint by itself — the file still loads every run unless a genuine
condition gates it.

`play-planning`'s `SKILL.md`, under its "Scope Envelope and Canonical
Criteria" heading, is a worked example of an eager read: it resolves both
`references/planning-criteria.md` and `references/planning-readiness-audit.md`
before file mapping or task drafting, with no gating condition.

**The phase-conditional loading pattern**

A read instruction lowers eager footprint only when it is actually
conditional. A conditional read satisfies these parts:

1. Name the triggering condition before the load instruction, so the model
   can evaluate whether the condition applies before it reaches the
   instruction to load.
2. Place the load instruction at the point of use — inside the phase, route,
   or step that needs it — rather than up front in the overview or setup.
3. State the fail-closed behavior if the reference is unavailable at that
   point: name what the skill must not do (dispatch, create an artifact, fall
   through to the next phase) rather than improvising inline.
4. For a policy-bearing reference or procedure, add an explicit
   ownership-and-precedence sentence at the loading site. By default, the
   main skill remains the normative owner of the policy and the loaded file
   is a subordinate, condition-scoped operating procedure; where an existing
   reference already owns a non-overlapping normative responsibility under
   [ADR-0029](../adr/adr-0029-normative-contract-ownership-topology.md), the
   loading site names that reference's ownership and precedence instead of
   reassigning it. In no case may both documents claim the same rule. A
   non-normative input — a worked example, fixture, or template — carries no
   ownership claim to make, so parts 1-3 alone satisfy it.

`skills/issue-priming-workflow/SKILL.md`'s "Phase 3: Research (Conditional)"
heading is the concrete pattern to reuse: it loads
`references/phase-3-research-controller.md` only on the `RESEARCH_NEEDED`
or forced route, states that a missing or unreadable reference is a
terminal pre-dispatch blocker, and states the main skill's ownership of the
policy at the loading site. `skills/branch-review/SKILL.md`'s "Phase 3: Dispose" heading applies
the same pattern for its `references/fix-disposition.md` load. Reuse this
pattern rather than inventing new phrasing per skill.

Declaring a skill's eager and conditional inventories, and the rules for
counting a file toward either, is owned by the skill behavior spec,
[`../specs/skills.md`](../specs/skills.md), not by this guideline.

### Future controller capability transitions

When authoring a controller that could change a direct child's capability or
effort after a failure, reference `subagent-lifecycle` and the
[Agent Routing and Mutation Policy](agent-routing-and-mutation-policy.md)
adoption inventory. That policy owns the adoption inventory and grammar for
the active route set; this guide is a non-owning consumer projection, so
authors must consult the owner rather than reproduce a registry or grammar here.

<!-- guide-capability-transition-projection
{"declaration_id":"GUIDE-WRITING-SKILLS-CAPABILITY-TRANSITIONS","source_path":"docs/guidelines/writing-skills.md","surface_mode":"non-owning-semantic-projection","authority_ref":"docs/guidelines/agent-routing-and-mutation-policy.md","opt_out":{"route_identity":"route-level","target_ids":"plural","target_permission":"exact-only","role_permission":"canonical-direct-route","transition":"none","non_specialist_direct_route_role_ids":"required","owner_clauses":"route-specific"},"focused-specialist-dispatch":{"route_id":"focused-specialist-dispatch","declaration_count":1,"role_set":"canonical-complete","selection_mode":"planner-selected","direct_route_role_ids":"forbidden"},"ci-diagnosis-and-fix":{"route_id":"ci-diagnosis-and-fix","declaration_count":1,"direct_route_role_ids":"canonical-ordered","binding":"route-level"}}
-->

The bounded projection above is this guide's only machine-checkable transition
contract. All explanatory prose in this subsection is non-authoritative; use
the routing-policy owner for operational details and current route bindings.

For active transition declaration shapes, declare the shared owner's complete
exact target-supported current and next capability plus effort, mechanism,
budget, invariants, and terminal behavior. Do not infer a transition from
ambient, nearby, alias, or role substitution. No static agent schema or runtime
change is required; capability/effort, tools, sandbox, approvals, context,
scope, termination, authority, orchestration, retries, and escalation remain
separate concerns; controller orchestration remains skill prose.

### User-Facing Workflow Handoffs

**When yielding, say what finished, what happens next, and who needs to act.**

Use the final user-facing reply or the workflow's existing status surface.
Put a pending decision and its choices in the conversation. If another actor
or event must act first, name it and state whether the user needs to act. A
completed endpoint can end with the result. Continue when the next action is
already authorized and runnable.

The owning workflow determines when to yield and which action requires
authority. Preserve exact consumer notices and internal handoff formats.
Event-driven workflows apply this rule to reports due under their existing
notification policy.

## Documentation Abstraction Ceiling

This section is the sole complete operational rule for the boundary between
workflow documentation and executable mechanics. It allocates the boundary for
skills; the [Documentation Standard](documentation-standard.md) owns the
repository-wide anti-duplication rule, the
[Documentation Checklists](documentation-checklists.md) own review prompts,
and the [Testing Requirements](../specs/testing.md) own general test
admissibility and test-layer selection.

Workflow documentation owns intent, authority, responsibilities, invariants,
inputs, outputs, externally meaningful outcomes, and stop conditions. It gives
an operator enough policy to invoke the owner and interpret the result.
Executable helpers and runtime modules own deterministic algorithms, including
validation sequences, state transitions, environment normalization,
temporary-file identity, cleanup, retries, and failure classification.

### `SKILL.md` invocation contracts

When a skill delegates deterministic work, its `SKILL.md` identifies the
workflow decision and owner, the executable helper responsible, the helper's
required inputs and outputs, and how success or refusal affects continuation.
It does not restate the helper algorithm as shell-like prose. Keep the
workflow's judgment, routing, and operator escalation in the skill; execute
the helper for deterministic mechanics.

### Public helper usage contracts

When a required script-backed action is public across owning workflows, classify
it in [`contracts/public-helpers.md`](../../contracts/public-helpers.md). The
catalog owns only identity, role, owner, executable, and usage-document link.
Put reusable invocation mechanics in the one adjacent
`references/<script-stem>-usage.md` document, and keep when-to-run, result
interpretation, escalation, and continuation in `SKILL.md`. Every required
public script-backed action point must provide either the complete concrete
invocation for that action or the exact local `<script> --help` discovery step
for its executable; it retains workflow result and continuation judgment. Do
not duplicate authoritative invocation mechanics, input/output tables, refusal
or error details, or explanatory help prose between these owners. A minimal
command line at the owning workflow action point is permitted when needed to
execute the action; it does not become a second mechanics owner. Apply the generic hardening rule in
[Implementation Proportionality](implementation-proportionality.md); this guide
does not add a second trust-boundary policy.

### Verification consequences of the boundary

Prefer executing the owning helper or runtime and asserting its direct,
observable behavior over source-text assertions. Admissible coverage proves
direct observable behavior, stable intentional public interfaces, executable
syntax or wire tokens, focused helper or runtime behavior, and concise
installed composition: presence, parseability, packaging, and canonical
references. Installed-composition checks are integration smoke coverage; they
must not duplicate a helper or runtime failure matrix.

Do not add proof-for-proof coverage for exact narrative wording or ordering,
explanatory-phrase uniqueness, source-string counts, documentation mutation
matrices, reviewer ceremony, or fixture-only matrices without an authoritative
consumer failure. Exact text remains appropriate only when an authoritative
consumer intentionally treats it as executable syntax, a wire token, or a
stable public interface.

### Review and mutation routing

Review remains broad and adversarial; this boundary does not limit discovery.
The [Code Review Guideline](code-review-guideline.md) remains authoritative for
review semantics. Before mutating source in response to a finding, classify it
as one of:

1. an in-scope product blocker;
2. an adjacent independently releasable defect;
3. a proof or test defect;
4. a behavior-preserving compliance candidate; or
5. invalid or speculative.

Necessary completion of the current authorized change is a bounded repair
condition, not a sixth finding class. Before editing, record five explicit
facts: the causal link from that change to the inconsistency; the applicable
violated requirement or approved contract; why correction is necessary to
finish the change; the design-determined intended result; and the current
authority covering every affected responsibility. Establish exact mutation
authority separately from classification and these facts. A finding, severity,
technical fixability, `--auto`, or `--fix` supplies none of them. Refresh the
existing scope and reviewed-plan evidence before mutation. Missing, partial,
stale, or ambiguous facts or authority withhold mutation for the existing owner
or approval handoff.

When all of those facts and authority hold, an unchanged file, out-of-diff
location, signature adaptation to an already approved contract, second module,
or needed adjacent context does not alone deny the necessary correction. The
correction may complete only that approved contract. Unrelated pre-existing
defects, new ownership, architecture, interface or public-contract decisions,
new dependencies, expanded responsibilities, and crossed explicit approval
boundaries still stop before editing. Preserve the repair owner's ordinary or
selected verification, Safety and Contracts hard-rule stops, nit defaults,
recurrence bounds, proof, changed-head review, and full-versus-narrow review
selection. Executable behavior or control-flow changes require a failing
pre-edit behavioral regression and passing post-edit proof; documentation
corrections require truthful source consistency and applicable documentation
checks, without inventing a runtime failure.

Product-blocker scope requires a reachable production path, an authoritative
contract violation, a meaningful bad outcome, and a minimal behavioral
regression.
A behavior-preserving compliance candidate instead requires all of: a current
explicit mandatory repository rule; a concrete violation in current source; and
source inspection demonstrating that the bounded correction preserves intended
behavior and public contracts. Classify from those facts independently of
permission to repair. Record the rule, violating source, and preservation
evidence before mutation. Preference, inferred style, severity, critic
validity, or technical fixability alone cannot qualify the candidate.

Establish current authority for the exact bounded correction separately before
selecting mutation. Only a candidate with that authority and every other
applicable qualification may enter the existing bounded repair route. If exact
authority is known to be missing, retain the compliance candidate
classification, withhold mutation, and hand off explicitly to the existing
owner or approval gate. If authority is uncertain, retain the classification,
withhold mutation, and establish the missing evidence or decision under the
existing bounded fail-closed route. A disputed rule, uncertain preservation,
new interface or dependency decision, widened scope, or crossed approval
boundary also stops for the existing owner; classification grants no permission.
After an authorized edit, prove the corrected source satisfies the rule, run
appropriate static analysis or typechecks and relevant existing behavioral
tests, and validate and independently review the changed head. A typing-only
correction need not manufacture a failing runtime test, but it must not suppress
the rule or use an unsafe assertion to appear compliant. A correction that
changes product or control-flow behavior remains subject to the product-blocker
regression proof; the compliance category cannot bypass it.
Severity alone does not expand scope. Route adjacent defects independently;
repair proof or test defects without expanding production scope; do not mutate
for invalid or speculative findings.

This allocation applies the rationale in
[ADR-0019](../adr/adr-0019-script-authority-for-deterministic-skill-mechanics.md),
[ADR-0028](../adr/adr-0028-owner-driven-proportional-contract-testing.md), and
[ADR-0029](../adr/adr-0029-normative-contract-ownership-topology.md).

This guideline remains the durable source of origin. Installed review skills
bundle the compact runtime copy at
[`skills/play-review-response/references/finding-proportionality.md`](../../skills/play-review-response/references/finding-proportionality.md)
so user-wide installations can apply this policy without repository-local docs.

## 7. Testing

The general discipline lives in
[`play-skill-authoring`](../../skills/play-skill-authoring/SKILL.md):
RED (baseline pressure scenarios with subagents) → GREEN (write the
minimal skill) → REFACTOR (close loopholes). Apply it to new skills and
to non-trivial edits.

In addition, this repo expects:

- `pnpm run dev -- validate --strict` passes.
- Any oversized `SKILL.md` advisory warning has been reviewed and either fixed
  by moving non-eager material into supporting files or intentionally accepted
  as warning-only.
- Both rendered outputs (`generated/claude/skills/<name>/` and
  `generated/codex/skills/<name>/`) read correctly under their target.
- Tests under `src/render/` that snapshot shipped skill metadata are
  updated in the same PR if the change affects them.

## 8. Generated/Reference Coverage Trigger

Start with the observable failure and its authoritative consumer. Name the
owner, consumer, failure mode, and smallest assertion before adding a test.
Choose one of these coverage routes:

- **Structural source contract:** Parse the authoritative Markdown structure
  when a table, heading, fenced block, or link registry is intentionally
  machine-readable. Assert the parsed fields or relationships, not nearby
  narrative fragments.
- **Render or packaging contract:** Exercise the renderer when target metadata,
  sidecars, placeholder expansion, or mirrored supporting files are the
  behavior being protected. Derive coverage inventories from source structure.
- **Executable runtime or artifact contract:** Run the owning helper, runtime,
  validator, or schema and assert its observable inputs, outputs, refusals, and
  stable public tokens. A render smoke test does not replace this coverage.
- **Behavioral evaluation:** Use `play-skill-authoring` pressure scenarios for
  agent judgment. Keep the expected disposition controller-side; never reveal it
  in the scenario input.
- **Editorial prose:** Use review, linting, and documentation checks. Do not add
  an automated test when no authoritative consumer can observe the wording.

### Selecting an evaluation boundary

When an evaluation is already requested or required, choose the smallest
exercise that can observe the behavior being claimed. Before running it,
describe in existing local planning or evaluation material, in proportion to
the claim: the evaluation claim, authoritative procedure, starting condition,
producer and consumer boundary, observable outcome, and what the exercise
cannot prove. No particular file, report schema, or real task is required by
this selection step. Keep the expected outcome and scoring outside the
consumer's input.

Match the exercise to the claim:

- **Policy interpretation:** A response-only scenario can show whether an
  agent makes the intended decision under the stated pressure. It cannot prove
  that a helper ran or that a workflow continued. For skill pressure tests,
  retain the `play-skill-authoring` assessor, baseline, and guard contract.
- **Helper capability:** Execute the owning helper with representative inputs
  and inspect its actual output or refusal. A description of the command or a
  consumer's proposed invocation cannot prove execution.
- **Controlled workflow execution:** In an isolated, authorized procedure,
  observe the ordinary producer output, consumer action, and resulting state at
  the changed boundary. Prepare scratch inputs only through normal authorized
  steps. A fresh consumer must derive values and permitted actions from the
  published contract and ordinary producer output; scaffolding must not prefill
  the result, discovery, propagation, or unspecified representation, authority,
  or lifetime choices being tested. Include a missing, stale, or scope-expanding
  input when that condition exercises the changed boundary.
- **Live use:** Claim behavior in real work only from authorized live-use
  evidence at that boundary. A synthetic run, even one that completes its
  controlled procedure, does not establish live reliability, model superiority,
  cost savings, review redundancy, or retrospective metrics. The real-task
  evaluation in `docs/specs/afds-workflow-routing.md` remains deferred.

Define the exercise's finite scope before running it. For a baseline and
candidate comparison, give both equivalent task facts, permissions, and
relevant environment; identify any differences. Disclose and exclude a hinted
exploratory run from neutral comparison. A passing baseline does not establish
a defect or justify searching for a failure. Record a no-change result when
the evidence supports no revision, and leave a boundary unverified when the
needed authority or execution capability is unavailable. Share agent-local
results only through the sanitized summary and evidence-pointer limits of
EVID-004 in `docs/specs/afds-workflow-routing.md`.

Exact text is appropriate only for parser syntax, schema or artifact fields,
lifecycle states, output protocols, and other intentional public interfaces.
Do not test explanatory wording, sentence order, keyword presence, source-string
counts, or duplicated explanations merely because an agent reads the prose.

When a change introduces or materially changes generated artifacts, helper I/O
files, `.ephemeral` handoffs, cross-skill handoffs, or other side-channel data,
apply the Side-Channel Artifact Contract Checklist in
`docs/guidelines/documentation-checklists.md` before choosing a route.

Generated output is disposable verification evidence. Source files own the
contract; source tests and render tests verify it. Do not make `generated/`
files authoritative, and do not snapshot every generated byte for incidental
prose changes that have no generated-output contract.

## 9. PR Checklist for `skills/` Changes

- [ ] Frontmatter validates and uses an override block only when the
      shared default is inadequate.
- [ ] `description` follows § 4 — names what the skill does and when to use it,
      third person, no procedural detail (no step counts, ordered sequences, or
      decision branches).
- [ ] Both rendered targets diffed locally and read correctly.
- [ ] `pnpm run dev -- validate --strict` passes.
- [ ] Any prompt-size warning has been reviewed against § 6; oversized
      always-loaded material is moved to supporting files unless the warning is
      intentionally accepted.
- [ ] Any supporting files validate per
      [`../specs/skills.md`](../specs/skills.md).
- [ ] Snapshot tests for shipped skill metadata updated if affected.
- [ ] Structural, render/packaging, executable/runtime, behavioral-evaluation,
      or editorial coverage chosen according to § 8.
- [ ] [`MAP.md`](../../MAP.md) and [`AGENTS.md`](../../AGENTS.md) updated
      if a new skill or doc is introduced (per
      [`documentation-standard.md`](documentation-standard.md) § 5.2).
- [ ] PR follows [`pr-guideline.md`](pr-guideline.md) and the relevant
      items from
      [`documentation-checklists.md`](documentation-checklists.md).

## 10. See Also

- [`../specs/skills.md`](../specs/skills.md) — frontmatter schema and
  validation rules
- [`../specs/target-mapping.md`](../specs/target-mapping.md) — install
  paths per target
- [`../adr/adr-0005-per-target-skill-rendering.md`](../adr/adr-0005-per-target-skill-rendering.md)
  — decision record for per-target skill rendering
- [`../../skills/play-skill-authoring/SKILL.md`](../../skills/play-skill-authoring/SKILL.md)
  — TDD-for-skills discipline
- [`agent-authoring-guide.md`](agent-authoring-guide.md) — when to create
  an agent instead
