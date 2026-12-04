import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cleanupPreview, cleanupExecute } from "../shared/cleanup.ts";
const scope = { repository: "example/project", issue: 42 };
const confirm = { ...scope, confirmed: true, selections: [randomUUID()] };
test("only explicit opaque selected targets may cross the cleanup boundary", () => {
  assert.equal(cleanupExecute.input.safeParse(confirm).success, true);
  for (const change of [
    { confirmed: false },
    { confirmed: undefined },
    { selections: [] },
    { selections: ["/tmp/worktree"] },
    { checkout: "/tmp/worktree" },
    { helper: "/tmp/script" },
    { branch: "main" },
  ]) {
    assert.equal(
      cleanupExecute.input.safeParse({ ...confirm, ...change }).success,
      false,
    );
  }
  assert.equal(cleanupPreview.input.safeParse(scope).success, true);
  assert.equal(cleanupPreview.input.safeParse(confirm).success, false);
});

test("a live decision protects the released session even when another owner holds the Issue", async () => {
  const { hasOtherAssignment } = await import("../server/cleanup-host.ts");
  const release = { issue: 42, role: "owner", session: "agent" };
  const row = {
    number: 43,
    ownerThreadId: "another",
    ownerHostId: "mac",
    decision: { session: { serverId: "mac", agentId: "agent" } },
  };
  assert.equal(hasOtherAssignment([row], release, true, "mac"), true);
  assert.equal(hasOtherAssignment([row], release, true, "other"), false);
  row.decision.session.serverId = "local";
  assert.equal(hasOtherAssignment([row], release, true, "mac"), true);
});

test("a matching owner on an unspecified host holds disposal", async () => {
  const { hasOtherAssignment } = await import("../server/cleanup-host.ts");
  assert.equal(
    hasOtherAssignment(
      [{ number: 43, ownerThreadId: "agent" }],
      { issue: 42, role: "owner", session: "agent" },
      true,
      "mac",
    ),
    true,
  );
});
