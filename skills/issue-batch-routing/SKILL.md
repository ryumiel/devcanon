---
name: issue-batch-routing
description: Routes provider-tagged issue work across owner tasks, PR gates, approvals, merges, and archival. Use only when the user explicitly invokes issue-batch-routing or an owning workflow explicitly hands off routing work. Ordinary batch-management requests belong to issue-batch-coordination.
requires:
  - github-issue-priming
  - issue-batch-coordination
  - issue-worktree-setup
  - linear-issue-priming
  - play-review-response
  - pr-merge
claude:
  model: "{{model:frontier}}"
codex:
  license: MIT
  metadata:
    short-description: Route mixed issue batches across owner threads and PR gates
codex_sidecar:
  policy:
    allow_implicit_invocation: false
  interface:
    display_name: Issue Batch Routing
    short_description: Route issue batches without owning implementation side effects
    brand_color: "#2563eb"
---

# Issue Batch Routing

Completed-session cleanup follows
[EVID-004-CLEANUP](../../docs/specs/afds-workflow-routing.md#evid-004-cleanup-session-artifact-lifetime).
Existing cleanup authority includes disposable session data; retain only explicit
retention, concrete active consumers or unresolved effects. Missing records alone
do not extend completed-session retention. Use the workspace helper's independent
resource outcomes and completed-review adapter where applicable. A protected or
failed resource holds only its dependent cleanup; continue eligible independent
resources while tracking host attachment reconciliation separately. Unknown
removal effects still hold competing cleanup of the same resource.

Coordinate a batch of issue-provider records by inspecting live state, routing
work to existing owning workflows, and keeping a compact monitor ledger. This
is a routing workflow only: it may inspect, classify, route, send
evidence-bound approvals, and report, but it must not directly implement code
fixes, must not author review responses, must not rerun CI outside the
delegated workflow, must not merge PRs directly, must not mutate source-issue
status directly, and must not bypass owning workflows.

## Invocation boundary

Run only on explicit user invocation or an explicit owning-workflow handoff,
including one from `issue-batch-coordination`. Ordinary batch-management intent
selects the companion; do not activate this router implicitly or invoke the
companion back. Direct bounded router use remains available. Invocation itself
grants no effect authority. For a coordinated route, consume the coordinator's
contextual work intent and accepted scope without reasking for generic
orchestration permission; the coordinator owns that interpretation. For a
direct route, interpret the user's bounded request and surrounding decisions
under the same inspect/start-work distinction below. Preserve still-current
prior authority, and validate each requested effect against the current facts
and host restrictions. For accepted concrete execution, select `--auto` for
eligible new provider-owner invocations unless interactive work was selected;
never silently change an already-bound owner's mode. Status-only routing has no
creation, messaging, scheduling or priming effects. Before authorization,
preference or capability inquiries, consume the coordinator's selected effects
or, for direct routing, apply the coordinator's startup authorization order.
Carry the selected owner mode, authorized report recipients and any verified
GitHub push binding. Yield for delivered events. A missing event path holds
its affected gate. Preserve unresolved effects and their bindings.
Escalate the specific missing evidence before taking the affected action.
Startup also establishes separately scoped publication, conditional merge and
scoped cleanup authority from actual human decisions; the execution default
itself grants none of these effects or source-status mutation. Select action
prerequisites by publication branch: initial PR publication retains
implementation, validation and independent Phase 7 branch review; a covered
existing-PR correction uses classification, local validation and the concrete
pre-push gate before its plain update, then independent published-current-head
follow-up before readiness or merge, as defined below. Never require that
published-head follow-up before the push that makes the head available.

Codex disables implicit invocation through its sidecar policy. Claude retains
workflow calls and direct user invocation: its manual-only setting would block
owning-workflow calls, so this description and boundary provide invocation
guidance there, not equivalent host enforcement.

## Inputs

Accept a batch of normalized issue references. Each item must preserve the
source provider instead of collapsing all records into a GitHub-only issue
number model:

- GitHub issue: `source_provider: github` plus repository and issue number or URL.
- Linear issue: `source_provider: linear` plus identifier or URL.
- Optional known owner-thread, branch, PR, or head facts from a prior monitor
  pass.
- Current inspect or start-work intent and concrete accepted scope for an
  effectful route, including applicable prior human decisions.
- Optional parent approval evidence, scoped as described below.

For read-only owner discovery, the router needs independently proven expected
repository and canonical provider-prefixed issue identity plus supported
evidence of an exact compatible depth-0 owner and scoped host identity when
task IDs are host-scoped. These identity facts may map an owner for ordinary
monitoring, but they do not manufacture a route key or authorize priming. For
an effectful missing-owner dispatch, the router instead needs one complete
dispatch tuple before it can create or reuse owner work: provider, canonical
issue identifier, current active-eligibility and source-state digest, proven
provider-native entrypoint argument, complete existing issue-priming route key,
work intent, and the applicable effect authority. A known confirmed owner,
branch, PR, or checkout is optional supporting evidence. A supported host
confirmation or discovery may also provide an optional checkout candidate
paired with that exact owner and host; it is unvalidated continuity context, not
repository or identity proof, and is never inferred from the ambient cwd.
Missing or unknown required evidence stops only its boundary for one concrete
decision or manual action; it must not be reconstructed from an owner report, a
provisional host identifier, or a child task.

## Owner dispatch boundary

A separate top-level owner task is an independently managed depth-0 root for
the shared provider and priming workflow, with its own checkout, reports, and
continuation. It is not a label for a nested controller child.

Keep inspect/monitor-only work separate from start-work. Inspect/monitor-only
may refresh, discover, reconcile pending creation, or report; it must not create
an owner task or begin provider priming. Start-work requires contextual
execution intent, concrete accepted scope, and applicable routine effect
authority, subject to the current host's actual task capability and
restrictions. A concrete request to advance the accepted batch supplies
routine authority for eligible owner creation, provisioning through
`issue-worktree-setup`, targeted owner instructions, and dependency-driven
continuation within that scope. Preserve compatible existing authority and
confirmed owner continuity without requesting a generic reapproval. Validate
the complete dispatch tuple, repository and owner/host identity, active source
state, and pending-creation recovery before creation or initial release. Empty
or conflicting intent or scope stops affected effects before dispatch; ask only
for the missing decision. A host denial reports the specific unavailable action
without a workaround. Continue independently eligible siblings. Start-work
authority does not grant publication, merge, recurring scheduling, destructive
cleanup, scope expansion, or a downstream owner gate; evaluate each separately
using its applicable current or previously supplied decision. Keep existing
source-status and archival rules.

When the host provides thread-management or automation tools, use those tools to
start, inspect, message, and archive owner threads. When those tools are absent,
report the needed manual routing action and keep the ledger in the
parent/controller thread.

## Batch Ledger

Maintain one compact current-state ledger with evidence references under
ROUTE-007-STATE. It has no history section, append-only log, execution diary or
coordinator archive. It is monitor state, not a tracker substitute or durable
source authority. Carry the current state across resumes; derive summaries
from its items instead of maintaining independent narrative state.

Before direct or coordinated creation, establish or recover this existing
ledger and the complete dispatch tuple. A fresh accepted route may initialize
current facts from supported evidence. A resumed historical attempt with
unavailable ledger or replay evidence waits or reports; never reconstruct prior
keys, digests, approvals, or bindings.

Allowed values: `source_provider: github | linear`. Additional providers
require an explicit provider boundary.

| Field                                          | Meaning                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wait_reason`                                  | Per-item pending wait: `owner_result`, `user_confirmation`, or `external_event`; coordinator sets before yielding, updates/clears on reconciliation. Owner-result uses existing registered owner/host and current dispatch/action binding; no second registry. Missing/unknown is ineligible for automated checks until normalized on authorized resume. |
| `source_provider`                              | Provider family for the source issue record.                                                                                                                                                                                                                                                                                                             |
| `source_issue_identifier`                      | Provider-native issue identity, such as `github:owner/repo#123` or `linear:ENG-123`.                                                                                                                                                                                                                                                                     |
| `source_issue_title`                           | Latest known source issue title.                                                                                                                                                                                                                                                                                                                         |
| `owner_thread_id`                              | Delegated owner thread that owns implementation or source-specific follow-up.                                                                                                                                                                                                                                                                            |
| `branch_name`                                  | Current owner branch, when known.                                                                                                                                                                                                                                                                                                                        |
| `pr_provider`                                  | PR provider, initially `github`; optional until a PR exists.                                                                                                                                                                                                                                                                                             |
| `pr_identifier`                                | Provider-native PR identity, optional until a PR exists.                                                                                                                                                                                                                                                                                                 |
| `current_head_sha`                             | Current branch or PR head SHA, optional until known.                                                                                                                                                                                                                                                                                                     |
| `current_gate_kind`                            | Waiting gate such as `issue-priming`, `plan-approval`, `review-response`, `ci-fix`, `merge-conflict`, `merge-routing`, `source-issue-reporting`, or `archival`.                                                                                                                                                                                          |
| `current_approved_owner_route_identity`        | Current approved owner-route identity required to validate progress receipts.                                                                                                                                                                                                                                                                            |
| `current_reviewed_plan_handoff_provenance`     | Selected preparation provenance (`reviewed-plan` or `execution-note`); legacy field name retained for receipt compatibility.                                                                                                                                                                                                                             |
| `source_issue_state_snapshot_digest`           | Digest of the provider-supported source-issue state snapshot used for the last decision.                                                                                                                                                                                                                                                                 |
| `last_owner_thread_report_digest`              | Digest of the last owner-thread gate report integrated by the parent.                                                                                                                                                                                                                                                                                    |
| `consumed_progress_receipt_sequences_by_route` | Bounded map of still-needed owner-route guards to highest accepted positive sequence; retire only under Operational retention, separately from approval/gate keys.                                                                                                                                                                                       |
| `last_routed_issue_priming_route_key`          | Full replay-sensitive issue-priming route key last sent.                                                                                                                                                                                                                                                                                                 |
| `last_routed_review_thread_set_digest`         | Digest for the last unresolved review-thread set routed.                                                                                                                                                                                                                                                                                                 |
| `last_routed_review_response_route_key`        | Full replay-sensitive review-response route key last sent.                                                                                                                                                                                                                                                                                               |
| `last_routed_ci_run_check_identifier`          | Check run, job, or workflow identifier for the last CI route. Diagnostic only and not authoritative for de-duplication.                                                                                                                                                                                                                                  |
| `last_routed_ci_fix_route_key`                 | Full replay-sensitive CI-fix route key last sent.                                                                                                                                                                                                                                                                                                        |
| `last_routed_merge_conflict_key`               | Merge-conflict route key last sent.                                                                                                                                                                                                                                                                                                                      |
| `last_routed_bot_review_signal_key`            | Review-bot signal route key last handled.                                                                                                                                                                                                                                                                                                                |
| `last_routed_source_issue_reporting_route_key` | Full replay-sensitive source-issue reporting route key last sent.                                                                                                                                                                                                                                                                                        |
| `last_reported_approval_waiting_key`           | Waiting or report-only approval-gate key recorded when approval evidence is missing, stale, or too broad.                                                                                                                                                                                                                                                |
| `last_routed_approval_gate_key`                | Approval-gate route key last sent after matching approval evidence is present.                                                                                                                                                                                                                                                                           |
| `last_routed_merge_routing_key`                | Merge-ready route key last sent to `pr-merge`.                                                                                                                                                                                                                                                                                                           |
| `last_routed_archival_key`                     | Terminal archival route key last confirmed or sent.                                                                                                                                                                                                                                                                                                      |

`last_routed_ci_run_check_identifier` is diagnostic, never authoritative for
de-duplication; replay-sensitive review-response and CI-fix use full keys.
`last_routed_approval_gate_key` records sent routes with matching approval;
report-only waiting uses `last_reported_approval_waiting_key`.

Before host creation, retain its original complete route key as controller
recovery evidence. A pending result adds its provisional host identifier only
for supported confirmation or discovery. Neither is an `owner_thread_id`,
route-key replacement, schema field, or durable notice. A source refresh,
including one with a changed digest, must reconcile that pending creation before
another dispatch and must not erase it or treat the provisional identifier as a
confirmed owner mapping.

## Post-delivery lifecycle reconciliation

Consume the cleanup owner's
[mechanism selection and verification](../git-workspace-cleanup/references/git-workspace-cleanup-usage.md#mechanism-selection-and-verification)
contract. Track delivery/accepted source disposition, retention, filesystem and
Git registration removal, local/remote branch disposition, host metadata, chat
archival, milestone closure and relay retirement as distinct observed facts in
existing item/obligation/result fields. No new ledger or audit history is needed.
Preserve the user's selected order and each operation's completion conditions.
An unresolved result holds only dependent actions. Never infer worktree deletion
from merged PRs, snapshots or archived chats, or a running queue from acceptance.

For a completed owner, default to evidence/responsibility transfer → owner chat
archival → reconcile issued removal effects → selected worktree removal → selected
local branch deletion, under
[cleanup mechanism selection](../git-workspace-cleanup/references/git-workspace-cleanup-usage.md#mechanism-selection-and-verification).
Explicit user ordering takes precedence. Before archival, the controller outside
the target accepts the cleanup obligation, required evidence stays usable outside
it, and no work/follow-up remains assigned to the terminal owner. Do not wake the
owner solely to remove its checkout or clear the transferred obligation.

Before any archive that could remove resources, verify each consumer has
released the original or accepted a usable replacement. A summary cannot
replace a binary in use. Protect the sole required evidence until preservation
is verified. If removal behavior is uncertain, protect the affected resources
before invoking the host.

Reuse an adequate final owner release and accessible durable outcome evidence;
do not require another custody acknowledgement or redundant raw copies after
consumers have ended. Missing historical review records do not retain completed
disposable scratch or establish completion. Completed owned detached reviews use
their completed-session adapter with current identity; eligible branch-attached
targets use exact workspace cleanup. Borrowed and actual primary checkouts remain
protected. Routine covered cleanup produces one verified outcome report, including
partial results and residual obligations; changed discard scope or a real blocker
still surfaces its specific required action.

Verify chat archival through supported host state and reconcile any worktree
removal it triggered. Archival does not prove protection released. A remaining
eligible checkout, including a completed host-managed checkout, may use the
cleanup helper's explicit-target mode. Unsupported archival or stale attachments
alone do not hold Git removal. Pending/unknown removal effects, active consumers,
explicit retention and Git guards still hold the selected resource. Record host
metadata reconciliation separately, with its identity and follow-up owner; do
not repeat an unsupported host operation without a relevant change. Never substitute broad cleanup. Track
already-absent versus newly removed resources and branch-only retries separately.
Protect unrelated unfinished work within a selected cleanup resource and
record any remaining obligation. Apply the archival checks independently of
verified merge.
Milestone closure and relay retirement each need their own authorized operation and
observed result; neither follows from chat archival or cleanup acceptance.

For milestone-linked delivery, use current or historical provider evidence
or a usable delivery reference to establish whether the PR closed the last
open issue. If a plausible final-issue trigger cannot be resolved, record the
specific applicability evidence gap. For a verified final issue, resolve the
repository instructions applicable at delivery and any linked workflow
guidance if the owner evidence does not establish applicability. Unreadable
required instructions also leave applicability unresolved. For an applicable rule, confirm
the required result from the merged PR or delivered revision and any other
evidence the rule requires. An omitted handoff or a closed milestone is
insufficient proof. If a required result is missing or its evidence is
unavailable, record the specific obligation and evidence gap separately from
verified merge and provider closure. Report repository closeout as unresolved,
and route any bounded correction through the existing owner and scope gates.
Do not replay verified effects or duplicate a pending correction or notice.
Continue independently eligible cleanup under existing custody and archival
guards. Where the applicable instructions impose no obligation, use ordinary
closeout.

## Operational retention

Each retained local artifact needs a named active consumer or explicit workflow
requirement, a usable location/reference, and a release condition in its existing
owner record. Reuse GitHub delivery evidence and stable copies when they satisfy
that requirement; do not preserve duplicates or whole worktrees for unspecified
future evidence. Release only when the identified consumer/requirement ends.
Keep the controller ledger and required review/recovery evidence under their
existing retention contracts; equivalent-copy substitution must satisfy those
owners' custody and integrity rules.

Review artifact lifecycle policy remains at its
[review lifecycle owner](../pr-review/references/review-lease-lifecycle-contract.md#target-retention-and-supersession-contract).

This section applies ROUTE-007-STATE to the existing fields above; it introduces
no schema or replacement persistence mechanism. Each retained value must serve
a current decision or one of these operational purposes:

- **Authority:** keep accepted scope and applicable authority references plus
  the current exact action/owner binding. Replace superseded approvals and
  head-dependent readiness; retain an old authority identity/reference only
  when required to reconcile an unresolved effect. A changed head does not
  revoke compatible standing scope. There is no approval history.
- **Pending effects:** keep the original complete route key, owner/host and
  repository binding, provisional creation identifier if any, and supported
  delivery/result reference until the operation is reconciled. Unknown results
  remain pending and prohibit blind retry. Once resolved, replace the pending
  marker with the verified outcome and any still-needed duplicate guard.
- **Route and receipt guards:** keep complete keys and each route's highest
  accepted sequence and acknowledged next sequence while delayed delivery,
  resumed reconciliation or route eligibility still requires them. Include
  the consumed handoff lookup in that operation's duplicate guard, even
  without a result. Apply the same route retirement rule. A binding
  change alone never removes another route's guard. Retire an entry only after
  all its effects/obligations resolve and that route cannot become eligible
  again under retained authority. A retired or unknown route cannot initialize
  authority, reset its sequence or continue from a delayed receipt: hold it for
  authoritative reconciliation. No transcript reconstruction is allowed.
- **Notices:** retain event, head, recipient, action and verified delivery
  across resume. Reconcile unknown sends before retrying. Release resolved
  guards only when delayed input cannot repeat delivery.

Remove resolved waiting keys and completed queued actions after accepting their
verified replacement; never retain them as current work. Replace superseded
model/install observations without treating unknown outcomes as successful.
For a verified merge, clear the corresponding receipt wait and queued merge
action before the next instruction or yield; retain independent unfinished
integration and cleanup obligations. A duplicate cannot restore that wait or
repeat the effect. Conflicting evidence holds the affected action for bounded
authoritative reconciliation.
Terminal items keep identity, disposition/evidence links, remaining accepted
obligations and only still-needed operational markers. Review findings,
diagnostics and recovery records remain at their existing owners; the ledger
links to them and neither copies nor deletes them. Resume compacts legacy
content by these same rules after authoritative reconciliation, then derives
summaries from the items. Missing evidence blocks the affected action.

At batch closeout, verify accepted delivery and required evidence at a durable
location outside the removal targets. Existing PR, issue and repository
evidence suffices when it covers the requirement. If required evidence exists
only in a selected resource, retain that resource until the evidence is usable
at its durable destination. Check monitor, owner and recovery consumers and
reconcile any unresolved effect or remaining obligation that needs the resource.
Retain the exact affected resource with the reason and release condition in
existing state, and continue independently eligible cleanup.

Verify applicable
[monitor retirement](../issue-batch-coordination/references/github-push.md#reconcile-delivery-and-stop)
before deleting any state it reads. An explicitly retained monitor or an
unverified stop holds the files and ledger it still needs. Verify cleanup
authority and exact targets for the selected batch ledger and each designated
disposable `.ephemeral/` file. Delete only those eligible paths and verify
their absence. Preserve other batches and unrelated files, including ignored
files. Use
[post-delivery lifecycle reconciliation](#post-delivery-lifecycle-reconciliation)
for independently eligible owner resources.

### Current-state scenarios

These hypothetical cases exercise operational retention; they do not add fields
or replace source/provider verification.

| Input                                                                                                        | Required current result                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Verified merge at H; old summary says review wait; merge remains queued; cleanup pending                     | Remove obsolete wait/queue, derive merged summary, retain cleanup obligation and verified merge reference. Do not repeat merge.                              |
| Authorized H2 replaces H; standing scope remains; H2 gates unavailable                                       | Replace head/readiness and exact binding; retain compatible standing scope. H evidence cannot pass H2 gates; unavailable evidence holds the affected action. |
| A receipt 1 consumed, B receipt 33 consumed, delayed A receipt 1; A can still recur                          | Retain A and B high-water guards. Reject duplicate A without continuation or approval-key update.                                                            |
| Owner completion conflicts with provider unresolved review                                                   | Keep conflict/evidence references explicit and refresh affected authority before action; do not claim completion.                                            |
| Legacy resume has stale summary/history, resolved blocker, uncertain creation K and review-owner diagnostics | Remove positively superseded claims/history, derive summary, retain K and provisional result until reconciled; preserve diagnostics at their owner.          |
| Completed C has no obligations and cannot regain eligibility; delayed C receipt arrives after retirement     | Remove unnecessary narrative/receipt state; retain compact terminal evidence. Delayed C cannot initialize authority or restart sequence numbering.           |
| Notice delivery is unknown when the provider event becomes superseded                                        | Keep unresolved delivery identity/outcome until reconciled; do not infer successful delivery, repeat blindly or drop required deduplication state.           |

The coordinator's [ledger reconciliation regression cases](../issue-batch-coordination/references/reporting-scenarios.md#ledger-reconciliation-regression-cases)
provide equivalent source/Claude/Codex inputs and held-out outcomes for verified
cleanup with stale cross-item claims, unresolved cleanup with a mismatched
preserved copy, and delayed reports/receipts. These cases distinguish current
evidence custody from immutable original bindings and check unchanged repeats
for duplicate effects or history entries. The recorded baseline is bounded
agent-driven simulation, not live-host proof or new routing authority.

## Controller-Held Approved-Route Facts

For receipt validation, the router holds controller approval, validated initial
owner-handoff, and resumed-route facts: provider, issue, owner ID, approved
route identity, selected preparation kind/path/digest and its provenance,
refreshed source-state digest, and current head when a branch or PR exists.
`reviewed-plan` retains the actual reviewed digest, real combined planning review producer and
non-authorizing auto-handoff identity. `execution-note` retains the guarded note
path/digest, current issue-authority validation and existing owner identity,
without combined planning review or auto-handoff claims. Missing, mixed, stale or fabricated provenance
fails closed; neither variant grants publication or provider-mutation authority.
Before any receipt, record an initial
handoff only from the recorded owner, matching current provider/issue, with the
controller-validated tuple. Only router source refresh supplies the source-state
digest; an owner handoff cannot initialize or refresh it. A receipt cannot
initialize, refresh, authenticate, or validate these controller-local facts;
they are not a receipt artifact, schema, or persistence system.

The confirmed owner/host binding retains independently proven expected
repository, canonical issue, and complete key. Before keyed-route retention,
approved-route derivation, receipt acceptance, or continuation, compare the
current repository to it with supported canonical identity, allowing equivalent
aliases. A missing, ambiguous, or mismatched repository waits or reports,
retaining original owner, key, and binding with no receipt effect. Do not replace
the binding from changed input, checkout, report, or receipt.

`current_approved_owner_route_identity` is the controller-derived current
issue-authority identity: provider, issue, owner ID, issue-authority approval,
selected preparation kind and exact identity/provenance, and refreshed
source-state digest. A changed kind or preparation identity changes route facts.
Record it before a receipt; changed components create a new identity. It is not
owner- or receipt-supplied. Its approval identity is the complete
`last_routed_issue_priming_route_key` recorded before or at source-specific
handoff. An initial report may echo that key only for equality; it cannot create
it. Missing or mismatched keys wait or require manual action.

Unknown provider states are reported as waiting rather than coerced into GitHub
or Linear terminology.

For each eligible handoff, identify the next effect, actor, original approval
reference, remaining gate and condition that invalidates the binding. When
a dependency releases a slot, route an independently ready successor within
retained authority. Refer unresolved design to the delegated decision owner;
escalate missing, revoked, expanded or explicitly reserved authority.

For cross-host proof, carry the candidate reference, claim, responsible host,
blocked delivery stage and release condition. The consumer defines acceptance.
Record focused finding verification separately from full candidate review.
Finish checkout writers before capturing review inputs. Carry prior findings
and the reason for a changed plan into a new review. On closeout, report slot
release, archival and checkout removal independently with any remaining owner.

## Covered Same-Owner Delivery

Use same-owner continuation as the ordinary path when the controller-established
handoff validates actual human authority for both publication and conditional
merge of the same accepted issue/repository within its branch and scope
constraints. The existing owner must retain its confirmed host binding,
controller-held approved-route identity and issue-authority facts, selected
preparation provenance, and supported reporting path. Verify the original
human evidence and its continuing applicability; a copied assertion, `--auto`,
planning PASS, idle status or missing field cannot establish eligibility.

The handoff retains these facts through the existing authority, action and
result records, without a new schema or permission registry. It explicitly
bounds local refresh to the covered effects and names controller-owned facts
that the owner cannot replace. Missing, inaccessible, stale or conflicting
required evidence holds the affected action for its existing coordinator/router
path; it does not silently select this exception.

Within that unchanged handoff, the owner refreshes the exact per-effect action
binding immediately before each effect: canonical issue/repository, PR when
known, owner/host, branch/current head, gate, allowed effect, relevant complete
action route key and current prerequisite evidence. Local refresh can bind a
new head or live review/check state to an already covered action; it cannot
create or replace controller-held approved-route identities, issue-authority
or source-state digests, receipt sequences/acknowledgements, recipients or
effect scope. A required replacement returns to coordination before the effect.
The fresh action binding is evidence of compatibility, never self-approval.
Existing controller ledger writes and route/receipt validation remain exclusive
to their owners; an active owner does not manufacture recovery receipts.

1. After implementation, required local checks and independent Phase 7
   prepublication review, refresh the exact publication binding and invoke the
   publication owner without another coordinator release or acknowledgement.
   Initial publication retains `play-branch-finish`'s ready-for-review default;
   corrections retain their concrete pre-push gate and validation sequence.
2. Obtain required independent review and CI for the published current head.
   Preserve review-thread disposition, protections, mergeability and every
   other applicable merge prerequisite. Failed checks follow existing repair
   and disposition rules; this contract grants no repair or bypass authority.
3. Refresh the exact merge binding immediately before invoking `pr-merge` in
   the same owner. `pr-merge` owns merge verification and separately authorized
   scoped cleanup; priming itself never acquires merge effects. Report the
   verified result and remaining obligations through the retained reporting path.

A changed head invalidates dependent readiness, review and action evidence,
not compatible standing scope. Refresh required evidence without a new release
when the retained controller facts remain valid. Promptly deliver material
published-head/readiness invalidation and dependency-readiness reports needed
by the coordinator or siblings; do not wait for acknowledgement or suppress a
distinct coordination action. The coordinator retains dependency routing,
shared-resource decisions, ledger writes and batch closure. Its next-action-
and-yield rule applies to coordinator routing passes, not to this covered local
sequence. A successful completion report needs no routine acknowledgement.

Hold only the affected action and report the specific need for PR-only,
missing, revoked or conflicting authority; scope expansion; a reserved human
decision; an uncovered effect or recipient; a cross-owner dependency or shared
resource decision; an unresolved choice; a required-gate exception; or an
actual host approval restriction. Independently authorized work may continue. Report a host denial for the
exact action and hold it without switching hosts or workflows to bypass it.
No new paid-run, cleanup, messaging or provider-mutation powers are granted.

Before retrying publication or merge, reconcile any uncertain prior effect
against authoritative provider results at its exact identity. Retain unresolved
bindings until reconciled; an attempt or a changed key proves neither failure
nor success. Verified publication or merge suppresses the same effect on
repeated delivery. Existing route deduplication, receipt replay, continuity
and terminal guards remain intact. This exception does not authorize general
progress polling or closure of the batch by an owner.

## Provider And Workflow Boundaries

- `github-issue-priming` owns GitHub issue fetching, evidence persistence,
  worktree setup, and handoff into `issue-priming-workflow`.
- `linear-issue-priming` owns Linear issue fetching, evidence persistence,
  worktree setup, and handoff into `issue-priming-workflow`.
- `issue-worktree-setup` owns native-first provisioning and checkout adoption.
  Without an explicitly paired candidate, validate the invocation repository
  against the expected repository before provisioning on a batch route. Validate
  the selected checkout before evidence writes, accepting proven canonical aliases.
  Reuse a validated candidate with existing issue work. An unrelated, mismatched,
  or ambiguous candidate stops before writes, branch repurposing, or fallback.
- `issue-priming-workflow` owns gate, research, brainstorming, planning, implementation, branch review, and Phase 8 PR-creation handoff and preconditions in `--auto` mode.
- `play-review-response` owns review-thread replies and resolution behavior.
- CI-fix routing uses an available provider-specific CI-failure repair skill or
  workflow capability for the PR provider. Availability requires observable
  capability evidence from the current session skill/workflow catalog or an
  explicit parent-provided provider-specific CI-fix workflow name.
  `github:gh-fix-ci` is allowed only when it appears as observed
  session-provided capability evidence; the router must not name it as a
  source-owned required workflow.
- If no provider-specific CI-fix workflow is available for the PR provider,
  failing CI waits with the missing workflow reported. Missing
  provider-specific CI-fix capability fails closed to waiting or manual action;
  do not rerun CI directly and do not fall back to `pr-merge` for repair
  outside the merge path.
- `pr-merge` owns GitHub PR CI event waits inside the merge path, final merge execution, scoped post-merge cleanup, and merge-result reporting.
- `branch-review` is used only when the owning workflow requires a local branch-review gate before PR update or merge.
- `play-branch-finish` owns pushing branches, running PR creation side effects, posting caller-supplied assumptions or nits, and preserving the branch and worktree after PR creation when an owning workflow hands off to it.
- `pr-authoring` owns PR title/body policy, title/body composition, and pre-merge title/body validation, but must not create, edit, comment on, or merge PRs.
- source-issue status updates remain provider-specific delegated work, not a generic batch-routing side effect.
- If no provider-specific source-issue reporting workflow is available for the
  source provider and requested source-specific side effect, report waiting or
  manual action with the missing workflow and next safe action; do not mutate
  the source issue directly and do not route to a generic fallback workflow.

Do not directly implement code, resolve conflicts, author PR replies, rerun CI,
merge, update issue status, or archive threads when an owning workflow must do
or confirm that work.

## Observation and uncertain-effect recovery

Before routing, acting, or reporting, compare an incoming owner or provider
observation with retained current facts for the same item and
operation. Use supported event or operation identity, applicable revision or
head, and verification evidence to establish comparability and freshness;
delivery and observation timestamps alone cannot order effects. A duplicate
or superseded observation does not replace verified current facts, reopen a
resolved blocker, trigger a notification, or consume or repeat a route key.
For conflicting or incomparable observations, refresh only the affected
authoritative owner or provider state, then classify from the reconciled
current facts. Missing identity, required head, or freshness evidence holds
the affected action. Replace obsolete claims and apply Operational retention
to the compact authority, route, receipt and pending-effect markers.

On resume after an observation may have been interrupted before its record,
refresh the affected authoritative state before consuming it. If an effect may
have occurred before its route or delivery record was retained, reconcile the
supported owner, host, or provider result and the original route identity
before retrying; an unknown result waits. Authorization, dispatch or delivery,
observed owner start, and verified completion each require their own supported
evidence. None implies the next stage. An absent approval, authority binding,
or replay fact cannot be reconstructed from status or transcript. Apply the
existing creation, approval, receipt, and route-specific safeguards after this
reconciliation; it grants no new effect authority.

## Event reconciliation

This is one bounded reconciliation pass for an explicit request or delivered
report/event, not an unattended owner-progress loop. Apply the coordinator's
[bounded observation boundary](../issue-batch-coordination/SKILL.md#reporting-path-and-bounded-observation)
without invoking it back: repeated owner reads, snapshots, or waits to discover
ordinary progress or a gate are prohibited, regardless of tool or interval.
Initial binding, received-report validation, explicit user status,
the [missing terminal handoff check](../issue-batch-coordination/SKILL.md#missing-terminal-handoff) and recovery
of a concrete uncertain operation end at the named fact/result or its specific
unresolved gap. After routing, yield for owner reports and authorized provider events.

Before unattended owner release, apply the shared
[priming Inputs](../issue-priming-workflow/SKILL.md#inputs), the owning
reporting-authority procedure. Carry its retained reporting fields and accessible
original evidence alongside the unchanged route binding. Reuse the coordinator's
compatible setup validation; apply Inputs for denial, missing evidence or changed
recipients/effects, without a new key, message schema or polling fallback.

For compatible-owner reuse, after active start-work/reuse authority and the
existing canonical issue, exact owner/host, repository and route checks pass,
deliver the existing shared Inputs reporting fields and original sender-visible
evidence to that exact owner in an authorized reporting-context-only handoff.
The owner applies shared Inputs validation before the adopted reporting path
is relied on. Establish supported delivery plus owner validation from existing
handoff/host results, ending at confirmation or the specific gap; send success
alone does not establish readiness. If current valid context is verifiably
retained, reuse it without a duplicate message. Missing, unknown, unsupported,
unauthorized or unverifiable delivery/validation holds reporting adoption.
Read-only discovery never sends this handoff or adopts reporting context.
This requirement applies to both mapped-owner reuse and confirmed compatible
reuse found during active dispatch. Do not re-prime, release another initial
continuation, replace original keys, reset receipts, or require a routine
progress acknowledgement; independent authorized local work continues.

For a coordinator-owned successor transition, apply the coordinator's
[Controller recovery](../issue-batch-coordination/SKILL.md#controller-recovery)
rebinding readiness before dispatch through the successor. Preserve exact
owner/repository/route/receipt guards; a changed controller recipient does not
initialize a new execution route or supply effect authority.

For each affected batch item:

1. Refresh source-issue state through the provider surface when available.
2. Classify source-issue state before deciding whether missing-owner issue
   priming is valid.
3. If `owner_thread_id` is missing, first reconcile any pending owner creation
   through supported host result or supported read-only compatible-owner
   discovery bound to that attempt's retained original complete route key. A
   pending result waits or reports when it cannot yet be confirmed; changed
   source state does not authorize a second dispatch or erase its original key
   and suppression. With no pending result, inspect/monitor-only first proves
   the expected repository and canonical issue identity, then performs
   supported read-only compatible-owner discovery. A
   unique compatible confirmed depth-0 owner maps to that exact owner/host and
   continues ordinary monitoring without provider priming. No match, unknown
   discovery capability, or unknown or ambiguous owner identity waits or reports
   without effects. This discovery requires neither creation nor start-work
   authority and records no dispatch key. Inspect/monitor-only ends after that
   reconciliation, mapping, or report. Independently of that missing-owner
   branch, a monitor-only discovery mapping has an `owner_thread_id` but no
   approved route key; it remains mapping-only until a later active start-work
   pass. That later pass enters the compatible-owner reuse transition below,
   not missing-owner discovery or creation. Before it can reuse the mapped
   owner, reconcile any pending original creation first and retain its original
   key unchanged. Then prove the provider-native argument and expected
   repository from controller-held source/project context, independently of any
   candidate checkout, and compute the complete issue-priming route key from
   the actual observed missing-owner/discovery state. Missing expected
   repository context is one missing decision: wait or report before dispatch.
   Before retaining an already bound recorded matching key, compare the current
   independently proven expected repository to its retained confirmed-owner/host
   binding. A missing, ambiguous, or mismatched comparison waits or reports and
   retains the original owner, key, and binding; do not initialize or replace
   it. For an unkeyed discovered mapping, validate the
   complete controller tuple and current active start-work authority, then
   revalidate the exact supported owner/host as a compatible **top-level owner
   task**. The complete tuple includes provider, canonical provider-prefixed
   issue identity, current active eligibility and source-state digest,
   independently proven provider-native argument and expected repository,
   complete route key, work intent, and applicable effect authority. Missing,
   stale, conflicting, unauthorized, or incompatible facts retain the mapping
   and wait or report. A compatible mapped owner records that existing complete
   key while retaining its binding; it does not create an owner, begin provider
   priming, or release an initial continuation. It proceeds through the existing
   validated owner-handoff, selected preparation provenance, controller-held approved
   route identity, and sequence-acknowledgement prerequisites before any receipt
   consumption. Only for an item whose `owner_thread_id` remains missing after
   that reconciliation, use this owner-dispatch sequence: validate the complete
   dispatch tuple and current effect authority; discover a compatible existing
   **top-level owner task** using that key; and, only when no compatible owner
   exists, preflight host task-creation capability before retaining an in-flight
   attempt and creating one separate top-level owner task with the
   source-specific priming prompt as its initial work. Missing or unknown
   creation capability waits or reports before creation; do not invent an
   identity from a checkout. For a newly authorized, user-visible Issue
   conversation, name the native task with the Issue identifier and the
   assigned result (for example, `#1015 Verify rollback on Windows`). On a
   host that lists a dedicated workspace separately, verify its visible title
   as well. Preserve a shared workspace name. Use the confirmed host/session
   binding for reuse even if the old title is unclear; a naming failure
   requires repairing the existing task, never another creation.
   Host confirmation must identify the actual depth-0
   owner and scoped host before the binding is released.
   A nested controller child is never an owner substitute. Reuse a confirmed
   compatible owner and its branch or checkout continuity without re-priming
   it. When supported confirmation or discovery provides an optional checkout
   candidate, retain it only with its exact confirmed owner/host and expected
   repository context; it remains optional, unvalidated, and non-authorizing.
   Record
   `last_routed_issue_priming_route_key` only for compatible confirmed reuse or
   host acceptance with a pending or confirmed creation result. A definitive
   host denial that proves no creation occurred clears only that attempt's
   in-flight suppression and leaves no routed key, so a later authorized
   same-key retry is eligible. An unknown result remains pending for
   reconciliation before any retry, including after a source-digest refresh;
   never clear it or record it as an accepted denial. Record an
   `owner_thread_id` only from supported host evidence that confirms the
   mapping; report host denial separately from missing user authority. The
   controller binds that confirmation to the expected repository, canonical
   provider-prefixed source issue identifier, and exact route key, and includes
   the actual owner ID plus host identity when task IDs are host-scoped. A host
   confirmation establishes that mapping but does not authorize work. An initial
   creation prompt may arrive before confirmation, but it must wait without
   artifact writes or research until a controller continuation delivers the
   binding. GitHub items use
   `github-issue-priming`; Linear items use `linear-issue-priming`.
   Convert provider-prefixed `source_issue_identifier` values into
   provider-native entrypoint arguments before invoking source-specific issue
   priming. GitHub conversion must preserve repository identity as a full issue
   URL, or as a bare issue number only when current repository context is
   explicitly proven. Linear conversion must pass an accepted Linear identifier
   such as `ENG-123` or a Linear issue URL. If provider-native conversion
   cannot be proven, report waiting instead of guessing. Before routing
   source-specific issue priming, compute the complete `issue-priming` route key
   from source provider, source issue identifier, source-state digest,
   provider-native entrypoint argument, and missing-owner state. If
   `last_routed_issue_priming_route_key` already matches that complete key and
   `owner_thread_id` is still missing, wait, inspect, or report instead of
   routing another source-specific priming entrypoint or owner task. Missing
   route-key evidence fails closed to waiting or manual action. For an eligible
   initial binding/release only, supply the recorded complete key, canonical
   provider-prefixed
   `source_issue_identifier`, independently proven expected repository, and
   host-confirmed owner binding, plus the optional paired checkout candidate
   when present, as non-authorizing controller handoff context to the
   source-specific issue-priming prompt. Alongside those unchanged bindings,
   supply the shared Inputs reporting fields: `batch-reporting-recipient-id`,
   `batch-reporting-recipient-host-identity` when host-scoped,
   `batch-reporting-scope`, and `batch-reporting-authorization-reference` when
   the sending host requires human authorization. Supply the original
   sender-accessible actual-human evidence locator, or retain a demonstrably
   supported no-human-authorization policy basis with scope. Validate recipient,
   sender/host, scope and evidence before unattended release; missing required,
   inaccessible, unverifiable or mismatched context holds only that affected
   boundary with its concrete gap. Both GitHub and Linear entrypoints preserve
   these facts and any supported exception basis unchanged into normalized
   shared Inputs; they cannot drop facts or fabricate permission. The source
   entrypoint must preserve the
   received complete key, canonical source issue identifier, independently
   proven expected repository, and host-confirmed owner binding unchanged into
   the shared issue-priming workflow, and pass the optional paired checkout
   candidate to `issue-worktree-setup` for its existing validation. It must not
   derive expected repository identity from the candidate checkout or derive,
   replace, or shorten the canonical source issue identifier. The shared
   issue-priming workflow may only forward that received route key unchanged
   into its initial owner-handoff report for equality comparison and must use
   the received canonical identifier for batch reports. Missing, provisional,
   changed, or mismatched binding context must wait or report before artifact
   writes or research. Record the host-confirmed
   created or located owner-thread mapping before continuing the item. Only active source issues
   with missing owner threads route to source-specific issue priming. Terminal,
   duplicate, abandoned, blocked, or unknown no-owner states wait or report
   instead of creating owner work.
4. After missing-owner reconciliation, independently of whether
   `owner_thread_id` is now present, use the retained pending-creation recovery
   facts to identify a confirmed owner still waiting for its initial binding
   continuation. Before that continuation, refresh that exact owner's supported
   host state. A waiting or resumable idle owner is eligible for the ordinary
   initial-release-once gate. Unknown state waits; definitively unavailable,
   cancelled, archived, failed, or non-resumable state reports unavailable for
   the existing controller/manual reconciliation. In every unavailable case,
   retain the confirmed mapping and pending recovery without release,
   replacement, unarchive, deletion, or clearing suppression. For an eligible
   owner, compare the current source digest, provider-native argument,
   repository, canonical issue, owner/host identity, intent, and authority to
   the retained dispatch facts. The expected missing-to-confirmed mapping alone
   keeps the original complete route key unchanged; any other drift waits or
   reports. An optional checkout candidate stays paired to that owner/host and
   expected repository but is not repository proof or an initial-release fact.
   Only when every retained fact remains current and compatible, release that
   waiting top-level owner once to the matching provider entrypoint with the
   original key and confirmed owner binding unchanged, explicitly including the
   optional candidate when present. Its absence uses the existing no-candidate
   path, and an existing active compatible owner is never re-primed only to
   transport one. When the
   recovery facts show that the initial continuation was already sent, continue
   the existing owner lifecycle without another initial release.
   Host-confirmed depth-0 creation followed by direct delivery of that complete
   binding to the same owner suffices for the fresh consumer handoff; no
   separate owner-discovery or current-task identity operation is required.
   An intact continuation of that binding needs no repeated identity discovery.
   Pending or provisional creation, unknown delivery, or conflicting evidence
   does not qualify. For ambiguous or recovered binding, compare supported
   current host evidence with the retained owner and scoped host; on Codex use
   the actual executing host-provided `CODEX_THREAD_ID`, never an expected ID
   assigned to that variable. Missing recovery evidence waits or reports the
   unresolved fact, and a mismatch stops the affected route. Keep repository,
   checkout, and action-permission gates before effects.
5. After an initial binding, yield for the required delivered initial owner
   handoff or gate report, then validate it through supported evidence before
   consumption. Creation, a worktree, a queued task, or a sent continuation is
   not readiness. A concrete uncertain delivery uses bounded result recovery;
   retain an unresolved outcome and expose its gap when recovery is exhausted.
   Do not repeatedly refresh owner state or wait to discover progress, blindly
   resend, or infer readiness from silence.
6. Refresh current source and PR state, and reconcile incoming observations
   under the observation and uncertain-effect recovery rule before replacing
   current facts or routing. Apply the canonical
   `issue-priming-workflow` genuine-gate classification while preserving the
   router's PR, source-issue, publication, and terminal precedence before any
   non-gate receipt continuation: when current evidence identifies a canonical
   genuine gate, use its gate path and do not consume a receipt. Stale gate
   evidence remains a gate and cannot be bypassed by a receipt.
   An active owner already authorized on an intact route continues its
   non-gate work without routine acknowledgement or a new receipt exchange.
   Receipt validation below applies when an interrupted or resumable idle
   owner needs continuation; it does not turn ordinary active progress into
   a new gate or user notice.
7. At initial approval, validated initial owner handoff, and on a resumed route,
   use the router's existing controller-held approved-route facts to first
   compare the current independently proven expected repository to the retained
   confirmed-owner/host binding, then derive and record
   `current_approved_owner_route_identity`, including the refreshed
   source-issue state snapshot digest. Keep the refreshed current head SHA as a
   separate mandatory receipt comparison whenever a branch or PR exists. Record
   `current_reviewed_plan_handoff_provenance` from the explicit preparation
   variant defined above. This legacy-named controller-local slot accepts an
   Execution Note identity, never fabricated planning approval; no ledger
   schema or durable field is renamed. Only the router records or refreshes
   these bindings from those controller-held facts. A receipt must not
   initialize, refresh, authenticate, or validate either current binding.
   Missing controller-held facts fail closed rather than being inferred from a
   receipt. Retain the highest accepted progress sequence for every route still
   required under Operational retention; a changed binding selects a different
   map entry and cannot by itself clear an earlier guard. This
   controller-local replay state is not a generalized event store or new
   persistence system. Before the first receipt on a route, the
   controller's continuation dispatch acknowledges that route's initial
   required positive sequence and refreshed source-issue state snapshot digest
   to the same owner.
8. Before remaining gate classification, compare the current independently
   proven expected repository to the retained confirmed-owner/host binding, then
   validate every unfinished non-gate progress receipt fact against the current
   item: the same approved route
   (`current_approved_owner_route_identity`), selected preparation provenance
   (`current_reviewed_plan_handoff_provenance`), refreshed source-issue state
   snapshot digest, current head when required (the receipt must carry the
   current head SHA and it must match the refreshed controller-held head), and
   unfinished non-gate evidence. A missing current binding, missing required
   source-state digest or head, or stale route/provenance/source-state/head
   mismatch fails closed to waiting or manual action.
   Only after those checks pass, require a positive progress sequence equal to
   the controller-acknowledged next required sequence, then record the highest
   accepted sequence in the matching per-route map entry, separately
   from approval and gate-report keys, before continuing the same owner route.
   The continuation dispatch acknowledges that route's next required sequence
   and refreshed source-issue state snapshot digest to the same owner; the
   producer must echo both acknowledged values rather than infer sequence or
   source-state from a resumed or compacted thread. If that record or
   acknowledgement cannot be retained, fail closed to waiting or manual action;
   only after it succeeds may the router consume the verified new receipt by
   continuing. A receipt A at sequence 1, receipt B at sequence 33, then receipt A again at
   sequence 1 is older than A's retained map entry and is a repeat: do not
   continue the route again or update any approval key. Missing, repeated,
   non-positive, or non-increasing progress sequences fail closed; route
   changes alone must not evict still-needed guards. Retired or unknown routes
   cannot restart from a delayed receipt. Missing identity, route
   provenance, or unfinished non-gate evidence fails closed to waiting or
   manual action. A genuine gate does not qualify as progress.
9. For an item without receipt continuation, classify any remaining gate using
   PR gate precedence, source-issue state, and any owner-thread report.
10. Compare the gate's duplicate-route key with the ledger.
11. Route only when the route key is new or the current state invalidates the
    prior route.
12. Record the route, approval, waiting reason, or terminal state in the ledger.
13. Report the monitor pass.

If a required live-state surface is unavailable, report the item as waiting
with the missing surface and the next safe manual command or workflow.

## Duplicate Route Keys

Every route key is scoped to the source provider and source issue identifier,
then narrowed by the current state identifier that makes the route unique.
Never reuse a prior route when the head SHA or relevant state digest changed.

| Route type               | Required key components                                                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue-priming`          | source provider, source issue identifier, source-issue state digest, provider-native entrypoint argument, missing-owner state.                                                                                                   |
| `review-response`        | source provider, source issue identifier, PR provider, PR identifier, head SHA, unresolved-thread-set digest.                                                                                                                    |
| `ci-fix`                 | source provider, source issue identifier, PR provider, PR identifier, head SHA, check run ID or failing run/check identifier.                                                                                                    |
| `merge-conflict`         | source provider, source issue identifier, PR provider, PR identifier, head SHA, mergeability state, proven base branch or base evidence digest.                                                                                  |
| `source-issue-state`     | source provider, source issue identifier, source-issue state digest.                                                                                                                                                             |
| `source-issue-reporting` | source provider, source issue identifier, owner thread ID, gate kind, owner-thread report digest or source-issue reporting gate digest, requested provider-specific side effect, source-issue state digest, head SHA when known. |
| `approval-gate`          | source provider, source issue identifier, owner thread ID, gate kind, approval-gate digest, source-issue state digest, head SHA when known.                                                                                      |
| `bot-review-signal`      | source provider, source issue identifier, PR provider, PR identifier, head SHA, bot signal digest.                                                                                                                               |
| `merge-routing`          | source provider, source issue identifier, PR provider, PR identifier, head SHA, CI state, mergeability state, branch-protection/review state, bot signal digest when configured.                                                 |
| `archival`               | source provider, source issue identifier, owner thread ID, terminal PR or source-state digest.                                                                                                                                   |

The route key prevents duplicate routes after monitor resumes, context
compaction, duplicate notices, or owner-thread re-reporting. A changed key means
the parent must re-evaluate from fresh state rather than treating prior routing
as still current. For eligible covered same-owner effects, the owner refreshes
the action key under [Covered Same-Owner Delivery](#covered-same-owner-delivery)
without replacing the controller-approved route identity or its replay guards.

Persist the complete route key after routing; partial fields such as only the
unresolved-thread-set digest or only the check identifier are diagnostic hints,
not replay authority.
`issue-priming` route keys suppress duplicate owner dispatch and source-specific
priming while `owner_thread_id` remains missing for the same complete key.
Pending creation must be reconciled before a changed key is treated as a new
dispatch opportunity. Missing
source-state digest or provider-native entrypoint argument makes the
issue-priming key incomplete and must fail closed to waiting or manual action.
`source-issue-reporting` is distinct from `source-issue-state` and must not
reuse the source-state monitoring key for provider-specific reporting side
effects.
`approval-gate` route keys include the source-issue state digest so source-state
changes invalidate pre-PR approval routing.
`merge-routing` route keys include CI state so pending, timed-out pending, and
green merge-path states do not suppress each other as duplicates.
Report-only waiting state must not update `last_routed_approval_gate_key`.
Approval-gate duplicate suppression uses `last_routed_approval_gate_key` only
after matching approval evidence has been routed to the owner thread.

## PR Gate Precedence

For PR providers that expose these signals, evaluate gates in this order:

1. For a draft PR, reconcile its concrete stated reason and clearing condition
   against current owner/provider evidence. A valid remaining reason waits;
   missing or unclear reasons route clarification to the existing owner under
   current authority. When the reason is verified cleared and applicable
   publication prerequisites hold, route the ready-for-review transition to
   that owner under exact current PR/head and retained applicable authority,
   using existing gate, route and receipt rules. Ordinary pending post-push CI
   or Connector review alone does not justify retaining draft status. Honor
   explicit applicable human instructions or repository requirements to retain
   draft; obtain only a genuinely missing decision. Verify provider non-draft
   state before recording transition success or proceeding to merge routing.
   Unknown or failed transitions remain unresolved; never promote directly,
   waive publication prerequisites or merge gates, or create a duplicate owner.
2. Reconcile supported current PR/head review evidence under the accepted
   conditional policy in ROUTE-007-REVIEW for both initial and corrected
   published heads. Applicable completed passing/thumbs-up Connector evidence
   may satisfy its review condition after findings/nits disposition; eyes blocks only while
   genuinely pending. A completed current provider result overrides lingering
   reactions. Active blocking results still block merge. Missing, ambiguous,
   stale, or incomplete required evidence waits; without accepted policy,
   preserve configured gates.
3. Stale approval signals tied to an older head SHA do not count.
4. Merge conflicts route to the owner thread for the PR's current base branch when a PR exists, or for configured/default base evidence when no PR base is known. Unknown base evidence waits instead of assuming `origin/main`; do not assume `origin/main` unless it is proven as the current or configured base.
5. Unresolved inline review threads route to the review-response workflow unless already routed for the same complete review-response route key, including source provider, source issue identifier, PR provider, PR identifier, head SHA, and unresolved-thread-set digest.
6. Failing CI routes to the CI-fix workflow only when the current failing run/check requires repair work outside PR-merge's CI wait. CI-fix routing also requires a provider-specific CI-fix workflow to be available. When that workflow is unavailable, report waiting with the missing workflow.
7. Otherwise merge-ready PRs that require explicit human merge approval wait until matching human merge approval evidence is present.
8. Merge-ready PRs route to `pr-merge` only when all configured gates pass:
   non-draft, CI-green or pending CI, conflict-free, no unresolved review
   threads, no active blocking bot signal, branch protection permits merge or
   is compatible with waiting for CI, any required human merge approval is
   present, and the configured review condition is satisfied by fresh current-head
   evidence, including an accepted conditional result when applicable.

Pending CI that is already inside the merge path belongs to `pr-merge`,
not a separate CI-fix route. A provider that does not expose one signal should
record `unknown` for that signal and continue only when the remaining gates
make the route safe; unknown required merge evidence means wait.
Pending CI routes to `pr-merge` for an event wait only after every non-CI merge gate
is satisfied. Non-CI merge gates include non-draft status, conflict-free or
mergeable state, no unresolved review threads, no active blocking bot signal,
branch protection and review state compatible with waiting for CI, required
human merge approval when policy requires it, and the configured review
condition satisfied by fresh current-head evidence under the applicable policy.
`pr-merge` may merge only after pending CI becomes green and current merge protections still pass. Failing CI that
requires repair is not a pending merge-path event wait.

Use Connector-first published-head selection under the accepted conditional
policy, including after corrections. A changed commit alone does not add
`pr-review` when applicable completed passing/thumbs-up current-head Connector
evidence satisfies the condition.
Pending review waits; slow review, lingering reactions, or missing/ambiguous head
association cannot independently establish confirmed quota/unavailability.

Confirmed Connector quota/unavailability routes observation to the coordinator
for one dedicated independent ordinary host task invoking `pr-review`.
Retain the existing complete `bot-review-signal` key and context; reconcile and
reuse or suppress the unchanged fallback rather than duplicate tasks or review
requests. Reuse compatible registered ownership before creation. Register the
supported task identity, repository/PR/reviewed head and coordinator recipient/host
with authorized reporting and independence from the implementation owner in
existing state. A coordinator child agent cannot replace the top-level workflow
owner; internal review delegation, scope, artifacts, posting and lifecycle belong
to `pr-review`. Missing ordinary-task dispatch or messaging capability reports its
specific limitation without a silent alternative execution mechanism.
Only a complete current passing review with required verification references
received through that bound reporting path passes the
review condition, never task creation, completion status alone, partial evidence,
or same-account GitHub APPROVE. Findings return to the implementation owner;
missing authority, control, bindings or verdict waits or reports. Dispatch does
not imply GitHub posting authority.

Returning or concurrent Connector evidence is reconciled with that owner and
current PR/head without duplicate dispatch, lost findings or conflicting
readiness. Restoration does not silently cancel the task or discard retained
result, disposition or cleanup obligations. Receive verdict readiness separately
from retained resources and outstanding cleanup. The dedicated owner keeps
review-resource custody under `pr-review` until consumer release and lifecycle
gates permit retirement; ordinary-task archival still requires terminal and
pending-work checks. Verdict readiness alone cannot clear cleanup obligations.

For authorized in-scope corrections, preserve covered fix/publication authority
without a generic renewed request, while requiring the review-response concrete
pre-push summary of exact changes/commit, verification, classified dispositions
and intended actions. Validate the local candidate and refresh the exact
branch/head binding for the covered plain update before its publication. After
successful publication, apply the same Connector-first selection to the current
published head before review readiness or merge. Applicable completed
passing/thumbs-up Connector evidence satisfies the accepted condition without an extra automatic `pr-review`;
when that workflow is selected, its existing full-versus-narrow follow-up scope
and required verification remain required. A changed local or remote head invalidates old-head approval;
carry applicable prior coverage only as context. Refresh the existing affected
action/route binding against the new head before each effect. A failed push
leaves the candidate unpublished; neither the summary nor a follow-up request
establishes publication success. Scope expansion, new choices, exceptions, or missing authority use
the existing owner/approval gate. This does not change report-only reviewer nits,
thread permissions/refetches, feedback, CI, or protection requirements.

## Source-Issue State

Normalize only the generic state category:

| Generic state      | Routing behavior                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `active`           | Yield for an owner report or authorized PR event.                                                           |
| `blocked`          | Report waiting unless an owner workflow owns the unblocking action.                                         |
| `duplicate`        | Report waiting for provider-specific disposition or delegated source-issue handling.                        |
| `abandoned`        | Route archival only after PR/source terminal checks and no pending work.                                    |
| `closed/completed` | Verify linked PR, or when no PR exists verify source state and owner-thread terminal state before archival. |
| `unknown`          | Report waiting; do not mutate or coerce into provider-specific terminology.                                 |

Provider-specific issue status updates are delegated to the matching
source-specific workflow or explicitly authorized provider workflow.

## Routing Fixtures

Use the decision rules in this skill for ordinary routing. Open the
[worked routing examples](references/routing-fixtures.md) when validating a
rule, replaying a regression case, or resolving ambiguity in a specific case.
For monitor decisions, use the [monitor examples](references/routing-fixtures.md#monitor-decisions).

### Standing delivery scope and current actions

Open the [standing delivery examples](references/routing-fixtures.md#standing-delivery-scope-and-current-actions)
to verify scope, changed-head evidence, reserved decisions, or cleanup boundaries.

### Owner dispatch and checkout adoption

Open the [owner dispatch and checkout adoption examples](references/routing-fixtures.md#owner-dispatch-and-checkout-adoption)
to verify discovery, creation recovery, initial release, or checkout identity.

## Owner-Thread Gate Reports

Require owner threads to report back to the parent batch-routing thread when
they reach a gate that needs parent/user approval, source-issue action,
external routing, CI rerun, merge-conflict approval, PR-update approval,
review-response approval, merge approval, or archival confirmation.

Source entrypoints report only pre-handoff fetch, setup, evidence, and handoff
blockers. `issue-priming-workflow` is the producer after source-entrypoint
handoff. If a named delegated workflow does not own a gate family or cannot
produce the route-specific report fields, the router waits or reports manual
action instead of assuming a report exists.

### Delivery and evidence

The active owner is the producer of initial handoff, hard-gate, dependency-ready,
material readiness-invalidation, and verified job-completion reports; its
verified coordinator is the recipient. Use the established supported reporting
path and retained actual human authority under Event reconciliation before delivery.
A skill call or agent-authored instruction cannot fabricate that authority.
The owner sends at the hard gate and holds only its affected action; independent
already-authorized work continues. Successful completion delivery needs no
routine acknowledgement, but the coordinator must validate completion evidence
and all accepted obligations before declaring batch completion. Receivers wake
on supported report delivery, validate referenced current evidence, route at most
the next authorized action per affected item, and yield. Eligible existing
owners independently continue under [Covered Same-Owner Delivery](#covered-same-owner-delivery);
they need no additional release at satisfied checkpoints. If the host cannot
deliver/wake the recipient, expose that specific transport limitation before
relying on unattended continuation; never replace delivery with polling.

A gate whose required conditions pass and whose action is covered by retained
standing delivery authority advances through its effect owner after refreshing
current evidence and exact bindings; it is not another human permission request.
Report only the remaining actionable routing/decision need. Missing or revoked
authority, scope expansion, an unresolved decision, a required-gate exception,
or an actual host restriction holds the affected action under its existing gate.

Keep routine corrections, intermediate checks, review preparation, recoverable
errors and unchanged waits in the owning task. Send the coordinator a delta
only for a required routing/decision action, dependency readiness, exhausted
recovery requiring intervention, a material head/scope/ownership/readiness
change affecting a pending action or invalidating recorded readiness, or one
verified completion, even when no further routing is needed. Initial owner
handoff remains required to establish existing routing facts. Explicit status
requests receive current evidence. An active owner continues authorized work
without a per-step report or acknowledgement wait.

Before final handoff the producing owner checks the PR, review, CI and issue.
If these establish the outcome and material limitations, add zero comments.
Keep pre-merge requirements at their gate and verify later results when
available. For a missing material result, use existing publication authority,
audience checks and duplicate guards. Post one or two sanitized sentences on
one PR or issue. The assigned combined verification owner instead summarizes
missing integration scope and outcome once on the umbrella issue. Reconcile
uncertain sends against existing comments before retry or resume.

Use only stable references readable by the same audience. Keep local paths,
scratch references, raw logs and internal diagnostics private. Do not routinely
copy commands or revisions into comments. If posting is unavailable or evidence
is inaccessible, verify an authorized durable alternative. Retain only necessary
originals for the required lifetime. Without a usable copy, protect the sole
evidence and report the gap and impact instead of claiming completion.

When creating external scratch, record its dedicated or shared use, purpose,
consumers, cleanup owner and release condition in existing work records.
Identify remaining use and disposable targets in the same handoff.

For every completion, including covered same-owner delivery, send one final
report through the bound reporting path. A local final answer alone does
not deliver it. Reference the assignment, PR, verified head and merge outcome
where applicable, remaining duties and their owners, and explicit handoff or
retention reason per resource. Reconcile uncertain transmission before retry.
Send actionable prerequisite changes and published head invalidations promptly
without waiting for closure.

The compact delta carries provider-tagged issue/PR identity, owner, current head
when applicable, changed state, requested coordinator action (or none for
verified completion), and accessible evidence references. Existing owner,
provider and preparation evidence may supply the required facts directly;
do not assemble a duplicate complete-report artifact or universal report hash.
Retain required route keys, validators and diagnostics under their existing
owners. This is transport, not a new report schema or evidence store.
Before any dependent action, resolve the reference and validate all required
facts against current authoritative state, including route, authority, owner,
head and replay bindings. A reference or summary alone proves none of them.
Missing, unreadable, stale, incomplete or conflicting evidence holds the
dependent action and requests only the missing evidence or intervention.

A changed head invalidates old-head readiness even when routine reporting is
quiet. Report that invalidation promptly when it affects a pending coordinator
action or recorded readiness; do not wait for a later combined completion.
Independent reviewers deliver findings directly to the authorized implementation
owner. Copy the coordinator only for a distinct coordination action; messaging
authority and review independence remain required. Combine related pushed-head,
verification and disposition results into one useful handoff where possible.

Supporting gate evidence must establish the relevant complete route key when
known or applicable. Missing required key evidence fails closed to waiting or
manual action; a compact message must not hide that omission.

Resolve these applicable gate facts from the compact message and referenced
existing evidence, without requiring a second report containing them all:

- source provider
- source issue identifier
- owner thread ID
- branch
- PR provider and identifier when known
- head SHA when known
- gate kind
- relevant complete route key when known or applicable
- requested parent action
- evidence that the thread is blocked
- source-specific side effects requested
- next safe command or workflow to route

Produce and retain digests only where the selected existing route requires
them: `source-issue-reporting` retains its owner-report or source-reporting gate
digest and `approval-gate` retains its approval-gate digest. Preserve every
complete route key and duplicate-effect guard; removing universal hashing
does not remove these effect-specific identities. If required head, route-key
or route-specific evidence is missing, request only that evidence before action.
Do not require full evidence inline when its references are valid. Recovery
receipts retain their complete validation, sequence and acknowledgement rules.

## Unfinished Non-Gate Progress Receipts

Receipts support interrupted-owner continuation and recovery. They are not
per-step reports or acknowledgement checkpoints for an active authorized owner.
Keep ordinary progress local. On actual continuation/recovery, preserve every
existing receipt, provenance, sequence and acknowledgement check below; compact
delivery never replaces validation of the complete referenced receipt.

After the router verifies every receipt fact and records its accepted sequence,
an approved owner route continues when an unfinished non-gate progress
receipt verifies the same source provider, source issue identifier, owner thread
ID, and the same approved route identity already held by the controller. The
receipt must also provide evidence that the work is unfinished and is non-gate continuation under
the canonical `issue-priming-workflow` auto-route boundary. When the route has a branch or PR, its receipt must carry
the refreshed current head SHA; a missing or mismatched head is stale and cannot
continue the route.

Continue the same owner route without requesting approval and without updating
`last_reported_approval_waiting_key` or `last_routed_approval_gate_key`. Use
this bounded receipt state only for verified unfinished non-gate progress; it
is distinct from gate-report and approval-gate de-duplication. Do not create a
generalized event store, schema, or persistence subsystem.

Missing receipt identity or non-gate/unfinished evidence fails closed to waiting
or manual action, and a genuine gate follows the existing gate and approval
path. This receipt is controller-local progress evidence, not a new durable
ledger schema or authorization for provider mutation.

## Parent Approval Evidence

Parent approval is not blanket permission. Consume the coordinator's accepted
human delivery scope and concrete current instruction, the validated handoff
under [Covered Same-Owner Delivery](#covered-same-owner-delivery), or the direct
user's bounded decision. Validate the same source issue or PR, gate kind, route key,
allowed side effect, exact owner/host, and current branch/head when applicable.
Coordination interprets standing scope; the router validates eligibility and
deduplicates dispatch, without becoming a second human approval layer. A
PR-only decision stays PR-only. Neither `--auto` alone, planning PASS, an owner report,
nor tool availability grants publication, merge, or cleanup authority.

This gate-specific check adds no generic approval step for routine targeted
instructions or verified unfinished non-gate continuation already authorized
by accepted execution. A satisfied publication, conditional merge or scoped
cleanup gate covered by retained delivery authority executes through its existing
owner after fresh conditions and exact binding validate; it does not become a
new human permission request. Those actions still require current scope, route,
receipt, owner, and host checks.

Contract phrase: same source issue or PR, gate kind, route key, and allowed side effect.

Changes to PR head, unresolved threads, failing CI run/check, mergeability,
source-issue state, or a newer owner gate invalidate dependent readiness and
current action bindings. They do not automatically revoke an accepted delivery
decision. Reject the stale binding, refresh the affected authoritative facts
and the review, CI, protection and owner gates required for the selected action
under the distinct initial-publication/correction sequence, then consume a new exact
instruction from coordination within retained scope, unless the unchanged
controller handoff qualifies for [Covered Same-Owner Delivery](#covered-same-owner-delivery).
That contract permits local per-effect refresh, never replacement of
controller-owned authority or route facts. For direct routing,
derive that instruction only from the user's retained bounded decision and
current facts. Never reuse stale review or approval evidence as current.

Missing or stale readiness waits for refresh; missing or conflicting scope,
revocation, expansion, a materially unresolved choice, an explicitly reserved
human decision, or an exception to a required gate needs its owning decision.
State the specific missing fact or decision instead of requesting generic
reapproval. Missing, stale, or overly broad action evidence may update only
`last_reported_approval_waiting_key`; it must not consume the actual approval
route key. Once a matching current instruction and evidence are available,
re-evaluate the owner/host, head, route key, and allowed effect before routing
and updating `last_routed_approval_gate_key`. Preserve applicable standing
authority, continuity and terminal safeguards, retaining only still-needed
operational markers under [Operational retention](#operational-retention).

## Safe Approval Templates

Use concise approval messages. Every template must name the source issue or PR,
owner thread, branch, head SHA when known, gate kind, route key, allowed side
effect, and required final report back to the parent. Every template must also
preserve issue scope, require current issue/PR/thread refetch before acting,
preserve branch continuity, forbid force-push, require relevant verification
gates for the delegated workflow, and require one verified final report back to
the parent. Apply Delivery and evidence above: keep intermediate work local,
combine related results, and send only actionable deltas with complete evidence
accessible by reference. Required current binding facts in an approval remain
complete; concise reporting never abbreviates approval validation.

### Plan execution approval

Approve only the named owner thread to continue the current plan for the same
source issue, branch, head SHA when known, and route key. Preserve issue scope,
require current issue/PR/thread refetch before acting, preserve branch
continuity, forbid force-push, run the workflow's verification gates, and
report the result back to the parent.

### PR update or review-response closeout

Approve only the named owner thread to run the delegated review-response or PR
update workflow for the same PR, head SHA, and unresolved-thread-set digest.
Preserve issue scope, require current issue/PR/thread refetch before acting,
preserve branch continuity, forbid force-push, require the workflow's
verification gates, and report the updated head and PR state to the parent.

### Merge-conflict resolution

Approve only the named owner thread to merge the PR's current base branch, or
the configured/default base only when no PR base is known, into the branch and
resolve in-scope conflicts for the same PR, head SHA, mergeability state, and
base evidence. Do not assume `origin/main` unless that branch is proven as the
current or configured base. Preserve issue scope, require current
issue/PR/thread refetch before acting, preserve branch continuity, forbid
force-push, require verification gates, and report the new head SHA back to the
parent.

### Narrow CI rerun

Approve a rerun only for the named failing run/check identifier when provider
evidence shows an infrastructure or stale-run condition that does not need code
repair. Preserve issue scope, require current issue/PR/thread refetch before
acting, preserve branch continuity, forbid force-push, require verification of
the rerun evidence through verification gates, and report the rerun result back
to the parent. Code or test failures route to the CI-fix workflow.

### Merge routing

Approve merge routing only for the same PR, head SHA, route key, and required
human approval evidence. Preserve issue scope, require current issue/PR/thread
refetch before acting, preserve branch continuity, forbid force-push, require
`pr-merge` verification gates, and report the merge result back to the parent.
Route to `pr-merge`; do not merge directly from this skill.

### Source-issue reporting

Approve only provider-specific source-issue reporting through the workflow that
owns that provider side effect. If no such provider-specific workflow is
available, report waiting or manual action with the missing workflow and next
safe action instead of approving, mutating directly, or routing to a generic
fallback. Do not mutate source issue status directly from the batch router.
Preserve issue scope, require current issue/PR/thread refetch before acting,
preserve branch continuity, forbid force-push, require the provider workflow's
verification gates, and report the source-issue action back to the parent.

### Archival confirmation

Approve archival only after verified terminal PR or source-issue state,
terminal owner-thread state, no active gate, and no pending user or agent work.
Preserve issue scope, require current issue/PR/thread refetch before acting,
preserve branch continuity, forbid force-push, require terminal-state
verification gates, and report the archived thread back to the parent. Use host
thread-management tools when available.

## Archival Rules

Do not archive an owner thread until all of these are true:

- the PR is verified merged, or the source issue/PR is closed as intentionally
  abandoned, or verified closed/completed source issue state without a PR is
  terminal evidence;
- the owner thread reports terminal owner-thread state;
- the controller has reconciled applicable repository closeout requirements
  under the post-delivery lifecycle check, with any evidence gap or remaining
  obligation recorded and its responsibility resolved before releasing the
  owner;
- the owner thread has no active gate;
- no pending user or agent work remains;
- no unresolved follow-up remains assigned to that owner; any separately accepted controller cleanup obligation stays recorded;
- the parent batch-routing thread records the terminal state.

Apply the [pre-archive resource checks](#post-delivery-lifecycle-reconciliation)
before issuing archival, even for a terminal owner.

Compare the complete archival key before routing. Record the confirmed or sent
route in `last_routed_archival_key` and reconcile any uncertain result before
retrying or recording archival as verified.

If any terminal-state check is unavailable, report waiting with the missing
evidence. Do not archive based only on a thread's claim that work is complete.

## Monitor Pass Reports

Every monitor pass derives a complete current summary from reconciled ledger
items; replace the previous summary rather than accumulating pass reports:

- merged or closed items
- routed items
- approval/thread-state actions
- waiting items with reasons
- current owner evidence references
- source-issue status actions requested
- archived threads
- next check time

Keep this derived summary available for coordination and recovery even when no user
notice is selected. On a coordinated handoff, make the complete summary
available by evidence reference to `issue-batch-coordination`; send only the
coordination-relevant delta under Delivery and evidence above. The receiver
resolves required evidence before routing or selecting a user notice. Routine
owner progress stays in the owner, without an unsolicited coordinator copy.
On direct bounded invocation, present the

current requested result from this summary, including a read-only status
answer, actionable decisions or blockers with complete known gate facts, and
verified terminal batch completion without delivery. Apply the coordinator's
same concise notice rules. After live reconciliation, count a matching
owner report and lifecycle notice once for the same audience, bound target,
outcome and remaining duties, in either order. Keep changed obligations,
required notices and explicit status answers distinct. This does not change
owner delivery, queued turns or route keys. Present without invoking coordination back or
turning presentation into effect authority. A missing route,
gate, or recovery fact follows its existing wait or manual-action path; quiet
reporting cannot establish readiness. Keep reports summary-only. Do not paste
raw transcripts, raw logs, raw validation output, local `.ephemeral` paths, or
agent-local decision trails into shared PR or issue comments.

## Automation And Resume

On resume, first identify a concrete routing action,
delivered report, explicit user status request, initial binding need,
eligible missing terminal handoff check or named
uncertain operation. With none, yield without owner progress or gate discovery. For a concrete action, refresh only relevant
provider facts (source issue, branch, PR, CI, review threads, mergeability,
branch protection or bot signals) needed to validate its current route and
effect. Owner-thread reads require one of these bounded purposes: initial
binding, received-report validation, an explicit user status request,
the coordinator's [one-time handoff check](../issue-batch-coordination/SKILL.md#missing-terminal-handoff) outside push mode, or
recovery of a concrete named uncertain operation. Each ends at its named
fact/result or exact unresolved gap; resume alone is not a read purpose.

Missing required freshness holds the affected action for its proper delivered
report or bounded validation, without polling or stale approval reuse. Retain
initial binding safeguards and terminal archival verification through received
terminal-report validation, equivalent validated return from that check,
or recovery of a concrete uncertain cleanup
operation. Treat ledger entries as hints until relevant current evidence
revalidates their route keys. Apply Operational retention to remove positively
superseded claims and regenerate summaries, preserving unresolved operations
and evidence references at their owners.

## Common Mistakes

- Approving a plausible owner-thread gate without matching approval evidence for
  the same source issue or PR, head SHA/current state, gate kind, route key, and
  side effect.
- Treating GitHub issue numbers as the shared source model and losing Linear
  provider identity.
- Doing work that `## Provider And Workflow Boundaries` reserves for an owning
  workflow instead of routing to it.
- Treating source-issue reporting as generic issue mutation when no
  provider-specific owner workflow exists.
- Waiting for human merge approval before routing current repair gates such as
  merge conflicts, unresolved review threads, or failing CI.
- Routing the same unresolved review threads or failing check more than once
  because the route key omitted the digest or run/check identifier.
- Archiving an owner thread before terminal PR/source state and pending-work
  checks pass.

## Red Flags

Stop and re-route when:

- the current action instruction is broad, stale, or not bound to the route key;
- the PR head SHA changed without refreshing dependent gates and the action binding;
- unknown provider state is being translated into a GitHub or Linear status;
- a route would force-push, replace branch continuity, or bypass an owning
  workflow;
- archival is based on owner-thread text without live terminal-state evidence.
