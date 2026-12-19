# Install and Sync Policy

---

## Breaking Rename From agents-manager

DevCanon does not support legacy `agents-manager` CLI, config, env-var, or
manifest names. Existing users must uninstall with the old CLI before
installing DevCanon:

```sh
agents-manager uninstall
```

After installing DevCanon, use:

```sh
devcanon sync
```

---

## CLI setup prerequisite

The globally registered CLI is backed by a persistent DevCanon checkout.
Operators install dependencies and run `pnpm run setup:cli` from that checkout
root, then keep the checkout at a stable path because it remains both the CLI
source and the default configuration root.

CLI registration and managed-output synchronization are separate operations.
Currently, `pnpm run setup:cli` builds the source provider and registers the CLI
but does not render or install skills or agents; `devcanon sync` accepts a
verified prebuilt provider, renders and installs managed outputs from the selected configuration,
and does not register the CLI.

`setup:cli` builds and verifies the source-build runtime artifact before
registration, while `sync` accepts a verified prebuilt runtime artifact without
building it. This does not merge registration and managed-output
synchronization.

---

## Ownership Model

`devcanon` owns only files and directories it installed as managed
outputs.

### OpenCode V2 isolation

Apply [target selection](cli-commands.md#opencode-v2-target-selection) before
any mutation. Manage only `<skillsHome>/<id>/` (including the passive runtime)
and `<agentsHome>/<id>.md` under the [OpenCode homes](platform.md#opencode-v2-global-discovery).
Discovery grants no ownership over compatibility copies, project files or
OpenCode settings. A targeted run preserves other targets' generated trees,
installed outputs and managed records, including same-name entries. Apply the
same conflict, containment, backup and stale-removal rules to OpenCode.

---

## Manifest

Manifest is authoritative for tracking installed outputs.

Default path:

```text
~/.devcanon/manifest.json
```

### Required bound manifest record fields

Each bound managed record must include:

- name
- target
- type (`skill` or `agent`)
- source path
- generated path
- installed path
- install mode
- content hash
- timestamp

`devcanon-runtime` is a provider-backed composed passive bundle. Its v1 record
uses `type: "skill"` only as the existing skills-home
transport identity; it is not a source skill and has neither `SKILL.md` nor a
Codex invocation sidecar.

### Passive-runtime composition and transport

This subsection defines current provider-backed composition and transport.

The manifest record's `sourcePath` for `devcanon-runtime` remains the resolved
`library.skillsDir` joined with `devcanon-runtime`. That locator does not
classify every descendant as authored; the passive-runtime artifact matrix owns
all stage-specific custody. It does not name a generated artifact root or the
source-sibling runtime copy.
Its `generated path` names PR-ART-06, whose full-tree content hash covers the
complete rendered composition; the accepted build manifest supplies generated
artifact provenance. The
[Passive Runtime Contract](passive-runtime.md) owns physical custody,
composition, closed build manifest, and verification behavior. ADR-0024 records
the architectural rationale, while ADR-0035 and Configuration own catalog
schema, semantic contents, projection inputs, and selection behavior.

After validation accepts the explicit provider, the
rendered passive-runtime tree has the exact closed inventory in
[PR-ART-06](passive-runtime.md#artifact-custody).

PR-ADAPT-01 through PR-ADAPT-03 own the preceding adapter compatibility gate
and the only authorized one-time source-adapter migration. Dry sync previews an
eligible pairwise migration; non-dry sync includes the pair and PR-ART-05 in
the renderer-owned mutation projection and performs the bounded transition
before transport. This installation specification adds no independent adapter
migration or whole-runtime replacement path.

The rendered composition is the sole symlink target. Copy installation copies
that same composed tree, and `diff` compares the installed runtime against its
rendered full-tree identity. Existing collision, overwrite, effective-mode,
and copy-versus-symlink behavior is unchanged.

### Manifest identity and boundary

The canonical manifest boundary binds normalized skills and agents homes.
Preserve existing four-home Claude/Codex bindings. Before recording OpenCode
outputs, bind both OpenCode homes under the same verified backup rules;
extending a matching binding must preserve existing records. A four-home
binding alone never authorizes OpenCode removal. Filtering or disabling
OpenCode cannot discard its binding or authorize a change of homes.
When omitted or disabled, retain the stored OpenCode paths verbatim and
skip comparison with newly inferred OpenCode defaults. Unrelated operations
may proceed after the usual peer ownership and collision checks. On
re-enablement, refuse a mismatch before any mutation; restore the bound
homes and uninstall there before switching roots.

During a successful non-dry uninstall selecting OpenCode, release its two
home bindings in the same verified manifest save that leaves zero OpenCode
records. This also retires an already empty binding after stale cleanup.
Keep the manifest, peer bindings and unselected records. A dry run,
partial removal, failed save or remaining OpenCode record retains the old
binding. Reconcile uncertain writes against the saved manifest before retry.
Test switching roots after complete removal and refusal after each incomplete
case, including an unselected peer uninstall.

Verify the [manifest boundary](../../src/install/manifest-identity.ts)
in [OpenCode integration tests](../../src/install/opencode.integration.test.ts):
exercise opt-in, repeat sync, changed XDG root, cross-target collisions,
disablement and targeted uninstall with unchanged peer records.

`name` is schema-optional only so legacy manifests remain readable: every bound record
must include it, while an unbound legacy record must omit it. Identity
normalization derives the legacy name from its target-native installed
destination before a manifest is bound.

A managed record is classified by its complete target, type, name, owning home,
and exact target-native destination. Exact installed-path equality is only the
destination dimension of that full identity; path equality, path appearance,
filesystem presence, filesystem absence, and a missing output alone never prove
ownership. Records are not shared across home tuples.

A manifest bound to a different home tuple fails closed before rendering,
generated-output writes, installed-output changes, or manifest mutation. It
cannot be repurposed with reconciliation. A bound manifest with foreign records
also fails closed; restore its matching homes or repair it from a verified
backup.

Only an unbound legacy manifest may be reconciled. `sync --reconcile-manifest`
removes foreign records from that legacy manifest and binds the retained
records; it never deletes, rewrites, or otherwise changes the foreign installed
outputs. Its dry run previews reconciliation and installation work without
writing, deleting, or creating a backup. `diff` and `uninstall` consume the
same classification: they direct an unbound mixed legacy manifest to
reconciliation and reject bound foreign records.

For the current reconciliation invocation only, the installed paths of removed
foreign records and the backing paths of foreign symlinks (`generatedPath`
or, when null, `sourcePath`) are lexically normalized and protected from a later planned
`install`, `update`, `force-overwrite`, or `remove`. This collision protection
does not alter ownership classification and is discarded when sync returns or
throws. Each protected physical mutation reports a reconciliation-specific
`skip-conflict`; `skip-up-to-date`, existing `skip-conflict`, and
`remove-missing` remain unchanged. Explicit force and configured
`overwrite-all` therefore cannot overwrite a protected file or tree; dry run
previews the conflict before any write, and real sync neither changes the
output nor adds a replacement record.

The source-driven renderer supplies the authoritative ordered inventory of
selected output paths and selected agent/skill stale-cleanup roots for the
invocation. After record-only reconciliation and read-only output projection,
sync rejects any retained installation path, prospective installation path
or reconciled-away foreign path that equals, contains, or is contained by
any inventory entry. Foreign link backing paths have the same protection
against renderer mutations and manifest control writes without any transfer
of ownership. When runtime source repair or adapter migration is needed,
`render` and `sync` also check the actual replacement paths against the
manifest, its lock, installed destinations and backing paths before repair
or binding. This protects even a passive peer installed under a
selected target's cleanup root. Standalone `render` checks recorded
installations against the same selected cleanup roots. Both commands
reserve the manifest, its lock and linked files against generated mutations.
Only the current output of the same target and type may refresh its own
link. When a source disappears, stale cleanup skips its generated entry
while the manifest still records a link to it. A planned removal can fail,
so only a later render or sync may clean that entry after the link record
is retired. After `generatedDir` changes, cleanup must preserve older linked files.
In the reverse direction, `sync` and `uninstall` reject installation paths
that overlap linked files. New installations must stay outside current
peer preview trees, even before a peer is installed.
An old preview outside that tree is disposable when the
installation is a copy. Both directions also
protect `sourcePath` for a legacy symlink with `generatedPath: null` because
that link still depends on the source itself. Force and overwrite
policies cannot override this protection. For installation paths conflicting
with renderer mutations, the error identifies the authoritative
`selected-output` or `stale-cleanup-root` entry and both resolved paths. This
gate applies to dry and real sync before legacy binding or save, writable
rendering, plan construction or preview, execution, result emission, or final
save. Disabled, filtered-out, and otherwise passive targets contribute no
inventory entries; component-prefix siblings and other nonoverlapping paths
continue normally.

This renderer-mutation reservation does not compare foreign records with
managed records or with one another, does not make a foreign path owned, and
does not authorize its deletion. It is separate from both managed component
collision validation and the later invocation-local protection against planned
mutation described above.

During sync, the resolved manifest path and its exact resolved sibling lock
are reserved persistence control paths. After foreign-record disposition and
record-only reconciliation, every active retained or selected managed
destination is rejected when it equals, contains, or is contained by either
control path. Passive records outside a targeted invocation do not reserve
controls by themselves. Control paths are not managed tuples and receive no
target, type, name, record, or same-tuple allowance. This component-aware
lexical gate completes after read-only output projection and before legacy
binding or save, writable rendering, plan construction or preview, force or
overwrite execution, result success, or final manifest save.

During uninstall, accepted records are normalized, classified, subjected to
the foreign-record policy, and partitioned by target activity before active
records are checked against the same resolved manifest and exact sibling lock
controls. The gate precedes empty-plan success, plan construction or preview,
backup authority, verification or removal, result counters, and manifest save.
Passive records excluded by `--target` do not reserve controls by themselves.

### Inspection and invalid-state recovery

Manifest inspection is pure: it classifies the manifest as `valid`, `absent`,
or `invalid` without creating a lock, backup, replacement, or other mutation.
`absent` is trusted only when both the source and its exact sibling lock return
trusted `ENOENT`. A residual lock, unreadable source, symlink, directory,
unsafe lock, malformed bytes, schema-invalid bytes, or another untrusted
observation is `invalid`; it is not empty-manifest authority.

Only non-dry `sync` and `uninstall` may recover `invalid` state. They must
acquire the exact sibling cooperating lock, allocate and verify a backup of the
exact invalid bytes, verify source freshness, and successfully unlink the
invalid source before recovery commits. Successful invalid-source unlink is the
commit point. There is no rollback, source recreation, or retry against the
same observation.

Before that commit, source-changed, lock-unavailable, source-unavailable or
unsafe, backup-create or verification failure (including suffix exhaustion),
and source-retirement failure are unrecovered. They fail actionably and never
authorize successful-backup wording, empty authority, rendering, installation,
removal, no-op success, or a manifest save.

Every unrecovered result preserves that primary category and cause alongside
closed, structured artifact custody. Candidate custody is `none-created`,
`owned-removed`, `retained-unverifiable`, `retained-owned`, or
`retained-replacement`; every state other than `none-created` includes the
exact candidate path. Sibling-lock custody is
`not-inspected-or-not-owned`, `pre-existing-blocker`, `owned-removed`, or
`retained-owned`, with the exact sibling-lock path. A pre-stat candidate is
retained as unverifiable and is never unlinked by pathname alone. An
identity-bound candidate may be reported removed only after exact owned
cleanup; cleanup failure retains it as owned, while a changed pathname
identity is retained as an unmanaged replacement. A pre-existing lock is
never reported as owned, and an acquired lock is reported removed only when
its exact path is absent after the unlink attempt.

On each post-I1, pre-I5 exit, recovery attempts real owned lock-handle close
and exact owned lock-path unlink as the reached phase permits. The attempts are
independent, including unlink after close failure. Any secondary cleanup
degradation is recorded and reported without masking or replacing the primary
unrecovered category, and is not a sixth category. Reporting preserves
phase-accurate source/current replacement, occupied sibling, verified or
incomplete candidate, and residual-lock state; it neither promises
unconditional release nor automatically reclaims a lock.

After commit, cleanup independently attempts lock-handle close and exact
lock-path unlink. Recovery is `clean`, `close-degraded`, `unlink-degraded`, or
`both-degraded`. A clean recovery warns with the exact verified allocated backup
path and continues. A degraded recovery warns with that exact committed backup
path, then exits 1 before render, install, remove, no-op, or manifest save.
A close failure followed by successful lock unlink permits a later fresh
source-and-lock absence observation. Failed lock unlink leaves a blocking
residual lock; after the operator establishes inactivity, manual removal of the
exact lock path is required.

Dry `sync`, dry `uninstall`, and `diff` inspect only: they never recover or
mutate, and invalid or residual-lock state fails actionably with exit 1.
`doctor` inspects only and reports manifest invalidity through its existing
warning path rather than a healthy result; its overall exit behavior remains
unchanged unless another check independently reports an error.

After its accepted manifest identity checks, `diff` accepts and validates the
explicit prebuilt provider artifact through its source-driven, read-only
composed projection. `uninstall` remains source-independent.

### Managed component collisions

An invocation first inspects purely. For a non-dry invalid manifest, explicit
recovery disposition follows, and only recovered-clean state may continue. It
then normalizes and classifies accepted state; applies the ownership disposition
and foreign-record policy; reconciles authorized foreign records record-only;
partitions accepted records and selected outputs into active and passive
invocation scope; and validates installed-path collisions before legacy binding
or save, writable render, plan construction, printing, execution, managed-output
mutation or removal, and the final manifest save. During sync, reconciled-away
foreign records are checked individually against persistence controls but are
excluded from managed-to-managed collision comparisons. Foreign-to-managed and
foreign-to-foreign collision validation remains intentionally excluded. This
record-only control reservation neither makes a foreign path owned nor
authorizes its deletion; invocation-local physical path protection remains
separate and continues to block planned mutation.

Distinct accepted full tuples conflict when installed paths are equal or have a
lexical component ancestor/descendant relationship and at least one identity is
active. The complete tuple, including the configured home boundary,
remains the ownership identity described above. The same tuple is allowed.
`foo` and `foobar` are component-prefix siblings, not overlapping paths.
Passive-passive pairs outside the targeted invocation are nonblocking. Target
filtering determines activity and never turns a foreign record into owned
state.

Canonical examples are a same-tuple repeat, a `foo`/`foobar` pair, an active
`foo`/`foo/bar` collision, a passive-passive pair, and a reconciled-away foreign
record whose path remains protected. Invalid examples change one named
dimension unless they are explicitly multi-fault; unsupported or inconsistent
examples fail rather than authorizing a guess. Realpath, inode, case-folding,
and external-writer race families are outside this contract.

### Migration, removal, and backup safety

Before an existing legacy manifest is migrated (including a non-empty legacy
manifest) or records are removed, DevCanon creates exactly one byte-verified
original-state backup for that top-level operation. The backup name appends
`.backup-YYYY-MM-DDTHH-mm-ss.SSSZ` to the manifest filename; if occupied, it
uses the first deterministic numeric suffix (`-1`, `-2`, and so on). That one
original-state backup authorizes every record removal and later manifest save in
the same operation, without duplicate backups.

This authority is scoped to one manifest path and one sync or uninstall
operation. It advances only after accepted descendant saves and expires on both
return and throw. Manifest drift, freshness or verification mismatch, a wrong
path or operation, and persistence failures fail closed rather than permitting
a rewrite.

Missing stale records can be pruned only after target-home containment and
symlink-parent identity validation, with the output itself allowed to be
missing. A missing or temporary-looking path alone never proves ownership.
Matching and repeated runs are idempotent: they do not create unnecessary
backups or manifest churn.

---

## Sync Steps

1. load config and enforce target selection
2. inspect the manifest purely
3. for an invalid dry manifest, stop with the manifest error before runtime
   validation. Every other sync first accepts the explicitly provided prebuilt
   passive-runtime artifact
   and applies PR-ADAPT-01 before remaining authored/catalog acceptance,
   composition, and the same later effects. Dry run uses the read-only
   PR-LIFE-07 projection and only previews an eligible adapter migration and
   derived-subtree repair. Non-dry sync uses PR-LIFE-08 and may perform
   PR-ADAPT-02 or reconcile that subtree through PR-LIFE-11 before writable
   render. Sync never builds the artifact or resolves ambient dependencies.
4. for a non-dry invalid manifest, perform explicit recovery; only
   recovered-clean state continues. Every pre-I5-unrecovered or
   recovered-cleanup-degraded result stops before each later effect.
5. normalize and classify accepted state, apply foreign-record policy,
   reconcile authorized foreign records record-only, and project selected
   outputs plus the renderer-owned adapter-and-subtree mutation inventory
   read-only
6. partition accepted records and selected outputs into active/passive scope;
   reject component-aware managed and manifest-control collisions and every
   reconciled-away foreign overlap with a selected renderer mutation entry
7. perform any required legacy binding or save
8. perform any eligible bounded adapter migration and writable render
9. construct, print, and execute the install plan with reconciliation
   protection as applicable
10. perform the final manifest save
11. print summary

---

## Default Install Mode

Configuration and `sync --mode` select a **requested** install mode. The
default requested mode is `symlink`; an explicit request may also select
`copy`. The effective mode is the per-output policy resolution of that request
before a platform fallback or materialization attempt.

Codex agent roles always resolve to effective mode `copy`, regardless of the
requested mode. All other outputs, including OpenCode skills, agents and
runtime, retain the requested mode. On Windows, symlink installs may fall
back to an actual `copy` installation. The manifest records this actual mode.
This installation rule does not change generated output.

---

## Overwrite Policy

Supported policies:

- `skip-existing`
- `overwrite-managed`
- `overwrite-all`

Default:

- `overwrite-managed`

---

## Conflict Policy

- unmanaged files are never overwritten by default
- managed files may be replaced during sync
- unmanaged conflicts require explicit force behavior to overwrite
- a same-sync path protected by legacy reconciliation remains a conflict even
  with explicit force or `overwrite-all`
- deleted managed outputs may be cleaned up if manifest tracking confirms
  ownership

## Managed Output Identity

Before replacing or removing a manifest-managed output, DevCanon verifies that
the installed path still matches the manifest record for the configured target
home and recorded install mode.

Identity verification checks:

- the installed path is a strict child of the configured target home for the
  record's target and type
- user-controlled ancestors of the target home, the target home itself, and
  parent path components under the target home do not cross symlink escapes
- symlink installs are still symlinks to the expected generated or source path
- copy installs still hash to the manifest record's content hash
- update actions still match the manifest record's target, type, installed
  path, and recorded install mode; source and generated path drift alone does
  not fail identity, because the manifest record verifies the existing
  installed artifact before current rendered paths replace the record

Identity failures skip the destructive update or removal, report an actionable
error, and keep the manifest record intact. Force overwrite behavior does not
turn a managed-output identity failure into an unmanaged overwrite.

The manifest records the actual install mode. When a symlink install falls
back to copy, it therefore records `copy`; later updates verify that existing
output as a copy before attempting the requested replacement mode again.

A managed Codex agent role historically recorded as a symlink is migrated on
the next sync. The plan schedules an update for its effective-mode mismatch
even when its content is unchanged, then verifies the existing symlink against
the historical manifest record before replacing it. A successful migration
materializes a regular copied file and records actual mode `copy`. Identity
verification failure leaves the managed output and manifest record intact.

When its installed path resolves, `diff` reports a managed Codex agent role as
changed when its recorded mode is not `copy` or its installed path is not a
regular copied file, even if its resolved content matches the generated output.
Once migrated, later updates and uninstall use the recorded copy-mode identity.

Copy-mode skill identity preserves symlink spelling for new copies. Legacy
copies whose mirrored relative symlink targets were rewritten to absolute paths
may still verify when the absolute targets can be traced back under the recorded
generated or source root. If the original symlink spelling can no longer be
reconstructed without unbounded guessing, identity verification fails closed and
keeps the manifest record.

For the passive `devcanon-runtime` bundle, current copy identity structurally
validates and hashes the exact installed composed payload against its recorded
full-tree content hash. It uses the installed catalog, adapters, semantic modes,
and provider leaves rather than prospective source configuration or the
executing distribution's adapter pair. The one pre-provider fixed-tree hash
algorithm remains a bounded compatibility candidate for existing manifest
records. There is no installed legacy scripts-only fallback or installed-output
migration path. The source-library PR-ADAPT-02 transition is separate and
occurs before rendered transport. Symlink identity verifies the applicable
rendered tree as its expected target, while `diff` also checks the resolved
runtime payload against the rendered hash.

During uninstall, a valid manifest record whose installed path is already
missing is treated as removed only after target-home containment and symlink
escape checks pass. Missing paths outside the configured target home or behind
symlinked parent components remain identity failures and keep the manifest
record intact.

---

## Partial Failure Policy

If multiple targets are requested and one fails:

- report success and failure per target
- exit with non-zero status if any requested target failed

---

## Uninstall

`devcanon uninstall` removes managed outputs recorded in the
manifest. The command is symmetric to `sync` for tool retirement and
target wipes.

Uninstall is source-independent and provider-independent: it does not validate
or read the authored root, executing distribution's adapters, generated
artifact provider, or composed rendered runtime.

Behavior:

- The manifest is the only source of truth for what gets removed.
  Source files under `skills/` and `agents/` are never touched.
- `--target` filters records. With OpenCode enabled, an unfiltered run
  processes enabled targets only. With OpenCode absent or disabled, preserve
  the existing unfiltered Claude/Codex removal behavior and leave OpenCode
  records passive. To retire OpenCode, uninstall it before disabling it.
- After normalization, ownership classification, foreign-record disposition,
  and target activity selection, active records reserve the resolved manifest
  path and its exact sibling lock before no-op handling, planning, preview,
  backup authority, removal, counters, or save. Passive target-filtered records
  do not reserve these controls.
- `--dry-run` previews the plan without modifying the filesystem or
  manifest.
- Per-record I/O failures are accumulated in the result's `errors[]`
  array; the loop continues. The manifest is still updated with the
  records that were successfully removed.
- An empty manifest (or empty target-filtered set) prints `Nothing to remove.`
  and exits 0 unless a selected OpenCode binding remains. For that empty
  binding, a dry run prints only the plan header; a non-dry run performs
  the verified backup and manifest save to release both homes.
- After a full uninstall the manifest file remains in place with
  `records: []`. It is not deleted.

The `cleanManagedOutputs` config flag does not affect `uninstall` —
that flag gates _implicit_ cleanup during sync; uninstall is always
explicit.

---

## See also

- [ADR-0032](../adr/adr-0032-manifest-inspection-and-managed-path-collisions.md)
  -- inspection, recovery, and component-collision decision
- [ADR-0031](../adr/adr-0031-manifest-ownership-and-save-serialization.md)
  -- tuple identity, backup authority, locking, and freshness
- [Configuration](configuration.md) -- install mode and overwrite policy defaults
- [Target mapping](target-mapping.md) -- generated output rules
- [CLI commands](cli-commands.md) -- `sync` and `diff` command details
- [Platform](platform.md) -- symlink requirements and path rules
- [Shared Passive Runtime Support Bundle](../adr/adr-0024-shared-support-skill-runtime.md)
  -- artifact architecture and verification regimes
