import assert from "node:assert/strict";
import test from "node:test";
import { projectRoles } from "../client/project-roles.ts";

test("preserve a dated ledger-only role through a failed read and retire it on successful removal", () => {
  const binding = { serverId: "host", agentId: "requester" };
  const items = [
    {
      number: 1,
      decision: { session: binding, expiresAt: "2099-01-01T00:00:00Z" },
    },
  ];
  const project = { repository: "demo/repo", issues: [{ number: 1 }] };
  assert.equal(projectRoles(project, items, false)[0].inactive, false);
  assert.equal(projectRoles(project, items, true)[0].inactive, true);
  assert.deepEqual(projectRoles(project, [], false), []);
  const configured = { ...project, coordinator: binding };
  const shared = projectRoles(configured, items, true);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].inactive, false);
  assert.deepEqual(shared[0].issues, [1]);
});
