# DevCanon workspace for Paseo

Open **DevCanon** from the Paseo sidebar, select a GitHub repository and
issue number, then open the issue on GitHub or the existing owner
conversation in Paseo. A project can also link to an existing Main Discussion.

The extension uses operator-maintained references on one Paseo host. GitHub
provides the issue title, body, and state when you follow the link. Paseo checks
the configured host and agent on the first lookup and again when you open the
conversation. A missing binding, a different host, an archived or missing agent,
or a disconnected host prevents conversation navigation. GitHub links remain
available while an open screen retains its loaded configuration. After a cold
start, the host must be reachable to load that configuration.

## Install on a selected host

1. Use Paseo **0.18.2** for both the daemon and the client. Keep the reviewed
   DevCanon checkout at a stable path on the daemon machine. Paseo directory
   installations use this source path.
2. Connect the client to that host and enable plugins in **Settings → Plugins**
   for that host. Paseo runs plugins as trusted code.
3. Run the following on the daemon machine, substituting the selected Paseo
   home and reviewed checkout paths. Runtime dependencies are supplied by Paseo.

   ```sh
   paseo --home "$PASEO_TARGET_HOME" daemon status
   paseo --home "$PASEO_TARGET_HOME" plugin install "$DEVCANON_CHECKOUT/extensions/paseo-workspace"
   paseo --home "$PASEO_TARGET_HOME" plugin ls devcanon-workspace
   ```

4. Confirm that the plugin is `running`. Select **DevCanon** in the sidebar.
   If the row is hidden, enable it under **Settings → Sidebar**. If Paseo
   offers a host switcher, select the host where you installed the extension.

The normal DevCanon CLI and skill installation have no dependency on this
extension.

## Configure projects and existing conversations

In **DevCanon → Open configuration**, paste a JSON document and select
**Save configuration**. The settings cog for DevCanon under **Settings →
Plugins** opens the same editor. Paseo stores the document on the selected
host and shares it with its authorized clients.

```json
{
  "projects": [
    {
      "repository": "example-org/example-repository",
      "issues": [
        {
          "number": 42,
          "owner": {
            "serverId": "replace-with-host-id",
            "agentId": "replace-with-owner-agent-id"
          }
        },
        { "number": 43 }
      ]
    }
  ]
}
```

- Take `serverId` from the editor or `paseo --home "$PASEO_TARGET_HOME" daemon status --json`.
  It must identify the daemon on which you installed the plugin.
- Confirm the accountable owner from the issue's handoff or with the
  coordinator. On that same daemon, use
  `paseo --home "$PASEO_TARGET_HOME" ls --json` and
  `paseo --home "$PASEO_TARGET_HOME" inspect "$OWNER_AGENT_ID" --json`
  to verify the Paseo agent ID. A workspace ID, provider thread ID, title,
  or branch name is insufficient.
- Use the GitHub `owner/repository` slug and the issue number from the source
  link. Configure each repository once and each issue number once per
  repository. Issue numbers may repeat across repositories.
- To configure Main Discussion, add `mainDiscussion` at the project level
  using the same two-field binding. Omit `owner` or `mainDiscussion`
  when no binding is established. Use `"issues": []` for a project with no
  tracked issues.
- Keep deployment values in Paseo settings. Configuration takes identifiers
  and repository slugs. Keep credentials in your existing GitHub and Paseo
  sign-in flows.

The issue list reflects the configured references. Navigation and refresh read
Paseo state and open links. They do not submit work, change GitHub or the ledger,
or create conversations.

## Verify the installation

1. Record the target daemon's `serverId` and the existing owner's agent ID.
   For the real acceptance case, configure [DevCanon issue #1008](https://github.com/ryumiel/devcanon/issues/1008)
   with the owner confirmed by the commissioning coordinator.
2. From **DevCanon** in the sidebar, select the repository, select the issue,
   and check that **Open issue on GitHub** leads to the source issue.
   Select **Open owner** and verify that the resulting Paseo route and
   conversation match both recorded IDs. Repeat at a narrow browser width.
3. Return to the plugin and open a configured issue with no owner. Confirm its
   GitHub link still works. Repeat with a nonexistent agent ID on the selected
   host and with an otherwise valid agent ID bound to a different host ID.
   Check that the unbound Main Discussion is shown as unavailable.
4. With an issue open, interrupt only the isolated test connection. Verify
   that the GitHub link remains visible and owner navigation becomes
   unavailable. Reconnect and verify the exact owner again.
5. Compare the daemon's agent IDs and the owner's timeline before and after
   navigation and reload. Check that only the already-existing session was
   opened and that its conversation received no new messages.

For extension development, run `npm ci`, `npm run typecheck`, and `npm test`
from this directory with Node.js 24 or later. Install the source directory on
an isolated daemon for client verification. Use `paseo plugin reload` with the
selected home and `devcanon-workspace` after making source changes.

## Roll back

Use `paseo --home "$PASEO_TARGET_HOME" plugin disable devcanon-workspace` to
hide the extension and keep its configured references. To uninstall, first
copy the settings JSON to a private location if you need it, then run
`paseo --home "$PASEO_TARGET_HOME" plugin remove devcanon-workspace`.
Removal deletes the extension's settings. The daemon and its conversations
remain available through Paseo.
