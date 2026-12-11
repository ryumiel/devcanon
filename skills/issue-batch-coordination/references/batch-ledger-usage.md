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
file with the digest just read and the registered controller thread ID. Apply requires the actual
host-provided `CODEX_THREAD_ID` to match. Never supply an expected ID
as the executing identity. Without that host binding, the helper refuses the
write. Inspect, coverage and binding are read-only and accept no stdin.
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
