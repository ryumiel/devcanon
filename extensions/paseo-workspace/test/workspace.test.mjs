import assert from "node:assert/strict";
import test from "node:test";
import { verifyDestination } from "../shared/destination.ts";
import { configuration, githubUrl } from "../shared/settings.ts";

const binding = { serverId: "fixture-host", agentId: "fixture-agent" };
const available = { address: binding, agent: { id: binding.agentId } };

test("issue identity is scoped to the canonical GitHub repository", () => {
  const parsed = configuration.parse({
    projects: [
      { repository: "Team-one/App", issues: [{ number: 42, owner: binding }] },
      { repository: "Team-two/App", issues: [{ number: 42 }] },
      { repository: "Team-three/App" },
    ],
  });
  assert.deepEqual(
    parsed.projects.map(({ repository, issues }) =>
      issues.map(({ number }) => githubUrl(repository, number)),
    ),
    [
      ["https://github.com/team-one/app/issues/42"],
      ["https://github.com/team-two/app/issues/42"],
      [],
    ],
  );
  assert.deepEqual(configuration.parse({}), { projects: [] });
});

test("ambiguous configuration, invalid links, and unsupported binding fields fail closed", () => {
  const project = { repository: "team/app", issues: [{ number: 42 }] };
  for (const projects of [
    [project, { repository: "TEAM/APP" }],
    [{ ...project, issues: [...project.issues, ...project.issues] }],
    [{ repository: "team/.." }],
    [{ repository: "other.example/team/app" }],
    [{ repository: "team/app?redirect=example.invalid" }],
    [{ ...project, issues: [{ number: 0 }] }],
    [{ ...project, mainDiscussion: { ...binding, title: "Same name" } }],
    [{ ...project, mainDiscussion: { agentId: "no-host" } }],
  ])
    assert.equal(configuration.safeParse({ projects }).success, false);
  assert.throws(() => githubUrl("team/.."));
});

test("wrong or offline hosts never trigger an agent lookup", async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    return available;
  };
  assert.equal(
    await verifyDestination(binding, "other-host", true, read),
    "wrong-host",
  );
  assert.equal(
    await verifyDestination(binding, binding.serverId, false, read),
    "offline",
  );
  assert.equal(reads, 0);
});

test("only a fresh exact host and agent match is verified", async () => {
  assert.equal(
    await verifyDestination(
      binding,
      binding.serverId,
      true,
      async (requested) => {
        assert.deepEqual(requested, binding);
        return available;
      },
    ),
    "verified",
  );

  for (const snapshot of [
    null,
    { ...available, address: { ...binding, serverId: "other-host" } },
    { ...available, address: { ...binding, agentId: "other-agent" } },
    { ...available, agent: { id: "other-agent" } },
    {
      ...available,
      agent: { id: binding.agentId, archivedAt: "2026-01-01T00:00:00Z" },
    },
  ]) {
    assert.equal(
      await verifyDestination(
        binding,
        binding.serverId,
        true,
        async () => snapshot,
      ),
      "unverified",
    );
  }
  assert.equal(
    await verifyDestination(binding, binding.serverId, true, async () => {
      throw new Error("Disconnected during lookup");
    }),
    "unverified",
  );
});

test("ledger-only navigation checks the request after resolving its session", async () => {
  const origin = { serverId: "host", agentId: "coordinator" };
  let pending = true;
  const { promise, resolve } = Promise.withResolvers();
  const reads = [];
  const verified = verifyDestination(
    origin,
    origin.serverId,
    true,
    async () => {
      reads.push("session");
      await promise;
      return { address: origin, agent: { id: origin.agentId } };
    },
    async () => {
      reads.push("ledger");
      return pending;
    },
  );
  pending = false;
  resolve();
  assert.equal(await verified, "unverified");
  assert.deepEqual(reads, ["session", "ledger"]);
});
