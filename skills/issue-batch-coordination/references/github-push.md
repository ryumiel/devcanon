# GitHub push operation

At GitHub batch startup and issue admission on a local Codex Desktop host (including macOS and Windows), the coordinator
includes relay setup, webhook registration and recipient notices in its upfront
permission check by default. Reuse a verified receiver and subscription for the same
batch. Validate new issue and owner bindings in the live ledger, preserve disjoint
issue scopes, and request only missing authority before extending delivery. The
[workflow routing spec](../../../docs/specs/afds-workflow-routing.md#route-007-push-github-push-delivery)
owns the event and authority rules.

## Set up the receiver

1. Verify authorization for the repository subscription and notices to the
   existing coordinator and registered owners. Verify a supported local
   _queue-to-turn_ test in a disposable loaded Desktop chat on the receiver host.
   Confirm the same UUID and a distinct turn. A successful queue command
   establishes submission only.
2. Use the coordinator's live ledger at a stable absolute path on that host. It
   must identify the expected repository and local coordinator. Put
   `"mode": "github_push"` into its existing `monitor` object under the
   coordinator's authority. Preserve the other monitor facts and applicable
   decisions. Make the relay's access read-only by contract. The relay
   rereads the ledger on delivery and never changes it. Owners can register
   as the batch progresses.
3. Create a private state directory for the batch outside the checkout,
   separate from the ledger. Run one receiver per coordinator, each with its
   own state directory, ledger path, port, HTTPS route, and secret. For multiple
   coordinators on one repository, configure disjoint issue scopes and
   keep each PR and owner branch bound to one batch item. The relay holds
   PRs that reference multiple issues in the repository. Create
   `config.json` there as described in the
   [relay CLI usage](github-push-relay-usage.md). Keep that state directory
   across receiver restarts. Use a fresh state directory for each new batch receiver.

### Stage a Windows Codex Desktop setup

Run each stage as a separate PowerShell operation. Check its result before
continuing. Keep the host's execution policy in effect.

1. **Prepare the ledger and receiver state.** Follow the receiver setup steps
   above. Verify the absolute ledger path, repository, opted-in monitor mode,
   and coordinator UUID. Set `$LedgerPath` and `$RelayStateDir` to the absolute
   paths for this batch. Verify that `config.json` matches the ledger and that
   `webhook.secret` exists in the private state directory without printing its
   contents. Use the [CLI file requirements](github-push-relay-usage.md#inputs).
   For a replacement, choose a separate secret, port, and HTTPS route.
   Prepare a verification ledger and state directory for an authorized
   disposable Desktop chat. Use that chat's UUID as coordinator and leave
   its ledger's `items` array empty. Store the replacement secret in
   the verification state directory. Keep the live batch's state intact
   and the old receiver and webhook active during verification.
2. **Start the receiver.** In a separate operation under the Codex Desktop
   user, set `$RelayPort` to the selected port and run the
   [PowerShell serve command](github-push-relay-usage.md#invocation) in a
   dedicated terminal. For a replacement, use the verification ledger
   and state directory for this launch. Keep that terminal open. Wait for
   `Listening on 127.0.0.1:<port>/github`, then run
   `Test-NetConnection -ComputerName 127.0.0.1 -Port $RelayPort` in another
   terminal with the same port value. Expect `TcpTestSucceeded : True`. If
   the host reports a rejection before PowerShell executes, record the
   rejected operation and its host diagnostic. If PowerShell starts and the
   command exits before it listens, inspect the launcher or relay error in
   the launch terminal and recheck the paths, configuration, and port.
3. **Verify HTTPS and the signed delivery.** Expose the verified loopback
   listener as described below. Register the new webhook with the receiver's
   secret. During replacement verification, subscribe the new webhook only to
   `push`. The relay ignores `push` events after verifying their signatures,
   so the old webhook remains the sole source of batch notices. Inspect the
   new webhook's signed `ping` in GitHub's Recent Deliveries. Confirm
   that the delivery targeted the new HTTPS URL ending in `/github` and
   returned HTTP 204 from the new receiver. If loopback passes but GitHub
   reports a DNS, TLS, timeout, or routing error, inspect the HTTPS route and
   its connection to the selected loopback port. If the request reached the
   relay and returned HTTP 403, check that the webhook and receiver use the
   same secret. For other failed requests, correlate the GitHub response with
   ingress evidence and, for matched events, the relay receipts. Keep the
   old webhook enabled and the replacement subscribed only to `push` if the
   signed test fails or its result is uncertain.
4. **Switch delivery for a verified replacement.** Stop the verification
   listener and confirm it has stopped. Follow the authorized
   [retirement procedure](#reconcile-delivery-and-stop) to verify the old
   webhook is inactive, reconcile its pending deliveries, and verify the old
   receiver has stopped. Replace `webhook.secret` in the live batch's existing
   state directory with the verified replacement secret. Keep `config.json`
   and `deliveries.sqlite3` in place so the receiver can still suppress
   equivalent notices. Start the replacement with the same live ledger and
   state directory on the verified port and HTTPS route. Confirm the
   receiver is listening before replacing the new
   webhook's `push` subscription with the batch events described below.
   Verify the new subscription in GitHub and reconcile any gap using the
   retained receipts and current GitHub and ledger evidence before replay.
5. **Verify the Codex wake.** A successful ping verifies signed ingress.
   Use an event that matches the live ledger and inspect its receipt with
   the [status command](github-push-relay-usage.md#invocation). Match the
   delivery ID, PR and head, and recipient UUID to a distinct new turn in
   the intended Codex chat. A `queued` receipt confirms submission. Follow
   the reconciliation procedure below when the turn result is uncertain.

### Admit another issue

For an accepted GitHub issue, verify the repository, ledger membership, owner
recipient and non-overlap with other receivers on the same repository. Add the
issue and its verified binding to the live ledger. The receiver reads them on
the next delivery; no configuration change or restart is needed. Verify delivery
to the bound recipient before relying on notices. If coverage is uncertain,
report the delivery gap and reconcile pending deliveries through existing
receipts before replay.

### Migrate an existing receiver

Before upgrading, compare its old `config.json.issues` list with the GitHub
items and owner bindings in its ledger. Resolve unintended additions or omissions
and check every receiver watching the repository for overlapping issue ownership.
Remove `issues` from the configuration, deploy the new code and restart the same
receiver once with its existing ledger, state directory, receipts, secret,
endpoint and webhook. Verify a matching delivery reaches the intended recipient
and inspect receipts before relying on notices. Ledger updates do not replay
previous deliveries; reconcile any delivery gap before manually replaying.

### Ledger fields

Use these fields in the existing ledger. The example shows just the fields
read by the relay. Preserve the coordinator's other records and authority.

```json
{
  "repository": "org/repository",
  "controller": {
    "host": "local",
    "thread_id": "01234567-89ab-4def-8123-456789abcdef"
  },
  "monitor": { "mode": "github_push" },
  "items": [
    {
      "source_issue_identifier": "github:org/repository#123",
      "source_state": "OPEN",
      "owner_thread_id": "12345678-9abc-4def-8123-456789abcdef",
      "owner_host_id": "local",
      "branch_name": "feat/123-example",
      "wait_reason": "external_event",
      "pr_identifier": "github:org/repository#125",
      "current_head_sha": "0123456789abcdef0123456789abcdef01234567"
    }
  ]
}
```

Use the real, distinct owner and coordinator UUIDs. Set the owner fields
after registration and the branch when verified. Record the PR when
associated. Use `OPEN` for an open GitHub issue. For review delivery, the
current wait must be `owner_result` or `external_event`. An absent or
incompatible required ledger field produces an actionable setup or
delivery error.

Create the secret and start the receiver using the
[relay CLI usage](github-push-relay-usage.md). Run it under the same user account as Codex Desktop.
For a persistent receiver, invoke the absolute path to `devcanon` with
`github-push-relay serve` and absolute paths to the ledger, the state directory,
`gh`, and `codex`. Ensure Node.js 24 or later is on the service's `PATH`.

Expose the loopback receiver through a durable HTTPS endpoint with TLS
verification. Register one GitHub repository webhook per instance for `issue_comment` and
`pull_request` with JSON content, the same secret, and the `/github` path.

To enable CI notices, set the optional numeric `ci_workflow_id` in
`config.json` to the repository's GitHub Actions CI workflow ID and add
`workflow_run` to that subscription. The relay accepts completed
`success`, `failure`, and `cancelled` outcomes for that workflow's PR runs. It verifies
the current open PR and exact head against the reported run. The owner gets one notice per run attempt. Skipped, stale, and ambiguous outcomes leave no notice. Restart the receiver after changing its
configuration. Verify that the subscribed workflow covers the CI gate the owner
will await. Omitting `ci_workflow_id` intentionally disables CI notices and
leaves a review-only setup.

Confirm that a signed ping succeeds and an unsigned request is rejected. Record
the accepted scope and the verified endpoint and delivery readiness in the
existing monitor state. A ping verifies ingress, while a matched recipient
turn verifies the wake. This mode uses no scheduled task or recurring GitHub
query.

## Reconcile delivery and stop

When a covered CI or Connector review gate is pending on the published head,
the owner reports the PR, head and outstanding gates through the existing authorized
path and ends its turn. The coordinator records the `external_event` wait in
its ledger. This applies after initial publication and after a corrected head
is pushed. The owner uses no status polling or watch loop during the wait. In a verified
review-only setup, report any pending CI gate without delivery coverage and yield. Verify all outstanding
gates against the current head on a relevant event or explicit status request.

The relay queues a compact evidence notice, including while the owner is
active. A matching notice resumes the same owner, which checks the live PR
head and result, disregards stale or duplicate evidence, and applies the same coverage selection if
a gate remains pending. See
[`pr-merge`](../../pr-merge/SKILL.md#step-2a-wait-for-github-push-notices)
for the wait and merge gates. For lifecycle notices, the coordinator checks
current provider facts and reconciles its ledger once, including any result
already reported by the owner.

Inspect receipts on demand with the
[relay CLI's `status` command](github-push-relay-usage.md#invocation).

A `queued` row gives the queue message ID. To verify a wake, match its GitHub
delivery ID, exact PR and head, and recipient UUID to a user input in a new
Desktop turn. Review receipts use the PR head and verdict in their identity. CI receipts
include the PR head, workflow ID, run ID, and attempt. Lifecycle
receipts use the PR action and, for closures, its occurrence time.

An `unresolved` or interrupted `received` row requires reconciliation before
any replay. Verify the queue or turn result and current GitHub and ledger
bindings. Keep an unknown result visible and avoid another send while its
delivery is ambiguous. The receipt guard stays in place for these attempts.
A failed ingress delivery with no attempted send can be redelivered once the
endpoint recovers. Use GitHub's delivery record for that bounded recovery.
For a confirmed delivery failure or a missing notice identified by a delivered report, the existing owner may perform one live gate check against the
current binding. If a gate remains pending, yield again and keep the
external-event wait. Receipt inspection and recovery remain on demand.

For batch closeout, verify each accepted item's delivery and source disposition
against durable evidence, such as the merged PR and closed issue. Reconcile
outstanding deliveries and issued effects against current provider, receipt
and host evidence before retiring the monitor at batch closeout. Record any
unresolved result with its exact binding in the existing state and retain the
resources it needs. Honor explicit instructions to keep the relay running and
retain its required state while eligible owner cleanup proceeds independently.

For authorized retirement, verify the selected repository, webhook, receiver
and HTTPS route against the existing monitor binding. Disable the selected
webhook and verify its inactive state in GitHub before stopping the batch's
receiver. Verify the stop through its host control, then remove the batch's
dedicated HTTPS route and verify that route is gone through its ingress
control. For any shared component, release only the selected batch's binding
and verify its removal while preserving the component and other bindings.
Reconcile pending or unknown outcomes before retrying the affected effect. Record each
observed result in the existing monitor state and keep unresolved receipts
needed to settle deliveries. Existing owner reports continue under their
original authority.

Before releasing state used by the relay or a legacy schedule, verify shutdown
under the applicable host control and apply the
router's [Operational retention](../../issue-batch-routing/SKILL.md#operational-retention).
