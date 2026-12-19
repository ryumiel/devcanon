// Opt-in: node scripts/check-opencode-batch.mjs /absolute/path/to/native/opencode
// Use the executable directly, not a package-manager shim or shared daemon.
// This verifies transport only. Controller environment and issue facts are synthetic.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  verifyOwner,
  verifyQueued,
  verifyRoot,
} from "../skills/issue-batch-coordination/scripts/opencode-observations.mjs";

const bin = process.argv[2];
assert(
  bin && isAbsolute(bin),
  "Expected absolute path to native OpenCode V2 executable",
);
const home = realpathSync(mkdtempSync(join(tmpdir(), "oc-batch-")));
const cwd = join(home, "repo");
const env = {
  OPENCODE_SERVER_PASSWORD: crypto.randomUUID(),
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, "roaming"),
  LOCALAPPDATA: join(home, "local"),
  TMP: home,
  TEMP: home,
  TMPDIR: home,
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_DATA_HOME: join(home, "data"),
  XDG_CACHE_HOME: join(home, "cache"),
  XDG_STATE_HOME: join(home, "state"),
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  HTTP_PROXY: "http://127.0.0.1:1",
  HTTPS_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "127.0.0.1",
  GIT_CONFIG_NOSYSTEM: "1",
};
let server;
const stop = () => {
  if (server?.pid && server.exitCode === null && server.signalCode === null)
    server.kill("SIGKILL");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  mkdirSync(cwd);
  writeFileSync(
    join(cwd, "opencode.json"),
    '{"enabled_providers":[],"autoupdate":false}',
  );
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 10000 });
  run("git", "init", "-q");
  run(
    "git",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  const version = run(bin, "--version").trim();
  console.log(version);
  assert.match(version, /v?2\.\d+\.\d+/);
  server = spawn(bin, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (data) => {
      log += data;
    });
  server.on("error", (error) => {
    log += error.message;
  });
  for (
    let i = 0;
    i < 150 &&
    !log.match(/http:\/\/127\.0\.0\.1:\d+/) &&
    server.exitCode === null;
    i++
  )
    await delay(100);
  const base = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(base, "Isolated server did not announce a loopback port");
  const api = async (path, method = "GET", body = undefined) => {
    const res = await fetch(base + path, {
      method,
      redirect: "error",
      headers: {
        "content-type": "application/json",
        Authorization: `Basic ${Buffer.from(`opencode:${env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    assert(res.ok, `${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : undefined;
  };
  const spec = await api("/openapi.json");
  const fields = (path) =>
    spec.paths[path].post.requestBody.content["application/json"].schema
      .properties;
  const sessions = "/api/session";
  assert.match(fields(sessions).id.description, /retries are safe/);
  const prompt = fields(`${sessions}/{sessionID}/prompt`);
  assert.match(prompt.resume.description, /without starting the agent/);
  assert.match(prompt.id.description, /retries are safe/);
  const read = async (path) => (await api(path)).data;
  assert.deepEqual(await read(sessions), []);
  const id = (prefix) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
  const repository = "fixture/project";
  const issue = `github:${repository}#1`;
  const controller = {
    host: "opencode",
    service_id: base,
    session_id: id("ses"),
  };
  const projectID = run("git", "rev-parse", "HEAD").trim();
  const root = { id: controller.session_id, projectID, directory: cwd };
  const location = { directory: cwd };
  const metadata = {
    controller: root.id,
    repository,
    issue,
    route: "fixture-initial-route",
  };
  const owner = { id: id("ses"), location, metadata };
  const binding = { ...metadata, id: owner.id, directory: cwd, projectID };
  const path = `${sessions}/${owner.id}`;
  const checkRoot = async () =>
    verifyRoot(await read(`${sessions}/${root.id}`), root);
  const checkOwner = async () => verifyOwner(await read(path), binding);
  await api(sessions, "POST", { id: root.id, location });
  await checkRoot();

  const helper = fileURLToPath(
    new URL(
      "../skills/issue-batch-coordination/scripts/batch-ledger.mjs",
      import.meta.url,
    ),
  );
  const ledger = join(home, "ledger.json");
  const change = join(home, "change.json");
  writeFileSync(
    ledger,
    JSON.stringify({
      controller,
      repository,
      items: [{ source_issue_identifier: issue }],
    }),
  );
  const inspect = () =>
    JSON.parse(run(process.execPath, helper, "inspect", ledger));
  const apply = (actor = root.id, extra = {}) =>
    execFileSync(process.execPath, [helper, "apply", ledger, change], {
      cwd,
      env: { ...env, OPENCODE_SESSION_ID: actor, ...extra },
      stdio: "pipe",
      timeout: 5000,
    });
  const prepare = (set) =>
    writeFileSync(
      change,
      JSON.stringify({
        controller,
        digest: inspect().digest,
        items: [{ issue, set }],
      }),
    );
  const save = async (set) => {
    await checkRoot();
    prepare(set);
    apply();
  };
  prepare({ pending_effect: { kind: "create", owner } });
  const original = readFileSync(ledger);
  assert.throws(() => apply(owner.id), /Controller binding mismatch/);
  assert.throws(
    () => apply(root.id, { CODEX_THREAD_ID: "other" }),
    /Controller binding mismatch/,
  );
  assert.deepEqual(readFileSync(ledger), original);
  apply();
  assert.throws(() => apply(), /Ledger changed/);
  assert.equal((await read(sessions)).length, 1);
  console.log(
    "Controller read, synthetic actor checks, ledger apply and stale replay passed",
  );

  // Discard the creation response, recover from persisted intent and GET.
  await checkRoot();
  await api(sessions, "POST", owner);
  const item = () => JSON.parse(readFileSync(ledger, "utf8")).items[0];
  const pending = item().pending_effect.owner;
  assert.deepEqual(pending, owner);
  await checkOwner();
  // Deliberate replay only in the isolated test of V2 idempotence.
  assert.equal((await api(sessions, "POST", pending)).data.id, owner.id);
  assert.equal((await read(`${sessions}?parentID=null`)).length, 2);
  const observed = await read(path);
  verifyOwner(observed, binding);
  for (const mismatch of [
    { issue: "other" },
    { repository: "other" },
    { controller: owner.id },
    { projectID: "other" },
    { directory: home },
    { route: "stale" },
  ])
    assert.throws(
      () => verifyOwner(observed, { ...binding, ...mismatch }),
      /mismatch/,
    );
  const child = id("ses");
  await api(sessions, "POST", { id: child, parentID: root.id, metadata });
  const childRecord = await read(`${sessions}/${child}`);
  assert.equal(childRecord.parentID, root.id);
  assert.throws(
    () => verifyRoot(childRecord, { ...root, id: child }),
    /mismatch/,
  );
  assert.throws(
    () => verifyOwner(childRecord, { ...binding, id: child }),
    /mismatch/,
  );
  await save({
    owner_session_id: pending.id,
    owner_host_id: base,
    pending_effect: null,
  });
  console.log(
    "Lost create receipt recovered; one independent owner; child and assignment mismatches rejected",
  );

  const inbox = () => read(`${path}/inbox`);
  const sent = [];
  for (const text of ["fixture start", "fixture continuation"]) {
    await checkRoot();
    assert.equal(inspect().items[0].owner, owner.id);
    await checkOwner();
    const dispatch = { id: id("msg"), text, resume: false };
    await save({
      pending_effect: { kind: "delivery", owner: owner.id, dispatch },
    });
    await api(`${path}/prompt`, "POST", dispatch);
    const recovered = item().pending_effect;
    verifyQueued(await inbox(), recovered.owner, recovered.dispatch);
    const replay = await api(`${path}/prompt`, "POST", recovered.dispatch);
    assert.equal(replay.data.id, dispatch.id);
    sent.push(dispatch);
    const entries = await inbox();
    assert.equal(entries.length, sent.length);
    for (const message of sent) verifyQueued(entries, owner.id, message);
    assert.throws(() => verifyQueued([], owner.id, dispatch), /Unconfirmed/);
    assert.throws(
      () => verifyQueued([...entries, ...entries], owner.id, dispatch),
      /Unconfirmed/,
    );
    assert.throws(
      () => verifyQueued(entries, root.id, dispatch),
      /Unconfirmed/,
    );
    assert.throws(
      () => verifyQueued(entries, owner.id, { ...dispatch, text: "changed" }),
      /Unconfirmed/,
    );
    await save({ pending_effect: null, last_queued_message: dispatch.id });
  }
  console.log(
    "Two distinct inbox entries without owner activation; retries deduplicated",
  );
  // The fixture is abandoned. Cancel only the synthetic prompts created here;
  // this is never a recovery or archival operation on a user's queue.
  assert.equal((await inbox()).length, 2);
  for (const message of sent)
    await api(`${path}/inbox/${message.id}`, "DELETE");
  assert.deepEqual(await inbox(), []);
  await checkRoot();
  await checkOwner();
  assert.equal(item().pending_effect, null);
  await save({
    source_state: "CLOSED",
    fixture_disposition: "intentionally abandoned",
  });
  assert.equal(item().source_state, "CLOSED");
  await save({ pending_effect: { kind: "archive", owner: owner.id } });
  await checkOwner();
  await api(path, "PATCH", { archived: true });
  const archived = await read(path);
  verifyOwner(archived, binding, true);
  assert.throws(() => verifyOwner(archived, binding), /mismatch/);
  assert.equal(archived.tokens.input + archived.tokens.output, 0);
  await checkRoot();
  await save({
    pending_effect: null,
    archive_observed: archived.time.archived,
  });
  console.log(
    "Archive independently observed; controller still active; zero owner input/output tokens",
  );
} finally {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, "exit");
    stop();
    await exit;
  }
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
  console.log("Isolated service stopped and fixture removed");
}
