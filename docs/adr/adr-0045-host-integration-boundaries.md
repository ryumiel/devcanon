# ADR-0045: Separate workflow policy from host execution

## Status

Accepted

## Context

OpenCode V2 discovers skills installed for other clients. That discovery
does not supply the named agents or execution tools those skills expect.
Codex provides a useful comparison for review and batch outcomes, but its
session identity and sandbox settings have meaning only in that host.

## Decision

Keep role intent, mutation authority, review independence and completion
criteria in the shared sources identified by [ADR-0027](adr-0027-semantic-agent-routing-and-mutation-authority.md).
Extend [per-target rendering](adr-0005-per-target-skill-rendering.md) to
OpenCode. Each target owns its generated instructions, native model and
permission settings, and installed files. Render from the shared library
directly. A Codex artifact is never an input to the OpenCode renderer.

Extend the closed placeholder namespace set in [ADR-0005](adr-0005-per-target-skill-rendering.md)
and [ADR-0006](adr-0006-tool-and-file-placeholders.md) with `model-opencode`.
A skill rendered for another client can still direct work to OpenCode.
Resolving `model` against the artifact target in that instruction could
select a model from the wrong provider or lose the configured variant.
Like `model-codex`, `model-opencode` binds to the named execution host
regardless of the artifact target. The [skills specification](../specs/skills.md#placeholders)
defines the syntax and supported profiles.

The executing workflow checks the required role, model and operations against
the live host before delegation. If the host cannot establish a required
property, the workflow stops that route and identifies the missing evidence.
The host performs delegation, session management and tool calls. Keep
deterministic file and identity checks in the owning helper or shared runtime
under [ADR-0019](adr-0019-script-authority-for-deterministic-skill-mechanics.md).
An OpenCode controller uses OpenCode identity for its own batch throughout
recovery. A different client's session ID cannot authorize a write.

## Consequences

Each host needs independent rendering and integration tests. A successful
render establishes file compatibility only. Shared behavior changes have
one policy owner, while host capabilities can evolve independently. Separate
installations consume additional space in copy mode and allow independent
removal under the [manifest ownership rules](adr-0031-manifest-ownership-and-save-serialization.md).
See [target mapping](../specs/target-mapping.md) and
[verification](../specs/testing.md) for observable behavior.

## Alternatives considered

- Reuse installed Codex skills. Removing Codex could remove dependencies
  that OpenCode still needs, and the two clients expose different tools.
- Fork the workflow for each client. Independent copies make it easy for
  approval and review rules to diverge.
- Introduce a workflow interpreter or plugin API. The existing renderer,
  skill scripts and native tools already provide the required boundaries.
