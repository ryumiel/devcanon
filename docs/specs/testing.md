# Testing Requirements

---

## Required Validation Budget

`pnpm test` runs every retained test locally. The
[PR guideline](../guidelines/pr-guideline.md#local-validation-before-publication)
owns the local publication check selection. Hosted CI uses a path-based
classification. Only Markdown under `docs/` outside `docs/adr/`,
`docs/arch/`, `docs/specs/`, `docs/guidelines/` and `docs/product-requirements/`,
plus root `README.md` and `CHANGELOG.md`, qualify for Markdown-only CI.
The root `MAP.md` triggers runtime checks because a test covers its required
navigation links.
Changes to installed skills, policy, runtime, configuration, tests, and any
other paths trigger the runtime matrix. Markdown style runs for Markdown
changes. There is no separate exhaustive, scheduled, manual, or main-only
test lane. Hosted Ubuntu CI runs five Vitest projects as parallel required
legs, with the unit and POSIX integration projects each split into two
disjoint Vitest shards. Both shards of each project
are required; together they run every project file once. Ubuntu legs have a
75-second runtime budget, except POSIX integration shard 2/2, which has 180
seconds for its retained serial prior-thread artifact suite. The
focused Windows PR-review lane runs native command-harness coverage and
selected lease, manifest, and source-immutability regressions. The hosted
Windows job runs the selection once and requires a passing result for each
configured regression group. A separate focused Windows setup lane
proves native CLI registration. Each test job—including checkout, setup, dependency installation,
and cleanup—has a three-minute hard limit, except POSIX integration shard 2/2,
which has four minutes.

Each Ubuntu test command receives `SIGTERM` when its configured budget expires
and `SIGKILL` five seconds later if it has not exited, so a trapped or ignored
termination signal cannot extend execution to the job-level timeout.

The practical required PR test wall-clock target is 60 seconds or less,
excluding runner queueing. The per-Ubuntu-leg budgets and job hard caps bound
normal variance and cleanup without replacing the target.

An individual required test should normally finish within one second. Vitest
reports tests above that threshold as slow. Longer tests require a documented
critical integration boundary and must use finite test, hook, and teardown
timeouts plus explicit cleanup for subprocesses they start.

Coverage belongs at the closest stable boundary: unit and component tests own
validation permutations, while public wrappers retain only their independent
input translation, routing, output/exit propagation, installed-layout
discovery, and cleanup behavior. The required end-to-end safety net covers CLI
registration, copy and symlink sync where supported, runtime bootstrap and
termination, source-immutability capture/verify/cleanup plus mutation failure,
and PR-review success with a failure or cleanup path.

PR-review recovery and terminal advancement tests use controlled Git responses
to cover command arguments, interpreted exit codes, custody, and follow-up
decisions. Use real files for DevCanon's evidence bytes, physical identity and
publication boundaries. Model a concurrent change at the operation that exposes
it and assert the retained state. Other public integration tests continue to
cover CLI and installed-layout behavior at their own boundaries.

The runtime build and package integration project owns the isolated build
checker, packed CLI acceptance, and provider reproducibility tests. The unit
and POSIX integration projects use Vitest's default sharding. By default,
`vitest run` exits unsuccessfully when its selection contains no test files.

---

## Runtime Preparation

Hosted CI requests Node `24` with `check-latest: false`, allowing
`setup-node` to select the latest matching patch already in the runner's
tool cache and download a matching Node 24 release when no cached version
is available. `setup-node` logs the selected version. Local development
keeps the exact version in `.nvmrc`.

Standalone `test`, `test:unit`, `test:integration:*`, `test:unit:windows`,
watch, and coverage commands prepare
fresh TypeScript and runtime outputs before Vitest. Composite `check` prepares
and verifies that output through `check:runtime`, then launches Vitest;
`test:ci:windows` prepares once before its serial unit and integration phases.
Neither composite rebuilds unchanged output between phases. CI project lanes
remain independently prepared; sharing artifacts across hosted jobs is not
required.

The package scripts launch Vitest through a supervisor. On POSIX it forwards
cancellation to Vitest's process group and terminates residual group members
when the runner exits. On Windows it requests cancellation of the runner's
process tree.

Public CLI tests invoke the prepared compiled CLI directly, except for the
explicit TSX source-launcher smoke test.

Installed-runtime tests accept one full source-backed provider from an
immutable source snapshot and copy fresh writable runtime trees for each case.
Every sync still validates its actual source. The isolated packed-CLI flow exercises the
`prepack` lifecycle and exact runtime package inventory from a clean copy of
the current worktree's Git-visible files. The copy uses current file contents
and excludes deleted files, ignored untracked files, and Git metadata. The
pack fixture adds back the prepared source-build provider and runtime sibling
to prove that an already built checkout still excludes them. Copied symlinks must resolve within the
isolated source directory.

---

## Unit tests

- config parsing
- schema validation
- strict version 3 model-profile shape and default catalog
- path resolution
- renderer mapping
- target-specific model profile resolution and ambient omission
- explicit target-native effort without capability inheritance
- manifest update logic

---

## Integration tests

- init
- validate
- render
- sync in copy mode
- sync in symlink mode where supported
- diff
- doctor
- focused `setup:cli` coverage in an isolated platform-global environment:
  pnpm on macOS/Linux/WSL and npm on native Windows, with repeated registration
  followed by the exact isolated `devcanon` executable proving `--version` and
  `--help`

Sync integration cases are split across installation/recovery/preflight,
legacy reconciliation, managed mutation protection, and removal/mode files.
Vitest isolates those files; cases within each file remain serial because
logger, working-directory and fault-injection state are process-wide.
Each file owns an immutable runtime fixture and each case gets fresh writable
directories. Setup-only installed state may reuse renderer-produced runtime
bytes when capability profiles and the complete source runtime inventory,
bytes and permissions match the fixture exactly. Ordinary fixture outputs
still use their owning renderer. Representative real copy and symlink installs
prove the arrangement against complete generated/installed layouts and bound
manifest records, ignoring timestamps only. The sync operation under test
always uses production validation and persistence; runtime migration and
initial-install acceptance cases retain real sync setup.

The setup integration test owns observable CLI-registration proof. It uses an
isolated global location so an operator-global executable cannot satisfy the
test, and subprocess failures propagate without a repair path. It does not
assert package-manager internals beyond locating the executable in the
configured isolated global directory.

`src/cli/packaged-runtime.integration.test.ts` owns the packed-CLI and isolated
copied-runtime acceptance flow. It runs on native Windows as well as POSIX;
its `integration-runtime-build` project is also selectable on Windows with
`pnpm run test:integration:runtime-build src/cli/packaged-runtime.integration.test.ts`.
This test requires packing and installing a real tarball, so it uses the existing
integration timeout. Its Windows runtime and bootstrap calls use native Node;
only the resolver-success case needs a verified Git-for-Windows Bash candidate.

---

## Test Ownership and Proportionality

Every durable contract has one normative owner and one primary test layer. The
owner defines the accepted behavior; the primary layer proves it at the
closest stable boundary. Other layers may prove their own integration with
that contract, but must consume the same owner-derived data instead of
recreating its inventory, topology, or prose.

For skill documentation and executable mechanics, the primary allocation rule
is in
[Writing Skills](../guidelines/writing-skills.md#documentation-abstraction-ceiling).
This specification retains operational test authority and applies that
allocation when selecting the layer: allow direct observable behavior, stable
intentional public interfaces, executable syntax or wire tokens, and focused
helper/runtime behavior. Reject proof-for-proof narrative, ordering,
source-string, reviewer-ceremony, or fixture-only coverage without an
authoritative consumer failure, and prefer executing the owner. Installed
coverage is limited to concise composition—presence, parseability, packaging,
and canonical references—not a duplicate unit/runtime failure matrix.

Test support in required suites must serve a current product test or an
executable contributor tool. Add support for a proposed test harness when its
first consumer adopts it. Check CI selection in the lane that owns it by
executing the intended behaviors and failing on an empty selection. Use a
configuration-focused check when wiring needs independent verification. Keep
test counts, test declaration syntax, and discovery probes out of product
behavior tests.

Assert source or documentation text exactly only when a named consumer uses
the literal as executable syntax, a stable identifier, or a wire value. For an
implementation failure, assert the observable result and retained state. For
policy examples, read the owner data and check the example's required fields
and relationships.

When a Markdown table owns a contract, one test-only adapter parses and
validates that table once. Source-contract and render consumers reuse the
adapter's parsed rows. They must not maintain separate skill, agent, route, or
target registries. For agent routing, `docs/specs/agents.md` owns the
semantic roles and observable target configuration, while
`docs/guidelines/agent-routing-and-mutation-policy.md` owns the active route set
direct-child route inventory. The tests consume those owners without copying
either table.

Render tests prove generated artifact behavior:

- artifact parseability, including Claude frontmatter, Codex TOML, and Codex
  skill sidecars
- target-specific field behavior and placeholder resolution
- generated packaging, mirrored skill files, metadata, hashes, and stale-output
  cleanup
- shipped skill and agent smoke coverage for each enabled target
- all three capability profiles rendered for each enabled target
- shipped implementer/reviewer capability, explicit effort and ambient
  effort omission for Claude and Codex, and configured model variants
  and model omission for OpenCode
- canonical skill model placeholders, former-token diagnostics, escapes, and
  fenced-code boundaries
- agent model-placeholder rejection in validation and direct render entrypoints

Render consumers preserve structural behavior for each enabled target:
parseability, packaging and sidecars, target-native frontmatter, semantic agent
identity, capability, host-specific effort or variant, and authority. Where a source owner exposes a
canonical structural route reference, render consumers preserve that reference;
they do not infer route compliance from narrative wording. Source-contract
consumers prove stable source-owned interfaces, such as required handoff inputs,
outputs, authority decisions, and helper references. Script-runtime consumers
execute source scripts against focused fixtures. Each layer stays at its own
boundary and does not turn broad skill prose, prompt wording, ADR wording, or
helper algorithms into a render or source-text contract.

Behavioral guarantees for public script commands belong in runtime and
public-wrapper integration tests. Source-contract and render tests may assert
only structurally parsed fields and relationships, canonical references, and
intentional public or runtime tokens needed for discoverability, composition,
required inputs, refusal semantics, or generated parity. They must not infer
agent behavior from keyword presence or pin complete prose sentences or
editorial wording. Route agent interpretation to behavioral evaluation. When
behavior could regress while the structural or public tokens remain present,
add executable coverage at the owning runtime or public wrapper instead of
expanding source-text assertions.

For cleanup, retain real Git integration coverage when an assertion depends on
index bytes, reflogs, registered worktrees, or checkout-private submodule data.
Build the references and objects the operation actually reads. A local custody
check only needs a remote transport fixture when fetch or push is part of the
contract. Run physical Git custody cases in an integration project on the
platforms they support. Keep policy permutations at the component boundary.

For retained artifacts, vary the field or file under test and keep the rest of
the input valid. Check that rejected inputs preserve user-owned bytes. When
testing a presentation edit, reuse the original evidence files so the test can
attribute a new digest to the edited result.

Each new regression test names the concrete failure, normative owner, primary
test layer, and the gap in existing coverage. Use the smallest owner-derived
assertion that would fail for that regression; improve the owner or choose a
narrower observable boundary rather than creating a prose-testing framework.

### Failure-Proof Ownership

Each invariant has one primary proof owner. Failure behavior must be tested at
the executable layer that owns it. Transparent callers and adapters must test
only their added behavior: input translation, delegation, output propagation,
cleanup they own, and consumer-specific state transitions. They must not repeat
the owner's fault-injection matrix.

Additional consumer-level failure tests are required only when the consumer can
violate the invariant independently or transforms the failure into different
observable behavior. Hypothetically replacing a correct owner call with an
incorrect implementation is not, by itself, evidence of a missing regression
test.

Do not introduce production injection seams, command shims, or filesystem
harnesses solely to simulate an underlying primitive failure already covered by
its owner.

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

For a breaking source-contract migration, compare deterministic v1 and v2
renders in isolation: require identical relative artifact inventory, parse
representative outputs, and enumerate an explicit allowlist of intentional
semantic deltas. Ignored `generated/` previews remain local evidence and are
not committed snapshot authority.

---

## OpenCode V2 acceptance

Exercise these scenarios within one OpenCode host. The linked owners retain
their contracts and approval gates.

- **OC-SOURCE** — Run [the pipeline](../../src/render/pipeline.ts) for
  OpenCode alone with no generated or installed peer artifacts, then repeat
  with conflicting Codex artifacts. Require identical OpenCode bytes and
  inspect production renderer inputs for reads of peer outputs. Only a test
  fixture may construct fake peer files. Shared source and glossary reads
  remain permitted.

- **OC-REVIEW** — Run branch and PR review against a fixed revision. Verify
  [shared review](../../skills/play-review/SKILL.md) captures independent
  findings, rejects stale or incomplete results and leaves PR posting gated.
  Bind semantic context to `assessor` and both independent review and
  targeted verification to fresh `reviewer` sessions. Each uses the exact
  configured OpenCode balanced binding, including any selected variant.
  These routes forbid ambient inheritance. Before capture, compare the
  effective agent definition and available provider models and variants
  with that binding and the [role limits](agents.md#opencode-v2-role-permissions).
  Missing evidence stops the route. Preserve Codex effort rules on Codex.
- **OC-DELEGATE** — Dispatch the [selected role](agents.md), correlate its
  result with the child session and apply [lifecycle cleanup](../../skills/subagent-lifecycle/SKILL.md).
  An unavailable route stops dispatch. Idle or archived children cannot count
  as successfully closed without an observed close.
- **OC-WORKTREE** — After [provisioning or adoption](../../skills/issue-worktree-setup/SKILL.md),
  verify the owner's effective directory against the registered Git worktree,
  repository and branch before writes. A mismatch leaves both checkouts intact.
- **OC-CONTROLLER** — Verify the current controller's session identity across
  continuation. Missing or conflicting identity blocks controller-bound effects;
  a child ID, owner ID or shared directory cannot establish controller identity.
  Match `OPENCODE_SESSION_ID` to the ledger controller and verify a live
  top-level session with that ID on the bound service before dispatch.
  Reject ambiguous client identity. Never substitute a Codex thread ID.
- **OC-BATCH** — Under [coordination](../../skills/issue-batch-coordination/SKILL.md)
  and [routing](../../skills/issue-batch-routing/SKILL.md), inspection creates
  nothing. Authorized start creates one independent top-level owner; resume
  reaches that same owner. Interrupt creation or delivery before confirmation:
  reconcile before retry and preserve ambiguous state without duplicate effects.
  Verify archival eligibility and the observed result. An unavailable archive
  action leaves the owner tracked and reports the manual step.
  Confirm the returned session ID by reading its top-level session record
  on that service, checking absence of a parent and matching the repository
  and recorded issue assignment. Require an observed message ID for that
  session and dispatch, or a correlated host receipt, to confirm delivery.
  A successful creation, matching title or owner narrative alone is insufficient.
- **OC-REGRESSION** — Reuse existing Claude Code and Codex checks to verify
  unchanged rendering, installation, routing and mutation boundaries.

Offline tests cover parsed artifacts, helper decisions, retained state and
real Git operations at their owning layers. Live claims require observations
from the [OpenCode V2 runtime](https://opencode.ai/docs/build/api) for the
specific operation and version. Fixtures and API documentation alone cannot
establish host availability or successful execution.

For local V2 qualification, run `pnpm run build:runtime` and then
`node scripts/check-opencode.mjs` with `opencode` on PATH. The
[client check](../../scripts/check-opencode.mjs) uses temporary installation
roots and fixture model IDs. It checks discovery paths, role bindings,
runtime diagnostics and removal in copy and symlink modes. The client may
also discover existing compatibility skills outside those roots.
Run `node scripts/check-opencode-batch.mjs <absolute-native-opencode-path>`
for [isolated session transport](../../scripts/check-opencode-batch.mjs).
Both checks start local servers. Neither invokes a model. Run the named
review and owner scenarios separately with authorized provider access.

For each scenario, record offline and live results separately in the owning
evidence system. Cite the scenario ID, stable test path or sanitized run
permalink, result and any blocker or responsible workflow. Mark missing live
evidence unavailable or not run; keep session transcripts out of the spec.

---

## Snapshot tests

- focused fixture-based renderer output when byte-for-byte formatting is the
  behavior under test
- generated metadata fragments when structured parsing is not enough
