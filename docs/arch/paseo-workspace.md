# Paseo workspace architecture

Architecture for the [product requirements](../product-requirements/paseo-workspace.md)
and [behavior specification](../specs/paseo-workspace.md).

## System boundary

The optional [DevCanon workspace extension](../../extensions/paseo-workspace/README.md)
lives in this repository. Install it explicitly on a selected Paseo host. The DevCanon CLI and normal skill installation can run independently.
The desktop and browser clients share the same project and Issue view.
Paseo continues to own conversations, editor, terminal and diff views.

## Navigation on Paseo 0.18.2

The sidebar row opens a Paseo screen. Screen params carry the selected GitHub
repository and issue number. An explicit host-scoped settings document
contains the project's issue references and optional owner and Main Discussion
bindings. The configuration picker reads Paseo's host-scoped agent list,
verifies the operator's choice and saves only against the edit's original revision.
The daemon registers the settings and a read-only metadata RPC. Before each
GitHub GET, it checks the requested repository and issue number against saved
settings. It returns a title and state only for an exact GitHub issue response.
Public API requests use no credentials. Metadata availability is independent
of tracker links and conversation verification.

The client uses the public Paseo host directory, exact agent refetch and
`navigation.openAgent` APIs. The configured host ID must match the selected
installation. The refetch must return the matching host and agent identity
for an unarchived agent. Recheck just before navigating. On a lost connection,
an open screen can retain previously loaded tracker links for this host.
An offline host never supplies an actionable conversation destination.

The optional extension reads the project's selected ledger on the daemon.
The client joins each returned row to a configured GitHub issue. Tracker
state, ledger waits and native Paseo requests keep separate source
labels and observation times. Operator-maintained handoff notes carry the
time and source recorded by the operator. A current ledger decision, native
question or native permission can supply a link to its verified response
destination. The native request kind
determines whether the user is answering a question or reviewing permission.

## Sources and components

| Component                  | Responsibility                                                                                                                                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project configuration      | Select the repository, allowed host and optional delegated batch ledger. Store explicit discussion references where a supported binding is unavailable. Validate a reference before enabling navigation. |
| Tracker reader             | Read Issue identity, title and lifecycle from the tracker and PR facts from the forge. First adapter targets GitHub.                                                                                     |
| Coordination reader        | Read the selected ledger through an authorized read path. Resolve current Issue ownership, batch waits and next actor using the existing routing contract.                                               |
| Paseo reader and navigator | Resolve a workspace or session on a specific host, read pending questions and permissions, and open an existing destination through a supported client action.                                           |
| Project view               | Join observations, show their origin and freshness, render decision requests separately from machine waits, and link back to sources.                                                                    |

## Data flow and identity

On project open or refresh, the client requests a scoped project snapshot.
The daemon reads GitHub and the configured ledger. The client independently
refetches explicitly bound sessions through the pinned SDK. The client joins
Issues by tracker, repository identity and Issue identifier. A session
destination includes the host and session identity. Titles, branch names and
timestamps alone cannot establish a binding. The same Issue may have an owner
and several discussions with distinct roles.

The tracker owns Issue lifecycle, the ledger owns the coordination wait, and
Paseo owns session reachability. If they disagree, expose the conflicting facts
and the coordinator link. A cached view can support reading during an outage.
Verify the destination when opening it. A cache can be discarded and rebuilt
from sources and explicit references. It holds no approvals, pending effects or
authoritative copy of the batch ledger.

## Resolving the next action

Start from a configured project even when the tracker returns zero Issues.
A single Issue uses its accepted body for scope and its bound accountable
owner for delivery. Read repository artifact references and PR evidence for
the actual result. Link back to the requester. Distinguish an absent batch
from a configured batch whose ledger is offline. For a delegated batch, join
tracker dependencies to observed ledger waits and link successors to the
specific result accepted. A delegated verifier is a separate role from the
Issue owner. Missing authority or evidence stays unknown.

Resolve an actionable question from the authoritative request and its verified
destination. This can be Main Discussion, the coordinator, the owner, or the
session that issued the native request. Keep that destination separate from the accountable
Issue owner. On stale, missing or unreachable request bindings, show the
available context and last observation and suppress the decision action.

## Access and failure boundaries

Keep credentials on the host behind existing authorized read interfaces.
Expose only selected project facts to the client. Tracker text is display
content. Neither rendering it nor following a source link authorizes commands.
Restrict ledger reads to configured project paths. Opening a session delegates
ordinary chat and permissions to Paseo. The Relay remains independent of page
loads and refreshes.

## Delivery boundaries and open design decisions

1. **External discussion references.** Check supported references to discussions
   hosted outside Paseo. Label the destination when it opens another application.
2. **Human attention.** The controller publishes and retires structured
   requests through the existing digest-checked ledger writer. A bare wait
   reason cannot identify a question or recipient. For native questions and
   permissions, the SDK exposes pending requests for reachable sessions. A cleared request
   establishes that it is no longer pending. Verification and the user's
   decision remain separate source facts.
3. **W3, owner reuse and authorized launch.** After runtime routing is qualified for the
   selected host, the coordinator may delegate an approved route to the existing
   [router](../../skills/issue-batch-routing/SKILL.md). Resolve the repository,
   Issue and assignment against its current route and handoff. For read-only
   navigation, confirm the current ledger and configured host/session binding
   and open the verified session. Before dispatching work, the coordinator
   also verifies the recipient's role and expected worktree.
   A missing settings entry or a matching title cannot establish owner absence
   or identity. Reconcile inconsistent records before offering creation.
   Prefer explicit host capability mappings.

   When creation is necessary, pass the Issue number and the approved
   assignment summary to the host adapter for the native task title. Keep
   that display title separate from the route key. Record the returned host
   and session against the original assignment before exposing the binding in
   the workspace. A verifier gets its own role binding. If creation or naming
   returns an uncertain result, reconcile the original attempt; repair the
   title on the verified task if needed. Never launch a second task to fix
   its label.

4. **W4, event integration.** Treat a tracker or Hub event as a signal for the
   coordinator to reread authoritative state and its route key. Repeated events
   cannot grant authority or create another owner.
5. **W5, focused handoff.** When the need is confirmed, open a focused session
   with purpose, artifact links, constraints and question. Return the accepted
   direction, rationale, remaining questions and Issue update to the origin.
   W1 can already display such links when supplied by existing sources.

W3 assignment routing uses the existing coordinator conversation. Completed
Issue cleanup uses a separate daemon-side preview and execute RPC. Only a
host operator can enable cleanup for a repository by pinning its primary
checkout, canonical coordination ledger, daemon home and trusted tools.
Client input identifies the project, Issue scope and opaque preview selections.
Filesystem paths, commands and resource identities are resolved on the host.

The adapter cross-checks closed ledger records and terminal handoffs against
GitHub, Paseo and Git. Resolve each role against a unique session and dedicated
checkout. Protect primary, shared, dirty, locked and unmerged resources. Use
the existing selected-target cleanup helper and exact host archive APIs.
Bind each short-lived selection to immutable observed identities. Serialize
execution, revalidate before each effect and journal progress in host-private
storage. Reconcile incomplete effects against current state before offering
further action. Outside the supported host/tool configuration, show a hold.
Only exceptions link to coordinator discussion.

Direct cleanup is disabled by default. Enabling the host endpoint grants
its connected clients disposal authority for released targets in the pinned
repository. Enable it only on a daemon whose clients may exercise that
authority. Store the host configuration, coordinator releases and receipts
outside client-editable settings and agent checkouts. A coordinator release
records terminal acceptance, no outstanding gate or follow-up, original host,
project, Issue, role, session, workspace, checkout, branch and **delivery**
commit. Never infer disposal authority or expected HEAD from a closed Issue,
idle session, mutable title or current checkout tip. Missing or conflicting
release evidence holds the item. The host binds opaque selections to this
scope and release identity and accepts only explicitly confirmed selections.
