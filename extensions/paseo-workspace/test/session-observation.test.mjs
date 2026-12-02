import { ProjectSessionReads } from "../client/session-reads.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  matchesPendingQuestions,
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

const choice = {
  id: "format",
  header: "Output",
  question: "Which format should we ship?",
  options: [
    { label: "JSON", description: "machine readable" },
    { label: "Markdown" },
  ],
  isOther: true,
};
const questionRequest = {
  id: "prompt-ticket",
  kind: "question",
  name: "request_user_input_async",
  title: "Question",
  input: { questions: [choice] },
};

test("a native question projects its individual prompts and choices independently from actual tool permissions", async () => {
  const second = { id: "notes", question: "Who needs the release notes?" };
  const observed = await observe(
    snapshot([
      { ...request, title: "Question" },
      {
        ...questionRequest,
        input: { questions: [choice, second] },
      },
    ]),
  );
  assert.equal(observed.totalPermissions, 1);
  assert.equal(observed.totalQuestions, 2);
  assert.deepEqual(
    observed.permissions.map((p) => p.id),
    [request.id],
  );
  const [first, next] = observed.questions;
  assert.deepEqual(first.binding, binding);
  assert.equal(first.question, choice.question);
  assert.equal(first.requestId, questionRequest.id);
  assert.equal(first.id, choice.id);
  assert.equal(first.header, choice.header);
  assert.equal(first.isOther, true);
  assert.deepEqual(first.options, [
    { label: "JSON", description: "machine readable" },
    { label: "Markdown", description: null },
  ]);
  assert.equal(first.totalOptions, 2);
  assert.equal(first.verifiable, true);
  assert.deepEqual(next.options, []);
  assert.equal(next.index, 1);
  assert.equal(next.question, second.question);
  assert.equal(matchesPendingQuestions(observed, [first, next]), true);
});

test("a fresh question action requires exact session, envelope, prompts, sibling questions and choices", async () => {
  const second = { id: "scope", question: "Which platforms?" };
  const source = (questions) =>
    observe(snapshot([{ ...questionRequest, input: { questions } }]));
  const observed = await source([choice, second]);
  const expected = observed.questions;
  for (const stale of [
    null,
    await observe(snapshot([])),
    { ...observed, binding: { ...binding, serverId: "different-host" } },
    { ...observed, binding: { ...binding, agentId: "different-agent" } },
    await observe(
      snapshot([
        {
          ...questionRequest,
          id: "other-ticket",
          input: { questions: [choice, second] },
        },
      ]),
    ),
    await source([{ ...choice, question: "Ship another format?" }, second]),
    await source([{ ...choice, header: "Different label" }, second]),
    await source([{ ...choice, id: "new-subquestion" }, second]),
    await source([{ ...choice, options: [{ label: "XML" }] }, second]),
    await source([
      {
        ...choice,
        options: [{ label: "JSON", description: "changed" }, choice.options[1]],
      },
      second,
    ]),
    await source([{ ...choice, isOther: false }, second]),
    await source([choice, { ...second, question: "Choose a server?" }]),
    await source([second, choice]),
  ])
    assert.equal(matchesPendingQuestions(stale, expected), false);
});

test("unavailable or bounded native input stays a question with its own counts and a non-actionable excerpt", async () => {
  const observed = await observe(
    snapshot([
      { ...questionRequest, input: {} },
      {
        ...questionRequest,
        id: "many",
        input: {
          questions: Array.from({ length: 20 }, () => ({
            ...choice,
            question: "x".repeat(1100),
            options: Array.from({ length: 20 }, () => ({ label: "x" })),
          })),
        },
      },
      request,
    ]),
  );
  assert.equal(observed.totalPermissions, 1);
  assert.equal(observed.totalQuestions, 21);
  assert.equal(observed.questions.length, 16);
  assert.equal(observed.questions[0].question, null);
  assert.equal(observed.questions[1].question.length, 960);
  assert.equal(observed.questions[1].options.length, 12);
  assert.equal(observed.questions[1].totalOptions, 20);
  assert.equal(observed.questions[0].contextKey, null);
  assert.equal(observed.questions[0].verifiable, false);
  assert.equal(observed.questions[1].verifiable, true);
  assert.equal(matchesPendingQuestions(observed, observed.questions), false);
  assert.equal(
    matchesPendingQuestions(observed, [observed.questions[1]]),
    true,
  );
});

test("a native question clearing does not acknowledge a tool permission; source loss retains dated questions", async () => {
  const before = sessionState(
    undefined,
    await observe(snapshot([questionRequest])),
  );
  const stale = sessionState(before, null);
  assert.equal(stale.last, before.last);
  assert.equal(stale.state, "unavailable");
  const fresh = sessionState(stale, await observe(snapshot([])));
  assert.equal(fresh.last.totalQuestions, 0);
  assert.equal(fresh.resolved, false);
});

test("unreadable sibling prompts leave verified prompts available, including exact long inputs", async () => {
  const full = {
    ...choice,
    id: " key ",
    question: "x".repeat(1100),
    options: Array.from({ length: 13 }, (_, i) => ({ label: String(i) })),
  };
  const scoped = (questions) =>
    observe(snapshot([{ ...questionRequest, input: { questions } }]));
  const before = await scoped([null, full]);
  const q = before.questions[1];
  assert.equal(q.id, full.id);
  assert.equal(q.verifiable, true);
  assert.equal(q.question.length, 960);
  assert.equal(q.options.length, 12);
  assert.equal(matchesPendingQuestions(await scoped([{}, full]), [q]), true);
  for (const next of [
    { ...full, question: full.question + "?" },
    { ...full, id: "key" },
    {
      ...full,
      options: [...full.options.slice(0, 12), { label: "last choice changed" }],
    },
  ])
    assert.equal(
      matchesPendingQuestions(await scoped([null, next]), [q]),
      false,
    );
  const oversized = await scoped([
    { ...full, question: "x".repeat(65537) },
    choice,
  ]);
  assert.deepEqual(
    oversized.questions.map((q) => q.verifiable),
    [false, true],
  );
});

test("a ledger-linked native action requires uniqueness in the entire fresh observation", async () => {
  const scoped = (questions) =>
    observe(snapshot([{ ...questionRequest, input: { questions } }]));
  const initial = await scoped([choice]);
  const linked = initial.questions;
  assert.equal(matchesPendingQuestions(initial, linked, linked), true);
  const visibleDuplicate = await scoped([
    choice,
    { ...choice, question: "Another question?" },
  ]);
  assert.equal(
    matchesPendingQuestions(visibleDuplicate, linked, linked),
    false,
  );
  const hiddenDuplicate = await scoped([
    choice,
    ...Array.from({ length: 15 }, (_, i) => ({ ...choice, id: String(i) })),
    choice,
  ]);
  assert.equal(hiddenDuplicate.totalQuestions, 17);
  assert.equal(hiddenDuplicate.questions.length, 16);
  assert.equal(matchesPendingQuestions(hiddenDuplicate, linked, linked), false);
  // The observed prompt can still open its native session on its own provenance.
  assert.equal(matchesPendingQuestions(hiddenDuplicate, linked), true);
});

test("ACP 0.18.2 form response fields are projected and rechecked independently", async () => {
  // These two prompt shapes come from AcpFormElicitation.parse for a multi-select
  // with a default and a custom value, and an optional free-text field.
  const channels = {
    id: "channels",
    header: "Delivery",
    question: "Which channels?",
    options: [
      { label: "Web", description: "Browser (Default)" },
      { label: "Mobile" },
    ],
    multiSelect: true,
    allowOther: true,
    allowEmpty: true,
    placeholder: "Enter channel",
  };
  const notes = {
    id: "notes",
    header: "Question",
    question: "Notes",
    options: [],
    multiSelect: false,
    allowOther: true,
    allowEmpty: true,
    dismissLabel: "Skip",
  };
  const read = (q) =>
    observe(
      snapshot([
        {
          id: "form",
          kind: "question",
          name: "Question",
          input: { questions: [q] },
        },
      ]),
    );
  const form = await read(channels);
  const prompt = form.questions[0];
  assert.equal(prompt.verifiable, true);
  assert.equal(prompt.multiSelect, true);
  assert.equal(prompt.isOther, true);
  assert.equal(prompt.allowEmpty, true);
  assert.equal(prompt.placeholder, "Enter channel");
  assert.deepEqual(prompt.options, [
    { label: "Web", description: "Browser (Default)" },
    { label: "Mobile", description: null },
  ]);
  for (const patch of [
    { allowOther: false },
    { allowEmpty: false },
    { multiSelect: false },
    { placeholder: "Write your own channel" },
    { dismissLabel: "Cancel" },
    { allowEmpty: undefined },
    { allowOther: "true" },
    {
      options: [{ label: "Web", description: "Browser" }, { label: "Mobile" }],
    },
  ])
    assert.equal(
      matchesPendingQuestions(await read({ ...channels, ...patch }), [prompt]),
      false,
    );
  const freeText = await read(notes);
  assert.equal(freeText.questions[0].dismissLabel, "Skip");
  assert.equal(freeText.questions[0].isOther, true);
  assert.equal(freeText.questions[0].multiSelect, false);
  assert.equal(
    matchesPendingQuestions(
      await read({ ...notes, dismissLabel: undefined }),
      freeText.questions,
    ),
    false,
  );
});
