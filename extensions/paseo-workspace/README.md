# DevCanon workspace for Paseo

Open **DevCanon** from the Paseo sidebar to see which issue needs a decision,
who asked and where to reply. A single configured project opens directly.
With multiple projects, select a repository. Its overview groups current
requests, issue work, project conversations and source availability.
Open an issue for its tracker, owner, handoff and evidence. Select **DevCanon** in the sidebar to return to the project or issue you opened
the conversation from. On a narrow screen, open the native menu first.
Paseo 0.18.2 can replace the browser history entry when opening an agent,
so browser Back can lead to an earlier Paseo screen.

The extension joins explicit conversation references, the configured coordination
ledger and pending Paseo questions and permissions on one host. GitHub
supplies the title and open/closed state beside each configured number. The
source link opens the full issue. Paseo checks
the configured host and agent on the first lookup and again when you open the
conversation. A missing binding, a different host, an archived or missing agent,
or a disconnected host prevents conversation navigation. GitHub links remain
available while an open screen retains its loaded configuration. After a cold
start, the host must be reachable to load that configuration.

## Install on a selected host

1. Use Paseo **0.18.2** for both the daemon and the client. Choose the
   extension version from the [changelog](CHANGELOG.md).
2. Connect the client to that host and enable plugins in **Settings → Plugins**
   for that host. Paseo runs plugins as trusted code.
3. Run the following on the daemon machine, substituting the selected Paseo
   home path. Runtime dependencies are supplied by Paseo.

   ```sh
   paseo --home "$PASEO_TARGET_HOME" daemon status
   paseo --home "$PASEO_TARGET_HOME" plugin install git:ryumiel/devcanon:extensions/paseo-workspace --ref paseo-workspace-v0.2.0
   paseo --home "$PASEO_TARGET_HOME" plugin ls devcanon-workspace
   ```

4. Confirm that the plugin is `running`. Select **DevCanon** in the sidebar.
   If the row is hidden, enable it under **Settings → Sidebar**. If Paseo
   offers a host switcher, select the host where you installed the extension.

The normal DevCanon CLI and skill installation have no dependency on this
extension.

## Configure projects and existing conversations

Open **DevCanon → Open configuration → Register a project or bind conversations**.
Enter the GitHub repository slug and select **Register project** to create an
empty project. To link its existing Main Discussion or batch coordinator,
select the repository, choose the role, select a verified host conversation
by its title, directory and ID, then select **Save conversation binding**.

After registering an issue, use the same picker for **Issue verifier** or
**Focused discussion**. Select the issue number and confirm the handoff in the
displayed issue or comment. For a newly linked focused discussion, enter its
purpose and originating question. A corrected session binding preserves the
recorded handoff and its observation time.

1. For an issue owner, open **Register issue or change owner**.
   The settings cog under **Settings → Plugins → DevCanon** opens the same editor.
2. Select a configured repository or enter its GitHub `owner/repository` slug.
   Select a configured issue or enter its positive issue number.
3. Choose the existing conversation confirmed by the issue handoff. Compare
   its title and directory, and use the displayed ID to distinguish similar
   conversations. The picker uses the selected host.
4. Select **Save owner binding**. Paseo verifies the selection before saving.
   **Cancel** discards the draft. If another client changes the configuration,
   cancel and reopen the picker to review the latest values.
5. Return to DevCanon, select the repository and issue, then choose **Open owner**.

**Edit configuration JSON** supports the original host-scoped settings format,
including Main Discussion. Authorized clients of this host share the settings.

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
- In the JSON editor, Main Discussion uses `mainDiscussion` at the project level
  using the same two-field binding. Omit `owner` or `mainDiscussion`
  when no binding is established. Use `"issues": []` for a project with no
  tracked issues.
- Keep deployment values in Paseo settings. Configuration takes identifiers
  and repository slugs. Keep credentials in your existing GitHub and Paseo
  sign-in flows.

The daemon reads public GitHub issue metadata without credentials. Private
issues, rate limits, lookup failures, pull requests and identity mismatches
show **GitHub details unavailable**. Select the row to use its configured
source link and owner. Refresh the project to fetch details again. Navigation and refresh read
Paseo state and open links. They do not submit work, change GitHub or the ledger,
or create conversations.

## Continue Issue work and retire completed tasks

In an Issue, choose **Open owner** to return to the existing conversation.
When the owner is recorded only in the configured coordination ledger, the
extension checks that binding before opening it. Refresh and reconcile
conflicting handoffs with the coordinator.

To request new or separately delegated work, choose **Request coordinator
routing**, select the owner or verifier, and enter the assigned work. Check
the proposed title, then choose **Open coordinator draft**. Review and send
the draft in the native conversation. The coordinator checks for an existing
recipient first. A newly authorized task should appear as, for example,
`#1015 Windows rollback verification` in the native task list.

At the top of the project, **Preview completed Issue cleanup** shows the count
of closed Issues. On a closed Issue, **Preview cleanup for Issue #…** selects
only that Issue. Check the exact resources, select eligible rows, choose
**Review selection**, then **Confirm and execute**. Read the session, worktree,
local branch and native workspace results on the same screen. Refreshing the
preview restores verified outcomes. A held row explains what needs attention
and offers the configured coordinator conversation for exceptions.

### Enable direct cleanup on a trusted Mac

Every connected client of the enabled host can confirm released targets.
The host operator creates a private directory (mode 0700) at
`~/.config/devcanon/paseo-cleanup/<serverId>/<owner>/<repository>/` and a
user-owned `host.json` (0600) inside it. Keep this authority outside checkout
directories. Use canonical absolute paths. The ledger must match project
settings, and the configured Paseo CLI and selected-target cleanup helper
must belong to the trusted installation. Use a DevCanon runtime with
`--expected-registration` support for checkout identity checks. The daemon needs Git and authenticated
read access to GitHub through `gh`.

```json
{
  "repository": "example/project",
  "root": "/Users/operator/project",
  "ledger": "/Users/operator/project/.ephemeral/batch/ledger.json",
  "home": "/Users/operator/.paseo",
  "paseo": "/Applications/Paseo.app/Contents/Resources/bin/paseo",
  "helper": "/Users/operator/.agents/skills/git-workspace-cleanup/scripts/git-workspace-cleanup.sh",
  "releases": []
}
```

At accepted terminal handoff the coordinator adds a release containing
`issue`, `role` (owner or verifier), `session`, `workspace`, `checkout`,
`branch` (null for detached), `head` (full original delivery commit), `pr`
(number, or null for work without a PR), and `accepted: true`. Acceptance
attests that the assignment has no outstanding follow-up. Withdraw conflicting
or obsolete releases. Never substitute the current tip for delivery evidence.
A missing release shows a hold. Verified receipts live alongside the configuration.
If an operation is interrupted, check the host and Git outcomes before clearing
a stale host-level `executing` lock or reconciling an unconfirmed operation.

## Connect live workflow sources

Use **Open configuration → Connect coordination ledger** and paste the canonical
path to the batch's `ledger.json` on the selected host. **Save and check ledger**
reports how many configured issues match. The coordinator owns the ledger
and can publish or retire decision requests there. The project reads that
file again on refresh and checks the request before opening a conversation.
See the [ledger setup and request format](ledger.md).

Paseo 0.18.2 returns product questions and execution permissions in the
same pending-request list. The overview uses the SDK request kind to
distinguish them. It shows the question text and opens the originating
conversation for a response. When a ledger decision and native questions
share a conversation, the source labels show what each reported. The
[ledger guide](ledger.md#live-product-decisions) describes how a coordinator
can identify a specific native question.

For execution permissions, the overview checks bound sessions, including a
delegated verifier when configured.
A permission opens the session where it arose. The first refresh that finds
a previously pending session clear shows an acknowledgement. The next clear
refresh removes it. Recorded results and their next actions remain available
throughout. Inspect the session or result artifact for the outcome.

Use the [handoff configuration guide](context.md) for a focused discussion,
a verifier, a dated investigation result or its return destination. Each
operator-supplied note keeps its original source and observation time.

## Verify the installation

The [isolated demonstration](demo/README.md) exercises the reviewed scenarios
with a separate Paseo home and existing fixture sessions. The coordinator
can then check the installed host against its actual project and bindings.

1. In an isolated host with one configured issue, use the guided picker
   to bind a second issue to its independently confirmed owner. Cancel once, reopen,
   then explicitly save. Check that the first issue and Main Discussion are preserved.
   Open the second issue's owner and compare the destination with the handoff.
2. Compare the titles and states of an open and a closed issue in the project
   list with GitHub. Repeat at a narrow width. Include a PR or unavailable
   number and verify that its source link and configured owner remain usable.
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

For a Git installation, switch versions in place on the same host. Roll back
to the previous release, inspect the running revision, and return to 0.2.0 with:

```sh
paseo --home "$PASEO_TARGET_HOME" plugin update devcanon-workspace --ref paseo-workspace-v0.1.1
paseo --home "$PASEO_TARGET_HOME" plugin ls devcanon-workspace --json
paseo --home "$PASEO_TARGET_HOME" plugin update devcanon-workspace --ref paseo-workspace-v0.2.0
paseo --home "$PASEO_TARGET_HOME" plugin ls devcanon-workspace --json
```

Check that the status is `running` and the reported commit matches the
dereferenced tag in the remote repository.

```sh
git ls-remote --tags https://github.com/ryumiel/devcanon.git 'refs/tags/paseo-workspace-v*^{}'
```

When migrating an existing **directory** installation, open the configuration
and confirm that the saved project and owner bindings are visible. Stop if
the configuration is invalid or unavailable. Before removing the plugin,
back up the daemon's settings file to a private directory outside the plugin
home and verify that the copy matches byte for byte:

```sh
settings="$PASEO_TARGET_HOME/plugin-settings/devcanon-workspace/workspace.json"
backup_dir=$(mktemp -d) &&
  cp -p "$settings" "$backup_dir/workspace.json" && cmp "$settings" "$backup_dir/workspace.json"
```

Continue only after the comparison succeeds. Removal deletes the plugin
settings. Remove the directory installation, restore the saved file, and
install the tagged Git source on the same host:

```sh
paseo --home "$PASEO_TARGET_HOME" plugin remove devcanon-workspace &&
  mkdir -p "$(dirname "$settings")" &&
  cp -p "$backup_dir/workspace.json" "$settings" &&
  cmp "$settings" "$backup_dir/workspace.json" &&
  paseo --home "$PASEO_TARGET_HOME" plugin install git:ryumiel/devcanon:extensions/paseo-workspace --ref paseo-workspace-v0.2.0
```

Reopen the configuration and verify the project and owner bindings. Subsequent
Git version switches use `plugin update --ref` and keep the host settings in place.

For a directory installation that has never been configured, confirm that
the configuration opens successfully with an empty project list and that
the settings file is absent. In that case, remove the directory installation
and install the tagged Git source directly.
