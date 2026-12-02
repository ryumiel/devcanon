# Connect a coordination ledger

On the daemon machine, obtain the canonical absolute path to the batch
coordinator's existing `ledger.json`. The file must be under a directory named
`.ephemeral`. On macOS, run `realpath "/path/to/the/batch/ledger.json"` and
use its output. The host must be able to read this regular file.

Choose **Open configuration → Connect coordination ledger**, select the project
and save the path. Alternatively, set `ledgerPath` on the existing project
in **Edit configuration JSON**. Register the issue numbers you want to see.
Open the project and refresh. The observation shows when the daemon read the
file and when the file was last modified. If the source disappears, restore
the same file or select its new path and refresh.

Saving a path authorizes this extension to read that file on the selected
host. Clients request a configured repository by name. The reader rejects
links, traversal, noncanonical paths, files over 1 MiB, ledgers with more
than 4,096 items and conflicting repository or issue identities. It projects
only registered GitHub issues. Evidence references never cause a local file
read. No reader operation creates the ledger, locks it or changes its contents.

## What the coordinator recorded

The existing [batch ledger](../../skills/issue-batch-coordination/references/batch-ledger-usage.md)
has a repository slug, a controller with `thread_id` and `host`, and an
`items` array. Each row uses `source_issue_identifier` in the form
`github:owner/repository#number`. The overview reads the following fields
when present.

| Ledger fields                                                                                 | Meaning in the overview                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source_issue_title`                                                                          | Last title recorded by coordination. A title from this source carries a ledger label.                                                                                                                                                     |
| `source_state`, `wait_reason`, `wait_detail`, `blocker`, `next_action`                        | Recorded tracker state, condition and continuation. A structured `external_event` with `wait_detail.kind: "pr_merge"` can identify a registered predecessor. A merge record alone cannot establish that its consumer accepted the result. |
| `owner_thread_id`, `owner_host_id`                                                            | The owner identity recorded by coordination. A native Paseo destination still requires an explicitly bound Paseo agent and host.                                                                                                          |
| `pr_identifier`, `pr_url`, `current_head_sha`, `head_oid`, `merge_evidence`, `closeout.merge` | Matching pull request, recorded head and merge commits. A conflicting `current_head_sha` and `head_oid` suppress the head link. The links open the project's GitHub repository.                                                           |
| `handoff`, `evidence`                                                                         | A handoff link to a comment on the same issue. String evidence references are displayed as recorded.                                                                                                                                      |
| `next_actor`, `accepted_scope`                                                                | Optional explicit descriptions. Missing assignments and scope stay unknown.                                                                                                                                                               |

## Live product decisions

A controller can include a structured `decision_request` in the issue row to
identify the human question and its originating conversation. This optional
extension to the ledger uses the existing coordinator's extensible item
fields. Existing ledgers remain usable without it. The controller owns
recording and retiring the request through its usual ledger workflow.

### Record the question

From the registered controller session, set `LEDGER` to the authorized
ledger's path and `HELPER` to the installed coordination skill's
`scripts/batch-ledger.mjs`. Read the digest and controller ID.

```sh
node "$HELPER" inspect "$LEDGER"
```

Compare the full ledger with the originating request. Prepare an
`open-question.json` change like this example, substituting the digest and
controller's `thread_id` from that inspection, the actual issue and request,
its original observation and expiry, and the verified origin's Paseo IDs.
If the ledger has a top-level `summary`, include the full reconciled
summary in the change. Preserve unrelated prerequisites and row fields.

```json
{
  "digest": "<digest from inspect>",
  "controller": "<registered controller thread_id>",
  "items": [
    {
      "issue": "github:example/project#241",
      "set": {
        "wait_reason": "user_confirmation",
        "decision_request": {
          "id": "csv-header-choice-1",
          "status": "pending",
          "requested_by": "Batch coordinator",
          "question": "Should the CSV include a header row?",
          "session": {
            "serverId": "paseo-host-id",
            "agentId": "requesting-coordinator-agent-id"
          },
          "observed_at": "2026-12-02T10:00:00Z",
          "expires_at": "2026-12-02T11:00:00Z"
        }
      }
    }
  ]
}
```

Apply the verified change from that same controller session. The helper
compares its host-provided executing thread identity with the ledger
controller. If the digest or identity check fails, reread and reconcile in
the registered session.

```sh
node "$HELPER" apply "$LEDGER" open-question.json
```

The item identity scopes the request to the configured repository and issue.
The observation window uses ISO 8601 timestamps with an offset. A pending
record is eligible only after its observation time, before its expiry and
while the item waits for `user_confirmation` and has not been recorded closed.
Removing the record, changing its status to `resolved`, or changing the wait
retires its action on a fresh read. Missing origin or requester information
leaves the wait visible for investigation. The answer belongs in the verified
originating Paseo conversation.

If the controller knows the exact native Paseo question it recorded, it
can include `native_question` inside `decision_request`. Use the two IDs
from the requesting session's SDK snapshot:

```json
{
  "native_question": { "request_id": "native-envelope-id", "question_id": "0" }
}
```

Here `request_id` is the pending envelope's ID and `question_id` identifies
one entry in its `input.questions` array. A single envelope can contain
several questions. The ledger's own `decision_request.id` identifies its
record for refresh and retirement. Leave the optional reference out when
either native ID is unknown. The overview can show both sources under their
shared conversation without claiming their questions are identical.
When a linked native question clears, its ledger record can still be read,
but the response button for that question disappears. An unlinked ledger
decision follows the ledger's own withdrawal and expiry rules. An observed
reference keeps the native prompt from being attributed to a different
issue while the ledger reloads or is unavailable. A valid reference still
present in an expired or retired record provides the same scope history.
The native session remains accessible from the project overview while its
independent binding and current prompt can be verified.

### Retire a question and record a handoff

After verifying the answer and its effects, inspect the ledger again.
Retire the request even if the issue remains open. In this example the
consumer has separately confirmed acceptance of the contract and still
owes product verification. Include that acceptance only when supported
by the consumer's handoff. The `evidence` array in `set` replaces the old
array, so carry forward still-relevant references. Include the full updated
summary if the ledger stores one.

```sh
node "$HELPER" inspect "$LEDGER"
```

Prepare `retire-question.json` against the newly inspected digest.

```json
{
  "digest": "<new digest from inspect>",
  "controller": "<registered controller thread_id>",
  "items": [
    {
      "issue": "github:example/project#241",
      "unset": ["decision_request", "wait_reason", "wait_detail"],
      "set": {
        "evidence": ["CLI owner accepted the header contract in the handoff."]
      }
    },
    {
      "issue": "github:example/project#242",
      "set": {
        "wait_reason": "owner_result",
        "wait_detail": "Final product verification is pending.",
        "next_action": "CLI owner verifies output using the accepted contract."
      }
    }
  ]
}
```

```sh
node "$HELPER" apply "$LEDGER" retire-question.json
```

Refresh the same project in Paseo. Its producer row shows the recorded
acceptance. The consumer row shows the remaining verification. Both come
from the current ledger and use the existing project settings.

## Mac ledger verification

On December 2, 2026, the reader opened the existing
`.ephemeral/paseo-runtime/batch-998-999/ledger.json` on the Mac. Both
registered issues were recorded closed. Issue #998 projected PR #1001 and
merge `2a0e35e1`. Issue #999 projected PR #1000 and merge `f04bce96`.
Each exposed its own issue-comment handoff. Neither row had a pending wait
or decision record. The SHA-256 digest before and after the read was
`fe3cb36c6298fa96f45cf7d13a38506e9db1fca8ebd664790202c74088f2f143`.

From the extension directory, `node --test test/ledger.test.mjs` exercises
source retirement, binding rejection and disappearance using temporary ledgers.
