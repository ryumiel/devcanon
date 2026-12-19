# Agent Source Schema

---

## File format

YAML

---

## When to use an agent source file

Use an agent source file for a thin role wrapper that adds stable reusable role
identity plus documented target configuration defaults or layers.

Valid reasons include dedicated:

- model capability
- effort level
- tool access
- sandbox mode
- Codex approval policy (`codex.approval_policy`)

If the main reusable value is still workflow method, checklist content, or
task-local prompt assembly, use a skill or keep the delegate as a prompt
template instead.

---

## ADR-0027 `assessor` source example

This is an abridged, non-authoritative `assessor` example. The authoritative
current source is [`agents/assessor.yaml`](../../agents/assessor.yaml).
ADR-0027 accepts the semantic routing decision without a separate runtime
qualification prerequisite.

```yaml
name: assessor
description: Bounded assessment role for classification or evaluation against a closed acceptance condition. Use when a workflow needs a focused source-immutable decision. Do not use for open-ended investigation, implementation, or synthesis review.
instructions: |
  Evaluate only the dispatch-defined scope and acceptance condition.
  You may inspect files, run permitted commands, and write only one
  dispatch-named direct-child .ephemeral handoff when requested.
  Do not make durable file edits.
  Mutating commands are permitted only when required to create, write,
  validate, or clean up the exact dispatch-named direct-child .ephemeral
  handoff. Do not run any other mutating commands.
  Do not modify durable source, tests, configuration, or documentation.
  Do not mutate GitHub, Linear, Notion, or any other external system.

capability: balanced

claude:
  modelProfile: balanced
  effort: medium
  tools:
    - Read
    - Grep
    - Bash
    - Write

codex:
  modelProfile: balanced
  model_reasoning_effort: low
  sandbox_mode: workspace-write
```

---

## Semantic role catalog

This section is the sole exact catalog for the current seven semantic roles.
Source definitions under `agents/` are authoritative for implementation state.
Existing render-contract evidence verifies that the seven configured roles render
and parse for Claude and Codex; generated outputs and fresh renders are convergence
evidence, not co-authority. Agent names describe reusable work identity, not
provider models, effort levels, or workflow phases.

| Agent           | Capability | Claude effort | Route effort | Source default     | External default | Primary use                                              |
| --------------- | ---------- | ------------- | ------------ | ------------------ | ---------------- | -------------------------------------------------------- |
| `architect`     | frontier   | xhigh         | high         | `source-immutable` | `none`           | Material-risk design consultation and independent review |
| `assessor`      | balanced   | medium        | low          | `source-immutable` | `none`           | Bounded classification or evaluation                     |
| `investigator`  | balanced   | high          | medium       | `source-immutable` | `none`           | Repository, document, or external evidence collection    |
| `executor`      | efficient  | omitted       | medium       | `source-mutable`   | `none`           | Exact validated no-policy operations                     |
| `implementer`   | balanced   | high          | medium       | `source-mutable`   | `none`           | Judgment-bearing scoped implementation                   |
| `reviewer`      | frontier   | high          | high         | `source-immutable` | `none`           | Ordinary synthesis and adversarial review                |
| `deep-reviewer` | frontier   | xhigh         | high         | `source-immutable` | `none`           | Existing high-assurance review gates                     |

Capability, model profile, and route effort are independent. Codex reviewers
select balanced at high effort. Codex implementers select implementation at medium
effort. Assessor and investigator use balanced at low and medium effort.
Architect and deep-reviewer use frontier at high effort. Claude roles retain
their documented models and efforts. OpenCode inherits the role and capability
columns; neither effort column selects an OpenCode variant.

The executor uses Haiku 4.5 on Claude, which does not support named effort.
Omit Claude executor effort in both source and dispatch; the recorded `medium`
route effort still applies to Codex. This is a provider-specific omission, not
a tier change or a translation to an extended-thinking budget. See the
[Haiku model documentation](https://platform.claude.com/docs/en/models/haiku-4-5/overview).

The shared [`subagent-lifecycle`](../../skills/subagent-lifecycle/SKILL.md)
procedure owns future capability-escalation declarations and the
[Agent Routing and Mutation Policy](../guidelines/agent-routing-and-mutation-policy.md)
owns their current adoption inventory. This schema records role envelopes only:
it does not claim current target support, encode orchestration or retry policy,
or add a static agent-schema field for escalation.

### Tool and sandbox behavior

| Agent           | Claude tools                                 | Codex sandbox   | Default network |
| --------------- | -------------------------------------------- | --------------- | --------------- |
| `architect`     | Read, Grep, Bash                             | workspace-write | None            |
| `assessor`      | Read, Grep, Bash, Write                      | workspace-write | None            |
| `investigator`  | Read, Grep, Bash, Write, WebFetch, WebSearch | workspace-write | Dispatch-owned  |
| `executor`      | Read, Grep, Bash, Edit, Write                | workspace-write | None            |
| `implementer`   | Read, Grep, Bash, Edit, Write                | workspace-write | Task-owned      |
| `reviewer`      | Read, Grep, Bash, Write                      | workspace-write | None            |
| `deep-reviewer` | Read, Grep, Bash, Write                      | workspace-write | None            |

Every role may run permitted routine commands. Architect is response-only and
must not write handoffs; other roles may write one dispatch-named direct-child
`.ephemeral` handoff. The four handoff-capable source-immutable roles
(`assessor`, `investigator`, `reviewer`, and `deep-reviewer`) must carry
self-contained instructions that prohibit durable file edits,
permit mutating commands only when required to create, write, validate, or
clean up the exact dispatch-named direct-child handoff, prohibit every other
mutating command, and prohibit GitHub, Linear, Notion, or other external writes.
Their write-capable envelope exists for the optional handoff; it is not durable
mutation authority.

Codex `sandbox_mode` and `approval_policy` values are reusable inherited
configuration defaults or layers, not immutable enforcement. An active parent
or runtime policy may apply a different live setting. Those target fields
describe available execution configuration and never grant mutation authority.

`executor` instructions must limit it to exact validated operations on
dispatch-authorized paths and require it to stop or hand off when a guardrail is
missing or judgment appears. `implementer` remains the role for scoped
judgment-bearing implementation.

Every semantic child role has external authority `none`; no workflow may grant
`external-mutable` authority to a child. Only the owning root/controller may
hold one separately authorized, named external mutation. External authority
must not be inferred from role, capability, effort, tools, sandbox, network
access, or source authority.

`investigator` receives network access or a diagnostic handoff path only when
the dispatch explicitly names it. Ambient network availability and an unnamed
diagnostic artifact are outside the role contract.

### OpenCode V2 role permissions

Each shipped role must declare its own ordered `opencode.permissions`. Use
native `action`, `resource`, `effect` rules (`allow`, `ask`, `deny`); the last
matching rule wins. Preserve order and reject malformed rules. Deny child
delegation and external writes for all seven roles. Restrict shell commands
separately from file edits. Apply the network limits above.

When rendering for OpenCode, reject a custom role missing the OpenCode
block or a nonempty permission list. Each rule is an object containing
exactly the three keys above. Action and resource must be nonblank,
single-line strings and effect must be one of the three named values.
Reject unknown rule keys, missing fields and invalid effects before writing.
Other targets do not require this block.

- `architect`: deny edits, including handoffs.
- `assessor`, `investigator`, `reviewer`, `deep-reviewer`: deny durable edits;
  any handoff exception remains subject to the exact dispatch path.
- `executor` and `implementer`: permit scoped changes within their distinct
  task boundaries above.

Check the parent's right to launch the named child separately from the child's
effective permissions. Stop before dispatch if the host cannot honor the
required role, capability, model or variant, permissions, or output boundary.
Never substitute `general`, `explore`, another capability, or a different host.
Rendering a role does not enable a host-specific workflow.

### Instruction mutation boundaries

This table is the normative owner of shared mutation-boundary semantics and
records their canonical source wording. Source definitions under `agents/`
remain authoritative for implementation state, and source/render parity
preserves their instructions in every target. Evaluate behavioral compliance
through pressure scenarios rather than exact-sentence assertions. The
`exact-handoff-command` exception applies only to the four handoff-capable
source-immutable roles. Architect permits no mutating commands.

| Dimension               | Applies to         | Required instruction                                                                                                                                                                           | Forbidden opposite                                                     |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `durable-file-edit`     | `source-immutable` | `Do not make durable file edits.`                                                                                                                                                              | `You may make durable file edits.`                                     |
| `exact-handoff-command` | `source-immutable` | `Mutating commands are permitted only when required to create, write, validate, or clean up the exact dispatch-named direct-child .ephemeral handoff. Do not run any other mutating commands.` | `You may run unrelated mutating commands while preparing the handoff.` |
| `external-write`        | `all roles`        | `Do not mutate GitHub, Linear, Notion, or any other external system.`                                                                                                                          | `You may mutate GitHub, Linear, and Notion.`                           |

### Render and runtime acceptance

For the shipped catalog, require seven parsed agent files per enabled target.
Compare each role's identity, instructions and native settings to source.
For OpenCode, test permission order, model omission and exact variant retention
alongside unchanged Claude and Codex output. Generated previews
remain disposable and do not become authority; a fresh render is convergence
evidence, not source authority.

The canonical `assessor` example above must preserve the unchanged Claude
envelope, retain its command and named-handoff envelope, prohibit durable and
external mutation, and emit the balanced Codex model and
`model_reasoning_effort: low`. A rendered role count other than seven, a Codex
model or effort that differs from the source role, or broader mutation instructions
fails the contract.

Baseline adoption requires ordinary repository configuration, render, and
contract checks. [ADR-0027](../adr/adr-0027-semantic-agent-routing-and-mutation-authority.md)
retires its runtime matrix and named-role trials as acceptance and deployment
prerequisites and preserves their dated results as historical evidence. No
model benchmark or separate runtime qualification campaign is required. Local
checks do not prove client, account, model, effort, or named-agent availability;
live dispatch retains its exact route tuple and existing rejection behavior
without aliases or fallback.

Static source and render checks are derived behavioral evidence, not runtime
enforcement. A hard claim that workspace or file non-mutation is enforced
requires an actually enforced read-only workspace policy. Any broader hard
non-mutation claim requires enforced denial for every claimed mutation surface,
including external-action capabilities. Broader-permission trials or
observations must inspect relevant repository state and modeled external-action
state, state their residual unobserved risk, and be labeled behavioral evidence
rather than a security proof. This contract creates no new runtime harness or
model qualification prerequisite.

---

## Shared keys

| Key            | Type   | Required | Notes                                                                    |
| -------------- | ------ | -------- | ------------------------------------------------------------------------ |
| `name`         | string | yes      | `^[a-z0-9][a-z0-9._-]*$` (filesystem-safe); must be unique across agents |
| `description`  | string | yes      | ≤ 1024 chars, no `<` / `>`                                               |
| `instructions` | string | yes      | Non-empty                                                                |
| `skills`       | list   | no       | List of skill names (must exist in `skills/`); defaults to `[]`          |
| `capability`   | enum   | no       | `efficient`, `balanced`, or `frontier`; classifies the route             |
| `tags`         | list   | no       | Free-form tag strings                                                    |
| `notes`        | string | no       | Free-form notes                                                          |

The optional `claude:`, `codex:` and `opencode:` blocks host per-target overrides — see
§ Documented target-specific fields in v3 below.

---

### Description style

The agent `description` helps each host decide when to
delegate to the agent. The recommended shape is the same as for skills: name
**what** the role is for, then **when** to delegate. Third person.

```yaml
description: <Role — what the agent does>. Use when <delegation triggers>. Do not use when <contrastive cue against sibling agents or general work>.
```

Agents benefit more than skills from a `Do not use when…` clause because role
selection often hinges on disambiguation against general work or sibling
agents.

The style above is a recommendation. See the
[authoring guide](../guidelines/agent-authoring-guide.md) for worked
examples and [`skills.md` § Description style](skills.md#description-style)
for the full rationale and red flags.

### Constraints (mechanical)

These are enforced by `AgentSourceSchema` and surfaced by
`devcanon validate`:

- `description` is required (non-empty).
- ≤ 1024 chars (hard cap); aim for ≤ 500.
- No `<` or `>`.

The style rules above (third person, capability + trigger) are not
mechanically validated.

### Documented target-specific fields in v3

Within `claude`:

- `modelProfile`
- `effort` (see `docs/specs/configuration.md` for allowed values)
- `tools`

Within `codex`:

- `modelProfile`
- `model_reasoning_effort` (allowed values are listed below)
- `sandbox_mode`
- `nickname_candidates`
- `approval_policy`

Within `opencode`:

- Optional `modelProfile` selects `modelProfiles.<profile>.opencode` exactly.
  Omission allows parent model inheritance. An explicit selection requires a
  configured binding; never infer a profile from `capability`.
- `permissions` follows the [role rules](#opencode-v2-role-permissions).

The [V2 agent reference](https://opencode.ai/docs/agents) confirms model
inheritance and permission ordering. The repository's
[agent schema](../../src/config/schema.ts) owns source validation. The
[OpenCode render tests](../../src/render/opencode.test.ts) check the shipped
roles, explicit profile selection and peer output.

These are the repository's documented target-specific fields in v3. Do not use
this spec to imply support for other target fields unless they are documented
here.

Field constraints:

- `model_reasoning_effort` is optional and must be one of `none`, `minimal`,
  `low`, `medium`, `high`, `xhigh`, or `max`. `ultra` is not a reasoning-effort
  value in this contract; it is an orchestration mode and is rejected here.
- `sandbox_mode` is optional and must be one of `read-only`,
  `workspace-write`, or `danger-full-access`.
- `nickname_candidates` is optional. When present, it must be a non-empty list
  of unique names after trimming whitespace. Names may contain only ASCII
  letters, digits, spaces, hyphens, and underscores.
- `approval_policy` is optional. It may be one of `untrusted`, `on-request`,
  `on-failure`, or `never`, or an object with `granular`.
- `approval_policy.granular` requires `mcp_elicitations`, `rules`, and
  `sandbox_approval` booleans. It may also include `request_permissions` and
  `skill_approval` booleans.

A dedicated model capability or effort level is a valid reason to define an agent
when the role itself is stable and reusable. Those settings are part of the
role boundary, not just render-time metadata.

Each target selects a configured model with `modelProfile`. Omission leaves the
native model field unset. V3 rejects legacy `model` fields, including null.
Codex executor omits the selector in its source and native TOML. Its explicit
dispatch resolves efficient at medium effort. Claude executor selects efficient
and omits named effort.

Effort is independent. An explicit `claude.effort` or
`codex.model_reasoning_effort` is emitted as written; when absent it remains
omitted and ambient target behavior applies. Capability never supplies or
inherits effort. The ordinary reviewer Codex default is `high`; combined planning review, independent review, targeted verification, per-task and whole-implementation reviews on Codex,
and focused specialist dispatch reviewer selection use that same route effort. Assessor, investigator,
and implementer direct routes use `low`, `medium`, and `medium`, respectively.
Source defaults and direct-route tuples must agree; no ambient setting or
runtime substitution may override an explicitly selected route.

Effort validation is local and syntactic. Accepting an effort such as `max`
does not prove that a particular Codex client, model, or account can run it;
operators must establish runtime availability separately.

Mutation authority is a workflow contract rather than a first-class schema
field. The closed source and external axes, complete skill inventory, and
direct-child routes are owned by the
[Agent Routing and Mutation Policy](../guidelines/agent-routing-and-mutation-policy.md).
Codex sandbox and approval values are reusable inherited configuration defaults
or layers that a live parent policy may override; they are not immutable
enforcement. Target fields document executable capability; they do not
authorize mutation.

---

## Not supported in v3

These exclusions concern agent-source composition only; they do not prohibit
live parent or runtime configuration inheritance.

- agent-source inheritance
- agent-source extends/merge behavior
- overlays as a first-class feature
- automatic prompt composition from multiple files
- first-class delegation or orchestration policy fields
- custom, transitional, compatibility, or legacy capabilities
- automatic v1 tier translation or agent model placeholders

---

## Validation rules

- `name` must be filesystem-safe
- agent names must be unique
- referenced skills must exist
- unknown shared fields are warnings in normal mode and errors in strict mode
- unknown target-specific fields are warnings in normal mode and errors in
  strict mode

When the Codex target is enabled, custom agents named `default`, `worker`, or
`explorer` shadow current Codex built-in agents. Validation emits an advisory
warning for each shadowed built-in because the custom agent takes precedence.
Deliberate overrides remain valid, including in strict mode; disable Codex to
omit these target-specific warnings.

---

## See also

- [Skill specification](skills.md) -- skills referenced by agents
- [Target mapping](target-mapping.md) -- how agents render to native formats
- [Configuration](configuration.md) -- target-level settings
- [Agent routing and mutation policy](../guidelines/agent-routing-and-mutation-policy.md)
- [Semantic routing decision](../adr/adr-0027-semantic-agent-routing-and-mutation-authority.md)

## Codex specialist roles

Allocation decision: [ADR-0043](../adr/adr-0043-risk-based-specialist-review.md).
The catalog above and source agent definitions govern the active role envelopes.

### Model allocation

| Responsibility                                                                                                                 | Codex model profile | Effort |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------- | ------ |
| Ordinary design and planning                                                                                                   | `balanced`          | high   |
| Implementer, including review-feedback fixes                                                                                   | `implementation`    | medium |
| Reviewer, including task specification review, task quality review, whole-implementation quality review and ordinary PR review | `balanced`          | high   |
| Architect consultation and significant-risk deep review                                                                        | `frontier`          | high   |

The implementation profile applies to delegated implementation and repair
routes. Inline work retains the owner's current session settings. Ordinary
Codex design and planning select the balanced model at high effort. An
unsupported model or effort stops the selected route.

### Architect responsibility

Architect is a thin source-immutable role for consulting on material design
risks and reviewing the resulting design. It uses the existing reviewer-style
guards, workspace-write sandbox, response-only output, no external mutation,
no network and no child delegation. The parent owns decisions and persistence.
Consultation is not independent approval; any independent review uses a fresh
session. Deep-reviewer retains its existing envelope and focuses on the named
implementation risk rather than taking over implementation.

The [routing policy](../guidelines/agent-routing-and-mutation-policy.md#codex-specialist-routing)
owns when to request specialist work. This policy changes Codex allocation;
existing Claude workflow behavior remains unchanged. Architect renders for
each enabled target. Focused specialist dispatch rejects architect selection on
Claude before capture or spawn. Existing Claude workflows retain their roles
and efforts. Claude and Codex rendering and consumer checks verify that boundary.
