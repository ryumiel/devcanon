# Run the isolated Paseo acceptance demo

Use a reviewed checkout, Node 24+, Paseo 0.18.2, a local Chrome executable, and an existing Playwright Core installation. The extension uses Paseo's runtime dependencies. Chrome and Playwright drive the acceptance harness only.

From `extensions/paseo-workspace`, install the locked development dependencies and configure the local tools:

```sh
npm ci
export PASEO_CLI=/absolute/path/to/Paseo.app/Contents/Resources/bin/paseo
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs
DEMO_RUN=$(node demo/setup.mjs)
node demo/verify.mjs "$DEMO_RUN" empty batch single
```

Setup creates a fresh directory under the checkout's ignored `.ephemeral/`, starts a loopback daemon with Relay disabled, installs the extension there, and creates idle fixture sessions in separate workspaces. The harness uses the extension's JSON editor to load operator handoffs for `example-org/export-demo`. The issue and evidence URLs in that namespace are demonstration references. The daemon reads the same ledger format, SDK snapshots and screen routes as the installed extension. Settings, provider sessions and screenshots live under the new run. View the host's web URL and session identities in `$DEMO_RUN/demo.json`.

The batch exercise removes and restores a structured decision in the fixture ledger, removes the file, and refreshes without editing the extension settings. It compares the originating coordinator with the issue owner, checks source timestamps, follows native conversation navigation, and checks focus after returning. The accepted-contract, empty-project and single-investigation exercises cover results, next actors and focused-discussion handoffs. Open the PNG files in `$DEMO_RUN/screens/` to inspect the rendered web client.

## Verify a native permission

On a Mac with a configured Codex provider, generate a pending request on the fixture verification session. Its setup options request a read-only sandbox with on-request approval. This explicit fixture prompt uses the provider. Run this scenario before testing the completed investigation if the agent already has a pending request.

```sh
DEMO_HOME="$DEMO_RUN/daemon"
FOCUSED_ID=$(node -p "require(process.argv[1]).agents.focused.agentId" "$DEMO_RUN/demo.json")
"$PASEO_CLI" --home "$DEMO_HOME" send "$FOCUSED_ID" --no-wait \
  'Request permission via require_escalated exec_command to run exactly touch permission-probe.txt in this isolated fixture. Do not run any other command or fallback.'
"$PASEO_CLI" --home "$DEMO_HOME" permit ls --json
```

When that session shows a pending permission, run the exercise. It compares overview and issue detail, opens the native request, then interrupts the fixture turn and refreshes the same browser session. It verifies that the pending request cleared and that navigation preserved the fixture inventory and user inputs.

```sh
node demo/verify.mjs "$DEMO_RUN" permission
test ! -e "$DEMO_RUN/focused/permission-probe.txt"
```

To check the interaction with an independently recorded result, repeat the
pending-request setup and run `node demo/verify.mjs "$DEMO_RUN" permission-handoff`
or `node demo/verify.mjs "$DEMO_RUN" permission-ledger`. Each case consumes
one pending fixture request. The test opens the evidence from the
[first cleared observation](evidence/permission-ledger-cleared.png) and
again after the [subsequent refresh](evidence/permission-ledger-current.png).

## Verify native product questions

Use a fresh demo from `setup.mjs`. In the same shell, submit these prompts to the isolated sessions. They use the local Codex provider.

```sh
DEMO_HOME="$DEMO_RUN/daemon"
demo_agent() { node -p "require(process.argv[1]).agents[process.argv[2]].agentId" "$DEMO_RUN/demo.json" "$1"; }
"$PASEO_CLI" --home "$DEMO_HOME" send "$(demo_agent coordinator)" --no-wait \
  'Use the native request_user_input_async tool to ask two product questions in one request. First title: Should the CSV export include a header row when a customer exports filtered results for an existing integration that previously read every row as data, or should the operator choose the header behavior for each export? Options: Include headers by default; Let the operator choose. Second title: Which delimiter should the export use? Options: Comma; Tab. Leave the request pending. Do not run commands or write files.'
"$PASEO_CLI" --home "$DEMO_HOME" send "$(demo_agent owner)" --no-wait \
  'Use the native request_user_input_async tool to ask one product question. Title: Which line ending should the export use? Options: LF; CRLF. Leave the request pending. Do not run commands or write files.'
"$PASEO_CLI" --home "$DEMO_HOME" send "$(demo_agent focused)" --no-wait \
  'Request permission via require_escalated exec_command to run exactly touch permission-probe.txt in this isolated directory. Wait for the user. Do not run any other command or fallback.'
"$PASEO_CLI" --home "$DEMO_HOME" permit ls --json
```

After the CLI lists two `request_user_input_async` entries and one `CodexBash` entry, run:

```sh
node demo/verify.mjs "$DEMO_RUN" native-questions
"$PASEO_CLI" --home "$DEMO_HOME" stop "$(demo_agent focused)"
test ! -e "$DEMO_RUN/focused/permission-probe.txt"
```

The browser exercise checks the SDK request kind, reads the actual provider-issued IDs, and opens both question origins. It exercises independent ledger wording, explicit question identity, issue-specific detail, a missing ledger, and native question cancellation. The separate shell approval remains pending until the fixture turn is interrupted.

The rendered examples show two independent sources in the coordinator's session and a separate question in the owner's session. The harness verifies text and request IDs fit at 320×844 and 390×844. It preserves the tested width and expands the screenshot height to capture a complete card. [Coordinator](evidence/grouped-question-card.png) · [320px coordinator](evidence/grouped-question-card-320.png) · [Native-only owner](evidence/native-question-card.png)

To stop the fixture daemon, run:

```sh
"$PASEO_CLI" --home "$DEMO_RUN/daemon" daemon stop
```

## Rendered acceptance on Mac

The captures below show the installed extension in Chrome on an isolated Paseo 0.18.2 daemon. The desktop uses the native sidebar and two content columns. The narrow layout stacks the attention card, issue rows and project conversations vertically. On 320px and 390px entry, the native menu closes after selecting DevCanon. The harness waits for the drawer animation and verifies that attention and issue controls receive pointer hits.

| Journey                       | Observed outcome                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Batch question                | The first action opened the requesting coordinator. The issue owner's action opened a different existing workspace. From each conversation, the DevCanon sidebar returned to the originating project or issue with focus on its opener. [Desktop](evidence/batch-desktop.png) · [390px](evidence/batch-390.png) · [320px](evidence/batch-320.png)  |
| Predecessor and receipt       | The CLI row identified its predecessor, the documentation row retained its separate next action, and replacing the ledger with the accepted contract exposed the recipient, evidence and outstanding final verification. The saved project settings remained byte-identical. [Accepted contract](evidence/accepted.png)                            |
| Empty project                 | Main Discussion opened before any issue was registered. [Intake](evidence/empty.png)                                                                                                                                                                                                                                                               |
| Single investigation          | The evidence identified the requester's next decision. The focused discussion preserved its original question, constraints, conclusion and recorded return role. All three native destinations opened their separately registered workspaces. [Investigation](evidence/investigation.png) · [Focused discussion](evidence/focused-discussion.png)  |
| Live permission and clearance | The verifier's native pending request exposed its command, working directory and originating session in overview and issue detail. Interrupting the fixture turn cleared its request. Inspection returned zero pending permissions and the marker file was absent. [Pending](evidence/permission.png) · [Cleared](evidence/cleared-permission.png) |
| Source unavailable            | Removing the ledger retained its last observation, timestamp and former question. Stopping the isolated daemon retained the previously loaded project and removed live decision controls. [Missing ledger](evidence/last-observation.png) · [Disconnected host](evidence/offline-host.png)                                                         |

Use `node demo/verify.mjs "$DEMO_RUN" disconnect` to exercise a full stop and restart of the isolated daemon. Returning from a native conversation uses **DevCanon** in the sidebar. Paseo owns the browser history across that transition. Chrome's browser Back from a native conversation can return to Paseo's home screen.
