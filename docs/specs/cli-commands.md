# CLI Commands

---

## Repository CLI setup

`pnpm run setup:cli` invokes `build:runtime` once, then globally registers the
authoritative checkout as `devcanon`. That build compiles the CLI and prepares
its source runtime together. Run it from the checkout root after
dependencies are installed. It is not a `devcanon` application subcommand and
does not render or install managed outputs.

Before this operation, the platform's global executable directory must be on
`PATH`. On macOS, Linux, and WSL, this is pnpm's user-global bin directory; if
pnpm reports it missing, the operator runs `pnpm setup` and follows its
shell-reload guidance. On native Windows, including PowerShell, cmd, and Git
Bash, npm's global prefix must be on `PATH`, and `setup:cli` uses npm for global
registration. DevCanon does not modify `PATH`.

The package manifest owns the exact script, the required Node.js version
(`>=24.0.0`), and the pinned package manager (`pnpm@10.33.0`). The registered
CLI points at the checkout, so operators must retain that checkout at a stable
path as the source library and default configuration root.

The current setup and its focused integration verification support macOS,
Linux, and Windows.

The current setup includes the prebuilt runtime provider boundary. Before
registration, `setup:cli` must
build and verify the explicitly selected `source-build` runtime artifact. A
missing, stale, or corrupt artifact must stop setup before registration and
direct the operator to `pnpm run build:runtime`.

The npm `bin` entrypoint instead injects the
`package` provider. The common compiled CLI accepts exactly one explicit
provider and does not infer it from the checkout, current directory, configured
path, or another filesystem artifact. A package artifact that cannot pass
verification is an incomplete or corrupt package; commands that consume or
verify the runtime provider stop and direct the operator to reinstall, while
source-independent `uninstall` remains available. Provider acceptance is
defined by the [Passive Runtime Contract](passive-runtime.md#provider-acceptance),
while
[Configuration](configuration.md#runtime-artifact-provider-selection) owns the
observable provider-selection boundary.

The `prepack` behavior is the sole package-production gate: it creates
and verifies the package provider's prebuilt runtime before `npm pack` collects
the package. PR-PKG-01 and PR-PKG-02 own its lifecycle and inventory.

---

## `init`

Initialize a new `devcanon` library.

```bash
devcanon init
```

Creates:

- config file
- source directories
- sample skill
- provider-backed `skills/devcanon-runtime/` passive runtime composition
- sample agent

Current composed-runtime behavior:

- fresh `init` performs
  [PR-LIFE-04](passive-runtime.md#lifecycle-and-repair-transitions) and produces
  the new-library payload under the central artifact-custody policy
- `init` is not a refresh command for an existing configured library; the
  explicit repair surface is `devcanon render`
- the resulting payload has the exact closed inventory in
  [Artifact custody](passive-runtime.md#artifact-custody), with neither
  `SKILL.md` nor a Codex invocation sidecar
- a scripts-only legacy runtime is not an accepted payload and is not upgraded
  or reconciled by `init`
- generated outputs remain disposable render results, not authoritative source
  files; the packed-tarball flow can run package-local `init` and then
  `validate` against the same explicit package provider

---

## `config path` and `config get`

Inspect the configuration selected for this command without rendering or
installing anything.

```bash
devcanon [--config <path>] [--json] [--strict] config path
devcanon [--config <path>] [--json] [--strict] config get <key>
```

`config path` prints only the selected absolute path in plain output. With
`--json`, it writes one JSON object with `path` and `source`, where `source` is
`explicit`, `environment`, `cwd`, or `bundled`.

`config get <key>` accepts dotted segments matching
`[A-Za-z0-9][A-Za-z0-9_-]*`; it rejects `__proto__`, `constructor`, and
`prototype` in every segment. It returns only scalar string, number, or boolean
values. Plain output prints string values directly and JSON-spells numbers and
booleans. With `--json`, it writes one JSON object with `path`, `source`, `key`,
and `value`. Containers and arrays, missing keys, unsafe key syntax, and
inherited-key paths are errors.

When no source configuration is selected, the command reads the packaged
`devcanon/runtime-config/v2` catalog. Its closed top-level object is
`{ schema, modelProfiles }`; `modelProfiles` remains owned by the
strict source schema rather than this command specification.

Selection, catalog-validation, and key errors use the CLI's ordinary error
output and exit non-zero; they do not emit a plain or JSON success value.

These commands select `--config`, then `DEVCANON_CONFIG`, then a current
directory `devcanon.config.yaml`, and finally the packaged runtime catalog only
when none of those source configurations is selected. A missing explicit or
environment path, an invalid selected source configuration, or an invalid
catalog fails closed; the command does not use a lower-precedence source or
fallback model. The full selection, catalog, and source-command boundary is
owned by [Configuration](configuration.md#runtime-configuration-discovery).

Commands operating on an existing library retain source-configuration discovery.
`init` independently creates configuration and does not discover or fall back.
No non-`config` command uses the packaged catalog as a fallback.

---

## `new skill <name>`

Create a new skill scaffold.

```bash
devcanon new skill pr-review
```

---

## `new agent <name>`

Create a new agent scaffold.

```bash
devcanon new agent reviewer
```

Scaffold behavior:

- writes top-level `capability: balanced`
- omits target model placeholders and target effort fields
- relies on the required version 3 `modelProfiles` catalog during render

---

## `validate`

Validate config, the current composed passive runtime,
declaration-bearing skills, and agents. The passive runtime bundle is not
included in the source-skill count.

```bash
devcanon validate
```

Current implemented behavior:

- after config validation, the explicit provider and composed passive runtime
  are validated separately
  before declaration-bearing source skills and is not included in the
  source-skill count
- versions 1 and 2 fail with a migration diagnostic; legacy model catalog keys
  fail with a `modelProfiles` replacement
  diagnostic before ordinary schema validation
- active skill model placeholders accept `efficient`, `balanced`, and
  `frontier`. `implementation` is also valid for Codex and explicitly bound
  OpenCode models. Check generic tokens against selected targets and
  host-qualified tokens against their named host. Invalid tokens fail with the source
  `SKILL.md` path and canonical migration guidance
- agent target `model` fields reject model placeholders and direct authors to
  target `modelProfile` selectors
- skill drift diagnostics are emitted as warnings in normal mode
- oversized `SKILL.md` prompt diagnostics are emitted as advisory warnings
  when the raw file is estimated above the `5,000` GPT-token soft upper
  bound with the `o200k_base` encoding or reaches `500` lines; the warning
  also reports UTF-8 bytes and lines
- stray top-level files and unknown non-hidden support directories inside skill
  folders are flagged with the same warn/strict promotion behavior; unknown
  support directories are not rendered or mirrored into generated skills;
  hidden entries are not flagged
- `validate --strict` promotes those warnings to validation failures
  except for the oversized `SKILL.md` prompt diagnostic, which remains
  warning-only in this first implementation
- the current skill drift checks cover configured model tokens and
  target-specific path segments in shared prose; configured profile model
  strings are included in the model drift set

Validation accepts the explicit provider and its prebuilt runtime artifact
after config validation,
then applies PR-ADAPT-01 before remaining passive-runtime validation,
composition, and declaration-bearing source skills. It remains read-only and
follows
[PR-LIFE-05](passive-runtime.md#lifecycle-and-repair-transitions): invalid
derived runtime state fails with `devcanon render` repair guidance. It also
applies that adapter classification without mutation: a recognized pristine
legacy pair receives `devcanon render` migration guidance, while mixed, missing,
modified, or unrecognized adapter state receives the explicit backup, diff,
and version-matched-pair adoption guidance.

For human output, `validate` groups skill warnings into a readable warning
report after the skill status line. The skill status line includes the number
of collected warnings, and the warning report includes an overall warning
count. Warning blocks identify the diagnostic kind, affected skill, whether the
diagnostic is advisory or strictable, relevant metrics when available, and
remediation guidance. This grouped report is presentation for humans, not a
stable parseable output contract and not a change to warning semantics.

With `--json`, `validate` keeps stdout reserved for the JSON payload and emits
collected skill warnings through the warning channel. The JSON payload keeps
the existing top-level `config`, `skills`, and `agents` fields and does not add
a diagnostics field.

Prompt-size token counts are authoring estimates, not billing-accurate
or cross-provider exact counts. They may differ from the final target
prompt after rendering, host wrappers, hidden payloads, or
provider-specific tokenizers. Skill authors should target `1,500`-`3,500`
estimated GPT tokens and keep critical instructions, safety rules, and
output contracts before token `5,000`. Configurable thresholds, strict
enforcement, and baseline mechanics are deferred and are not current
`validate` behavior.

---

## OpenCode V2 target selection

OpenCode uses the existing commands. `init` leaves it disabled. In a v3
[configuration](configuration.md#opencode-selection) with only `targets.opencode` enabled,
omitted Claude and Codex targets stay inactive. `validate` checks OpenCode
inputs and references locally; `list` still inventories library sources.

`render`, `sync`, `diff`, and `uninstall` accept `--target` with exactly one
of `claude`, `codex`, or `opencode`. Reject empty and unknown values. An
explicit `--target opencode` while absent or disabled fails with an enablement
diagnostic before any write, including recovery, backup, repair or cleanup.
`--force` cannot enable a target. With OpenCode enabled, reject an explicit
disabled peer as well, so an empty preview cannot trigger stale cleanup.
Without a filter, render, sync and diff
select all enabled targets. See [uninstall](#uninstall) for record selection.

Verify help, text and JSON where supported, disabled selection against an
invalid manifest, OpenCode alone and mixed targets, dry runs, drift exits and
targeted removal. The [selection tests](../../src/cli/commands/target.test.ts)
and [doctor tests](../../src/cli/commands/doctor.test.ts) cover local command
behavior. Verify actual discovery with the [live client check](../../scripts/check-opencode.mjs).

## `render`

Generate outputs into `generated/` without installing.

```bash
devcanon render
devcanon render --target <claude|codex|opencode>
```

`--target` limits generated outputs and stale-output cleanup to the selected
enabled target. OpenCode previews go under `generated/opencode/`.

Before writing previews, `render` reads the configured manifest without
recovering or changing it. Invalid state, a bound foreign record or a
configured-home mismatch stops the command before writes. Disabled OpenCode
homes remain passive under the [installation rules](install-and-sync.md).
Selected cleanup roots must be separate from managed installations and
other targets' linked files, even after changing `generatedDir`. An old
preview left by a copy installation does not reserve its previous location.

`render` accepts and validates the explicit provider artifact before it writes a composed
passive-runtime tree. Under
[PR-LIFE-06](passive-runtime.md#lifecycle-and-repair-transitions), `render` is
also the explicit repair path for missing, stale, or provider-mismatched
derived runtime state and reconciles the subtree through PR-LIFE-11 before
writing generated output. Before source or runtime mutation, it applies
PR-ADAPT-01. An eligible pair migrates under PR-ADAPT-02 and PR-ADAPT-03; every
other incompatible state fails with PR-ADAPT-01's manual backup, diff, pair
adoption, and rerun guidance. The command never removes or reinstalls the whole
`skills/devcanon-runtime/` bundle; PR-ART-05 remains independently reconcilable
through PR-LIFE-11. It never selects an artifact from filesystem hints or
builds an artifact as a fallback. Source-build verification failures direct
the operator to `pnpm run build:runtime`; package verification failures direct
the operator to reinstall. The migration, rendered payload, and manifest
identity are owned by the Passive Runtime Contract and
[Install and sync](install-and-sync.md#passive-runtime-composition-and-transport).

---

## `sync`

Render and install managed outputs.

```bash
devcanon sync
```

Supported options:

- `--target claude`
- `--target codex`
- `--target opencode`
- `--mode copy`
- `--mode symlink`
- `--dry-run`
- `--force`
- `--reconcile-manifest`

`--mode` supplies the requested install mode. `--mode symlink` cannot override
the Codex agent-role constraint: those roles materialize as copies. Codex
skills and all Claude and OpenCode outputs retain the requested mode. See
[Install and sync](install-and-sync.md) for effective-mode and migration
behavior.

`--reconcile-manifest` is available only to reconcile an unbound legacy
manifest that contains foreign records. It removes those foreign records from
the manifest only; it never deletes or rewrites their installed outputs. With
`--dry-run`, DevCanon previews the reconciliation and install plan without
writing or deleting anything.

A bound manifest whose configured-home boundary does not match fails before
rendering or mutation, and reconciliation cannot repurpose it. Bound manifests
with foreign records are rejected as well; use the original configured homes or
repair the manifest from a verified backup.

Manifest inspection is pure. Non-dry `sync` may explicitly recover invalid
manifest state only after an exact invalid-byte backup is verified, source
freshness is verified, and the invalid source is successfully unlinked. A clean
recovery warns with its exact verified allocated backup path and continues. A
cleanup-degraded recovery warns with the exact committed backup path, exits 1,
and performs no render, install, remove, no-op, or manifest save. Non-dry
`sync` exits 1 for source changed, lock unavailable, source unavailable or
unsafe, backup creation or verification failure (including suffix exhaustion),
and source retirement failure. Neither unrecovered nor cleanup-degraded state
produces a successful or no-op result or successful-backup wording.
For an unrecovered result, the primary category and cause remain authoritative.
When structured custody says a candidate remains, the error then names its
exact path and distinguishes unverifiable, retained-owned, and unmanaged
replacement custody; removed or never-created candidates receive no retained
artifact instruction. A pre-existing or retained recovery lock likewise names
the exact sibling-lock path and requires the operator to establish inactivity
before manual correction or removal. A lock already removed receives no lock
removal instruction. These ordered secondary actions do not replace the
primary failure, and every unrecovered result exits 1.
`sync` first inspects the manifest purely. An invalid `sync --dry-run` retains
that manifest-error precedence and exits before runtime validation. Every other
sync accepts and validates the
explicit prebuilt provider artifact and applies PR-ADAPT-01 before non-dry
recovery, normalization or binding, source/runtime composition, rendering, or
install mutation. Under PR-LIFE-07 and PR-LIFE-08, dry run previews an eligible
PR-ADAPT-02 pairwise migration and any required derived-subtree reconciliation
without mutation, while non-dry sync may perform that migration or reconcile
the subtree through PR-LIFE-11 before transport. Incompatible adapter states
fail before source or runtime mutation with PR-ADAPT-01's manual guidance.
Installed `sync` only verifies and transports the prebuilt artifact: it never
builds it or resolves ambient dependencies. These transitions are owned by the
[Passive Runtime Contract](passive-runtime.md#lifecycle-and-repair-transitions).

For a non-dry invalid manifest, explicit recovery disposition follows, and only
recovered-clean state may continue. Sync then
normalizes and classifies accepted state; applies ownership disposition and
foreign-record policy; reconciles authorized foreign records record-only;
partitions accepted records and selected outputs into active/passive scope; and
validates component-aware managed-path collisions before legacy binding or save,
writable render, plan construction, printing, execution, managed-output
mutation or removal, and the final manifest save. Equal or lexical
ancestor/descendant installed paths conflict for distinct tuples when either is
active; same tuples, `foo`/`foobar` prefix siblings, and passive-passive pairs
outside the request are allowed. Reconciled-away foreign records are excluded
from collision validation but their paths remain protected for that invocation.

---

## `uninstall`

Remove managed outputs recorded in the install manifest.

```bash
devcanon uninstall
```

Supported options:

- `--target claude`
- `--target codex`
- `--target opencode`
- `--dry-run`

Behavior:

- Manifest-driven: only paths recorded in `manifest.json` are removed.
- Source files under `skills/` and `agents/` are never touched.
- Uninstall is source-independent and does not validate the authored runtime
  root, provider artifact, or rendered passive runtime from the source library.
- `--target` limits removal to the selected target. The default follows
  [manifest selection](install-and-sync.md#uninstall).
- `--dry-run` previews the plan without filesystem or manifest writes.
- An accepted or recovered-clean empty manifest (or empty filtered set) prints
  `Nothing to remove.` and exits 0 unless the selection includes a bound
  OpenCode target. In that case a dry run prints the preview header with no
  removal rows. A real run backs up the manifest and releases the empty binding.
- Per-record failures are accumulated; the run continues to subsequent
  records and exits non-zero at the end if any failed. Successfully
  removed records are still cleared from the manifest.
- Non-dry uninstall may explicitly recover invalid manifest state under the
  same verified-backup, freshness, commit, warning, and cleanup-degradation
  rules as `sync`. It exits 1 for source changed, lock unavailable, source
  unavailable or unsafe, backup creation or verification failure (including
  suffix exhaustion), and source retirement failure. A cleanup-degraded
  recovery warns with the exact committed backup path and exits 1. Neither
  class produces a successful or no-op result, and uninstall does not print
  `Nothing to remove.`. `--dry-run` performs inspection only and exits 1 on
  invalid or residual-lock state.
- Unrecovered candidate and sibling-lock custody uses the same exact-path,
  primary-first reporting contract as `sync`: retained unverifiable or owned
  candidates require inspection, replacements are explicitly unmanaged and
  never auto-deletable, and only pre-existing or retained locks receive manual
  inactivity/correction guidance. Removed or never-created artifacts are not
  reported as remaining. Every such result exits 1 before removal, save, or
  no-op output.
- After pure inspection and, for non-dry invalid state, only recovered-clean
  explicit recovery, component-aware collision validation occurs after
  ownership disposition and before uninstall plan construction, printing,
  execution, managed-output removal, and final manifest save. Target filtering
  makes nonselected identities passive, so passive-passive pairs are
  nonblocking; reconciliation protection for foreign paths remains separate
  from collision validation.

---

## `diff`

Show differences between generated outputs and installed outputs.

```bash
devcanon diff
```

Reports:

- added
- removed
- changed
- unmanaged conflicts

For a CI drift check, run `devcanon diff --check`. A successful comparison
exits with status 4 when any selected output is added, removed, changed, or in
unmanaged conflict. It exits with status 0 when all selected outputs are up to
date or the selection is empty. Use `--target` to
limit the comparison. With or without `--check`, text and `--json` reports
have the same format, and errors retain exit codes 1–3. Without `--check`, a
successful comparison exits with status 0 even when it finds drift.

Changed agent files use a line-based patch. Skill-directory changes are
reported as status summaries.

Use `devcanon diff --summary` for an inventory without item names, paths, or
patches. The text report includes the total and a count for each status:
`added`, `removed`, `changed`, `up-to-date`, and `unmanaged-conflict`.
Zero counts are included. With `--json`, the summary is one object with
`total` and a `counts` object keyed by those status strings. The total is the
sum of the counts. Use `--target opencode` to count only OpenCode outputs.
Combine `--check --summary` to get counts and the drift exit
status in one comparison. Without `--summary`, JSON output is the detailed
item array.

`diff` performs pure manifest inspection and never recovers or mutates the
manifest; invalid or residual-lock state fails actionably with exit 1 before
runtime validation or reporting differences. It then accepts and validates the explicit prebuilt provider
artifact through its source-driven composed render projection. It remains
read-only and does not repair invalid derived runtime state; PR-LIFE-09 owns
that failure and repair guidance. It also applies PR-ADAPT-01 read-only and
reports render-migration or manual pair-adoption guidance as applicable rather
than migrating adapters.

---

## `doctor`

Inspect environment health.

```bash
devcanon doctor
```

Checks:

- Node version
- config discovery
- path expansion
- target directory existence
- write permission
- symlink capability
- manifest accessibility
- manifest inspection state; invalid or residual-lock state is reported as a
  warning through the existing manifest-accessibility catch rather than as a
  healthy result. `doctor` never recovers or mutates the manifest, and its
  overall exit behavior is unchanged unless another check independently errors.
- installed runtime resolution for each enabled target (`claude-runtime`,
  `codex-runtime`, `opencode-runtime`). Check manifest ownership, payload
  identity and the bundled shell adapter before invoking the installed logical
  entrypoint. Require
  sibling resolution back to that path without a runtime override and verify
  the read-only `devcanon-runtime` contract at major version 1. No workflow
  action runs. An unrecorded runtime or unverifiable manifest ownership warns
  without execution. A missing, changed or unusable managed runtime fails
  the check and sets exit code 1. Disabled targets are skipped.
- for enabled OpenCode, identify both resolved global homes and explain
  [skill precedence](platform.md#opencode-v2-global-discovery). A healthy
  installation proves neither live skill selection nor agent availability.
- managed `.worktrees/` drift diagnostics, including orphaned entries,
  cross-repo Git metadata pointers, and unsafe symlink or path-containment
  shapes; this check is read-only and reports manual cleanup guidance

---

## `list`

List known skills and agents.

```bash
devcanon list [--descriptions]
devcanon --json list [--descriptions]
```

Pass `--descriptions` to display each skill name with its authored description.
In JSON mode, the option adds `description` to each skill object alongside
`name` and `subdirs`. The default skill listing stays compact. Agent entries
include their descriptions in both modes.
