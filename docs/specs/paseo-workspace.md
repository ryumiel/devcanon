# Paseo workspace navigation and attention

Acceptance criteria for the [workspace product requirements](../product-requirements/paseo-workspace.md).

## User journey

W1 lets a user enter Main Discussion before an Issue exists and navigate
verified Issue and conversation bindings. A single Issue can finish with
its owner reporting evidence to the original requester. Show a coordinator
for a delegated batch. In W2, source-backed attention and dependency views
let a user find a question, open the responsible conversation and return
to the same project. W1 remains usable when W2 data is inaccessible.

## Initial W1 delivery

The optional DevCanon extension supports a configured GitHub repository,
its configured issue numbers, and existing Paseo owner and Main Discussion
bindings. Every issue links to its source on GitHub. An issue row represents
a configured reference and carries no independent lifecycle status.

The configuration screen lets the operator enter or select a repository and
issue number, choose an existing conversation on the selected host, and
explicitly save a verified owner. Cancel discards the draft. Save against
the original settings revision and preserve other issues and discussions.

Select a repository before selecting an issue. Show GitHub's title and
open/closed state beside each configured issue number. A failed lookup,
pull request or identity mismatch leaves the configured row accessible. Require a fresh exact
host-and-agent lookup before opening a conversation. If a binding is absent,
points elsewhere, or cannot be verified, keep the source link available and
explain the missing destination. An open screen can retain loaded GitHub links
while its host is offline. A fresh client needs the host to load its settings.
Reloading and navigation must leave the agent inventory, conversations,
GitHub, and the coordination ledger unchanged.

## Project overview and authoritative decisions

On a host with one configured project, the sidebar opens its overview
directly, including when returning from an owner conversation. The project
groups human attention, issue rows, discussion destinations and source
observations. At narrow widths the same actions remain available.

A coordinator may publish a structured, issue-bound decision request in
the selected coordination ledger. Read the question and its originating
Paseo binding from that record. Recheck the source and destination on open.
A removed, replaced, expired or resolved request loses its action. A bare
wait reason, issue-body excerpt or saved handoff note supplies context only.
A failed refresh exposes uncertainty and the time of the last observation.

Use the [extension guide](../../extensions/paseo-workspace/README.md#verify-the-installation)
for installation acceptance and isolated demonstration instructions.

## Acceptance scenarios

| Given                                                                                       | Expected observation                                                                                                                                |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two projects share a checkout name and an Issue number                                      | Opening either project shows only its own Issue and verified discussions.                                                                           |
| One Issue has a current explicit decision request and another waits on CI                   | The first shows the question and opens the verified destination named by the request. The second shows the CI wait outside the human decision list. |
| A known project has a Main Discussion, a coordinator and an Issue-linked Focused Discussion | Each opens its existing destination with its role visible. An unbound role is shown as unavailable.                                                 |
| The owner binding is absent, ambiguous, or points to an unreachable host                    | The Issue remains accessible. The view explains the missing destination and offers the available tracker or coordinator link.                       |
| A previously observed source disconnects, or the ledger cannot be read                      | Cached facts carry their last observation time. Missing attention data is shown as unavailable. A successful refresh replaces stale facts.          |
| GitHub reports a closed Issue while its ledger item still waits                             | Show both source facts and the discrepancy. Leave reconciliation to the coordinator.                                                                |
| A repeated notification arrives, or the user refreshes and reopens the Issue                | The Issue appears once. Navigation and refresh cause zero owner creations, queue submissions and tracker updates.                                   |
| The same project opens in a narrow browser                                                  | The user can identify the decision, open the same conversation and return without horizontal scrolling or copying an ID.                            |

### Workflow cases

- **W1, intake.** With zero tracked Issues and a bound Main Discussion, open
  that conversation without creating an Issue or session.
- **W1, individual delivery.** Follow an investigation-only Issue without a
  batch, including delegated verification. Identify the original owner, source
  scope, result evidence, fix still outside scope and recipient of the result.
- **W1, focused return.** Given a linked focused discussion with a conclusion,
  trace its originating question, resulting artifact and return destination.
  Missing return evidence remains unknown.
- **W2, batch.** A needs a product decision, B depends on A and C is ready.
  Only A appears as needing a human decision. Show why B waits and that C can
  proceed. Once B accepts A's artifact, show that acceptance separately from
  outstanding final verification.
- **W2, decision destination.** A coordinator asks a question about an Issue
  owned by a different session. Open the coordinator for that question and
  retain the owner link for Issue work. An unverified or stale request shows
  its last observation and available context without an actionable destination.
- **W2, native questions.** Show a pending product question and its response
  destination even when the ledger has no decision. When both sources name
  the same session, group them under one response destination. Preserve
  distinct prompts and their sources. A shared session alone cannot identify
  two records as the same question. Only current requests can enable a response.
- **W2, permissions.** An observed pending permission opens the originating
  session. Once a refresh observes resolution it leaves attention. A lost
  source shows uncertainty instead of clearing a pending request as resolved.

Apply the decision, permission and ledger-wait cases to W2. W1 acceptance
requires verified navigation, source availability and safe return. Batch
state is eligible only after the ledger-read check in the architecture.

## W3 acceptance: Continue or create an Issue task

These cases apply to the proposed coordinator action after routing is enabled
for the selected host. Opening an Issue in the released navigation view
continues to be read-only.

- **Continue existing work.** Given a verified owner for the project and
  Issue, continuing the same assignment opens that conversation. Reopening
  the Issue, addressing review feedback or repeating the action produces zero
  new tasks, including when the owner's existing title is a branch name.
- **Recover a missing link.** If the workspace has no saved owner but the
  routing record identifies a live owner, verify and reuse that session. If
  records conflict, the host is unreachable or a previous creation has an
  unknown outcome, show the unresolved assignment and defer creation.
- **Create only for a distinct need.** For an approved Issue with no reusable
  owner, create one owner. For separately delegated work that needs its own
  conversation, reuse its verified recipient if available. Otherwise create
  one task for that assignment and preserve the primary Issue owner. Routine
  verification or independent review can report back through the owner.
- **Recognize the task in the native list.** Each newly created user-facing
  Issue task shows `#<issue number> <assigned work>` in the native task list.
  For example, `#1015 Paseo 확장 독립 릴리스` and `#1015 Windows 롤백 검증`
  distinguish the primary deliverable and the verifier's assignment. A
  repository name, branch or generic role alone fails this check.

Preparing a request verifies the configured coordinator on the selected host
and opens that exact composer. Preserve unsent text and leave sending to the
operator. Preparing or reopening a draft submits no work. The request alone
grants no execution authority. Verify the visible native list row as well as
the destination conversation ID; some hosts label the workspace separately.

Verify with an existing owner, a fresh assignment, a separately delegated
verifier, and a lost creation response. Compare the native task count, visible
titles and actual session IDs before and after repeating each action. The
coordinator owns W3 acceptance on the target host.

### Completed Issue cleanup

The project and closed-Issue actions open an in-page preview. Show each
conversation, workspace, checkout, local branch and commit, including a
reason for held items. Start with nothing selected. Execute only the
eligible rows the operator selects and confirms. Never send a cleanup
prompt as part of this flow. Offer the existing coordinator conversation
for exceptions.

The host verifies completed source and PR evidence, accepted terminal
handoff, current session, dedicated worktree ownership, active consumers and
clean checkout before acting. A changed binding, dirty checkout or unavailable
source holds that row while independent rows continue. Report session archive,
checkout removal, branch disposition and workspace retirement separately.
Retire the exact empty workspace only after verifying the selected checkout
and registration are absent. Reopening the preview reconciles observed state
with retained receipts. Never repeat a completed or uncertain effect blindly.

Verify selection isolation, a change between preview and execution, partial
results, refresh and repeat on the actual Mac. Verify no chat input is sent.

## Verification and evidence

Use a fixture with known tracker, ledger and session bindings for positive and
incomplete cases. Compare each displayed reason and destination against its
source. Check the optional extension in a real Paseo window and a narrow web
client using the same project. Capture the destination host and session before
and after navigation, source availability, and observable write attempts.

The [routing contract](../../skills/issue-batch-routing/SKILL.md) supplies the
owner and handoff semantics. [PR 997](https://github.com/ryumiel/devcanon/pull/997)
provides a completed Issue delivery example. The commissioning coordinator owns final acceptance against the real issue
owner on the target Mac.
