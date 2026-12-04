# Issue-centric workspace for Paseo

Draft for product review.

## Problem and users

A project maintainer opening Paseo can have several workspaces named after the
same checkout. A branch name or a completed conversation does not tell the
maintainer which Issue needs a decision. Finding the responsible person or
agent currently requires knowing how the coordinator arranged the work.

The primary user is a maintainer bringing a new problem or returning to work
already under way. A batch coordinator and an Issue owner also use this view
to locate the source of a decision or the recipient of a result.

## From a problem to its next decision

1. **Start in Main Discussion.** A maintainer can describe an unexplained bug
   or a new idea before an Issue exists. They agree on the desired outcome
   and how far the work is delegated, from investigation alone to delivery.
2. **Choose the route.** One deliverable can stay with a single Issue owner.
   Several deliverables can proceed individually. A Batch Coordinator appears
   when the user delegates coordination of a group and its dependencies.
3. **Follow the work.** An Issue identifies its accountable owner even when
   verification runs elsewhere. A user decision, a permission request and a
   machine or dependency wait have distinct destinations. Independent work can
   continue while one Issue waits.
4. **Accept the result.** Find the agreed scope in the Issue, the delivered
   evidence in its owning artifact, and the next actor or unresolved question.
   An investigation may end with a reproducible cause while the fix still
   needs authorization. A batch successor may accept an input while final
   product verification is still pending.
5. **Continue the discussion.** A focused conversation carries a purpose,
   relevant artifact links, agreed constraints and a specific question. Its
   conclusion and open questions return to the original owner or discussion.
   A new session can recover the decision from those sources.

## First usable slices

W1 supplies project, Issue and existing conversation navigation, including a
project with no Issues. W2 adds human attention and batch waits wherever the
source and its freshness can be established. Both slices open the existing
destination for action. On a phone the maintainer can follow the same path
without knowing a worktree name. A quiet project and an unreadable source
must remain distinguishable.

## W3: Returning to an Issue owner

A maintainer returning to an Issue should reach the same accountable owner
through implementation, verification, review corrections and handoff. Routine
steps should not add conversations to the maintainer’s task list. A separate
user-facing task is warranted when authorized work needs its own accountable
owner or a separately addressable recipient, such as a verifier on another host.
The new task’s visible title must identify the Issue number and the work
assigned to that conversation.

Validate W3 by asking a returning maintainer to find the owner and distinguish
a separately assigned verifier from the task list without opening either
conversation. Continuing the original assignment should return to its owner
without adding a task.

After delivery, maintainers can preview completed Issue resources, select
what to retire and verify the outcome in the workspace. Only exceptions
require a conversation with the coordinator.

## Scope and assumptions

The proposed first release is an optional DevCanon extension for Paseo, with
GitHub and one configured Mac host as the initial scope. It provides reading
and navigation. Existing tools own chat, code editing, permission decisions
and delivery. Creating owners, changing Issue state, triggering merges, and
scheduling work across hosts are outside the first release. Linear and multiple
hosts are potential extensions of the same product model.

The main product risk is showing a plausible but incorrect owner or declaring
that nothing needs attention when a source could not be read. The main
dependency is supported access to project, discussion and session bindings.
The [coordination boundary](../adr/adr-0037-issue-batch-coordination-boundary.md)
defines ownership of batch state.

## Readiness and product validation

Before implementation, review the proposed first-release scope and identify a
real project with a decision request, a machine wait and accessible discussion
bindings. The [behavior specification](../specs/paseo-workspace.md) defines
the acceptance cases. The [architecture](../arch/paseo-workspace.md) records
the integration questions that require a capability check.

Validate by asking a maintainer unfamiliar with the worktree names to start in
Main Discussion, follow a single owner to its delivered result, then
identify the next actor. In a separate delegated batch, locate the decision
request and identify which sibling can continue. Repeat the navigation on a
narrow browser screen and with a disconnected source. Record where the user
needed outside knowledge. A successful agent run alone cannot establish this
user outcome.
