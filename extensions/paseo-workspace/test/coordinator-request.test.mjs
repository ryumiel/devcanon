import assert from "node:assert/strict";
import test from "node:test";
import {
  assignmentRequest,
  cleanupRequest,
  completedIssues,
  resolvedOwner,
} from "../shared/coordinator-request.ts";

test("ledger-only, configured and conflicting owner identities", () => {
  const saved = { serverId: "srv", agentId: "agent" };
  const row = { ownerHostId: "srv", ownerThreadId: "agent" };
  assert.deepEqual(resolvedOwner(undefined, row), saved);
  assert.deepEqual(resolvedOwner(saved, row), saved);
  assert.deepEqual(resolvedOwner(saved), saved);
  assert.equal(
    resolvedOwner(saved, { ...row, ownerHostId: "other" }),
    undefined,
  );
  assert.equal(resolvedOwner(saved, { ownerThreadId: "agent" }), undefined);
});
test("a separate verifier draft identifies the work and preserves the primary owner", () => {
  const draft = assignmentRequest(
    "example/project",
    42,
    "verifier",
    "  Windows rollback  ",
  );
  assert.match(draft, /Requested task title: #42 Windows rollback\n/);
  assert.match(draft, /Preserve the primary owner/);
  assert.match(draft, /Reuse the existing compatible recipient/);
});
test("batch cleanup requests a preview for the specific repository and Issue numbers", () => {
  const draft = cleanupRequest("example/project", [42, 43]);
  assert.match(draft, /example\/project: #42, #43/);
  assert.match(draft, /wait for explicit confirmation/);
  assert.match(draft, /Reconcile partial results before retrying/);
});

test("project cleanup includes closed Issues; a detail preview never includes siblings", () => {
  const rows = [
    { number: 42, state: "CLOSED" },
    { number: 43, state: "OPEN" },
    { number: 44, state: "CLOSED" },
  ];
  assert.deepEqual(completedIssues(rows), [42, 44]);
  assert.deepEqual(completedIssues(rows, 44), [44]);
  assert.deepEqual(completedIssues(rows, 43), []);
  assert.deepEqual(completedIssues(undefined, 42), []);
});
