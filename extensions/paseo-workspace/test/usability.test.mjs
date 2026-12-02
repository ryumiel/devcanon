import assert from "node:assert/strict";
import test from "node:test";
import { readMetadata } from "../shared/metadata.ts";
import { bindOwner, configuration } from "../shared/settings.ts";

const oldOwner = { serverId: "host", agentId: "previous" };
const owner = { serverId: "host", agentId: "chosen" };
const projects = configuration.parse({
  projects: [
    {
      repository: "demo/one",
      mainDiscussion: oldOwner,
      issues: [{ number: 11, owner: oldOwner }, { number: 12 }],
    },
    { repository: "demo/two", issues: [{ number: 11, owner: oldOwner }] },
  ],
}).projects;

test("guided updates preserve the legacy document and unrelated bindings", () => {
  const before = structuredClone(projects);
  const updated = bindOwner(projects, " Demo/One ", 11, owner);
  const expected = structuredClone(before);
  expected[0].issues[0].owner = owner;
  assert.deepEqual(updated.projects, expected);
  const added = bindOwner(projects, "demo/one", 13, owner);
  assert.deepEqual(added.projects[0].issues, [
    ...before[0].issues,
    { number: 13, owner },
  ]);
  const fresh = bindOwner(projects, "Demo/Three", 11, owner);
  assert.deepEqual(fresh.projects, [
    ...before,
    { repository: "demo/three", issues: [{ number: 11, owner }] },
  ]);
  assert.deepEqual(projects, before);
});

function response(number, state, extra) {
  return {
    number,
    title: `Issue ${number}`,
    state,
    url: `https://api.github.com/repos/Demo/One/issues/${number}`,
    html_url: `https://github.com/Demo/One/issues/${number}`,
    ...extra,
  };
}

test("show only the matching GitHub issue title and state", async () => {
  for (const [number, state] of [
    [11, "open"],
    [12, "closed"],
  ]) {
    const details = await readMetadata(
      projects,
      "demo/one",
      number,
      async (url, init) => {
        assert.equal(
          url,
          `https://api.github.com/repos/demo/one/issues/${number}`,
        );
        assert.equal(init.redirect, "error");
        assert.equal(init.method ?? "GET", "GET");
        return Response.json(response(number, state));
      },
    );
    assert.equal(details.title, `Issue ${number}`);
    assert.equal(details.state, state);
    assert.equal(details.scope, undefined);
    assert.ok(Number.isFinite(Date.parse(details.observedAt)));
  }
});

test("GitHub provides a bounded issue-body excerpt and the reader dates the observation", async () => {
  const details = await readMetadata(projects, "demo/one", 11, async () =>
    Response.json(
      response(11, "open", {
        body: "A".repeat(900),
        observedAt: "2000-01-01T00:00:00Z",
      }),
    ),
  );
  assert.equal(details.scope, "A".repeat(800) + "…");
  assert.notEqual(details.observedAt, "2000-01-01T00:00:00Z");
});

test("unconfigured identities never reach GitHub", async () => {
  let calls = 0;
  for (const [slug, n] of [
    ["demo/three", 11],
    ["demo/two", 12],
    ["demo/one", 13],
  ]) {
    assert.equal(
      await readMetadata(projects, slug, n, async () => {
        calls++;
      }),
      null,
    );
  }
  assert.equal(calls, 0);
});

test("PRs, malformed and mismatched identities and unavailable reads return no metadata", async () => {
  for (const extra of [
    { pull_request: {} },
    { number: 12 },
    { html_url: "https://github.com/demo/two/issues/11" },
    { url: "https://api.github.com/repos/demo/one/issues/12" },
    { state: "merged" },
    { title: " " },
  ]) {
    assert.equal(
      await readMetadata(projects, "demo/one", 11, async () =>
        Response.json(response(11, "open", extra)),
      ),
      null,
    );
  }
  for (const request of [
    async () => new Response(null, { status: 403 }),
    async () => new Response("invalid"),
    async () => {
      throw Error("offline");
    },
  ]) {
    assert.equal(await readMetadata(projects, "demo/one", 11, request), null);
  }
});
