import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readProjectLedger } from "../server/read-ledger.ts";
import { projectLedger } from "../shared/ledger.ts";
import { configuration } from "../shared/settings.ts";

const repository = "team/project";
const id = (n) => `github:${repository}#${n}`;
const url = `https://github.com/${repository}`;
const controller = { host: "local", thread_id: "controller-thread" };
const sha = "81".repeat(20);
const request = {
  id: "csv-header-v1",
  status: "pending",
  requested_by: "CSV coordinator",
  question: "Include a header row?",
  session: { serverId: "verified-host", agentId: "coordinator" },
  observed_at: new Date(Date.now() - 10000).toISOString(),
  expires_at: new Date(Date.now() + 600000).toISOString(),
};

async function fixture(t) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "devcanon-ledger-")),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const parent = join(directory, ".ephemeral", "batch");
  await mkdir(parent, { recursive: true });
  const file = join(parent, "ledger.json");
  const project = configuration.parse({
    projects: [
      {
        repository,
        ledgerPath: file,
        issues: [{ number: 1 }, { number: 2 }, { number: 4 }],
      },
    ],
  }).projects[0];
  const write = (items, extra = {}) =>
    writeFile(
      file,
      JSON.stringify({ repository, controller, items, ...extra }),
    );
  return {
    directory,
    file,
    project,
    write,
    read: () => readProjectLedger(project),
  };
}

test("reads scoped rows of the coordinator format, preserves evidence provenance and leaves bytes and mtime alone", async (t) => {
  const f = await fixture(t);
  await f.write([
    {
      source_issue_identifier: id(1),
      source_state: "CLOSED",
      owner_thread_id: "codex-thread",
      owner_host_id: "local",
      pr_identifier: id(7),
      merge_evidence: sha,
      head_oid: sha,
      handoff: `${url}/issues/1#issuecomment-23`,
    },
    {
      source_issue_identifier: id(2),
      wait_reason: "external_event",
      wait_detail: {
        kind: "pr_merge",
        predecessor: id(1),
        pr: `${url}/pull/7`,
      },
      next_action: "Verify accepted predecessor",
      next_actor: "Consumer",
      accepted_scope: "Investigation",
      evidence: ["report.txt"],
      pending_effect: { message: "private payload" },
    },
    {
      source_issue_identifier: id(3),
      next_action: "private unregistered item",
    },
  ]);
  const before = await readFile(f.file);
  const mtime = (await stat(f.file)).mtime.toISOString();
  const result = await f.read();
  assert.equal(result.status, "ready");
  assert.equal(result.modifiedAt, mtime);
  assert.ok(Date.parse(result.observedAt));
  assert.deepEqual(
    result.items.map((i) => i.number),
    [1, 2],
  );
  const [a, b] = result.items;
  assert.equal(a.handoff, `${url}/issues/1#issuecomment-23`);
  assert.equal(a.ownerThreadId, "codex-thread");
  assert.deepEqual(
    a.evidence.map((e) => e.url),
    [`${url}/pull/7`, `${url}/commit/${sha}`, `${url}/commit/${sha}`],
  );
  assert.equal(b.predecessor, 1);
  assert.equal(b.next, "Verify accepted predecessor");
  assert.equal(b.actor, "Consumer");
  assert.deepEqual(b.evidence, [{ label: "report.txt" }]);
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.deepEqual(await readFile(f.file), before);
  assert.equal((await stat(f.file)).mtime.toISOString(), mtime);
});

test("projects the canonical ledger title and head and rejects conflicting aliases", async (t) => {
  const f = await fixture(t);
  const canonical = {
    source_issue_identifier: id(1),
    source_issue_title: "Format decision",
    current_head_sha: sha,
  };
  for (const row of [
    canonical,
    { ...canonical, head_oid: sha.toUpperCase() },
  ]) {
    await f.write([row]);
    const result = (await f.read()).items[0];
    assert.equal(result.title, "Format decision");
    assert.deepEqual(result.evidence, [
      {
        label: "Recorded head " + sha.slice(0, 8),
        url: url + "/commit/" + sha,
      },
    ]);
  }
  await f.write([{ ...canonical, head_oid: "ab".repeat(20) }]);
  assert.deepEqual((await f.read()).items[0].evidence, [
    { label: "Ledger head records disagree" },
  ]);
});

test("a controller update retires the decision and shows acceptance separately from the consumer’s outstanding verification", async (t) => {
  const f = await fixture(t);
  const producer = {
    source_issue_identifier: id(1),
    wait_reason: "user_confirmation",
    decision_request: request,
  };
  const consumer = {
    source_issue_identifier: id(2),
    wait_reason: "external_event",
    wait_detail: { kind: "pr_merge", predecessor: id(1), pr: url + "/pull/3" },
  };
  await f.write([producer, consumer]);
  assert.ok((await f.read()).items[0].decision);
  await f.write([
    {
      source_issue_identifier: id(1),
      evidence: ["The CLI owner accepted the CSV contract."],
    },
    {
      source_issue_identifier: id(2),
      wait_reason: "external_event",
      wait_detail: "Await product verification.",
      next_action: "Verify installed CLI output.",
    },
  ]);
  const [a, b] = (await f.read()).items;
  assert.equal(a.decision, undefined);
  assert.deepEqual(a.evidence, [
    { label: "The CLI owner accepted the CSV contract." },
  ]);
  assert.equal(b.predecessor, undefined);
  assert.equal(b.detail, "Await product verification.");
  assert.equal(b.next, "Verify installed CLI output.");
});

test("only an explicit current request with an exact origin is actionable; each read follows upstream replacement or removal", async (t) => {
  const f = await fixture(t);
  const row = {
    source_issue_identifier: id(1),
    source_state: "OPEN",
    wait_reason: "user_confirmation",
    wait_detail: "A recorded wait",
    decision_request: request,
  };
  await f.write([row]);
  const live = (await f.read()).items[0].decision;
  assert.deepEqual(live, {
    id: request.id,
    requestedBy: request.requested_by,
    question: request.question,
    session: request.session,
    observedAt: request.observed_at,
    expiresAt: request.expires_at,
  });
  const linked = {
    ...request,
    native_question: { request_id: "paseo-request", question_id: "0" },
  };
  await f.write([{ ...row, decision_request: linked }]);
  assert.deepEqual((await f.read()).items[0].decision.nativeQuestion, {
    requestId: "paseo-request",
    questionId: "0",
  });
  for (const change of [
    { decision_request: { ...linked, native_question: { question_id: "0" } } },
    {
      decision_request: {
        ...linked,
        native_question: { request_id: " paseo-request", question_id: "0" },
      },
    },
    { wait_reason: "external_event" },
    { wait_reason: "owner_result" },
    { source_state: "CLOSED" },
    { decision_request: undefined },
    { decision_request: { ...request, status: "resolved" } },
    { decision_request: { ...request, session: { agentId: "coordinator" } } },
    { decision_request: { ...request, requested_by: " " } },
    { decision_request: { ...request, id: "" } },
    { decision_request: { ...request, expires_at: "2000-01-01T00:00:00Z" } },
    { decision_request: { ...request, observed_at: "2100-01-01T00:00:00Z" } },
  ]) {
    await f.write([{ ...row, ...change }]);
    assert.equal((await f.read()).items[0].decision, undefined);
  }
  await f.write([]);
  assert.deepEqual((await f.read()).items, []);
  await rm(f.file);
  const disconnected = await f.read();
  assert.equal(disconnected.status, "unavailable");
  assert.deepEqual(disconnected.items, []);
});

test("refuses conflicting, duplicate, or malformed ledger bindings and suppresses unscoped destinations", async (t) => {
  const f = await fixture(t);
  const row = { source_issue_identifier: id(1) };
  for (const [rows, extra] of [
    [[row], { repository: "other/project" }],
    [[row], { controller: null }],
    [[row, row]],
    [[{ ...row, repo: "other/project" }]],
    [[{ ...row, source_provider: "linear" }]],
    [[{ ...row, number: 2 }]],
    [[{ source_issue_identifier: "github:other/project#1" }]],
    [[{ ...row, wait_reason: "unknown" }]],
  ]) {
    await f.write(rows, extra);
    assert.equal((await f.read()).status, "unavailable");
  }
  for (const predecessor of [id(99), "github:other/project#1", id(1)]) {
    await f.write([
      {
        ...row,
        wait_reason: "external_event",
        wait_detail: { kind: "pr_merge", predecessor, pr: `${url}/pull/7` },
        handoff: `${url}/issues/2#issuecomment-5`,
        pr_identifier: id(7),
        pr_url: `${url}/pull/9`,
      },
    ]);
    const item = (await f.read()).items[0];
    assert.equal(item.predecessor, undefined);
    assert.equal(item.handoff, undefined);
    assert.deepEqual(item.evidence, []);
  }
});

test("enforces an operator-selected canonical, bounded regular file without accepting caller paths or creating missing files", async (t) => {
  const f = await fixture(t);
  assert.equal((await readProjectLedger()).status, "unconfigured");
  assert.equal(
    projectLedger.input.safeParse({ repository, ledgerPath: f.file }).success,
    false,
  );
  for (const file of [
    "/tmp/ledger.json",
    "relative/.ephemeral/ledger.json",
    f.file + "/../ledger.json",
    f.file + "l",
  ]) {
    assert.equal(
      configuration.safeParse({ projects: [{ repository, ledgerPath: file }] })
        .success,
      false,
    );
  }
  await writeFile(f.file, Buffer.alloc(1024 * 1024 + 1));
  assert.equal((await f.read()).status, "unavailable");
  const target = join(f.directory, "outside.json");
  await rename(f.file, target);
  await symlink(target, f.file);
  assert.equal((await f.read()).status, "unavailable");
  await rm(f.file);
  await mkdir(f.file);
  assert.equal((await f.read()).status, "unavailable");
  await rm(f.file, { recursive: true });
  assert.equal((await f.read()).status, "unavailable");
  await assert.rejects(stat(f.file), { code: "ENOENT" });
});

test("expired or retired native references carry only their original scope", async (t) => {
  const f = await fixture(t);
  const ref = { request_id: "native", question_id: "first" };
  const base = { ...request, native_question: ref };
  for (const [attrs, change] of [
    [
      {},
      {
        observed_at: "2020-01-01T00:00:00Z",
        expires_at: "2020-01-02T00:00:00Z",
      },
    ],
    [{}, { status: "resolved" }],
    [{ wait_reason: "owner_result" }, {}],
  ]) {
    await f.write([
      {
        source_issue_identifier: id(2),
        wait_reason: "user_confirmation",
        ...attrs,
        decision_request: { ...base, ...change },
      },
    ]);
    const [item] = (await f.read()).items;
    assert.equal(item.decision, undefined);
    assert.deepEqual(item.historicalNativeQuestion, {
      session: request.session,
      requestId: "native",
      questionId: "first",
    });
  }
  await f.write([
    {
      source_issue_identifier: id(2),
      wait_reason: "owner_result",
      decision_request: { ...base, native_question: { request_id: "native" } },
    },
  ]);
  assert.equal((await f.read()).items[0].historicalNativeQuestion, undefined);
});

test("cleanup sees unregistered owner assignments while dashboard rows stay scoped", async (t) => {
  const f = await fixture(t);
  const owner = { owner_host_id: "local", owner_thread_id: "shared" };
  await f.write([
    { source_issue_identifier: id(1), source_state: "CLOSED", ...owner },
    { source_issue_identifier: id(3), source_state: "OPEN", ...owner },
  ]);
  const dashboard = await f.read();
  const cleanup = await readProjectLedger(f.project, "cleanup");
  assert.deepEqual(cleanup.controller, controller);
  assert.equal(dashboard.controller, undefined);
  assert.deepEqual(
    dashboard.items.map((i) => i.number),
    [1],
  );
  assert.deepEqual(
    cleanup.items
      .filter((i) => i.ownerThreadId === "shared")
      .map((i) => i.number),
    [1, 3],
  );
});

test("cleanup distinguishes missing PR evidence from conflicting PR evidence", async (t) => {
  const f = await fixture(t);
  await f.write([
    {
      source_issue_identifier: id(1),
      pr_identifier: id(7),
      pr_url: url + "/pull/8",
    },
    { source_issue_identifier: id(2) },
  ]);
  const source = await readProjectLedger(f.project, "cleanup");
  assert.ok(
    source.items[0].evidence.some(
      (e) => e.label === "Ledger PR records are invalid or disagree",
    ),
  );
  assert.deepEqual(source.items[1].evidence, []);
});

test("cleanup checks a PR supplied only by closeout and holds disagreement", async (t) => {
  const f = await fixture(t);
  const closeout = { merge: { pr: url + "/pull/8", commit: sha } };
  await f.write([
    { source_issue_identifier: id(1), closeout },
    { source_issue_identifier: id(2), closeout, pr_identifier: id(9) },
  ]);
  const snapshot = await readProjectLedger(f.project, "cleanup");
  assert.ok(snapshot.items[0].evidence.some((e) => e.url === url + "/pull/8"));
  assert.ok(
    snapshot.items[1].evidence.some(
      (e) => e.label === "Ledger PR records are invalid or disagree",
    ),
  );
});

test("cleanup retains conflicts between two recorded merge commits", async (t) => {
  const f = await fixture(t);
  await f.write([
    {
      source_issue_identifier: id(1),
      merge_evidence: "ab".repeat(20),
      closeout: { merge: { pr: url + "/pull/8", commit: sha } },
    },
  ]);
  const snapshot = await readProjectLedger(f.project, "cleanup");
  assert.ok(
    snapshot.items[0].evidence.some(
      (e) => e.label === "Ledger merge records disagree",
    ),
  );
});

test("cleanup holds a supplied malformed owner head without PR evidence", async (t) => {
  const f = await fixture(t);
  await f.write([{ source_issue_identifier: id(1), head_oid: "invalid" }]);
  assert.ok(
    (await readProjectLedger(f.project, "cleanup")).items[0].evidence.some(
      (e) => e.label === "Ledger head records disagree",
    ),
  );
});
