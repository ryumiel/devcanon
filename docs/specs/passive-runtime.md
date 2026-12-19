# Passive Runtime Artifact and Lifecycle Contract

---

## Purpose and ownership

This specification is the sole behavior owner for the passive runtime's
artifact custody, provider acceptance, composition lifecycle, trusted-bootstrap
selection boundary, canonical build inputs, attribution ordering, and
recomposition behavior. The provider-backed behavior in this specification is
current implementation behavior on supported platforms.

[ADR-0024](../adr/adr-0024-shared-support-skill-runtime.md) records the
architectural decisions and rationale. It does not duplicate this observable
contract. [ADR-0035](../adr/adr-0035-installed-runtime-configuration-discovery.md)
and [Configuration](configuration.md#runtime-configuration-discovery) own the
runtime-catalog schema, semantic contents, projection inputs, and selection
behavior. This specification owns the physical path, stage custody, and
overwrite policy of every catalog instance. Command, installation, and
platform specifications own only behavior added by their public surface and
refer to the requirements below.

This specification does not choose a bundler, change the public runtime command
surface, change managed-install identity, or make generated or installed
artifacts authoritative source.

## PR-review helper guarantees

The [review-leases usage](../../skills/pr-review/references/review-leases-usage.md)
owns routine timestamp defaults and applicable presentation inputs. The
[lease lifecycle contract](../../skills/pr-review/references/review-lease-lifecycle-contract.md)
owns transitions, full-precision inclusive cleanup chronology, and exact-string
validation freshness. The mandatory result audit consumes that UTC timestamp
grammar while retaining identity, integrity, and freshness refusal.
[Prior-thread usage](../../skills/pr-review/references/prior-thread-artifacts-usage.md)
owns canonical producer-path consumption. The
[PR-review procedure](../../skills/pr-review/SKILL.md) owns operation-only
finalization retry against complete intact same-head evidence applicable to the
failed operation; it preserves existing review, approval, provider, and cleanup
authority.

## Independent analysis artifact contract

[REVIEW-ANALYSIS-001](afds-workflow-routing.md#review-analysis-001-independent-analysis-completion)
owns observable analysis completion. This section owns artifact custody and
validation; [ADR-0044](../adr/adr-0044-independent-analysis-artifact-custody.md)
records the separation from posting custody. Concrete helper inputs remain owned
by source types, [allocation usage](../../skills/pr-review/references/prior-thread-artifacts-usage.md)
and [manifest usage](../../skills/pr-review/references/review-manifests-usage.md).

### PR-ANALYSIS-01: Original allocation and source binding

An analysis uses a suitable existing checkout at the reviewed head. The source
working directory remains the repository root. Allocate a fresh flat directory
beneath its real `.ephemeral` using the existing original-artifact custody family.
Same-PR/head reviews receive separate allocations and never overwrite one another.
Retain the producer-returned original-artifact binding as caller-held evidence;
consumers receive that exact binding through the established owner/controller
handoff rather than discovering or authenticating it from files beside the result.

When an analysis binding is supplied, validate its repository, PR, reviewed head,
source root, original physical directory identity and record integrity before
artifact access. Permit only direct regular-file children of that exact root.
Reuse existing containment, symlink/reparse, replacement and digest guards.
Path escape, collision, cross-run or mismatched-source substitution refuses the
affected operation. An invalid supplied binding cannot select legacy discovery.
Absent analysis context retains existing canonical direct-child behavior.

Seal the produced entries and bind the exact finalized result bytes for later
consumption. A colocated or newly computed hash cannot replace the original
expected integrity. Source changes invalidate dependent current-result evidence;
never reset or clean borrowed source to obtain a match. This path adds neither
immutable-source execution nor a security boundary against hostile local
processes with equal filesystem authority.

### PR-ANALYSIS-02: Complete current result

Reuse the existing handoff/result/findings/scope families and full command-authority
validation. Propagate analysis custody through the actual provider/scope, findings
and shared-context adapters and validation cache identity. Current consumers
compare original result integrity with independently established repository/PR,
head/base and scope, reviewer independence, complete applicable routes and
verification dispositions. Historical baseline reading remains historical only.

No semantic completion requires lease discovery, creation, reset or reviewed/gated
writes, a posting body or posting approval. A complete blocking result is deliverable
but cannot satisfy a passing-review gate; missing/failed required verification
cannot become passing evidence. A later post uses the existing session and exact
approved-payload transaction, with fresh normal preparation when needed. Analysis
does not import approval, replace a live lease or duplicate an uncertain effect.

### PR-ANALYSIS-03: Exact analysis scratch disposal

Under existing scoped disposal authority, release actual consumers and reconcile
effects before removing the original allocated directory. Reuse exact snapshot
checks for physical directory/leaf identity, digests and the closed entry set.
Remove only verified owned leaves and then the empty original root; verify absence.
Unknown, extra, changed or replaced entries retain the affected resource. A retry
keeps original target facts and distinguishes absent, removed and retained outcomes.
It cannot broaden scope or recreate ownership from current hashes.

An analysis allocation proves no ownership of the borrowed checkout, its branch,
parent `.ephemeral` or sibling artifacts. Owned detached and branch-attached
checkouts retain their existing appropriate Git cleanup mechanisms; this exact
directory operation needs no review lease or checkout removal.

### Compatibility and verification

Existing canonical artifacts and live leases retain their validation, posting and
replay behavior without forced migration or reset. No new manifest family,
registry, cleanup certificate or review-mode state machine is required.

Verification must exercise two same-head independent results; real helper
production and current consumption without a lease; complete passing/blocking
versus incomplete verification; stale/wrong-source/root/run and unsafe/replaced
path refusal; exact borrowed-directory disposal and changed/extra-entry retention;
and unchanged legacy/posting gates. Use the existing manifest/result, artifact,
lease and corresponding helper integration suites, plus render checks for each enabled target.

Evidence: [GitHub proposal #884](https://github.com/ryumiel/devcanon/issues/884)
identifies the review/consumer outcome. The existing
[`result validator`](../../src/runtime/pr-review-result-validation.ts) and
[`artifact runtime`](../../src/runtime/review-artifacts.ts) own executable
validation and custody evidence. Their focused tests must establish this path;
contract review alone is not executable proof.

## Targeted local cleanup

The existing
[workspace helper](../../skills/git-workspace-cleanup/references/git-workspace-cleanup-usage.md)
supports an explicit-target local-only mode alongside repository-wide cleanup.
The [post-merge helper](../../skills/pr-merge/references/post-merge-cleanup-usage.md)
retains its PR-specific interface.

### CLEANUP-01: Explicit local scope

The caller supplies the repository and expected HEAD with either a paired
worktree/local branch, an explicitly detached worktree, or an explicit branch-only
selection, choosing dry-run or execute. Each selection requires its own inputs; missing or
invalid inputs must not fall back to broad cleanup. Resolve the repository and
worktree as canonical directory identities and verify Git registration, branch
and commit agree with the selected target before removal. Reject primary,
locked, unrelated or mismatched targets. An absent target is handled only by
CLEANUP-03, never by searching for another checkout to delete.

Dry-run inspects and reports eligibility without mutation, including no fetch
or prune. Execute removes only the selected eligible worktree and local branch;
it does not update the base checkout, prune other registrations, delete remote
branches, or change unrelated worktrees. The selected branch must not be the
base/default branch and must still have the expected tip immediately before
deletion. A branch used by any remaining worktree is retained.

### CLEANUP-02: Existing preservation guards

Reuse the shared nested-repository inspection and removal in
[`cleanup-git.ts`](../../src/runtime/cleanup-git.ts). Initialized submodules that
pass its existing preservation checks use `git worktree remove --force`.
This is Git's submodule-removal mechanism, not permission to discard dirty,
untracked, local-only or shared nested work, bypass a lock, or remove the primary
checkout. The targeted mode adds no dirty-work or lock override.

The owning workflow establishes disposal authority and required evidence
preservation, released active consumers, and absence of competing unresolved
removal effects. Host-managed checkouts may use guarded Git disposal under
[mechanism selection](../../skills/git-workspace-cleanup/references/git-workspace-cleanup-usage.md#mechanism-selection-and-verification).
The Git helper neither archives chats nor changes host metadata. Unsupported
archive capabilities and stale attachments alone do not block Git removal;
explicit protection, active work and pending/unknown removal operations do. Batch lifecycle ordering belongs to
[ROUTE-007-CLEANUP](afds-workflow-routing.md#route-007-cleanup-completed-owner-cleanup).

On Windows scan the entire linked checkout without descending through reparse
points before preparing deletion. Require exclusive owner custody throughout
preparation and Git removal. Only junctions inside approved disposable output
with proven internal destinations qualify for link-only removal. Check every
destination ancestor, including the existing prefix of a missing target. Reject
unknown tags, mounted volumes, external destinations, tracked junction paths
and links outside the caller's authority. Review leases without directory
approval cannot inherit another caller's disposal policy. Preserve symlinks for
Git. Complete validation before the first unlink, recheck physical identities
before each unlink and hold the branch across preparation and verification.
On partial preparation report progress and stop before Git removal.

### CLEANUP-03: Outcomes and partial completion

Report worktree and local-branch outcomes independently with reasons. Verify
filesystem and Git-registration absence after removal; a successful command
alone is insufficient. Report already-absent resources distinctly from resources
removed by this invocation. A remaining directory or registration is not an
already-removed target. Do not proceed to branch deletion after failed or
unverified worktree removal.

A retry uses the same explicit target and expected commit. When both checkout
and registration are absent, it may delete the remaining branch only if that
branch still has the expected tip, is unprotected and is not used by any
worktree. An already-absent branch needs no deletion. A changed branch tip,
replacement checkout with a different binding, or unresolved removal or
identity/protection effect must
remain retained for reconciliation rather than broadening or forcing cleanup.
Before the first unlink or Git removal, bind the operation to a private owner
record outside the checkout and a content-addressed manifest in the Git common
directory. Record the checkout and admin identities, clean or explicitly
disposable entries, branch continuity, siblings, caller, lock and hold.
Do not retain file contents. An operator maintains exclusive custody and
confirms that no host or child operation remains outstanding.

Continue before ordinary missing-target checks. With both resources present,
including a checkout missing its marker, finish verified checkout entries
first. With only one present, finish only that original tree or registration.
Restrict administrative deletion to known, unchanged metadata. Unlink approved
names without following links or modifying shared bytes. Recheck guards during
removal. When both resources are absent, verify sibling and branch protection
and retire the operation. Preserve original errors separately from observed
absence. Only paired targeted continuation may finish an explicitly selected
local branch under its existing checks. Other callers retain their own branch,
review, remote and host responsibilities.

Require independent verification of owner and child shutdown, uninterrupted
custody and the specific abandoned lock before claiming it. Stop on unknown
or changed effects and keep the affected hold. A replay without live proof
cannot remove anything. No historical retry ledger or new host adapter is
required.

### Cleanup verification and implementation boundary

Acceptance requires focused coverage for:

- an ordinary selected worktree and branch, with unrelated resources unchanged;
- an eligible initialized submodule using guarded force;
- dirty/local-only nested work, locked and primary targets remaining protected;
- missing or mismatched target inputs, including a changed branch tip;
- mutation-free dry-run and unchanged base/remote branches during execute;
- already-absent resources and checkout removal followed by branch-deletion
  failure, with a retry limited to the remaining eligible resource.

Workflow scenarios additionally cover archive-triggered removal, supported host
refusal, pending/unknown outcomes, and required evidence retention. They must not
claim that a Git-only test proves host attachment reconciliation.

The implementation is an explicit-target mode in the existing
workspace-cleanup helper, reusing shared Git removal, with matching usage and
coordination/routing guidance. Keep post-merge cleanup's existing PR-specific
behavior; its guidance must distinguish this local-only mode. The public helper
registry owns membership, the usage reference owns exact invocation/output
syntax, and runtime source owns validation. No new top-level CLI command,
background worker or host-private integration is needed. Host support that is
unavailable remains a reported limitation, not a blocker to ordinary Git-target
support. The accepted scope was readiness-reviewed before implementation issue slicing.

Evidence: [DevCanon issue #862](https://github.com/ryumiel/devcanon/issues/862)
records the confirmed proposal for archive-first coordination and explicit local
targets. Shared force-removal guards already exist in `cleanup-git.ts` and
[`cleanup-git.test.ts`](../../src/runtime/cleanup-git.test.ts); the targeted mode is covered in
[`targeted-workspace-cleanup.test.ts`](../../src/runtime/targeted-workspace-cleanup.test.ts).
Host lifecycle scenarios remain workflow checks, not a claim of new host capabilities. The cleanup workflow owns follow-up on unsupported host removal.

## Terms

- **Authored adapters:** the source-controlled shell compatibility adapter and
  Node-first Bash resolver beneath `skills/devcanon-runtime/scripts/`.
- **Version-matched adapter pair:** the two PR-ART-01 files shipped together by
  the executing DevCanon distribution, each present as a readable regular
  non-link file. On POSIX, `devcanon-runtime.sh` must also be executable. The
  pair targets only the closed
  `scripts/runtime/devcanon-runtime.mjs` runtime entrypoint layout.
- **Recognized pristine legacy pair:** both legacy PR-ART-01 files, with exact
  bytes and pairing and each present as a readable regular non-link file, named
  by the executing distribution's closed one-time migration allowlist. On
  POSIX, its `devcanon-runtime.sh` must also be executable. A mixed, incomplete,
  changed, symlinked, or otherwise non-regular pair is not pristine, nor is one
  whose shell adapter is non-executable on POSIX. Native Windows does not use
  POSIX mode for pair classification.
- **Provider root:** one closed generated root supplied explicitly as either
  `source-build` or `package`.
- **Source-derived runtime subtree:** the closed
  `skills/devcanon-runtime/scripts/runtime/` copy used by source sibling
  adapters. It is replaceable derived state, not authored authority.
- **Rendered composition:** the target-local payload assembled from the
  authored adapters, a catalog projection produced under ADR-0035, and one
  accepted provider root.
- **Trusted bootstrap:** the bootstrap implementation loaded only from its
  fixed sibling location.
- **Selected runtime:** the structurally validated runtime directory containing
  the entrypoint that trusted bootstrap may dispatch. It may be the logical or
  physical sibling runtime, or a valid explicit override. Resolve the runtime
  root and entrypoint parent with the same physical path operation before
  checking containment. Git Bash can report mixed logical and physical paths
  for a symlink and its descendants. Preserve the selected logical entrypoint
  for callers after successful validation.

## Artifact custody

| ID         | Artifact or stage                                                   | Authority and producer                                                                                                                              | Permitted mutation and consumption                                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-ART-01  | `scripts/devcanon-runtime.sh`, `scripts/resolve-bash.mjs`           | Source-controlled authored adapters under `skills/devcanon-runtime/`                                                                                | Authoring changes modify them; composition copies them without changing their authority. The bounded PR-ADAPT-02 transition is the only ordinary command-owned replacement, and it replaces a recognized pristine legacy pair only as a pair.                                   |
| PR-ART-02A | source/package `skills/devcanon-runtime/config/runtime-config.json` | Protected packaged and public-command fallback catalog whose schema, semantic contents, and selection behavior come from ADR-0035 and Configuration | Source authoring or package production creates it. `init` may create it only at a fresh path; render and sync validate but never overwrite, repair, reclassify, or use its bytes as target-projection input.                                                                    |
| PR-ART-02B | rendered or installed `config/runtime-config.json`                  | Derived target projection produced from the selected source configuration's resolved `modelProfiles`, never from PR-ART-02A bytes                   | Render may atomically replace the generated projection as part of full regeneration. Install may transport or replace it only inside an install-authorized whole composed payload, never as a catalog-only repair; installed copies and symlinks never become projection input. |
| PR-ART-03  | `dist/devcanon-runtime/source-build/`                               | Generated by the source-build production step                                                                                                       | Source-development entrypoints may select it explicitly; no consumer may infer that selection from its path or presence.                                                                                                                                                        |
| PR-ART-04  | `dist/devcanon-runtime/package/`                                    | Generated and verified by `prepack`                                                                                                                 | The npm entrypoint may select it explicitly; package consumers never reconstruct unavailable source-only inputs.                                                                                                                                                                |
| PR-ART-05  | `skills/devcanon-runtime/scripts/runtime/`                          | Byte-identical derived copy of the accepted provider's three leaves                                                                                 | Only an authorized compositor may atomically materialize an absent destination or reconcile an existing destination through a staged, validated whole-subtree transition. Live leaves are never mutated individually or promoted to authored authority.                         |
| PR-ART-06  | rendered `devcanon-runtime` tree                                    | Generated composition of PR-ART-01, PR-ART-02B, and the accepted provider from PR-ART-03 or PR-ART-04                                               | Render creates it; it is the sole runtime symlink target and the source of copy installation and full-tree identity.                                                                                                                                                            |
| PR-ART-07  | installed copy or symlink                                           | Managed derivative of PR-ART-06                                                                                                                     | Install, diff, and uninstall follow the manifest and install specifications; installed state never selects a provider or becomes source.                                                                                                                                        |

Each provider root contains exactly these regular, non-link leaves and no
others:

```text
devcanon-runtime.mjs
runtime-manifest.json
THIRD_PARTY_LICENSES
```

The rendered composition contains exactly:

```text
config/runtime-config.json
scripts/devcanon-runtime.sh
scripts/resolve-bash.mjs
scripts/runtime/devcanon-runtime.mjs
scripts/runtime/runtime-manifest.json
scripts/runtime/THIRD_PARTY_LICENSES
```

It contains neither `SKILL.md` nor a Codex invocation sidecar.
On POSIX, composition preserves the executable state of
`scripts/devcanon-runtime.sh`; native Windows does not impose a POSIX mode
requirement on rendered output.

## Provider acceptance

### PR-PROV-01: Explicit selection

The common CLI receives exactly one internal provider. Source development,
including `pnpm dev` and the `setup:cli` shim, supplies `source-build`; the npm
entrypoint supplies `package`. Provider identity is never inferred from `.git`,
the current directory, configuration paths, root presence, or another
filesystem heuristic.

### PR-PROV-02: Closed physical root

The selected root must be a readable physical directory and not a symlink or
reparse point. Every descendant segment must remain physically contained by
that root without symlink or reparse traversal. Each expected leaf must be a
readable regular non-link file. Missing and unexpected entries fail before
manifest parsing, hashing, composition, or transport.

### PR-PROV-03: Verification regimes

- `source-build` recomputes canonical input identity and verifies bundle and
  license digests. Failure directs the operator to `pnpm run build:runtime`.
- `package` requires package origin, matching DevCanon version and Node target,
  a present and well-formed `input_sha256`, and independently verified bundle
  and license digests. Because it cannot reconstruct source-only canonical
  inputs, it treats `input_sha256` as producer-attested provenance and does not
  compare it with a duplicate inside the same package. Failure identifies an
  incomplete or corrupt package and directs the operator to reinstall it.

Provider acceptance precedes any authorized runtime recomposition, rendering,
initialization, package acceptance, or installation mutation.

### PR-PROV-04: Trusted runtime validation

General passive-runtime validation requires caller-supplied accepted-provider
authority. It compares every PR-ART-05 leaf with that provider before it can
return trusted validation evidence; provider omission fails before runtime-tree
inspection, and a read-only mismatch fails with existing render guidance.
Compose validation may classify a missing or mismatched PR-ART-05 for the
existing renderer-owned reconciliation lifecycle, but uses accepted-provider
bytes and requires post-reconciliation validation before publication.

Installed-copy identity is a separate, private, read-only structural
observation. It validates the installed managed tree and hashes observed bytes
only for manifest identity comparison; it neither consults a provider nor
returns trusted runtime evidence, repairs state, or promotes structural
observation into provider-backed validation.

## Adapter compatibility and bounded migration

### PR-ADAPT-01: Compatibility gate

For an existing library, the compositor first accepts the provider, then
classifies the two PR-ART-01 files together under this requirement, and only
then accepts the remaining authored inputs and protected PR-ART-02A catalog.
All of those gates precede source or source-derived runtime mutation. An exact
version-matched pair is compatible only with the current closed provider layout
containing
`scripts/runtime/devcanon-runtime.mjs`. An exact recognized pristine legacy
pair is eligible for PR-ADAPT-02 but is not compatible with the current
provider by itself. Classification never infers compatibility from one adapter,
filenames alone, a partially matching pair, or the existing runtime subtree.
An adapter symlink, reparse point, or other non-regular file is unrecognized
even when its dereferenced bytes match an allowlisted file. On POSIX, a pair
whose `devcanon-runtime.sh` is not executable is likewise unrecognized even
when both adapters' bytes match. Native Windows ignores POSIX mode for this
classification.
Fresh `init` instead creates the version-matched pair under PR-LIFE-04 and has
no existing pair to classify or migrate.

Native Windows checks the Node resolver's output and exit status against the
accepted runtime under a controlled environment without Git Bash. A matching
no-usable-Bash refusal is valid delegation, so composition does not require a
shell installation. This check does not execute the POSIX shell adapter.

A missing adapter, mixed pair, modified legacy adapter, or unrecognized pair
fails before adapter, catalog, or PR-ART-05 mutation. The diagnostic identifies
the pair state and instructs the operator to back up both adapters, diff both
against the executing distribution's version-matched pair, explicitly adopt
both files from that same distribution, and rerun the command. It does not
direct the operator to remove or reinstall the whole
`skills/devcanon-runtime/` bundle.

### PR-ADAPT-02: One-time pairwise migration

Only `render` and non-dry `sync` may migrate a recognized pristine legacy pair.
The compositor stages the version-matched adapter pair together with the
three-leaf PR-ART-05 copy of the accepted provider and validates their coherent
composition, including the closed `devcanon-runtime.mjs` entrypoint contract,
before publishing any staged source content. On POSIX, after that bundle gate,
the shell-adapter and resolver checks run independently and both settle before
any failure handling, cleanup, or publication; a shell failure retains its
ordered diagnostic priority. Staging and publication preserve the executable
state of `devcanon-runtime.sh`. It then publishes the two adapters as one
version-matched pair and reconciles PR-ART-05 through PR-LIFE-11 under the
bounded recovery behavior in PR-ADAPT-03.

This transition preserves `config/runtime-config.json` and every unrelated
library path. It does not remove or reinstall the whole
`skills/devcanon-runtime/` bundle, add a legacy JavaScript shim, negotiate among
runtime versions, or establish a general migration framework. PR-ART-05 remains
reconcilable through the staged whole-subtree boundary. Once the current pair
is present, ordinary PR-ART-01 authored authority and PR-LIFE-11 subtree repair
apply.

### PR-ADAPT-03: Pair-and-subtree recovery boundary

For a handled migration failure, the compositor retains or restores the prior
complete legacy pair and exact pre-migration runtime state, or leaves the
complete validated version-matched pair and canonical PR-ART-05. It never
reports success with a mixed adapter pair or a staged composition that fails
the current entrypoint contract. Residual state after abrupt process or host
termination receives the same next-mutation validation and fail-closed
recovery guidance as PR-LIFE-11; this contract adds no continuous-visibility or
crash-consistency guarantee.

## Lifecycle and repair transitions

The renderer-owned compositor is the only ordinary owner of composition and
repair. It accepts already-verified provider bytes and catalog input and can
project a composition read-only, atomically materialize the complete
source-derived runtime subtree at an absent destination, or reconcile an
existing subtree through PR-LIFE-11.

| ID         | Operation                | Required behavior                                                                                                                                                                                                                                                                          |
| ---------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-LIFE-01 | `pnpm run build:runtime` | Produces and verifies PR-ART-03 and may refresh the checkout-local source-build sibling copy. It does not repair an arbitrary initialized library.                                                                                                                                         |
| PR-LIFE-02 | `setup:cli`              | Builds and verifies PR-ART-03 before registering the source-development shim.                                                                                                                                                                                                              |
| PR-LIFE-03 | `prepack`                | Is the sole package-production gate; it produces and verifies PR-ART-04 before packing under PR-PKG-01.                                                                                                                                                                                    |
| PR-LIFE-04 | fresh `init`             | Verifies its provider, creates the version-matched authored adapters and PR-ART-02A without overwriting existing paths, preserves the shell adapter's executable state on POSIX, and atomically materializes PR-ART-05. `init` is not a repair command for an existing configured library. |
| PR-LIFE-05 | `validate`               | Is read-only. It accepts provider state, applies PR-ADAPT-01, then verifies remaining authored input, PR-ART-02A, and PR-ART-05. A recognized pristine legacy pair fails with `devcanon render` migration guidance; invalid derived state retains render-repair guidance.                  |
| PR-LIFE-06 | `render`                 | Is the explicit runtime-subtree repair and bounded adapter-migration operation. After completing the ordered PR-ADAPT-01 gates, it performs eligible PR-ADAPT-02 migration or reconciles invalid PR-ART-05, then writes PR-ART-06 including PR-ART-02B.                                    |
| PR-LIFE-07 | `sync --dry-run`         | Uses a read-only composition projection and previews any eligible PR-ADAPT-02 migration and required subtree reconciliation. It performs no source, generated, installed, or manifest mutation.                                                                                            |
| PR-LIFE-08 | non-dry `sync`           | Reuses the same compositor after its earlier manifest preflight. It may perform eligible PR-ADAPT-02 migration or reconcile PR-ART-05 before rendering and transporting PR-ART-06; it never builds a provider or resolves ambient dependencies.                                            |
| PR-LIFE-09 | `diff`                   | Uses a read-only composition projection and never repairs or migrates source state. A recognized pristine legacy pair fails with render-migration guidance; invalid derived state retains render-repair guidance before difference reporting.                                              |
| PR-LIFE-10 | `uninstall`              | Remains manifest-driven, source-independent, and provider-independent.                                                                                                                                                                                                                     |

### PR-LIFE-11: Whole-subtree reconciliation boundary

This requirement owns ordinary PR-ART-05 subtree mechanics, not adapter-pair
eligibility or publication. Ordinary repair first accepts the selected
provider, classifies a current compatible pair under PR-ADAPT-01, and then
validates the remaining authored inputs and protected PR-ART-02A catalog. It
stages the complete three-leaf runtime subtree and validates the staged result.
At an absent destination, it may atomically materialize PR-ART-05. At an
existing destination, it reconciles the staged result as a whole subtree and
never mutates live leaves individually. For handled failures, repair retains or
restores the prior complete tree, or fails closed with a complete recoverable
state. It reports success only after canonical PR-ART-05 validates as the new
complete tree.

When PR-ADAPT-02 wraps this boundary, PR-ADAPT-01 owns legacy-pair eligibility
and PR-ADAPT-02/03 own pair staging, publication, and combined recovery.
PR-LIFE-11 supplies only the staged PR-ART-05 materialization or reconciliation
mechanics inside that migration.

This contract does not guarantee a single-syscall directory exchange,
continuous visibility to concurrent readers, or crash consistency across
abrupt process or host termination. The next mutation validates canonical and
residual state, then repairs it or refuses mutation with recovery guidance.
Except for replacement of the exact recognized pristine legacy pair under
PR-ADAPT-02, missing, changed, or unexpected authored content or protected
catalog input is never repaired automatically. A provider failure occurs before
source-derived mutation.

Changing provider origin or upgrading the provider can make an initialized
library's derived subtree stale without making its authored content invalid.
Running `devcanon render`, or a non-dry `devcanon sync`, reconciles that stale
subtree from the newly accepted provider. Switching in either direction
between `package` and `source-build` follows the same transition.

## Package and transport boundary

### PR-PKG-01: Single production gate

`prepack` is the sole package-production gate. It builds the normal CLI
distribution, recomputes the canonical runtime inputs, records their
`input_sha256` in the package-origin manifest, verifies the produced artifacts,
and only then permits `npm pack` to collect files. No other package lifecycle
hook produces package artifacts.

### PR-PKG-02: Tarball inventory

The npm tarball includes the source runtime inputs needed for composition and,
among generated provider roots, only
`dist/devcanon-runtime/package/`. It excludes
`dist/devcanon-runtime/source-build/` and the ignored source-derived copies at
`skills/devcanon-runtime/scripts/runtime/`. The package provider's licenses
artifact is included in both the tarball and every managed composed payload.

### PR-PKG-03: Prebuilt transport

Installed `sync` accepts and transports a prebuilt provider. It never builds
one or resolves ambient dependencies. Isolation acceptance uses a package-local
CLI and a copied rendered composition; manually assembled payloads and
checkout-local helpers cannot prove that boundary. Platform-specific execution
requirements remain owned by [Platform and Security](platform.md).

## Runtime resolution

### PR-RES-01: Logical sibling

Without an explicit runtime override, an adapter first derives the logical
`devcanon-runtime` sibling from its own script location. It accepts only a
compatible sibling that passes the applicable structural and command-contract
validation.

### PR-RES-02: Physical sibling fallback

When a symlinked adapter's logical sibling is missing or incompatible, the
adapter may resolve its own physical path and try the corresponding physical
sibling. This is the only implicit fallback. It does not change provider
identity or make the physical installation an authored source.

### PR-RES-03: Fail before mutation

If an allowed explicit override, logical sibling, and applicable physical
sibling fallback do not produce a compatible runtime, resolution fails before
validation-dependent work or state mutation. The diagnostic identifies the
missing or incompatible sibling boundary rather than claiming downstream
success.

### PR-RES-04: No ambient discovery

Resolution never searches the working directory, ancestor directories,
`PATH`, a global `devcanon` executable, ambient `node_modules`, or package
manager state. `DEVCANON_RUNTIME_DIR` is an explicit test, diagnostic, or
packaging input, not ambient discovery. Runtime-backed helpers therefore remain
usable from an isolated copied payload without a source checkout or global CLI.

### PR-RES-05: OpenCode V2 native runtime

For enabled OpenCode, compose PR-ART-06 under `generated/opencode/skills/`
and transport it as `<skillsHome>/devcanon-runtime/` alongside native skills
in copy and symlink modes. Keep the target's projected catalog and verified
provider together. The runtime has no `SKILL.md` and must never appear as an
invocable skill. Compatibility directories discovered by OpenCode supply no
additional runtime search paths.

For a mixed installation, verify that `runtime config path` identifies the
installed sibling catalog and `runtime config get` preserves an explicit
OpenCode variant. A Codex lookup must also succeed with the same projected
profiles. Both commands validate the entire catalog against the
[configuration contract](configuration.md), including optional OpenCode
bindings on the implementation profile.

Verify a native helper from an unrelated working directory without overrides
or a global CLI. Check contract major 1 and the resolved sibling path in both
modes. With both permitted siblings unavailable, a healthy Claude or Codex
installation must not mask failure. OpenCode coverage is unverified in the
[resolver integration suite](../../src/skill-scripts/devcanon-runtime-resolution.integration.test.ts);
[doctor](cli-commands.md#doctor) separately checks the installed logical path.

## Trusted bootstrap and selected runtime

### PR-BOOT-01: Fixed bootstrap trust anchor

The thin adapter selects only a closed command, loads trusted bootstrap from
its fixed sibling location, and forwards arguments exactly. An explicit
`DEVCANON_RUNTIME_DIR` never locates, loads, or replaces trusted bootstrap.

### PR-BOOT-02: Valid external runtime selection

After trusted bootstrap is loaded, a valid `DEVCANON_RUNTIME_DIR` may select a
runtime outside the bootstrap's copied runtime for tests, diagnostics, or
packaging validation. Being outside the bootstrap directory is not itself an
error.

### PR-BOOT-03: Entrypoint containment

Bootstrap validates the selected runtime and requested platform entrypoint. It
rejects an exact raw `..` component before normalization, rejects a final
symlink, junction, or reparse point before dereference, and proves with
relative-path semantics that the physical entrypoint is contained by the
physical selected runtime. It rejects an invalid override, an attempt to use
the override as bootstrap authority, or a target escaping the selected runtime
before child execution. On Windows, the physical typed entrypoint must
round-trip through a file URL to the same path.

## Canonical build and attribution

### Runtime manifest

Each provider root contains a closed `runtime-manifest.json` object with
exactly these fields:

```json
{
  "schema": "devcanon-runtime-build/v1",
  "devcanon_version": "2.0.0",
  "artifact_origin": "source-build",
  "input_sha256": "<64 lowercase hexadecimal characters>",
  "bundle_sha256": "<64 lowercase hexadecimal characters>",
  "licenses_sha256": "<64 lowercase hexadecimal characters>",
  "node_target": "node24"
}
```

`artifact_origin` is exactly `source-build` or `package`;
`devcanon_version` equals the producing CLI version; `node_target` is `node24`;
and every digest is exact lowercase SHA-256. Unknown, missing, or empty fields
fail provider acceptance. Fields that the selected provider can independently
compare must match: `source-build` recomputes `input_sha256`, while both
providers recompute the bundle and license digests. A package consumer checks
`input_sha256` for presence and form but carries its value as producer-attested
provenance rather than independently verified input identity; only the
source-aware `prepack` gate recomputes that canonical input identity.

### Canonicalization rules

`input_sha256` covers the producing DevCanon version, production runtime source,
bundle configuration and normalized options, relevant root dependency
declarations, the resolved production dependency closure, and the pinned
bundler resolution. It also covers every first-party artifact-producing code or
configuration input capable of affecting emitted artifacts or the selection of
another covered input. It excludes timestamps, machine paths, unrelated
lockfile records, and unrelated development dependencies. Reserved virtual
records live under `.devcanon-runtime/`.

| ID          | Record or artifact             | Identity and total ordering                                                                                                                                                                                     |
| ----------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-CANON-01 | canonical input records        | Repo-relative POSIX UTF-8 paths sort by unsigned UTF-8 path bytes. Each record frames unsigned 64-bit big-endian path length, path bytes, content length, and exact content bytes.                              |
| PR-CANON-02 | resolved package instances     | Each record has closed ordered keys `id`, `name`, `version`, `integrity`, and `dependencies`. The machine-independent lockfile instance `id`, including peer-resolution context, is unique and is the sort key. |
| PR-CANON-03 | dependency edges               | Each edge has closed ordered keys `key`, `name`, `alias`, `kind`, and `target_id`. Compact JSON bytes provide the total sort order; duplicate complete edges are invalid.                                       |
| PR-CANON-04 | `THIRD_PARTY_LICENSES` entries | Every resolved production package instance contributes exactly one LF-normalized entry associated with its PR-CANON-02 `id`. Entries sort by unsigned UTF-8 bytes of that unique `id`, not name and version.    |
| PR-CANON-05 | emitted provider artifacts     | Identical canonical inputs and the same `artifact_origin` produce byte-identical bundle, manifest, and licenses artifacts.                                                                                      |

`THIRD_PARTY_LICENSES` retains complete required license and notice text.
Missing, duplicate, or unknown package-instance IDs and missing attribution are
production and proof failures. Instances with the same name and version but
different canonical IDs remain distinct, and dependency traversal order cannot
change the emitted licenses bytes.

The virtual `.devcanon-runtime/production-dependencies.json` record is compact
UTF-8 JSON followed by one LF. Every `target_id` names a package record in the
same closure. Within a package record, (`kind`, `key`, `name`, `alias`) is
unique. The `.devcanon-runtime/bundler.json` record uses the same closed,
canonical JSON discipline for bundler identity, version, `node24`, and
normalized options.

## Acceptance scenarios

### PR-SC-01: External selected runtime

Given trusted bootstrap in runtime A and a structurally valid explicit runtime
B in a disjoint directory, bootstrap remains loaded from A and successfully
dispatches a validated entrypoint contained by B with exact arguments and exit
status. A target escaping B fails before execution.

### PR-SC-02: Same-name and same-version instances

Given two production package instances with the same name and version but
different peer-resolution context, the license artifact contains two entries
ordered by their distinct canonical IDs. Reversing dependency traversal does
not change the artifact bytes.

### PR-SC-03: Existing-library repair

Given valid authored input and a missing, stale, or provider-mismatched
PR-ART-05, `validate` fails read-only with render guidance. For a missing
destination, `render` atomically materializes the complete subtree; for an
existing stale or provider-mismatched destination, it reconciles the complete
subtree through PR-LIFE-11. Non-dry `sync` reuses that behavior, and
`sync --dry-run` previews it without mutation.

### PR-SC-04: Pristine legacy adapter migration

Given one recognized pristine legacy adapter pair and an accepted current
provider, `sync --dry-run` previews replacement of both adapters and PR-ART-05
without mutation. `render` or non-dry `sync` stages and validates the coherent
current composition, publishes the version-matched pair, reconciles PR-ART-05,
and preserves the catalog and unrelated content. A repeated invocation sees
the current pair and performs no migration.

### PR-SC-05: Unrecognized adapter state

Given a missing adapter, mixed pair, modified legacy adapter, or unrecognized
pair in an existing library, every composing command fails before source or
runtime mutation with the PR-ADAPT-01 backup, diff, and pair-adoption guidance.
Read-only commands do not repair that state.

## Verification expectations

Provider and compositor implementation must have focused executable tests for
closed-root validation, provider ordering, absent-destination atomic
materialization, staged whole-subtree reconciliation and handled-failure
recovery, read-only commands, disjoint selected-runtime containment,
duplicate-instance license ordering, and same-origin reproducibility.
Platform-neutral tests may exercise path grammar and a disjoint A/B runtime
fixture on any supported host.

Focused adapter tests must cover a current version-matched pair, one recognized
pristine legacy pair, mixed, missing, modified, symlinked, and unrecognized
pairs; on POSIX, they must also cover a byte-matching but non-executable
`devcanon-runtime.sh`. Tests must cover closed `devcanon-runtime.mjs` entrypoint
validation; pair-and-subtree handled-failure recovery; dry-run preview;
read-only non-mutation; idempotent repeat execution; and preservation of
`config/runtime-config.json` and unrelated library content.

Native Windows acceptance must run the packaged-CLI and copied-runtime
integration flow on an actual supported Windows host. Native Node launches the
package-local CLI, copied runtime, and public resolver; the resolver may execute
a controlled Git-for-Windows Bash candidate as the behavior under proof.
[Platform](platform.md) owns the acceptance flow details, and
[Testing](testing.md) identifies the existing executable test.

## Agent context

- Preserve one normative owner: change shared runtime behavior here first and
  make surface specifications consume stable requirement IDs.
- Preserve PR-ART-02A/02B physical custody and overwrite policy here while
  leaving catalog schema, semantics, projection inputs, and selection behavior
  with ADR-0035 and Configuration.
- Do not add a new repair command unless a separate decision changes the
  renderer-owned compositor contract.
- Keep adapter migration limited to the exact pairwise PR-ADAPT-02 transition;
  do not add N-version negotiation, legacy runtime shims, or whole-directory
  replacement.
- Do not turn native Windows proof status into a normative dependency.

### CLEANUP-04: Independent workspace cleanup

Opt-in discovery compares immediate children of one explicitly approved
physical checkout root with local Git registrations, including missing
registered paths. It performs no fetch, prune, repair, deletion or process
control. Report registered, stale, unrelated and uncertain entries separately.
Do not follow links, junctions or candidate-supplied Git pointers. All entries
remain protected. Optional bounded logical sizes have no bearing on ownership,
disposal authority or order. Ordinary cleanup and targeted retries never
implicitly discover additional targets.

The CLEANUP-03 continuation applies only to a previously authorized registered
removal with its original evidence. It grants no authority over other remnants.
Residual execution is a distinct, exact-target operation. A completed owner
must independently establish former checkout identity, release of consumers,
absence of unique work or unresolved host effects, exclusive custody and exact
disposal authority. Preserve a physical identity from reciprocal registration
in existing context if this recovery route is needed. Bind it to the repository,
parent and directory identities. An inventory of an already unregistered path
cannot supply this proof. Never infer ownership from age, location or size.

Only an unregistered, marker-free former checkout with a complete allowlist of
verified generated regular files and their containing directories qualifies.
Bind explicit approval to the current preview of paths, identities and bytes.
Reject foreign, nested or ambiguous Git metadata, redirects, unassessed content,
replacements and re-registration. Recheck under the common cleanup lock before
mutation. Delete only exact leaves and empty directories. Verify directory and
registration outcomes independently on failure and success. Reconcile partial
effects and obtain a fresh preview for remaining approved content. No branch,
process, cache, prune or sibling effects are authorized.

Require continuous evidence of custody since registration. A reused file ID
cannot establish continuity. The operator must control the path components,
target contents and registration changes exclusively through verification.
The repository lock coordinates cooperating helpers only. Refuse when that
control is uncertain. Stop on the first discrepancy, report removed and pending
entries and require fresh explicit approval for a verified remainder.
Exact empty directories may be named for partial recovery. Reject mount
redirects and unassessed named streams. On Windows require PowerShell 7.2+
stream inspection for files and directories. Linux requires `/usr/bin/python3`
for isolated extended attribute inspection and macOS requires `/usr/bin/xattr`.
Retain entries with unassessed extended attributes. Linux enumeration can omit
privileged namespaces. Require the owner's independent confirmation of no
hidden attributes via `--confirm-no-hidden-xattrs` for preview and execution.
An absent-target execution
can report completion only for the original repository, parent, target,
former identity and approved selection. Preserve the effect report when
lock release fails.

Cooperating cleanup processes serialize linked checkout removal per Git common
directory from fresh identity and preservation checks through verification.
Bind the checkout and its registration before waiting. Never transfer an
approval to a replacement. Different repositories proceed independently.
Timeout or interruption requires reconciliation before retry. Never steal
a lock by age. Check the directory and registration separately even after
Git failure. Preserve errors and unexpected sibling drift, distinguish unknown
or inaccessible state from absence and hold dependent branch deletion.
Primary switches and local branch deletion share the same exclusion boundary.
A failed verification holds its branch across callers until authorized
reconciliation. Independent branches remain eligible.

Repository-wide cleanup accepts retained worktree and branch selections, and
explicit additional disposable directories and exact regular files. `.ephemeral` is disposable by default
under EVID-004-CLEANUP. Other ignored content retains the affected checkout.
Git eligibility does not establish disposal authority: callers retain active
consumers, explicit protection and unresolved removal effects, selecting only
authorized completed work. Residual host attachment metadata is tracked separately.
Exact-file designations do not authorize siblings or directories and cannot
follow symlinks. Both workspace and post-merge cleanup accept these designations;
post-merge inspection reports ignored-content preservation as retained with its
concrete reason, before attempting removal.

Dry-run reports candidates, eligible resources and retained resources separately.
Execute rechecks identity and preservation guards, records actual per-resource
outcomes and continues independent operations after retention or failure. A branch
used by any remaining registration is retained. Default-checkout protection or
update failure does not prevent independent local cleanup. No remote refs are deleted.
A partial result is nonzero on execution and never reported as full success.

Detached targets require expected HEAD and merged-commit evidence; branch-only
targets require expected tip, merged-commit evidence and absence from every
worktree registration. Paired targets use the same commit guard. Targeted retries
never discover new resources or perform fetch, prune or base updates.
