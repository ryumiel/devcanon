import assert from "node:assert/strict";
import test from "node:test";
import {
  questionGroup,
  scopeAgrees,
  sameCurrentDecisions,
} from "../client/question-group.ts";

const coordinator = { serverId: "mac", agentId: "coordinator" };
const owner = { serverId: "mac", agentId: "owner" };
const project = {
  repository: "one/repo",
  coordinator,
  issues: [{ number: 1, owner }, { number: 2 }],
};
const now = Date.parse("2026-12-02T09:01:00Z");
const ask = {
  id: "ledger-1",
  question: "Format?",
  requestedBy: "Reviewer",
  session: coordinator,
  observedAt: "2026-12-02T09:00:00Z",
  expiresAt: "2026-12-02T09:30:00Z",
};
const reference = { requestId: "native", questionId: "0" };
const row = (decision, number = 1) => ({
  number,
  decision,
  wait: "user_confirmation",
  state: "OPEN",
  evidence: [],
});
const prompt = (id = "0", binding = coordinator) => ({
  binding,
  id,
  requestId: "native",
  index: Number(id),
  question: "Format?",
  verifiable: true,
  contextKey: "initial",
});
const observation = (questions, state = "current", binding = coordinator) => ({
  state,
  last: { binding, questions, totalQuestions: questions.length },
  resolved: false,
});
function group(
  rows,
  questions,
  {
    scope,
    origin = coordinator,
    state = "current",
    projectConfig = project,
  } = {},
) {
  return questionGroup(
    projectConfig,
    origin,
    rows,
    observation(questions, state, origin),
    scope,
    [],
    now,
  );
}
test("common origin and even identical wording do not identify a native subquestion", () => {
  const prompts = [prompt(), prompt("1")];
  const overview = group([row(ask)], prompts);
  assert.equal(overview.records[0].match, undefined);
  assert.deepEqual(overview.questions, prompts);
  assert.deepEqual(overview.actionableQuestions, prompts);
  assert.deepEqual(group([row(ask)], prompts, { scope: 1 }).questions, []);
  assert.equal(group([row(ask)], [], { scope: 1 }).canOpen, true);
});
test("explicit identity binds exactly one native prompt to one issue and preserves its distinct wording", () => {
  const linked = { ...ask, nativeQuestion: reference };
  const match = { ...prompt(), question: "Which CSV header convention?" };
  const result = group([row(linked)], [match, prompt("1")], { scope: 1 });
  assert.equal(result.records[0].match, match);
  assert.equal(result.records[0].actionable, true);
  assert.deepEqual(result.questions, [match]);
  assert.equal(result.questions[0].question, "Which CSV header convention?");
  assert.deepEqual(group([row(linked)], [match], { scope: 2 }).records, []);
});
test("duplicate ledger links and native IDs, absent native prompts and stale snapshots cannot authorize linked records", () => {
  const linked = { ...ask, nativeQuestion: reference };
  for (const [rows, qs, state] of [
    [[row(linked), row({ ...linked, id: "other" }, 2)], [prompt()], "current"],
    [[row(linked)], [prompt(), { ...prompt(), index: 1 }], "current"],
    [[row(linked)], [], "current"],
    [[row(linked)], [prompt()], "unavailable"],
    [
      [row(linked)],
      [prompt("0", { ...coordinator, serverId: "elsewhere" })],
      "current",
    ],
  ]) {
    const view = group(rows, qs, { scope: 1, state });
    assert.equal(view.canOpen, false);
    assert.equal(view.records[0].actionable, false);
  }
});
test("only issue-dedicated roles can scope unlinked native questions; shared roles retain project-only context", () => {
  const qs = [prompt("0", owner)];
  assert.equal(group([], qs, { scope: 1, origin: owner }).questions.length, 1);
  assert.equal(group([], qs, { scope: 2, origin: owner }).questions.length, 0);
  const shared = {
    ...project,
    issues: [
      { number: 1, owner },
      { number: 2, owner },
    ],
  };
  assert.equal(
    group([], qs, { scope: 1, origin: owner, projectConfig: shared }).questions
      .length,
    0,
  );
  assert.equal(
    group([], qs, { origin: owner, projectConfig: shared }).canOpen,
    true,
  );
  assert.equal(
    group([], qs, { origin: owner, state: "unavailable" }).canOpen,
    false,
  );
});
test("pre-open validation rejects changed wording, identity, scope, wait and newly ambiguous links", () => {
  const linked = { ...ask, nativeQuestion: reference };
  const original = row(linked);
  assert.equal(sameCurrentDecisions([original], [original], now), true);
  for (const fresh of [
    [],
    [row({ ...linked, question: "Changed?" })],
    [row({ ...linked, session: owner })],
    [row({ ...linked, nativeQuestion: { ...reference, questionId: "1" } })],
    [{ ...original, detail: "New scope" }],
    [{ ...original, state: "CLOSED" }],
    [{ ...original, wait: "external_event" }],
    [original, row({ ...linked, id: "now-ambiguous" }, 2)],
  ])
    assert.equal(sameCurrentDecisions([original], fresh, now), false);
  assert.equal(
    sameCurrentDecisions([original], [original], Date.parse(linked.expiresAt)),
    false,
  );
});

test("shared host settings keep a reused owner in project context across repositories", () => {
  const other = { repository: "other/repo", issues: [{ number: 20, owner }] };
  const state = observation([prompt("0", owner)], "current", owner);
  assert.equal(
    questionGroup(project, owner, [], state, 1, [project, other], now).canOpen,
    false,
  );
  assert.equal(
    questionGroup(project, owner, [], state, undefined, [project, other], now)
      .canOpen,
    true,
  );
});
test("omitted prompts prevent identity correlation even when the visible reference matches", () => {
  const linked = row({ ...ask, nativeQuestion: reference });
  const session = observation([prompt()]);
  session.last.totalQuestions = 17;
  const scoped = questionGroup(
    project,
    coordinator,
    [linked],
    session,
    1,
    [],
    now,
  );
  assert.equal(scoped.records[0].actionable, false);
  assert.deepEqual(scoped.actionableQuestions, []);
});

test("observed explicit identity cannot become a different issue's native-only question during refresh, loss or expiry", () => {
  const configured = {
    ...project,
    ledgerPath: "/fixture/.ephemeral/ledger.json",
  };
  const q = prompt("0", owner),
    unrelated = prompt("1", owner);
  const state = observation([q, unrelated], "current", owner);
  const decision = { ...ask, session: owner, nativeQuestion: reference };
  const historical = {
    number: 2,
    historicalNativeQuestion: { session: owner, ...reference },
  };
  for (const [rows, ready] of [
    [[row(decision, 2)], false],
    [[row({ ...decision, expiresAt: ask.observedAt }, 2)], true],
    [[historical], true],
  ]) {
    const detail = questionGroup(
      configured,
      owner,
      rows,
      state,
      1,
      [],
      now,
      ready,
    );
    assert.deepEqual(detail.questions, [unrelated]);
    assert.deepEqual(detail.actionableQuestions, ready ? [unrelated] : []);
    const overview = questionGroup(
      configured,
      owner,
      rows,
      state,
      undefined,
      [],
      now,
      ready,
    );
    assert.deepEqual(overview.actionableQuestions, [q, unrelated]);
  }
  assert.equal(scopeAgrees([], 1, q), true);
  assert.equal(scopeAgrees([row(decision, 2)], 1, q), false);
  assert.equal(scopeAgrees([historical], 1, q), false);
  assert.equal(scopeAgrees([historical], 1, unrelated), true);
  assert.equal(scopeAgrees([historical], 1, prompt("0", coordinator)), true);
});
