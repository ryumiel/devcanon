# Batch ledger operations

## Role

The [coordination skill](../SKILL.md) owns evidence, authority and continuation.
Run the bundled [Node helper](../scripts/batch-ledger.mjs) from the skill
installation. Pass the stable ledger's absolute path. Use it for existing
item decisions. The controller still owns admission, evidence comparison,
authority and the selection of every affected dependency.

## Invocation

Use Node with one of these argument lists.

```text
batch-ledger.mjs --help
batch-ledger.mjs inspect LEDGER
batch-ledger.mjs apply LEDGER CHANGE
batch-ledger.mjs coverage LEDGER CONFIG FACTS
batch-ledger.mjs binding LEDGER CONFIG FACTS
```

## Working directory

Run the relative commands below from the skill root, or pass the absolute script and input paths from any directory.

Run `node scripts/batch-ledger.mjs inspect LEDGER` for a read-only digest
and a projection of issue, owner, host, wait, detail and next action. Read the
complete ledger for bindings, unresolved effects and evidence before editing.

## Inputs

After verifying an observation against its original binding, prepare a change
file with the digest just read and the registered controller binding. Never
set the executing identity from the expected ID or clear a conflicting host
variable to make a check pass. Apply refuses writes when both client identity
variables are present. Inspect, coverage and binding are read-only and accept
no stdin. Coverage and binding are for the local Codex relay only.

For Codex, keep the ledger's `controller.thread_id` and the string
`controller` in the change below. Both must match the host-provided
`CODEX_THREAD_ID`.
Include each affected item exactly once. For example, after a verified
merge, release the dependency only after verifying the artifact it consumes.

```json
{
  "digest": "<SHA-256 returned by inspect>",
  "controller": "<registered controller thread ID>",
  "items": [
    {
      "issue": "github:example/project#12",
      "set": { "source_state": "closed", "pr_identifier": 34 },
      "unset": ["wait_reason", "wait_detail", "next_action"]
    },
    {
      "issue": "github:example/project#13",
      "set": { "next_action": "Dispatch the reviewed successor binding" },
      "unset": ["wait_reason", "wait_detail"]
    }
  ]
}
```

Use `node scripts/batch-ledger.mjs apply LEDGER CHANGE`. Fields in `set`
replace complete field values. Preserve still-needed nested evidence when
replacing a field. If the ledger stores a top-level summary, supply its
complete reconciled value in `summary`. Explicitly clear displaced gates,
readiness and blockers where present. A changed local candidate keeps any
independently valid published evidence. Skip writes for duplicates or
superseded observations.

### OpenCode controller and recovery

For OpenCode, use this exact object shape for `controller` in both the ledger
and the change. Record a stable, nonsecret identifier for the bound service
and the verified root session ID. Never reuse a Codex controller or thread.

```json
{
  "host": "opencode",
  "service_id": "service-a",
  "session_id": "ses_example"
}
```

Apply compares both objects and requires the host's `OPENCODE_SESSION_ID`
to match. The helper cannot verify the running service, session ancestry or
authority. At admission, on continuation and before controller-bound effects,
verify the current ID against the live top-level controller record on the
bound service. Require the correct repository and no parent. Stop on missing,
stale or ambiguous evidence. A shared directory, child or owner cannot prove
controller identity.

Recover owners separately. Read each `owner_session_id` on that same service;
verify a distinct top-level record, repository and recorded issue assignment.
Resume that owner only. Reconcile interrupted creation or delivery before
retrying. Preserve uncertain effects until an observed message ID for that
session and dispatch or a correlated host receipt confirms delivery. Creation,
a title or an owner report alone cannot confirm delivery. Verify eligibility
and the observed archive result; if unavailable, retain the owner and report
the manual step. Ledger operations perform none of these live actions.

#### OpenCode V2 owner operations

Use the authorized session tools on the bound service. The operations below
identify the matching V2 API contracts (`/openapi.json`). Confirm support on
that service before using them. Respect host denials; if an operation or its
confirmation is unavailable, keep the row and report the exact manual step.
Never change services, substitute a child, or use an API to bypass a tool
restriction. Keep authentication out of the ledger.

1. **Inspect.** Use `GET /api/session/{sessionID}`. Compare `data.id`,
   absence of `parentID`, `projectID`, `location.directory`, and absence of
   `time.archived` with the independently verified active binding. Check the
   controller first. Recheck the host-provided actor, service and live root
   across continuation and before each effect. Inspection can reconcile
   pending facts but cannot create, prompt, activate or archive a session.
2. **Prepare an authorized start.** Apply all routing checks for execution
   intent, accepted scope, current source, dependencies, approval, capabilities
   and missing-owner recovery. Serialize effects through the controller.
   Persist the original complete route key, source digest, provider argument,
   canonical issue, repository, service, controller, expected project and
   location, and one fresh requested `ses_…` ID as pending creation before
   sending. Keep the requested ID provisional. Stop if persistence fails.
3. **Create once.** `POST /api/session` with that `id`, `location.directory`
   and `metadata` containing `controller`, `repository`, `issue` and `route`
   (a stable reference to the retained complete initial key). Omit `parentID`
   and any work prompt. Even a successful POST can return a preexisting
   record. Require the requested ID and a separate GET matching every root
   and assignment field. Reject collisions with the controller or any other
   assignment. Persist the verified `owner_session_id` and `owner_host_id`
   (bound service) as the OpenCode owner/host mapping for routing. Keep the
   original missing-owner key for initial release.
4. **Recover or resume.** After interruption read the persisted ID before
   considering another POST. Reconcile a matching record without recreating it.
   An absent or conflicting read alone cannot resolve an uncertain attempt.
   Retain suppression and pending evidence until the original effect is
   resolved. Where routing permits a retry and V2 guarantees idempotence,
   reuse the identical ID and request. Never allocate a replacement on timeout.
   For a confirmed owner, refresh that same root and assignment. Require
   supported evidence of waiting or resumable state, revalidate the full
   dispatch and reporting context, and apply the initial-release-once or
   continuation gate. Unknown or unavailable state holds release. Preserve
   the existing approval and progress receipt guards.
5. **Deliver.** Persist one fresh `msg_…` ID per authorized dispatch with
   its owner, route, exact payload or verifiable reference and activation
   decision. `POST /api/session/{ownerID}/prompt` with `id`, `text` and
   explicit `resume`. Use `false` to submit without activating the owner.
   This does not specify delivery ordering; `delivery` defaults to `steer`.
   Starting or waking work with `true` requires the applicable execution authority and validated
   handoff. Read `GET /api/session/{ownerID}/inbox`; match exactly one user
   entry by `id`, `sessionID` and `payload.text`, or verify a correlated
   message or host receipt if already consumed. Record inbox acceptance
   separately from execution, progress and approval. On lost response check
   these observations first. An empty inbox cannot prove non-delivery.
   Hold ambiguous effects. Any eligible retry must preserve both ID and
   content; a changed payload needs a separately eligible dispatch.
6. **Archive.** Apply routing's full terminal, no-pending-work, closeout,
   resource custody and archival authority checks. Compare the complete
   archival key, persist pending intent and refresh the bound owner before
   `PATCH /api/session/{ownerID}` with `{"archived":true}`. Reopen that exact
   session and verify its identity, assignment and positive `time.archived`
   before recording success. Reconcile uncertain results by reading first.
   Never infer checkout removal, delete messages to achieve eligibility,
   unarchive or replace an unavailable owner.

The [observation checks](../scripts/opencode-observations.mjs) compare V2
response data with independently retained facts. `verifyRoot` takes the session
and expected `id`, `projectID` and `directory` object. `verifyOwner` also
requires the four metadata fields in that object; pass `true` as the third
argument only to check an archive result. `verifyQueued` takes the inbox
array, owner ID and saved dispatch. A failed comparison blocks confirmation.
These checks cannot establish service identity, permission or readiness.

### Recording a wait for a predecessor merge

When the remaining condition is a particular predecessor PR merge, set
`wait_reason` to `external_event` and use a structured `wait_detail`:

```json
{
  "kind": "pr_merge",
  "predecessor": "github:example/project#12",
  "pr": "https://github.com/example/project/pull/34"
}
```

The predecessor row's `pr_url` identifies its registered PR. Record the
provider-verified PR URL and full merge commit in `closeout.merge.pr` and
`closeout.merge.commit`. These fields are evidence retained by the controller.
Use the existing acceptance wait detail when the successor needs product
proof. Replace the detail when the outstanding condition changes.

## Side effects

The helper locks sibling writers, checks the expected file digest, replaces
the ledger once and reopens it to verify the bytes. The lock coordinates
helper invocations. The registered controller must serialize any other
writer. Inspect and coverage do not alter the ledger or deliver notices.

## Refusal and failures

On rejection or uncertain completion, reread before deciding whether
a new update is needed. After a process crash, verify the writer has exited
and inspect the stable ledger before removing its stale sibling `.lock`.
Never treat a failed write or a queue receipt as authorization to resend.
Record pending external effects before dispatch; if processing was interrupted
after sending, resolve the original binding through the owner or host.

## Outputs

Inspect and successful apply print the digest and current item projection as JSON. Failures exit nonzero and report the reason on stderr.

For an explicit external PR merge wait, the item projection includes
`merge_wait.state`. A unique predecessor, matching registered and recorded
PR URLs and a full merge SHA yield `recorded_merge`. Inspect the reported
evidence before reconciling the wait. An incomplete or mismatched reference
yields `insufficient_evidence` with a reason. Other wait types and legacy
text keep their original projection. Inspection makes no provider calls.

Run `node scripts/batch-ledger.mjs coverage LEDGER CONFIG FACTS` using
the existing relay configuration and a JSON file with the registered
`issue`, provider-verified PR `base` and `required_workflow_ids`.
Use `null` when the required set is unknown or cannot be mapped to workflow
IDs. An empty array means a verified empty set. Compare base, owner host and
any required workflows outside the configured monitor. The result describes
configuration coverage; source state, PR/HEAD, unresolved conversations,
workflow run/attempt and the other live gates still need independent checks.

## Saved binding check

Run `node scripts/batch-ledger.mjs binding LEDGER CONFIG FACTS` from the
skill root with the saved ledger, full relay configuration and a JSON snapshot
from the configured GitHub repository. Use the registered issue, intended
event (`ci`, `review`, `opened` or `closed`) and verified PR fields.
Include the target repository name and numeric ID separately from the head repository.
Use UTF-8 without a byte order mark for the ledger and configuration, as required by the relay.

```json
{
  "issue": "github:example/project#12",
  "event": "ci",
  "pull": {
    "number": 34,
    "repository": { "nameWithOwner": "example/project", "databaseId": 42 },
    "state": "OPEN",
    "headRefOid": "0123456789abcdef0123456789abcdef01234567",
    "headRefName": "topic",
    "baseRefName": "main",
    "headRepository": { "nameWithOwner": "example/project" },
    "closingIssuesReferences": {
      "nodes": [
        { "number": 12, "repository": { "nameWithOwner": "example/project" } }
      ],
      "pageInfo": { "hasNextPage": false }
    }
  }
}
```

Check `status` in the JSON output. Only `eligible` identifies a recipient.
`ineligible` reports a mismatch and `unknown` identifies incomplete PR facts.
An invalid configuration, ledger or requested registration fails the command.
Use the digest, issue, event and available PR number and head to identify the
observation. Refresh it after input changes. For example, a numeric PR in
the saved row can cause `pr_identifier_mismatch`. Apply the verified decision
through the helper to store the canonical identifier, then check again.

This operation never contacts GitHub or opens a receipt database. It checks
recipient selection only. An already reconciled event may still be suppressed.
Verify workflow coverage separately. Ingress still checks the actual event,
live head, run attempt or review and prior receipts. A correction cannot
replay a missed delivery.

## Workflow boundary

Use [relay receipts](github-push-relay-usage.md) for queue evidence.
Distinguish webhook arrival, filter eligibility and queue admission. A
missing receipt alone cannot establish which stage failed. Confirm owner
processing only with supported host evidence or an owner report. Record the
actor and supported trigger for uncovered gates or a remote owner. If no
event route is available, surface the wait without introducing polling.
