import { ProjectSessionReads } from "../client/session-reads.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  readSessionObservation,
  sessionReadScope,
  sessionState,
} from "../shared/session-observation.ts";

const binding = { serverId: "host", agentId: "verifier" };
const request = {
  id: "request-1",
  kind: "tool",
  title: "Run command",
  description: "Create a verification marker?",
  detail: {
    type: "shell",
    command: "touch permission-probe.txt",
    cwd: "/isolated",
    output: "Output is not a permission summary",
  },
};
function snapshot(pendingPermissions) {
  return {
    address: binding,
    agent: {
      id: binding.agentId,
      title: "Verifier",
      status: "running",
      pendingPermissions,
    },
  };
}
function observe(snapshot) {
  return readSessionObservation(
    binding,
    binding.serverId,
    true,
    async () => snapshot,
  );
}

test("observations use the SDK pending list and the verified originating session", async () => {
  const result = await observe(snapshot([request]));
  assert.deepEqual(result.binding, binding);
  assert.equal(result.status, "running");
  assert.equal(result.title, "Verifier");
  assert.equal(result.totalPermissions, 1);
  assert.ok(Number.isFinite(Date.parse(result.observedAt)));
  assert.deepEqual(result.permissions, [
    {
      id: request.id,
      kind: request.kind,
      title: request.title,
      description: request.description,
      command: request.detail.command,
      path: request.detail.cwd,
    },
  ]);
  const idle = await observe({
    ...snapshot([]),
    agent: { ...snapshot([]).agent, lastError: "Waiting for permission" },
  });
  assert.equal(idle.totalPermissions, 0);
});

test("absent sources and disconnected, archived, wrong or unavailable destinations cannot supply requests", async () => {
  const data = snapshot([request]);
  let reads = 0;
  const read = async () => {
    reads++;
    return data;
  };
  assert.equal(
    await readSessionObservation(binding, "other-host", true, read),
    null,
  );
  assert.equal(
    await readSessionObservation(binding, binding.serverId, false, read),
    null,
  );
  assert.equal(reads, 0);
  for (const invalid of [
    null,
    snapshot(undefined),
    { ...data, address: { ...binding, agentId: "other" } },
    { ...data, address: { ...binding, serverId: "other-host" } },
    { ...data, agent: { ...data.agent, id: "other" } },
    { ...data, agent: { ...data.agent, archivedAt: "2026-12-02" } },
  ])
    assert.equal(await observe(invalid), null);
  assert.equal(
    await readSessionObservation(binding, binding.serverId, true, async () => {
      throw Error("offline");
    }),
    null,
  );
});

test("a failed refresh retains dated history; only a fresh empty list clears a pending request", async () => {
  const pending = sessionState(undefined, await observe(snapshot([request])));
  const lost = sessionState(pending, null);
  assert.equal(lost.state, "unavailable");
  assert.equal(lost.last, pending.last);
  assert.equal(lost.resolved, false);
  const cleared = sessionState(lost, await observe(snapshot([])));
  assert.equal(cleared.state, "current");
  assert.equal(cleared.resolved, true);
  assert.deepEqual(cleared.last.permissions, []);
  assert.equal(sessionState(undefined, cleared.last).resolved, false);
});

test("clearance is reported only on the first current empty observation after a pending request", async () => {
  const requestObserved = await observe(snapshot([request]));
  const empty = await observe(snapshot([]));
  const pending = sessionState(undefined, requestObserved);
  assert.equal(pending.resolved, false);
  const cleared = sessionState(pending, empty);
  assert.equal(cleared.resolved, true);
  const stillEmpty = sessionState(cleared, await observe(snapshot([])));
  assert.equal(stillEmpty.state, "current");
  assert.equal(stillEmpty.resolved, false);
  assert.equal(
    sessionState(sessionState(stillEmpty, requestObserved), empty).resolved,
    true,
  );
});

test("bounded excerpts retain pending count without copying arbitrary provider payloads", async () => {
  const result = await observe(
    snapshot(
      Array.from({ length: 18 }, (_, i) => ({
        id: String(i),
        kind: "tool",
        name: "Read",
        detail: {
          type: "read",
          filePath: "/tmp/probe",
          content: "file contents",
        },
        input: { unrelated: "ignored" },
        description: "x".repeat(550),
      })),
    ),
  );
  assert.equal(result.permissions.length, 16);
  assert.equal(result.totalPermissions, 18);
  assert.equal(result.permissions[0].title, "Read");
  assert.equal(result.permissions[0].path, "/tmp/probe");
  assert.equal(result.permissions[0].description.length, 480);
  assert.equal(result.permissions[0].description.at(-1), "…");
  assert.equal(JSON.stringify(result).includes("file contents"), false);
  assert.equal(JSON.stringify(result).includes("ignored"), false);
});

test("a missing ledger retains its session only as history and a removed role leaves scope", () => {
  const owner = { ...binding, agentId: "owner" };
  const other = { ...owner, serverId: "other" };
  assert.deepEqual(
    sessionReadScope(
      [binding, owner, owner, other],
      [binding, other],
      binding.serverId,
    ),
    {
      agents: ["owner", "verifier"],
      readable: ["owner"],
    },
  );
  assert.deepEqual(sessionReadScope([owner], [binding], binding.serverId), {
    agents: ["owner"],
    readable: ["owner"],
  });
  assert.deepEqual(sessionReadScope([binding], [], binding.serverId).readable, [
    "verifier",
  ]);
});

test("one refresh preserves a verifier's clearance when an unrelated ledger requester regains eligibility", async () => {
  const calls = [];
  let states;
  const reads = new ProjectSessionReads(
    ({ agentId }) =>
      new Promise((resolve) => {
        calls.push({ agentId, resolve });
      }),
    (s) => {
      states = s;
    },
  );
  const ids = ["verifier", "requester"];
  const pending = await observe(snapshot([request]));
  const empty = await observe(snapshot([]));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  reads.update("host", 0, ids, ids);
  calls[0].resolve(pending);
  calls[1].resolve(empty);
  await settle();
  reads.update("host", 1, ids, ["verifier"]); // ledger is loading
  assert.equal(states.get("requester").state, "unavailable");
  calls[2].resolve(empty);
  await settle();
  assert.equal(states.get("verifier").resolved, true);
  reads.update("host", 1, ids, ids); // ledger now supplies the return evidence
  assert.equal(states.get("verifier").resolved, true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].agentId, "requester");
  calls[3].resolve(empty);
  await settle();
  assert.equal(states.get("verifier").resolved, true);
  reads.update("host", 2, ids, []);
  assert.equal(states.get("verifier").state, "unavailable");
  reads.update("host", 2, ids, ids);
  calls[4].resolve(empty);
  calls[5].resolve(empty);
  await settle();
  assert.equal(states.get("verifier").resolved, false);
});

test("superseded reads cannot publish and queued sessions share four SDK slots across refreshes", async () => {
  const calls = [];
  let states;
  const reads = new ProjectSessionReads(
    (binding) =>
      new Promise((resolve) => {
        calls.push({ binding, resolve });
      }),
    (s) => {
      states = s;
    },
  );
  const ids = ["a", "b", "c", "d", "e"];
  reads.update("first-host", 0, ids, ids);
  assert.equal(calls.length, 4);
  reads.update("second-host", 1, ids, ids);
  assert.equal(calls.length, 4);
  calls[0].resolve(await observe(snapshot([request])));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(states.get("a").last, null);
  assert.equal(calls[4].binding.serverId, "second-host");
  reads.update("second-host", 1, ids, []);
  calls[4].resolve(await observe(snapshot([request])));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(states.get("a").state, "unavailable");
  assert.equal(states.get("a").last, null);
  assert.equal(calls.length, 5);
  reads.clear();
});
