import assert from "node:assert/strict";
import test from "node:test";
import { configureProject } from "../shared/project-setup.ts";

const repository = "example/project";
const session = (agentId) => ({ serverId: "host", agentId });
const source = {
  sourceUrl: "https://github.com/example/project/issues/42",
  observedAt: "2026-12-02T09:00:00Z",
};
test("register an empty repository and independently bind project discussions", () => {
  const other = {
    repository: "example/second",
    issues: [{ number: 42, owner: session("other") }],
  };
  const empty = configureProject([other], " Example/Project ", {
    role: "register",
  }).projects;
  assert.deepEqual(empty, [other, { repository, issues: [] }]);
  assert.throws(
    () => configureProject(empty, repository, { role: "register" }),
    /already registered/,
  );
  const main = configureProject(empty, repository, {
    role: "mainDiscussion",
    binding: session("main"),
  }).projects;
  const result = configureProject(main, repository, {
    role: "coordinator",
    binding: session("coordinator"),
  });
  assert.deepEqual(result.projects, [
    other,
    {
      repository,
      issues: [],
      mainDiscussion: session("main"),
      coordinator: session("coordinator"),
    },
  ]);
  assert.deepEqual(empty, [other, { repository, issues: [] }]);
});
test("bind only the selected issue role and preserve the original handoff and observation", () => {
  const initial = [
    {
      repository,
      issues: [{ number: 42, owner: session("owner") }, { number: 43 }],
    },
  ];
  const verifier = configureProject(initial, repository, {
    role: "verifier",
    number: 42,
    binding: session("verifier"),
    source,
  }).projects;
  const focus = configureProject(verifier, repository, {
    role: "focused",
    number: 42,
    binding: session("focused"),
    source,
    purpose: "Reproduction",
    question: "Where does it split?",
  }).projects;
  const alreadyFocused = structuredClone(focus);
  alreadyFocused[0].issues[0].context.focused.conclusion =
    "Launcher split the path";
  const result = configureProject(alreadyFocused, repository, {
    role: "focused",
    number: 42,
    binding: session("corrected"),
    source: { ...source, observedAt: "2026-12-02T10:00:00Z" },
    purpose: "unused",
    question: "unused",
  });
  assert.deepEqual(result.projects[0].issues[0], {
    number: 42,
    owner: session("owner"),
    context: {
      ...source,
      verifier: session("verifier"),
      focused: {
        session: session("corrected"),
        purpose: "Reproduction",
        question: "Where does it split?",
        conclusion: "Launcher split the path",
      },
    },
  });
  assert.deepEqual(result.projects[0].issues[1], { number: 43 });
  assert.throws(() =>
    configureProject(initial, repository, {
      role: "verifier",
      number: 43,
      binding: session("v"),
      source,
    }),
  );
  assert.throws(
    () =>
      configureProject(initial, repository, {
        role: "verifier",
        number: 999,
        binding: session("v"),
        source,
      }),
    /registered issue/,
  );
});
