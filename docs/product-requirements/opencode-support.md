# OpenCode support

## Problem and users

OpenCode can discover a skill installed for Codex. A developer can therefore
find a review workflow that requests a role, model or delegation tool their
session cannot use. Library authors need to maintain one review policy and
know which parts a particular host can execute.

## Outcomes

- **Independent use.** OpenCode V2 users can opt in, preview, install, update,
  inspect and remove the library without installing another client. Existing
  Claude Code and Codex users retain their configuration and managed files.
- **Portable roles.** Authors maintain one source for each skill and role.
  Users can distinguish a loaded role from a role qualified for a particular
  task. A missing prerequisite leaves the task visibly incomplete.
- **Independent review.** OpenCode users can request the same independent
  assessment, review and verification outcomes as Codex users, with the same
  limits on who can change source or external systems.
- **Recoverable batches.** A controller can manage independent owners within
  OpenCode and recover after interruption without duplicating an assignment
  or repeating an external action.

## Boundaries and risks

Cross-client delegation, transfer of a live batch, Claude modernization and
automatic changes to client settings are outside scope. Discovery precedence
can mask stale installations. Available models, permission enforcement and
session operations vary by host and account. Users need actionable diagnostics
when these differences prevent completion.

## Readiness and validation

The [configuration](../specs/configuration.md), [target mapping](../specs/target-mapping.md)
and [installation](../specs/install-and-sync.md) owners can derive behavior
once standalone selection, coexistence and failure handling are explicit.
No product choice requires sharing ownership of installed files. The
[host boundary decision](../adr/adr-0045-host-integration-boundaries.md)
assigns responsibilities; the [schema](../../src/config/schema.ts) and
[installer](../../src/install/sync.ts) define executable contracts.

Validate with standalone and mixed installations, a real independent review
and an interrupted batch resumed by its authorized controller. Check preserved
files, review evidence and owner identity after recovery. The
[testing specification](../specs/testing.md) distinguishes local checks from
outcomes that require a running client.
