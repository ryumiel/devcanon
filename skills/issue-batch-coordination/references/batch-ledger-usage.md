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
write. Inspect and coverage are read-only and accept no stdin.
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

Run `node scripts/batch-ledger.mjs coverage LEDGER CONFIG FACTS` using
the existing relay configuration and a JSON file with the registered
`issue`, provider-verified PR `base` and `required_workflow_ids`.
Use `null` when the required set is unknown or cannot be mapped to workflow
IDs. An empty array means a verified empty set. Compare base, owner host and
any required workflows outside the configured monitor. The result describes
configuration coverage; source state, PR/HEAD, unresolved conversations,
workflow run/attempt and the other live gates still need independent checks.

## Workflow boundary

Use [relay receipts](github-push-relay-usage.md) for queue evidence.
Distinguish webhook arrival, filter eligibility and queue admission. A
missing receipt alone cannot establish which stage failed. Confirm owner
processing only with supported host evidence or an owner report. Record the
actor and supported trigger for uncovered gates or a remote owner. If no
event route is available, surface the wait without introducing polling.
