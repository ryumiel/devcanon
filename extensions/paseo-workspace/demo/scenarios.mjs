import { join } from "node:path";

export const repository = "example-org/export-demo";

export function scenario(name, root, { serverId, agents }) {
  const binding = (role) => ({ serverId, agentId: agents[role].agentId });
  const source = (number) =>
    `https://github.com/${repository}/issues/${number}`;
  const key = (number) => `github:${repository}#${number}`;
  const observedAt = new Date().toISOString();
  const project = { repository, mainDiscussion: binding("main"), issues: [] };
  let items = [];
  let ledger;
  if (["batch", "accepted", "native-questions"].includes(name)) {
    const accepted = name === "accepted";
    project.coordinator = binding("coordinator");
    project.ledgerPath = join(root, "ledger.json");
    project.issues = [
      { number: 241, owner: binding("owner") },
      { number: 242, owner: binding("cli") },
      { number: 243, owner: binding("docs") },
    ];
    items = [
      {
        source_issue_identifier: key(241),
        source_state: accepted ? "CLOSED" : "OPEN",
        source_issue_title: "Design the CSV format",
        accepted_scope: "Design the CSV contract and hand it to the CLI owner.",
        ...(accepted
          ? {
              evidence: [
                "Accepted CSV contract",
                "The CLI owner accepted the header row. Final product verification is pending.",
              ],
              next_action:
                "Verify CLI output against the accepted format contract.",
            }
          : {
              wait_reason: "user_confirmation",
              wait_detail: "The header choice blocks the CLI.",
              decision_request: {
                id: "demo-header",
                status: "pending",
                requested_by: "Batch coordinator",
                question: "Should the CSV include a header row?",
                session: binding("coordinator"),
                observed_at: observedAt,
                expires_at: new Date(Date.now() + 3600000).toISOString(),
              },
            }),
        next_actor: accepted ? "CLI owner" : "Batch coordinator",
      },
      {
        source_issue_identifier: key(242),
        source_issue_title: "Implement CLI export",
        accepted_scope: "Implement CLI export against the accepted contract.",
        source_state: "OPEN",
        wait_reason: "external_event",
        wait_detail: accepted
          ? "Final product verification is pending."
          : {
              kind: "pr_merge",
              predecessor: key(241),
              pr: `https://github.com/${repository}/pull/245`,
            },
        next_action: accepted
          ? "Verify the CLI output."
          : "Wait for the format contract before implementing.",
        next_actor: "CLI owner",
      },
      {
        source_issue_identifier: key(243),
        source_issue_title: "Write usage examples",
        accepted_scope:
          "Write documentation independently of CLI implementation.",
        source_state: "OPEN",
        next_action: "Write examples independently of the format decision.",
        next_actor: "Documentation owner",
      },
    ];
    if (name === "native-questions") {
      // The coordinator is project-wide. Its 241 decision is the only
      // issue-specific authority for one of its native question prompts.
      project.issues = [
        { number: 241, owner: binding("cli") },
        { number: 242, owner: binding("owner") },
        { number: 243, owner: binding("focused") },
      ];
      items[0].decision_request.question =
        "Approve the compatibility policy for the first CSV record?";
    }
    ledger = {
      repository,
      controller: { host: "local", thread_id: "demo-controller" },
      items,
    };
  } else if (name !== "empty") {
    const completed = name === "single";
    const context = {
      sourceUrl: source(244),
      observedAt,
      scope:
        "Investigate path splitting in the installed launcher. Fixes and merge are outside this handoff.",
      nextActor: completed
        ? "Requester in Main Discussion"
        : "Investigation owner",
      returnTo: "main",
      verifier: binding("focused"),
      focused: {
        purpose: "Reproduce the launcher failure.",
        constraints: "Use the installed launcher.",
        question: "Where is the path split?",
        session: binding("discussion"),
        returnTo: "owner",
      },
    };
    if (completed) {
      context.focused.conclusion =
        "The installed launcher split one path into two arguments.";
      context.evidence = {
        label: "Launcher reproduction result",
        url: source(244),
        summary: "The requester decides whether to delegate a fix.",
      };
    }
    if (name === "permission-handoff") {
      context.nextActor = "Investigation reviewer";
      context.evidence = {
        label: "Earlier parser trace",
        url: source(244) + "#issuecomment-1",
        summary: "The prior parser run preserved the quoted argument.",
      };
    }
    project.issues = [{ number: 244, owner: binding("owner"), context }];
    if (name === "permission-ledger") {
      project.issues.push({ number: 245, owner: binding("cli") });
      project.ledgerPath = join(root, "ledger.json");
      ledger = {
        repository,
        controller: { host: "local", thread_id: "demo-controller" },
        items: [
          {
            source_issue_identifier: key(244),
            source_state: "OPEN",
            evidence: [
              "Earlier launcher log",
              "The prior launcher run received two arguments.",
            ],
            next_actor: "Launcher reviewer",
          },
          {
            source_issue_identifier: key(245),
            source_state: "OPEN",
            source_issue_title: "Publish the export examples",
            wait_reason: "user_confirmation",
            decision_request: {
              id: "example-order",
              status: "pending",
              requested_by: "Examples reviewer",
              question: "Should the examples use the new column order?",
              session: binding("docs"),
              observed_at: observedAt,
              expires_at: new Date(Date.now() + 3600000).toISOString(),
            },
          },
        ],
      };
    }
  }
  return { configuration: { projects: [project] }, ledger };
}
