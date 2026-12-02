# Record an investigation handoff

Use the issue or a comment on that issue as the durable handoff. Record
its outcome with the [handoff editor](#update-the-handoff-in-paseo).
For a JSON configuration, add `context` to the matching entry in
`projects[].issues` under **Open configuration → Edit configuration JSON**.
Use the time the operator actually observed the handoff, including its
time zone. Refreshing the screen preserves that time.

The example below illustrates a completed investigation. Replace the example
URLs, IDs, observation time and text with facts from the selected issue.
Omit optional fields when the source leaves their values unknown.

```json
{
  "sourceUrl": "https://github.com/example/project/issues/42#issuecomment-123",
  "observedAt": "2026-05-15T12:00:00Z",
  "scope": "Investigate the installed launcher. The requester will decide whether to commission a fix.",
  "nextActor": "The requester reviews the reproduction in Main Discussion.",
  "returnTo": "main",
  "verifier": {
    "serverId": "selected-host",
    "agentId": "existing-verification-session"
  },
  "focused": {
    "session": {
      "serverId": "selected-host",
      "agentId": "existing-focused-discussion"
    },
    "purpose": "Locate the argument split.",
    "question": "At which boundary does the path become two arguments?",
    "constraints": "Use the installed launcher.",
    "conclusion": "The launcher passes the path as two arguments.",
    "returnTo": "owner"
  },
  "evidence": {
    "label": "Reproduction transcript",
    "url": "https://github.com/example/project/issues/42#issuecomment-123",
    "summary": "The transcript compares the installed launcher and a direct invocation."
  }
}
```

- **Provenance.** The operator maintains this historical note. `sourceUrl`
  points to the exact configured issue or one of its comments. Open that
  source for its latest contents. The extension reads GitHub metadata, Paseo
  sessions and the configured ledger independently.
- **Evidence.** Link a recorded result in this repository using a GitHub
  issue, PR, commit or file URL. A commit permalink preserves the version
  used for acceptance. Attach the result only after the source records it.
- **Return route.** Use `main`, `owner`, `coordinator` or `focused` for
  the issue result. A focused discussion can return to the main discussion,
  owner or coordinator. Bind the appropriate existing session, including
  the optional `coordinator` at project level, before opening it.
- **Delegated verification.** Set `verifier` when a separate existing
  session runs the verification. Paseo provides the observed state of a
  permission request and its destination. Questions, conclusions and next
  steps in this handoff describe what was recorded at `observedAt`.

## Update the handoff in Paseo

Open **DevCanon → Open configuration → Record an investigation handoff** and
select a registered issue. Enter the source issue or comment URL and the
time you observed it. Record the delegated scope, next actor, return role
and available evidence. Enter a label and a repository URL for a result.
Leave fields empty when the source has no corresponding fact.

Editing an existing note starts with its saved source and observation time.
When either changes, review the retained facts, including any focused
discussion, and select **Confirm full handoff and save**. The date applies
to the complete record. A conflicting settings revision requires reopening
the form with the latest values.
