# Skill Specification

---

## Required structure

Each skill is a directory under `skills/` and must contain:

- `SKILL.md` with YAML frontmatter + Markdown body.

---

## Frontmatter schema

Frontmatter is `.strict()` — unknown top-level keys are rejected.
Three optional top-level keys (`claude`, `codex`, `codex_sidecar`)
host target-specific overrides; the rest are shared.

### Shared keys

| Key             | Type           | Required | Notes                                            |
| --------------- | -------------- | -------- | ------------------------------------------------ |
| `name`          | string         | yes      | `^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`, 2-64 chars  |
| `description`   | string         | yes      | ≤ 1024 chars, no `<` / `>`                       |
| `requires`      | string list    | no       | Unique required sibling skill names; source-only |
| `allowed-tools` | string or list | no       | Non-empty space-separated string or YAML list    |

`requires` declares the sibling skills an ordinary skill needs in any supported
workflow branch, including a required read from an owned support reference.
Absent and empty declarations both mean no requirements. Each member uses the
`name` grammar and members must be unique. Optional suggestions, examples,
historical mentions, and navigation links do not belong in `requires`.

The declaration is validated against the loaded source-skill set. Loaded-input
rendering validates it again against the actual selected skills for each enabled
target before generated-output writes or cleanup. `validatedSkills` remains the
broader agent-reference universe and does not satisfy a selected skill's
requirements. Chains, cycles, and self references are valid when every direct
name is present. The renderer neither resolves, selects, installs, nor fetches
required skills, and `requires` is not emitted in any target's native
frontmatter or Codex sidecar.

### Optional per-target override blocks

`claude:` accepts Claude-specific frontmatter fields (`model`,
`effort`, `when_to_use`, `argument-hint`, `arguments`,
`disable-model-invocation`, `user-invocable`, `context`, `agent`,
`paths`, `shell`). Strict — unknown keys are rejected.

`codex:` accepts Codex-whitelisted fields (`license`, `metadata`).
Strict.

Placeholder substitution inside override blocks is applied to
top-level string values only. Nested values (for example
`codex.metadata.*`) pass through unchanged.

### OpenCode V2 skills

Emit shared `name` and `description` as YAML frontmatter and the rendered
Markdown body. Omit `allowed-tools`, target overrides, `requires` and Codex
sidecars. The directory supplies the case-sensitive skill ID. Keep support
files beside the declaration and preserve relative sibling links such as
`../issue-priming-workflow/SKILL.md#inputs` and `../<id>/references/...`.
Resolve paths from the referring file. Load required siblings by exact ID and
read required support files explicitly. Stop the affected route if a required
skill or file is missing, inaccessible or resolves to an incompatible copy.

The [V2 skill reference](https://opencode.ai/docs/skills) confirms path-based
IDs, discovery precedence and explicit loading. Verify rendered bundles
against [the shipped sibling links](../../skills/linear-issue-priming/SKILL.md);
OpenCode coverage in the [render pipeline](../../src/render/pipeline.ts)
must include a missing sibling before writes and an intact support link.

### Codex sidecar

`codex_sidecar:` is a top-level block. When present in the source,
the renderer emits it for the Codex target only as a separate YAML
file at `generated/codex/skills/<name>/agents/openai.yaml`. It is
not inlined into the Codex `SKILL.md`. Supports `interface.*`,
`policy.*`, `dependencies.*`, each strict.

When `targets.codex.skillDisplayNameSuffix` is configured, the Codex renderer
ensures the generated sidecar has an `interface.display_name` with the suffix
appended. If the source does not provide a display name, the renderer derives a
readable label from the skill `name` before appending the suffix. This display
suffix is Codex UI-only and does not change skill `name`, `description`, or
Claude output.

Supported sidecar fields:

| Block          | Fields                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------ |
| `interface`    | `display_name`, `short_description`, `icon_small`, `icon_large`, `brand_color`, `default_prompt` |
| `policy`       | `allow_implicit_invocation`                                                                      |
| `dependencies` | `tools`                                                                                          |

---

## Description style

Each target receives the same `description` for skill discovery. Follow the
shared authoring conventions:

- Anthropic's official skill-authoring guide and `anthropics/skills`
  repo prescribe **what + when**.
- Codex's `skill-creator` skill prescribes the same: "Include both
  what the Skill does and specific triggers/contexts for when to
  use it."

**Rule:** name the capability, then name the trigger. Third person.

- **What** — a third-person declarative clause naming what the
  skill does. The reader should know what kind of work the skill
  is for from the first sentence.
- **When** — explicit triggers led by "Use when…": situations,
  artifacts, user phrases, error symptoms.
- **Distinguishing detail** when sibling skills exist — add a
  "Do not use when…" or contrastive cue. Distinct names alone
  are not enough once the catalog grows.

**Do not** encode procedural detail (step counts, ordered stage
names, decision branches). The description is pre-loaded
unconditionally; a procedural one-liner can substitute for the
body and cause the model to skip nuance the body owns. Describe
capability and trigger, not the process.

### Examples

```yaml
# ❌ Trigger-only — omits the "what", can't disambiguate from siblings
description: Use when reviewing code on a local branch before creating a PR.

# ❌ Procedural summary — encodes the workflow into the description
description: Reviews a branch by running spec-compliance review then code-quality review.

# ✅ What + when, no procedure
description: Multi-agent code review of a local branch's commits against a base ref. Use when reviewing a branch before creating a PR or when the user asks to review changes without a GitHub PR.
```

```yaml
# ❌ Procedural summary
description: Use when implementing — dispatches a subagent per task and conditionally routes reviewers between tasks.

# ✅ What + when
description: Executes an implementation plan by dispatching a fresh subagent per independent task. Use when running a written plan whose tasks have no shared state.
```

### Red flags

A description that contains any of these has leaked the procedure
into the description and should be rewritten:

- A count: "two reviews", "three stages", "five steps".
- An ordered sequence: "first… then…", "before X, after Y".
- A branching word: "when X do Y, otherwise Z".
- First or second person: "I", "you", "we", "our".

### Constraints (mechanical)

These are enforced by `SkillSourceSchema` and surfaced by
`devcanon validate`:

- `description` is required (non-empty).
- ≤ 1024 chars (hard cap); aim for ≤ 500.
- No `<` or `>`.

The style rules above (third person, capability + trigger, no
procedural detail) are not mechanically validated — see § Red flags
for the rewrite triggers.

---

## Placeholders

These placeholder forms resolve at render time against
glossaries in `devcanon.config.yaml`:

- `{{model:<profile>}}` against `modelProfiles` (for example,
  `{{model:frontier}}`).
- `{{model-codex:<profile>}}` against the Codex member of
  `modelProfiles` for prose that feeds an explicit Codex execution
  primitive, regardless of the rendered artifact target.
- `{{model-opencode:<profile>}}` likewise selects the complete OpenCode
  binding for explicit OpenCode execution, including any `#variant`.
- `{{tool:<key>}}` against `toolNames` (e.g.
  `{{tool:task-tracker}}`).
- `{{file:<key>}}` against `fileArtifacts` (e.g.
  `{{file:project-instructions}}`).

Generic placeholders select the artifact target's glossary member. Explicit
model placeholders select the named host even in another target's artifact.
Require the selected member for each active reference; fail with the source
path, host and missing key before writes. Never substitute a different host
or infer execution support from successful substitution.

Escape with a leading backslash: `\{{model:frontier}}`,
`\{{model-codex:frontier}}`, `\{{model-opencode:frontier}}`,
`\{{tool:task-tracker}}`, `\{{file:project-instructions}}`.
Placeholders inside Markdown block code, including fenced and indented block
code, are not substituted. Ordinary prose and other non-block-code Markdown
remain active. The exact syntax classification and source-preservation boundary
is owned by [Markdown parsing behavior](markdown-parsing.md); this specification
continues to own placeholder forms, resolution, escaping, and diagnostics.

Other namespaces are rejected at render time. Model and glossary-key errors
have distinct diagnostics:

- Malformed or unknown active model profiles fail with the supported profile
  list. A known profile without a selected host binding fails separately.
- Captured `tool` and `file` keys are checked against
  `^[a-z0-9][a-z0-9-]*$`. A key such as `{{tool:taskTracker}}` raises an
  "invalid placeholder key" error before glossary lookup. If the relevant
  glossary is absent, the error says `toolNames` or `fileArtifacts` is not
  configured. If the glossary exists but lacks a well-formed key, the error is
  `unknown tool key` or `unknown file key`.

The shared runtime matcher remains permissive enough to capture and diagnose
these invalid forms rather than silently leaving them unresolved.

---

## Shared prose conventions

- Use `{{model:efficient}}`, `{{model:balanced}}`, and
  `{{model:frontier}}` for model profile references in shared
  skill bodies.
- Reserve `model-codex` and `model-opencode` for explicit execution on the
  named host. Stop unsupported routes before dispatch.
- Use `{{tool:<key>}}` and `{{file:<key>}}` for tool and
  artifact names whose spelling differs across targets. Example:
  `{{tool:task-tracker}}` instead of literal `TodoWrite`;
  `{{file:project-instructions}}` instead of literal `CLAUDE.md`.
- Prefer neutral worktree and path language in shared prose.
  Avoid hard-coded product-specific home paths.
- Describe delegation, review, and skill invocation by intent
  rather than product-specific API spellings.

In `validate`, drift diagnostics cover configured model IDs, tool names,
artifact files, and target-specific path segments in
shared prose. The model token list is auto-derived from `modelProfiles`,
`toolNames`, and `fileArtifacts`; configured values become drift tokens
automatically. The path check additionally flags `.claude/`,
`.codex/`, `.agents/`, `.opencode/` and `.config/opencode/`. Diagnostics are reported as warnings
in normal mode and as validation failures in `validate --strict`.

`validate` also reports an advisory prompt-size diagnostic for
unusually large `SKILL.md` files. It counts the raw `SKILL.md`
source with the `o200k_base` GPT tokenizer. Skill authors should
target roughly `1,500`-`3,500` estimated GPT tokens, keep the main
`SKILL.md` under `500` lines, and treat about `5,000` estimated GPT
tokens as the soft upper bound. `validate` warns when the estimate is
greater than `5,000` tokens or when the file reaches `500` lines. The
warning includes the estimated token count, UTF-8 byte count, line
count, encoding name, target range, and soft upper bound.

Critical instructions, safety rules, and output contracts should appear
before token `5,000`; later content should be non-critical supporting
material that can safely move into `references/`, `examples/`,
`assets/`, or `scripts/`.

Prompt-size counts are estimates for authoring feedback. They are
not billing-accurate, provider-neutral, or guaranteed to match the
final prompt after target rendering, host-side wrappers, hidden
payloads, or provider-specific tokenizers are applied. This diagnostic
is warning-only in the first implementation, including under
`validate --strict`; strict enforcement and baseline mechanics are
deferred until explicitly designed and implemented.

---

## Optional content

A skill may also contain:

- `assets/`
- `examples/`
- `references/`
- `scripts/`

These subdirectories are mirrored per target into
`generated/<target>/skills/<name>/`, subject to the generated shell-byte
invariant below.

Within a mirrored `scripts/` tree, generated regular files whose names end in
`.sh` normalize CRLF pairs to LF. This generated-artifact guarantee applies to
both ordinary skills and the passive `devcanon-runtime` payload. It preserves
non-shell bytes and executable modes, skips symbolic links, and does not
normalize shell files outside packaged `scripts/` trees or lone carriage
returns. Rendered content hashes use these same generated shell bytes.

Keep `SKILL.md` focused on the always-loaded instructions needed to
route and execute the skill. Move non-eager material into the optional
subdirectories: worked examples into `examples/`, supporting rationale
or long references into `references/`, binary or visual inputs into
`assets/`, and deterministic mechanics into `scripts/`. Branch-specific
policy and other project-local detail should usually live in
`references/` or in the owning project documentation rather than in the
always-loaded skill prompt.

For ordinary declaration-bearing skills, only `SKILL.md` and these four
subdirectories are part of the installed bundle. Any other non-hidden top-level
file or directory is flagged by `validate` (and rejected under
`validate --strict`). Unknown support directories are not rendered or mirrored
into generated skills. Hidden entries (e.g. `.DS_Store` or `.cache/`) are
ignored.

The managed passive `devcanon-runtime` bundle is the explicit non-declaration
exception: it has no `SKILL.md` and instead contains validated top-level
`config/` and `scripts/` trees. Its exact payload is owned by the
[Passive Runtime Contract](passive-runtime.md), while managed transport is
owned by [Install and sync](install-and-sync.md); neither belongs to the
ordinary-skill allowlist.
[ADR-0035](../adr/adr-0035-installed-runtime-configuration-discovery.md) owns
only the runtime-catalog schema, semantic contents, projection inputs, and
configuration-selection partition within that composed payload; the
passive-runtime spec owns physical custody and overwrite policy.

---

## Validation rules

- Skill directory name must be filesystem-safe.
- `SKILL.md` must exist.
- Frontmatter must parse and match `SkillSourceSchema`.
- Frontmatter `name` must match the stricter skill-name regex above and equal
  the directory name.
- Skill names must be unique.
- Every active `{{X:Y}}` placeholder must use `X` ∈ {`model`,
  `model-codex`, `model-opencode`, `tool`, `file`}. Model profile names are
  `efficient`, `balanced`, `frontier`, or `implementation`. The `implementation`
  profile supports Codex and an explicitly configured OpenCode binding; it
  adds no capability and has no Claude binding. Tool and file keys must exist in the
  corresponding glossary.
- All model placeholders use exact profile names. `toolNames` and
  `fileArtifacts` keys match `^[a-z0-9][a-z0-9-]*$` (lowercase, digits,
  hyphens; e.g. `task-tracker`, `project-instructions`).
- Former model tokens, malformed active model tokens, and unknown model
  profiles fail validation with the exact source `SKILL.md` path and
  guidance naming the supported profile tokens and `modelProfiles`.
- The backslash escape and block-code exemption are unchanged. Escaped or
  block-code historical examples remain literal and are not migration
  failures. [Markdown parsing behavior](markdown-parsing.md) owns the syntax
  classification used by this exemption.
- Broken internal symlinks are errors.
- `SKILL.md` files estimated above `5,000` GPT tokens using
  `o200k_base`, or at least `500` lines long, emit an advisory
  prompt-size warning with estimated tokens, bytes, and lines. The
  authoring target is `1,500`-`3,500` estimated GPT tokens. This
  warning is not promoted to an error by `--strict`; strict enforcement
  and baseline mechanics are not implemented.
- For ordinary declaration-bearing skills, top-level entries other than
  `SKILL.md` and the four optional subdirs (`assets/`, `examples/`,
  `references/`, `scripts/`) are flagged: stray files and unknown non-hidden
  support directories emit warnings (errors under `--strict`). Hidden entries
  are not flagged. `devcanon-runtime` is the validated non-declaration
  exception above.

---

## Install behavior

Per-target rendered outputs live under:

- `generated/claude/skills/<name>/`
- `generated/codex/skills/<name>/`
- `generated/opencode/skills/<name>/`

At install time they are linked or copied to:

- Claude: `~/.claude/skills/<name>/`
- Codex: `~/.agents/skills/<name>/`
- OpenCode: `~/.config/opencode/skills/<name>/` by default

Each target is treated as a separate install target.

---

## Example

```markdown
---
name: example-skill
description: Use when X. Triggers on Y.
allowed-tools: Bash Read Grep

claude:
  model: "{{model:frontier}}"
  effort: high

codex:
  license: MIT
  metadata:
    short-description: "Short blurb for Codex UI"

codex_sidecar:
  interface:
    display_name: Example Skill
    brand_color: "#00ccff"
  policy:
    allow_implicit_invocation: true
---

# Example

Use {{model:frontier}} for synthesis, then {{model:efficient}} for cleanup.
```

---

## Shipped examples

The synthetic example above shows the full shape. These shipped skills show
when each block is actually useful:

- `skills/issue-priming-workflow/SKILL.md` uses a Claude model placeholder
  because its
  workflow orchestrates gate, research, planning, and execution. The
  `skills/github-issue-priming/SKILL.md` and
  `skills/linear-issue-priming/SKILL.md` entrypoints that hand off to it
  also pin the same capability so the source-specific fetch and routing run on
  the same model class.
- `skills/github-issue-priming/SKILL.md` and
  `skills/linear-issue-priming/SKILL.md` use
  `codex.metadata.short-description` in rendered Codex frontmatter and
  `codex_sidecar.interface` in the emitted Codex sidecar.
- `skills/pr-review/SKILL.md` uses `codex_sidecar.interface` without a
  `codex:` block because it benefits from a Codex UI label/description without
  needing extra Codex frontmatter overrides.

```yaml
claude:
  model: "{{model:frontier}}"

codex:
  license: MIT
  metadata:
    short-description: Adaptively prepare or implement a GitHub issue

codex_sidecar:
  interface:
    display_name: GitHub Issue Priming
    short_description: Adaptively prepare or implement a GitHub issue
    brand_color: "#24292f"
```

```yaml
codex_sidecar:
  interface:
    display_name: PR Review
    short_description: Run a multi-agent review of a GitHub pull request
    brand_color: "#0969da"
```

---

## See also

- [Agent source schema](agents.md) — agents reference skills
- [Install and sync](install-and-sync.md) — how skills are installed
- [Target mapping](target-mapping.md) — skill install paths per target
- [ADR-0005](../adr/adr-0005-per-target-skill-rendering.md) — decision record
