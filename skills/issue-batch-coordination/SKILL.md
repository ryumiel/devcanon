---
name: issue-batch-coordination
description: Coordinates issue batches across existing owners, dependencies, readiness checks, and controller recovery. Use when the user asks to manage a batch, keep several issues moving, or resume batch coordination; users need not name a skill. Do not use for a single issue's implementation or a bounded explicit routing request.
requires:
  - issue-batch-routing
  - play-review-response
  - pr-review
codex:
  license: MIT
  metadata:
    short-description: Coordinate issue batches through existing owners
codex_sidecar:
  interface:
    display_name: Issue Batch Coordination
    short_description: Coordinate batch scope, dependencies, and readiness
---

# Issue Batch Coordination

Completed-session cleanup follows
[EVID-004-CLEANUP](../../docs/specs/afds-workflow-routing.md#evid-004-cleanup-session-artifact-lifetime).
Existing cleanup authority includes disposable session data; retain only explicit
retention, concrete active consumers or unresolved effects. Missing records alone
do not extend completed-session retention. Use the workspace helper's independent
resource outcomes and completed-review adapter where applicable. A protected or
failed resource holds only its dependent cleanup; continue eligible independent
resources while tracking host attachment reconciliation separately. Unknown
removal effects still hold competing cleanup of the same resource.

Keep the user's accepted batch moving through its existing owners. This skill
owns coordination policy; explicitly invoke
[`issue-batch-routing`](../issue-batch-routing/SKILL.md) for routing decisions
and dispatch. The router alone owns complete route keys, gate precedence,
approval evidence, progress receipts, and terminal or archival eligibility.
Invocation is not authorization. Preserve user decisions and the owning
workflow's gates; do not implement, approve, merge, or change issue status by
substituting this skill for an owner. A request to execute a concrete accepted
batch can authorize routine orchestration within that scope; invocation alone
does not decide whether work or inspection was requested.

## Entry and working context

Select this skill from ordinary batch-management intent. A bounded explicit
router request can run the router directly. The router must not invoke this
skill back. To call the router, use the host's skill invocation surface when
available; otherwise explicitly read and apply the linked router in the same
controller. Do not require the user to type its name. Respect a host denial;
report an unavailable handoff rather than reproducing a denied workflow.

Before a create or release route, read the router and establish or recover its
existing controller ledger. Start with provider identities, scope and
acceptance, owners, dependencies, and decisions. A fresh accepted batch may
initialize current facts from supported evidence; a resumed historical attempt
with missing ledger or replay facts waits or reports, never reconstructing
keys, digests, approvals, or bindings. The controller owns recovery, creation
reconciliation, binding delivery, and readiness observation; the provider owner
owns priming and later work. Resolve missing context from tracker and owner
reports; request only the missing decision when evidence cannot settle it.
Interpret the current request with surrounding human decisions and the concrete
accepted batch scope before any owner handoff or effect. An execution-oriented
request to start or keep that batch moving authorizes routine creation of
missing owner tasks, worktree provisioning through the existing owning setup
workflow, targeted instructions to those owners, and dependency-driven
continuation within the accepted scope, where the host permits each action.
Retain compatible prior authorization across turns; naming this skill neither
grants execution nor discards established work intent. A status or inspection
request remains read-only: discover and report, but do not create or message
owners or release priming. If intent or accepted scope is missing or
conflicting, ask only for that decision before affected effects. Publication,
merge, destructive cleanup, and scope expansion each
retain their applicable separate decisions, including any still-current prior
authorization. An accepted delivery decision may cover publication, conditional
merge, and scoped cleanup through completion. Coordination interprets that
human scope and establishes the handoff for
[Covered Same-Owner Delivery](../issue-batch-routing/SKILL.md#covered-same-owner-delivery),
or produces a concrete current instruction for the existing effect owner when
that exception is inapplicable; routing validates its exact binding. Changed head, checks, review,
mergeability, source state, or gate evidence invalidates the dependent action
binding and readiness, not that standing scope. Refresh the affected facts and
required gates, then refresh the local action under the eligible unchanged
handoff or issue a new exact instruction through coordination when required,
within retained authority without generic reapproval. Escalate only revoked or missing scope, expansion,
a materially unresolved choice, an explicitly reserved human decision, or a
required exception; reports, planning PASS, and tool availability supply none
of that authority. Report an explicit host restriction or denial for the specific
action; do not invent an alternative permission or route around it. One
blocked item does not hold independently eligible siblings.

For pending work, set `items[].wait_reason` before yielding: `owner_result`,
`user_confirmation`, or `external_event`. Update or clear it when the waiting
condition changes or its result is reconciled. Record the specific dependency or
receipt being awaited in the blocker or next action. On recovery, read back the
canonical `items[].wait_reason` field used by the relay. For an uncertain send, follow the router’s
[observation and recovery procedure](../issue-batch-routing/SKILL.md#observation-and-uncertain-effect-recovery)
before retrying. An unresolved delivery awaiting external evidence uses `external_event`; a confirmed delivery awaiting
the existing owner’s report uses `owner_result`. A user-input owner report sets
`user_confirmation` for that item. Owner-result waits retain existing registered
ordinary owner/host and current dispatch/action bindings; internal sub-agents
are excluded. Handle mixed item waits independently. Normalize missing/unknown
reasons only on an authorized resume from supported facts; never infer a stall
from idleness. Only this coordinator writes the ledger.

## Handoffs between existing owners

Connect the registered producer and consumer at their verified host and chat
addresses when direct messaging is authorized. They can discuss interface
questions while a shared edit or validation slot is occupied. The producer
sends the available artifact reference, affected paths, verification and
remaining constraints directly to the consumer. For shared code, identify the
commit and base when available. The consumer reports which revision and paths
it can adopt, any overlap with its own work, and what still blocks adoption.

Report changes to readiness, allocation or required intervention to the
coordinator. Use the recipient’s reply as evidence of what it accepted.
Coordination owns the ledger, shared edit order, validation slots and scope
conflicts. If a currently eligible, authorized action can satisfy a prerequisite, route
it to its owner in the same turn. Reconcile the producer’s release and the
consumer’s readiness before granting the affected resource. If direct delivery
is unavailable, use the established authorized reporting path and identify
the missing receipt or decision.

## Ledger write procedure

Keep the ledger as the single current view: provider identity, accepted scope
and applicable authority, dependencies, owner/host/repository, current head,
validation/readiness, gate/blocker/next action and evidence references. Keep
controller/successor, policy revision and monitor state as current batch facts.
There is no separate current view, history section, append-only event log or
coordinator archive. Derive batch summaries from the current items.

Use this procedure for every write to the existing stable ledger, including
startup or admission, a pre-dispatch write, result reconciliation, resume and
closeout. Read the current saved state before changing it. A status-only
request makes no write. Keep the ledger outside removable owner worktrees.

Use the [batch ledger helper](references/batch-ledger-usage.md) for existing
item updates and read-only state summaries. Apply a verified decision and
its affected dependencies together. When a successor waits specifically for a
predecessor PR merge, record that reference in the wait detail. Inspect the
matching closeout proof before changing the wait or routing the successor;
keep separately outstanding acceptance conditions with their owner. Check the configured relay coverage
when registering a PR or changing its base, owner host or required checks.
After applying a PR, head, owner, branch or wait change, run the helper's
[saved binding check](references/batch-ledger-usage.md#saved-binding-check)
before relying on a push route. Reconcile a mismatch through the existing
writer and check again. Hold only the affected route on incomplete evidence.

1. **Reconcile the observation.** Match the item, operation, exact route or
   action binding, and affected revision against saved facts. Use verified
   owner/provider evidence to distinguish a replacement from a duplicate,
   superseded report, or conflict. Timestamps alone cannot establish order.
   A duplicate or superseded observation leaves current decisions and effect
   guards intact. A late result may reconcile an unresolved effect at its
   original binding without contributing readiness for the replacement head.
   Refresh conflicts or incomparable evidence from the affected authority.
   Until resolved, hold only the affected action and retain its evidence
   references and uncertainty.
2. **Replace the affected decision together.** Update the applicable head,
   validation and readiness, exact action binding, gate, blocker, wait reason
   and next action in the same saved update. Keep the associated evidence and
   any retained snapshot, digest and observation time consistent with that
   decision. Clear checks, review and approval claims tied to the displaced
   head once they have no remaining consumer.
   Compare local candidate and provider-verified published revisions by their
   own bindings. Preserve an independently current published head and its
   evidence when the local candidate changes. Evidence for either revision
   applies only to that revision and operation.
3. **Reconcile effects and compact.** Apply the router's
   [operational retention](../issue-batch-routing/SKILL.md#operational-retention)
   rules. Keep compatible standing authority. Preserve unresolved effects'
   original complete route, applicable authority, owner/host/repository
   binding and result reference until reconciliation, then retain any
   still-needed duplicate guard. Keep the live relay's item identity, source
   state, owner/host, branch, known PR and applicable wait binding while it
   needs them. Keep required review and recovery evidence with its owner and
   retain usable references. Remove positively obsolete facts, resolved waits
   and completed queue entries. Leave unknown facts explicit.
4. **Persist and use the reconciled state.** Derive the batch summary from
   the updated items. Save the complete updated ledger in one replacement so
   a reader can recover the item decisions and matching summary together.
   Before a dependent instruction, effect, yield or terminal claim, reopen
   the saved ledger and verify the affected decisions, bindings and retained
   guards. A failed or uncertain write requires rereading and reconciling the
   saved state before acting on the proposed update.

When a merge is verified, record the outcome and required gate evidence
references, and clear the merge receipt wait and queued merge action. Record
each remaining obligation in its existing fields, including the exact
resource, responsible actor, next action and verifiable release condition.
After verified cleanup, record its evidence and clear the released resource's
availability claim, wait and next action. Retain unresolved or partially
completed cleanup at its original binding and update only the parts verified.
The remaining obligations and usable evidence must be recoverable without
reopening the owner's conversation or a removed checkout.

## Execution startup and authorization

Default new owners to `--auto` and preserve their mode on resume. Status requests
are read-only. Wait for owner reports and authorized provider events. If a gate
lacks coverage, report the gap and yield without polling or scheduling a check.

### Batch permission request

At startup and when adding issues, ask once for the selected actions that still
need approval. Skip the prompt if all are covered. Include issue creation and
admission by default. For GitHub batches on a local Codex Desktop host (including macOS and Windows), also
include event delivery unless excluded. Verify coverage for each addition under the
[push procedure](references/github-push.md) and [relay CLI usage](references/github-push-relay-usage.md).

Use the wording and order below. Fill in the batch, repository, affected issue
IDs in accepted order, and the user's objective and exclusions. Omit covered
or unselected sentences and empty bullets. If a sentence applies only to some
issues, recipients or resources, append their names in parentheses. For a
batch limited to named issues, use “Scope: listed issues only.” and omit the
issue creation and admission actions.

```text
Approve these actions for <batch> in <repository>?
Issues: <issues>
Work: <objective and exclusions>
Scope: listed issues and later in-scope additions.

- Create needed tracker issues. Add new or existing in-scope issues to the batch.
- Create missing owner chats. Send owners work instructions. Have owners report blockers, dependency readiness, and completion to the coordinator.
- Set up the GitHub relay and repository webhook. Send PR open, merge, and close notices to the coordinator. Send review and applicable CI notices to each PR owner.
- Push issue branches and open PRs.
- Merge PRs once required review, CI, branch protection, mergeability, and review-thread checks pass.
- After verified merge, remove each local issue worktree and branch when remaining batch work no longer needs them.
```

Apply approval to later issues within its recorded scope. Before admitting an
issue, verify its fit, tracker identity and membership. Reuse equivalent issues
and existing membership. Reconcile uncertain creation before retrying, and
resume interrupted admission with the verified issue. Respect older grants
limited to delivery or named issues. Ask only about an unclear or expanded scope
or a missing permission. Identify the affected recipient and any host restriction.

Retain scope and human authorization provenance in the existing stable controller
state, bind them to actual selected owner and coordinator recipients as host identities
become known, and deliver the recipient-visible reporting evidence required by the
router's handoff contract. A copied assertion by the controller is not direct
human authority. Where the host requires a human decision in the recipient's own
conversation, arrange that specific human step before unattended messaging.
Inaccessible evidence holds only the affected effect and names one concrete
missing-evidence action; it is neither refusal nor a reason to reapprove unrelated
work. Reuse compatible authority across continuation, resume and changed commits.
Refresh the current issue/PR/head and exact owner/action binding with the
prerequisites of the selected action below. A changed head invalidates dependent
readiness and evidence, not standing human scope; downstream review and merge
gates are not prerequisites for the covered correction push that produces their
published head.

Execute a covered action through its existing effect owner after all conditions
pass. Initial PR publication permits non-force push, PR creation and required
sanitized summaries after implementation, validation and independent Phase 7
branch review. Apply `play-branch-finish`'s ready-for-review default and pass
any applicable concrete draft reason, clearing condition and authority in the
existing owner handoff. Ordinary pending post-push CI or Connector review alone
is not a draft reason. Reconcile existing drafts through the router's PR Gate
Precedence; a cleared reason routes a covered transition to the existing owner,
without waiving publication prerequisites or merge gates. For an authorized correction to an existing PR, follow
[ROUTE-007-REVIEW](../../docs/specs/afds-workflow-routing.md#route-007-review-review-waits-and-merge-evidence):
classify findings/dispositions, validate the local candidate, present the exact
concrete pre-push summary under retained human scope, and bind the covered plain
update before publication. After successful publication, obtain independent
current-head review through the same Connector-first accepted condition before
readiness or merge; use `pr-review`'s full-versus-narrow follow-up scope only when
that workflow is selected. Applicable completed passing/thumbs-up Connector
evidence requires no additional automatic `pr-review`; prior coverage is context, never new-head approval. A failed push leaves the candidate unpublished; neither a summary nor
a requested follow-up proves success. Refresh the new head's dependent evidence
and exact bindings. Conditional merge remains with `pr-merge` after genuine current-head review, CI, protection,
mergeability and thread disposition, with no waiver. Scoped cleanup follows
verified merge and outstanding accepted work, preserving required evidence,
unrelated work, the controller ledger and resources needed by dependencies.
Request a new human decision only for missing/revoked authority, scope expansion,
an unresolved choice, required-gate exception or actual host restriction; a
satisfied authorized gate is not another permission request.

For eligible existing owners, the router's
[Covered Same-Owner Delivery](../issue-batch-routing/SKILL.md#covered-same-owner-delivery)
is the ordinary continuation path through publication and conditional merge.
At initial handoff, validate original human scope and retain the unchanged
controller-owned authority/route facts and local refresh limits in existing
records. After satisfied checkpoints the owner refreshes exact per-effect
bindings and invokes the existing effect owner without another coordinator
release or acknowledgement. A controller-fact replacement, cross-owner decision
or other stop condition follows that contract's existing routing path.
Coordination retains ledger writes, dependency routing and batch closure;
required material-change, dependency and completion reports remain mandatory.
This changes no review, protection, repair, messaging or cleanup authority.

## Post-delivery closure

Before releasing publication for a PR that would close the last open issue of
a milestone, use current provider state and the repository's applicable
workflow instructions to identify any required same-PR closeout work. Route
that work to the existing delivery owner under the normal scope and review
gates. When the owner can continue locally, the publication workflow performs
the same check before push. At terminal reconciliation apply the router's
repository closeout check even when the handoff lists no obligation. Retain
compact evidence references in existing obligation or result fields.

Use the router's
[post-delivery lifecycle reconciliation](../issue-batch-routing/SKILL.md#post-delivery-lifecycle-reconciliation)
and Operational retention contracts. Reconcile cleanup acceptance separately from
terminal outcome through its existing effect owner. Preserve user-selected
ordering, release only artifacts whose named consumers/requirements have ended,
and verify cleanup, chat archival, milestone closure and relay retirement separately.
A host archive restriction is a specific unsupported operation, not evidence of
a stuck queue. Clear obsolete queue narratives after authoritative replacement;
unknown effects retain their exact bindings without blind retry. Continue
independently authorized work where its prerequisites permit.

## Reporting path and bounded observation

Before unattended owner release, establish the return-report path under the
shared [priming Inputs](../issue-priming-workflow/SKILL.md#inputs), the owning
reporting-authority procedure. Deliver its retained reporting fields and
sender-accessible evidence in the handoff. Reuse compatible validation for
execution, monitoring and resume; apply Inputs for missing authority, rejected
sends and changed recipients/effects. Do not substitute progress polling.

Owners deliver the required initial handoff, hard gates requiring coordinator
routing/decision, dependency readiness, material readiness invalidation, and
one verified completion of their accepted job. Delivery uses the router's
[Delivery and evidence](../issue-batch-routing/SKILL.md#delivery-and-evidence)
contract. At a hard gate hold its affected action; independent authorized work
may continue. A successful completion delivery needs no routine acknowledgement
and does not by itself establish terminal batch completion.

A gate whose required conditions pass and whose action is covered by retained
standing delivery authority advances through its effect owner after refreshing
current evidence and exact bindings; it is not another human permission request.
Report only the remaining actionable routing/decision need. Missing or revoked
authority, scope expansion, an unresolved decision, a required-gate exception,
or an actual host restriction holds the affected action under its existing gate.

Do not poll owner progress: repeated reads, snapshots, or wait loops to discover
ordinary progress or whether a gate appeared are prohibited, including
`read_thread`, `wait_threads`, and equivalent tools. Longer intervals do not
change the boundary. End a routing pass by yielding for delivered reports.

Bounded purpose-specific owner reads are allowed:

- **Initial binding:** confirm the exact created/located owner and initial
  waiting state for release; stop at confirmation or the specific unknown fact.
  Await the owner's required handoff after release, without a progress loop.
- **Received report:** resolve its evidence and current route/owner/head/authority
  before dependent routing; stop at validation or the exact missing/stale fact.
- **Explicit user status:** read the named owner's current evidence to answer
  that request; stop after the answer, without arming repeated status reads.
- **Concrete recovery:** reconcile the supported result of a named uncertain
  creation, delivery, or interrupted operation under the router's recovery rules;
  stop at the established outcome or exhausted supported recovery/gap. Do not
  use recovery as a pretext to watch ordinary progress.
- **Missing terminal handoff:** apply the one-read rule below outside push
  mode. A user status request alone never authorizes ledger changes.

### Missing terminal handoff

On verified merge, evaluate actual successor prerequisites independently of
owner return. Keep early and partial reports by exact assignment, combining
references with later provider and owner evidence in either order. Record
unresolved return facts under `owner_result`. Neither idle nor merge releases
capacity or permits a lookup.

Check the current ledger first. In GitHub push mode or if mode is uncertain,
skip this lookup even at closeout. Otherwise only separate terminal or
handoff evidence for this operation or its first
examination at batch closeout permits one scoped owner read. As sole writer,
persist consumption against operation, owner, PR and head in the operation's
duplicate guard and verify it before reading. Bind verified absence explicitly
for an inapplicable PR or head.
If identity or prior use is uncertain, hold. Never reset on failure, duplicate,
resume or controller transfer. No timer, unrelated event or progress scan.

For delivered and recovered reports, verify current termination, later
corrections, new obligations and pending effects. Hold truncated, ambiguous
or unsettled results. Apply the same scheduling rule below once, even on
late delivery. Check explicit handoff and cleanup gates per resource separately.
Until the owner explicitly hands off its checkout, hold checkout removal and
any archival that could remove it, even when all independent Git checks pass. Only a
separately released resource can proceed. Never assume a missing mode is
non-push.

If reporting breaks, or a verified merge leaves ready work blocked solely by
unconfirmed returns with no known wake, alert once per incident with affected
jobs, missing facts, impact and recovery owner. Await a bound report or
explicitly scoped intervention. The alert grants no lookup or release.

## Review-driven repairs

Before routing review-driven repairs, read the existing
[finding proportionality reference](../play-review-response/references/finding-proportionality.md)
and apply its classifications and dispositions without duplicating them here.
Do not create another review layer or turn severity, a technically possible
fix, or a successful experiment into scope authority. Keep acceptance and
validation proportional to the approved behavior; do not add a general repair
or proof framework to clear a batch.

## Dependency and capacity scheduling

Before the first affected implementation assignment, connect each approved
structural goal to its production entry points, responsibilities, verification
owner and checks in the existing issue or acceptance record. Resolve missing
coverage for that scope before dispatch. No mandatory matrix or issue per
path. Ordinary edits without structural goals need no such mapping.

On authorized admission or a verified prerequisite change, reconcile tracker
and routing effects. Reassess the affected issue's prerequisites and existing
consumers, recording each required output and affected gate. Verify tracker
identity and membership, reconcile uncertain creation, and reuse equivalent
issues; pass the canonical identity to the router for owner reuse or dispatch.
A named-issues-only grant requires an admission decision for the addition; let
eligible authorized siblings continue while it waits.

Default to four active issue jobs. Retain an explicit positive-integer override
and its authority provenance in the ledger. Reserve one slot per admitted job
that can run or resume independently, including CI/review waits and unresolved
starts or resumes; queued jobs consume none. Apply resource-specific limits
separately. As sole ledger writer, serialize the capacity check and reservation
before routing each start or resume. Retain the original binding and reservation
for pending or unknown effects; reconcile before retry or release. Release a
failed start only when the router establishes that no owner started.

On a verified terminal owner report, reconcile the original effect and release
its settled reservation before selecting effects. Reconsider already eligible
queued jobs in the same pass when capacity opens; no unrelated new notice is
needed. Preserve pending or unknown effects and their reservations.

On resume recover the effective limit, its provenance and reservations before
selecting starts. Use the default only when absence of an override is established;
missing or conflicting override or occupancy evidence holds dependent starts.
If recovered work exceeds the limit, let it drain without stopping active jobs.

When all slots are occupied by owners blocked on a new prerequisite, release a
parked owner's reservation only on positive current evidence bound to that owner
and assignment: the owner is quiescent, any already delivered wake has settled
without independent continuation, and every enabled queued or future wake path
requires coordinator release. Idle status or silence is not proof. If any path
cannot be verified, retain the reservation and surface the missing proof. Acquire
capacity before re-enabling a wake path or releasing the parked owner.

A shared validation investigation is an ordinary follow-up. Reuse a matching
investigation under admission and routing rules; record each consumer's affected
gate, what the next diagnostic distinguishes, and review or implementation that
can proceed independently. Do not infer a diagnostic result. Each PR keeps its
own publication gates.

After a verified prerequisite merge, evaluate eligible successors and separately
authorized cleanup in the same pass. Reconcile each effect under its existing
owner and identity. A duplicate notice neither repeats a verified effect nor
releases an unknown reservation; recover unfinished effects before retry. A
cleanup hold protects its affected resource, not unrelated eligible work.

## Coordination cycle

1. **Refresh.** On entry, event delivery, resume, or controller handoff, reread
   this skill's canonical file and the references required by the current
   action. Use the active library bundle, not a remembered summary. Record its revision or fingerprint in existing
   local state. Validate affected received owner reports and provider evidence through the
   router, within the bounded observation purposes above. Before a material routing action, recheck the applicable policy and
   live bindings.
2. **Classify.** Apply dependency and capacity scheduling above to verified admission, prerequisite changes, and terminal owner reports before selecting effects. Keep running work, verified unfinished non-gate work, genuine
   gates, and terminal outcomes distinct. An idle owner is not automatically
   unfinished or complete. Let running owners work; use the router's receipt
   procedure for eligible unfinished continuation and its gate path for real
   decisions. Preserve dependency and readiness distinctions below.
3. **Route once.** After that ledger bootstrap or recovery, explicitly
   invoke `issue-batch-routing` with the affected provider-tagged items,
   current owner evidence, scope, relevant policy, and existing approval facts.
   The router validates and deduplicates each route; do not create a second key,
   owner-dispatch procedure, or approval mechanism here. Forward accepted scope
   and applicable authority unchanged; the router alone decides whether a
   compatible top-level owner is reused, host creation is allowed, or the item
   waits. Advance eligible
   queued work within authorization without a generic “proceed” request. A
   blocked item need not stop independent eligible siblings.
4. **Record and yield.** Apply the [ledger write procedure](#ledger-write-procedure)
   to the router outcome before issuing the next instruction or yielding.
   Keep independent integration, activation and cleanup obligations visible.
   A closed source issue alone does not authorize archival. Select the
   audience after reconciliation. Owners retain routine commits, intermediate
   checks, review preparation, shared-resource waits, bounded fixes and
   recoverable errors locally; these produce no coordinator message or
   acknowledgement wait. Send the coordinator only a required routing/decision
   action, dependency readiness, exhausted recovery needing intervention, a
   material head/scope/ownership/readiness change affecting a pending action or
   invalidating recorded readiness, or one verified completion. A running owner
   continues authorized work without waiting for routine acknowledgement.
   Use the router's compact delta and evidence-reference contract; resolve and
   validate complete evidence before dependent action. Silence never preserves
   old-head readiness or proves completion. Give the user one concise report when a decision or
   action is needed, an actionable blocker or failure arises, a meaningful
   delivery milestone is reached, the batch reaches verified terminal
   completion without a delivery milestone, or the user requests status.
   Report that terminal outcome after authoritative reconciliation, even when
   no further action is needed. Answer a status
   request from current evidence even without a new milestone. Suppress
   no-action notices and duplicate commentary/final reports for the same
   event, including a terminal outcome already reported with delivery or
   status; retain exact notices required by an owning phase or other consumer.
   Compare the audience, bound target including applicable head, verified
   outcome and remaining obligations against existing notice decisions.
   Owner report first or lifecycle notice first, report the same meaningful
   milestone once across both sources and resume. Resolve uncertain delivery
   before retry. Always reconcile current provider facts, even for late queued
   notices. Reassess a new head, finding, reopened PR or changed duty. Surface
   a distinct actionable cleanup failure and answer a status request even
   when delivery was already reported. Suppress only redundant presentation.
   Missing authority or required evidence holds the affected action and
   surfaces the concrete missing decision or evidence when user action is
   needed. Creation or a sent binding is not readiness: consume the owner's
   delivered initial handoff or gate report and validate its supported evidence.
   Yield for reports after routing; do not repeatedly inspect or wait for owner
   progress, and do not ask running owners to continue. Record the affected wait reason before yielding;
   clear or update it after consuming actual outcomes, including a user wait.

Use the [reporting scenarios](references/reporting-scenarios.md) to verify
quiet local work, actionable delivery, evidence resolution and deduplication.

When refreshed policy differs, assess its effect before using it. Editorial
changes do not invalidate approvals by themselves. A changed authority or
scope requirement, or unresolved policy conflict, needs the owning decision
before the affected action; refresh cannot expand prior permission. If a
required policy or reference is unreadable, stop affected routing and identify
the missing source. Continue independent work only when its own policy and
authority remain available. Pass relevant current policy and the exact current
authority binding from the router in owner handoffs; if that binding is
unavailable, hold the affected handoff rather than reconstructing permission.
Refreshing the controller does not refresh active owners' contexts.

## Scope and combined readiness

Apply Connector-first selection under the accepted conditional policy in
ROUTE-007-REVIEW to both initial and corrected published heads. Applicable
completed passing/thumbs-up current-head Connector evidence satisfies that
condition after findings/nits disposition.
Genuinely pending review waits; slow review or lingering eyes alone is not
confirmed quota/unavailability. Missing or ambiguous head association supplies
neither approval nor that fallback trigger.

For confirmed Connector review quota or unavailability, apply that policy.
Validate supported provider evidence, policy, current PR/head, and independent
recipient/reviewer bindings before dispatch. Slow eyes alone is not this event.
Use the router's existing complete `bot-review-signal` context to reconcile and
reuse a compatible dedicated independent ordinary host task invoking `pr-review`
or create one when supported and authorized; suppress duplicate unchanged
fallback tasks and review requests. Register supported task identity,
repository/PR/reviewed head, coordinator recipient/host and authorized reporting
with reviewer independence from the implementation owner in existing state.
A coordinator child agent cannot substitute for this top-level workflow owner.
Missing task dispatch or messaging support reports the concrete limitation,
without substituting another mechanism; dispatch does not authorize GitHub posting.
Keep route eligibility and keys with the router and review lifecycle with
`pr-review`, including its internal delegation. Receive its complete current verdict
and required verification references through the existing bound reporting path.
Only complete current passing evidence satisfies the conditional review gate;
task creation, completion status alone, partial results and same-account GitHub
APPROVE do not. Return findings to the existing
implementation owner for classified correction, validation, and independent
Connector-first changed-head selection; selected `pr-review` retains its own
full-versus-narrow follow-up policy. Reconcile concurrent or returning Connector
evidence against the current PR/head and existing review owner without duplicate
dispatch, lost findings or conflicting readiness. Restoration never silently
cancels the owner or abandons result, disposition and cleanup obligations.
The review owner reports verdict readiness separately from outstanding resource
retention/cleanup under `pr-review`; retire resources only after consumer release
and lifecycle gates, and archive the ordinary task only after verified terminal
and pending-work checks. Missing authority, host control,
bindings, or complete verdict holds the affected handoff and reports the gap;
never invent an owner or review approval.

Track actual producer/consumer dependencies separately from shared-file
conflicts. Two issues editing one registry may need publication sequencing or
conflict resolution without one requiring the other's behavior. Continue
authorized work on disjoint paths while shared edits or publication wait. Use a stack
only when its dependency and publication strategy are authorized; do not turn
all siblings into a linear chain for convenience.

Assess these readiness questions separately:

- **Structural acceptance:** have the assigned owner trace the actual paths
  and test their behavior alongside a check that could expose the prohibited
  dependency or other violation. Distinguish approved composition points and
  test-only uses. A missed path or violation keeps that criterion and its
  dependents open even with green functional tests. Continue unrelated work
  and route new scope for a separate decision. Reuse evidence applicable to
  the final merged inputs. Refresh affected checks when components, contracts,
  executables or deployment paths change. Preserve results under the same
  owner handoff rules.
- **Combined behavior:** where accepted behavior spans issues, use an existing
  appropriate owner to run bounded combined validation against the intended
  current revisions, including relevant uncommitted changes or build inputs.
  Have that verification owner reuse evidence of the exact revisions and
  working-tree state tested. Recover missing facts or rerun only the affected
  validation. Never infer prior state from today's checkout. The verifier
  preserves any missing combined outcome under the router's
  [delivery rules](../issue-batch-routing/SKILL.md#delivery-and-evidence).
  Green component
  tests or stubbed integration tests do not prove the cross-issue acceptance.
  Evidence predating changed inputs must be refreshed. Create a separate
  validation task only if the owning workflow requires it or the user has
  explicitly authorized that scope.
- **Publication:** compare each owner's local revision with the actual PR head
  and remote ancestry. A green local result does not make the published PR
  green, and an action binding or readiness evidence for an old remote head does
  not transfer to a new local head. Conversely, a stale publication binding is
  not a reason to validate obsolete code instead of the intended combined implementation. Run authorized
  local validation and route publication reconciliation separately. If a
  rebase leaves no normal push path, route branch-continuity recovery to the
  existing owner; preserve work, forbid force-push, and require fresh evidence
  and a refreshed exact action under the eligible unchanged covered-delivery
  handoff, or a newly bound controller instruction when required, after the
  revision changes; request only an actually missing decision.
- **Delivery and completion:** distinguish implementation, combined acceptance,
  publication, merge or source disposition, owner task completion, cleanup,
  and separately authorized post-merge work. An archived task or “done” report
  proves none of the other states. Invoke the router's terminal checks before
  archival and retain outstanding acceptance or follow-up work in the batch.

## Controller recovery

On resume, validate controller and owner locations. Use existing host recovery
for a stale or deleted checkout; never silently use another repository. Restore
the stable ledger and revalidate its hints. Apply the
[ledger write procedure](#ledger-write-procedure) to recover affected decisions
and remove positively superseded content before resuming effects. Report lost authority or replay
evidence; a receipt or archived transcript cannot reconstruct approval.

The coordinator owns an authorized successor transition. Before successor
activation or retirement of the predecessor's usable reporting endpoint,
rebind every active owner's reporting recipient/host to the verified successor
using existing shared Inputs reporting fields, scope and original
sender-visible actual-human evidence covering that successor recipient/effect
when required, or the shared Inputs supported host-exception evidence.
Reuse retained authority only when it actually covers this change; otherwise
obtain only the missing supported human instruction. Deliver authorized
reporting-context-only handoffs to the exact active owners and establish
supported delivery plus each owner's shared Inputs validation evidence using
existing handoff/host results before transition dispatch. This is required
binding readiness, not routine progress-acknowledgement polling.

Missing, unknown, unsupported or unverifiable delivery, authority or owner
validation holds the successor transition and leaves the usable predecessor
reporting endpoint available. Do not omit an active owner or substitute a
new/duplicate owner. Preserve issue/repository/owner/route/receipt facts,
duplicate suppression and recovery rules. Transfer existing controller context
and require successor acknowledgement; compatible resume retains its recipient,
while successor change explicitly updates it. Confirm only one dispatcher before successor dispatch.
For an existing legacy timer, follow [verified retirement](references/watchdog.md).

## Completed-owner cleanup

Check the producing owner's handoff for delegated resources, external outputs
and temporary services. Track each remainder with its reason, responsible
actor and release condition. Route gaps to an authorized owner. A failed
shutdown holds dependent cleanup until release is verified. Coordination
alone grants no authority to stop processes or discard resources.

Act on each eligible return in the same pass, regardless of disk space or
running siblings. The producing owner preserves missing results before
handoff. Verify access outside the target and route any gap to an authorized
owner. Do not recreate their evidence or close an unverified obligation.
Before archive, protect sole evidence and originals still needed by consumers
if the host could remove them. A comment cannot replace a required binary.
Reconsider affected actions when preservation or consumer release is confirmed.

Apply the router's
[post-delivery lifecycle reconciliation](../issue-batch-routing/SKILL.md#post-delivery-lifecycle-reconciliation):
accept the evidence and cleanup obligation outside the target, archive the
terminal owner, reconcile issued removal effects, then remove only the eligible
selected checkout and local branch. Honor explicit user ordering and retained
authority. Use the cleanup owner's explicit-target mode for local-only work;
reuse an adequate final owner release without another custody acknowledgement
or redundant raw evidence copy. Historical lease defects alone do not hold
completed disposable scratch; actual consumers and unresolved effects still do.
Review disposal selects the completed detached adapter or exact branch-attached
workspace path as appropriate, preserving borrowed and actual primary checkouts.
Combine routine covered cleanup into one verified outcome report, including
partial results; surface changed discard scope or concrete blockers separately.
PR merge effects remain with `pr-merge`. An archived chat alone proves neither
worktree removal nor release of active consumers. Unsupported archival or stale
attachments alone do not block guarded Git cleanup. Track residual host metadata
separately; pending/unknown removal effects still block competing removal. Do not
wake an archived owner solely for cleanup. The
[cleanup scenarios](references/reporting-scenarios.md#post-delivery-cleanup-outcomes)
cover archive-triggered removal, refusal and partial retries.

Verify Git registration, path and local branch absence separately. Reconcile
disagreements through the cleanup workflow. Never force removal for space.
Verify dedicated external scratch separately by exact ownership, release,
authority and absence. Do not sweep shared caches, unpublished work, nested
repositories or remote reproduction branches. For each residual record the
reason, owner and resume condition. Resume only affected work when it changes.
Continue independent cleanup and report partial results accurately.

For batch closeout, persist the reconciled outcomes and remaining obligations
through the [ledger write procedure](#ledger-write-procedure). Follow
[monitor retirement](references/github-push.md#reconcile-delivery-and-stop)
and the router's [operational retention](../issue-batch-routing/SKILL.md#operational-retention)
for releasing the batch's working state.
