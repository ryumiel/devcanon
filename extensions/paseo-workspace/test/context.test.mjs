import assert from "node:assert/strict";
import test from "node:test";
import { configuration, bindOwner } from "../shared/settings.ts";
import { contextDestination } from "../shared/context.ts";

const repository = "example/project";
const owner = { serverId: "host", agentId: "issue-owner" };
const coordinator = { serverId: "host", agentId: "batch-coordinator" };
const mainDiscussion = { serverId: "host", agentId: "main" };
const session = { serverId: "host", agentId: "discussion" };
const context = {
  sourceUrl: "https://github.com/Example/Project/issues/42#issuecomment-123",
  observedAt: "2026-05-15T12:00:00Z",
  scope: "Investigate only",
  nextActor: "Requester reviews results",
  returnTo: "main",
  focused: {
    session,
    purpose: "Trace the path",
    question: "Where does it split?",
    constraints: "Compare the installed launcher",
    conclusion: "The launcher split the path",
    returnTo: "owner",
  },
  evidence: {
    label: "Comparison",
    url: "https://github.com/example/project/blob/123abc4/reports/trace.md#L4-L8",
  },
};
const project = {
  repository,
  mainDiscussion,
  coordinator,
  issues: [{ number: 42, owner, context }],
};

test("a scoped handoff preserves its provenance and role-specific destinations", () => {
  const result = configuration.parse({ projects: [project] }).projects[0];
  const issue = result.issues[0];
  assert.deepEqual(issue.context, context);
  assert.deepEqual(contextDestination(result, issue, "owner"), owner);
  assert.deepEqual(contextDestination(result, issue, "main"), mainDiscussion);
  assert.deepEqual(contextDestination(result, issue, "focused"), session);
  assert.deepEqual(
    contextDestination(result, issue, "coordinator"),
    coordinator,
  );
  const updated = bindOwner([result], repository, 42, mainDiscussion);
  assert.deepEqual(updated.projects[0].issues[0].context, context);
});

test("reject off-project evidence, mismatched handoffs and unsafe source URLs", () => {
  const rejects = (ctx) =>
    assert.equal(
      configuration.safeParse({
        projects: [{ ...project, issues: [{ number: 42, context: ctx }] }],
      }).success,
      false,
    );
  for (const sourceUrl of [
    "https://github.com/example/project/issues/41",
    "https://github.com/example/other/issues/42",
    "https://github.com.evil.invalid/example/project/issues/42",
    "javascript:alert(1)",
    "https://github.com/example/project/issues/42#issuecomment-12#invalid",
    "https://github.com/example/project/issues/42?next=https://other.invalid",
  ])
    rejects({ ...context, sourceUrl });
  for (const url of [
    "https://github.com/example/other/issues/42",
    "https://other.invalid/example/project/pull/42",
    "https://github.com/example/project/blob/main/../../../../foreign",
    "https://github.com/example/project/blob/main/%2e%2e/secret",
  ])
    rejects({ ...context, evidence: { label: "Evidence", url } });
  rejects({ ...context, decision: { question: "Can I proceed?" } });
});
