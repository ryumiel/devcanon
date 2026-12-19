import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const helper = fileURLToPath(
  new URL(
    "../../skills/issue-batch-coordination/scripts/batch-ledger.mjs",
    import.meta.url,
  ),
);
const issue = "github:example/project#1";
const dependent = "github:example/project#2";
let actor: string | undefined;
let session: string | undefined;
let directory: string;
let ledger: string;
function run(...args: string[]) {
  return JSON.parse(
    execFileSync(process.execPath, [helper, ...args], {
      env: {
        ...process.env,
        CODEX_THREAD_ID: actor,
        OPENCODE_SESSION_ID: session,
      },
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}
function input(name: string, value: unknown) {
  const file = join(directory, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
}
beforeEach(() => {
  actor = "controller";
  session = undefined;
  directory = mkdtempSync(join(tmpdir(), "batch-ledger-"));
  ledger = input("ledger.json", {
    repository: "example/project",
    controller: { thread_id: "controller", host: "local" },
    monitor: { mode: "github_push" },
    items: [
      {
        source_issue_identifier: issue,
        source_state: "OPEN",
        owner_host_id: "remote",
        publication: { head: "published" },
        pending_effect: { receipt: "unknown" },
      },
      {
        source_issue_identifier: dependent,
        wait_reason: "external_event",
        wait_detail: "predecessor",
      },
    ],
  });
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const root = {
  host: "opencode",
  session_id: "ses_root",
  service_id: "service-a",
};
function prepareOpenCode(
  controller: unknown = root,
  expected: unknown = root,
  owner = "ses_owner",
  set = {},
) {
  const saved = JSON.parse(readFileSync(ledger, "utf8"));
  saved.controller = controller;
  saved.items[0].owner_session_id = owner;
  input("ledger.json", saved);
  const { digest } = run("inspect", ledger);
  return input("change.json", {
    digest,
    controller: expected,
    items: [{ issue, set: { next_action: "reconcile", ...set } }],
  });
}

it("inspects without identity and applies once across OpenCode invocations", () => {
  actor = undefined;
  const change = prepareOpenCode();
  session = root.session_id;
  const result = run("apply", ledger, change);
  expect(result.controller).toEqual(root);
  expect(result.items[0]).toMatchObject({
    owner: "ses_owner",
    next: "reconcile",
  });
  const bytes = readFileSync(ledger, "utf8");
  expect(JSON.parse(bytes).items[0].pending_effect).toEqual({
    receipt: "unknown",
  });
  expect(() => run("apply", ledger, change)).toThrow(/Ledger changed/);
  expect(readFileSync(ledger, "utf8")).toBe(bytes);
  expect(run("inspect", ledger)).toEqual(result);
});

it.each([
  ["missing", undefined, undefined],
  ["child", "ses_child", undefined],
  ["owner", "ses_owner", undefined],
  ["Codex alone", undefined, root.session_id],
  ["both clients", root.session_id, "controller"],
  ["same ID on both clients", root.session_id, root.session_id],
] as const)("rejects %s as the OpenCode actor", (_, current, thread) => {
  session = current;
  actor = thread;
  const change = prepareOpenCode();
  const bytes = readFileSync(ledger);
  expect(() => run("apply", ledger, change)).toThrow(
    /Controller binding mismatch/,
  );
  expect(readFileSync(ledger)).toEqual(bytes);
});

it.each([
  ["unknown host", { ...root, host: "other" }, root],
  ["missing service", { host: root.host, session_id: root.session_id }, root],
  ["mixed ledger", { ...root, thread_id: "controller" }, root],
  ["mixed change", root, { ...root, thread_id: "controller" }],
  ["unqualified change", root, root.session_id],
  ["wrong service", root, { ...root, service_id: "service-b" }],
  ["wrong session", root, { ...root, session_id: "ses_owner" }],
  ["wrong host", root, { ...root, host: "codex" }],
] as const)(
  "refuses an OpenCode binding with %s",
  (_, controller, expected) => {
    session = root.session_id;
    actor = undefined;
    const change = prepareOpenCode(controller, expected);
    const bytes = readFileSync(ledger);
    expect(() => run("apply", ledger, change)).toThrow(
      /Controller binding mismatch/,
    );
    expect(readFileSync(ledger)).toEqual(bytes);
  },
);

it.each([
  { ...root, service_id: " " },
  { ...root, session_id: "controller" },
  { ...root, session_id: "ses_" },
  { ...root, session_id: "ses_root " },
] as const)("rejects malformed matching bindings: %j", (binding) => {
  actor = undefined;
  session = binding.session_id;
  const change = prepareOpenCode(binding, binding);
  const bytes = readFileSync(ledger);
  expect(() => run("apply", ledger, change)).toThrow(
    /Controller binding mismatch/,
  );
  expect(readFileSync(ledger)).toEqual(bytes);
});

it("rejects controller and owner overlap before and after a change", () => {
  actor = undefined;
  session = root.session_id;
  for (const [before, after] of [
    ["ses_owner", root.session_id],
    [root.session_id, "ses_owner"],
  ]) {
    const change = prepareOpenCode(root, root, before, {
      owner_session_id: after,
    });
    const bytes = readFileSync(ledger);
    expect(() => run("apply", ledger, change)).toThrow(
      /cannot be a batch owner/,
    );
    expect(readFileSync(ledger)).toEqual(bytes);
  }
});

it("refuses mixed identity even with a matching legacy Codex thread", () => {
  const controller = { host: "local", thread_id: actor };
  session = root.session_id;
  for (const binding of [controller, { ...controller, session_id: session }]) {
    const change = prepareOpenCode(binding, actor);
    const bytes = readFileSync(ledger);
    expect(() => run("apply", ledger, change)).toThrow(
      /Controller binding mismatch/,
    );
    expect(readFileSync(ledger)).toEqual(bytes);
    session = undefined;
  }
});

it("commits related decisions together and rejects an old observation without overwriting evidence", () => {
  const { digest } = run("inspect", ledger);
  const change = input("change.json", {
    digest,
    controller: "controller",
    items: [
      { issue, set: { pr_identifier: 3, source_state: "closed" } },
      {
        issue: dependent,
        unset: ["wait_reason", "wait_detail"],
        set: { next_action: "dispatch" },
      },
    ],
  });
  actor = "different-chat";
  expect(() => run("apply", ledger, change)).toThrow(
    /Controller binding mismatch/,
  );
  expect(run("inspect", ledger).digest).toBe(digest);
  actor = "controller";
  const result = run("apply", ledger, change);
  expect(result.items[1]).toMatchObject({ wait: null, next: "dispatch" });
  const saved = JSON.parse(readFileSync(ledger, "utf8"));
  expect(saved.items[0]).toMatchObject({
    source_state: "CLOSED",
    pr_identifier: "github:example/project#3",
    publication: { head: "published" },
    pending_effect: { receipt: "unknown" },
  });
  expect(() => run("apply", ledger, change)).toThrow();
  expect(run("inspect", ledger).digest).toBe(result.digest);
});

it("leaves the original bytes intact on invalid later rows and competing or interrupted writers", () => {
  const { digest } = run("inspect", ledger);
  const change = input("change.json", {
    digest,
    controller: "controller",
    items: [
      { issue, set: { next_action: "tested" } },
      { issue: dependent, set: { wait_reason: "unknown" } },
    ],
  });
  expect(() => run("apply", ledger, change)).toThrow();
  expect(run("inspect", ledger).digest).toBe(digest);
  writeFileSync(`${ledger}.lock`, "");
  expect(() => run("apply", ledger, change)).toThrow();
  expect(run("inspect", ledger).digest).toBe(digest);
});

it("checks the saved routing snapshot without correcting or delivering it", () => {
  const repository = "example/project";
  actor = "00000000-0000-4000-8000-000000000001";
  const owner = "00000000-0000-4000-8000-000000000002";
  const config = input("relay.json", {
    repository,
    repository_id: 1,
    base_branch: "main",
    coordinator_thread: actor,
    ci_workflow_id: 42,
    connector_id: 8,
    connector_login: "bot",
  });
  const saved = JSON.parse(readFileSync(ledger, "utf8"));
  saved.controller.thread_id = actor;
  Object.assign(saved.items[0], {
    owner_host_id: "local",
    owner_thread_id: owner,
    branch_name: "topic",
    pr_identifier: 3,
    wait_reason: "external_event",
  });
  const link = { number: 1, repository: { nameWithOwner: repository } };
  const pull = {
    number: 3,
    repository: { nameWithOwner: repository, databaseId: 1 },
    state: "OPEN",
    headRefOid: "a".repeat(40),
    headRefName: "topic",
    baseRefName: "main",
    headRepository: link.repository,
    closingIssuesReferences: {
      nodes: [link],
      pageInfo: { hasNextPage: false },
    },
  };
  const check = (event = "ci", changes = {}) =>
    run(
      "binding",
      ledger,
      config,
      input("facts.json", { issue, event, pull: { ...pull, ...changes } }),
    );
  input("ledger.json", saved);
  const { digest } = run("inspect", ledger);
  expect(check()).toMatchObject({
    digest,
    status: "ineligible",
    reason: "pr_identifier_mismatch",
  });
  expect(run("inspect", ledger).digest).toBe(digest);
  run(
    "apply",
    ledger,
    input("change.json", {
      digest,
      controller: actor,
      items: [{ issue, set: { pr_identifier: 3 } }],
    }),
  );
  expect(check()).toMatchObject({
    status: "eligible",
    recipient: owner,
    head: pull.headRefOid,
    number: 3,
  });
  expect(check("review", { state: "MERGED" }).status).toBe("ineligible");
  expect(check("ci", { headRefOid: null }).status).toBe("unknown");
  expect(check("ci", { repository: null })).toMatchObject({
    status: "unknown",
    number: 3,
    head: pull.headRefOid,
  });
  for (const target of [
    { nameWithOwner: "other/repo", databaseId: 1 },
    { nameWithOwner: repository, databaseId: 99 },
  ]) {
    expect(check("ci", { repository: target }).reason).toBe(
      "repository_mismatch",
    );
  }
  expect(check("ci", { headRefName: "elsewhere" }).reason).toBe(
    "branch_mismatch",
  );
  saved.items[0].owner_host_id = "remote";
  saved.items[0].pr_identifier = "github:example/project#3";
  input("ledger.json", saved);
  expect(check().reason).toBe("unsupported_owner_host");
  saved.items[0].owner_host_id = "local";
  input("ledger.json", saved);
  expect(
    check("ci", { headRepository: { nameWithOwner: "other/repo" } }).status,
  ).toBe("ineligible");
  const refs = (nodes: unknown[], hasNextPage = false) => ({
    closingIssuesReferences: { nodes, pageInfo: { hasNextPage } },
  });
  expect(check("ci", refs([link], true)).status).toBe("unknown");
  expect(check("ci", refs([link, { ...link, number: 2 }])).status).toBe(
    "ineligible",
  );
  saved.items[0].pr_identifier = undefined;
  input("ledger.json", saved);
  expect(check("review").status).toBe("eligible");
  expect(check("review", refs([])).status).toBe("ineligible");
  saved.items[0].wait_reason = "user_confirmation";
  input("ledger.json", saved);
  expect(check().reason).toBe("wait_ineligible");
  expect(check("opened", refs([]))).toMatchObject({
    status: "eligible",
    recipient: actor,
  });
  expect(
    check(
      "opened",
      refs([{ number: 2, repository: { nameWithOwner: "other/repo" } }]),
    ).status,
  ).toBe("ineligible");
  expect(check("closed", { state: "MERGED" }).status).toBe("eligible");
  for (const file of [ledger, config]) {
    const original = readFileSync(file, "utf8");
    writeFileSync(file, `\uFEFF${original}`);
    expect(() => check("review")).toThrow(/UTF-8 BOM/);
    expect(run("inspect", ledger).items).toHaveLength(2);
    writeFileSync(file, original);
  }
});

it("distinguishes uncovered workflows and an unknown required set at registration", () => {
  const config = input("config.json", {
    repository: "example/project",
    base_branch: "main",
    coordinator_thread: "controller",
    ci_workflow_id: 42,
  });
  const project = (required_workflow_ids: number[] | null) =>
    run(
      "coverage",
      ledger,
      config,
      input("facts.json", { issue, base: "stacked", required_workflow_ids }),
    );
  expect(project([42, 43])).toEqual({
    base_matches: false,
    local_owner: false,
    required_workflow_ids_outside_monitor: [43],
  });
  expect(project(null).required_workflow_ids_outside_monitor).toBeNull();
  const saved = JSON.parse(readFileSync(ledger, "utf8"));
  saved.items[0].owner_host_id = "local";
  saved.items[0].owner_thread_id = "malformed";
  writeFileSync(ledger, JSON.stringify(saved));
  expect(project([]).local_owner).toBe(false);
  saved.items[0].owner_thread_id = "12345678-1234-1234-1234-123456789abc";
  writeFileSync(ledger, JSON.stringify(saved));
  expect(project([]).local_owner).toBe(true);
  saved.monitor.mode = "disabled";
  writeFileSync(ledger, JSON.stringify(saved));
  expect(() => project([])).toThrow(/Relay binding mismatch/);
});

it("runs through the linked skill installation", () => {
  const scripts = join(directory, "installed-scripts");
  symlinkSync(
    dirname(helper),
    scripts,
    process.platform === "win32" ? "junction" : "dir",
  );
  const linked = join(scripts, "batch-ledger.mjs");
  const help = execFileSync(process.execPath, [linked, "--help"], {
    encoding: "utf8",
  });
  expect(help).toBe(
    readFileSync(
      join(dirname(helper), "../references/batch-ledger-usage.md"),
      "utf8",
    ),
  );
  const view = execFileSync(process.execPath, [linked, "inspect", ledger], {
    encoding: "utf8",
  });
  expect(JSON.parse(view).items).toHaveLength(2);
});

it("explains the exact merge wait without altering ledger bytes or releasing product acceptance", () => {
  const pr = "https://github.com/example/project/pull/3";
  const commit = "a".repeat(40);
  const saved = JSON.parse(readFileSync(ledger, "utf8"));
  Object.assign(saved.items[0], {
    pr_url: pr,
    closeout: { merge: { pr, commit } },
  });
  saved.items[1].wait_detail = { kind: "pr_merge", predecessor: issue, pr };
  saved.items.push({
    source_issue_identifier: "github:example/project#4",
    dependencies: [issue],
    wait_reason: "external_event",
    wait_detail: "await product acceptance",
  });
  const original = JSON.stringify(saved, null, 4);
  writeFileSync(ledger, original);
  const { items } = run("inspect", ledger);
  expect(items[1]).toMatchObject({
    wait: "external_event",
    merge_wait: { state: "recorded_merge", predecessor: issue, pr, commit },
  });
  expect(items[2]).not.toHaveProperty("merge_wait");
  expect(readFileSync(ledger, "utf8")).toBe(original);
  saved.items[0].closeout.merge.pr = `${pr}0`;
  saved.items[0].source_state = "CLOSED";
  writeFileSync(ledger, JSON.stringify(saved));
  expect(run("inspect", ledger).items[1].merge_wait.state).toBe(
    "insufficient_evidence",
  );
  saved.items[0].closeout.merge.pr = pr;
  saved.items[0].closeout.merge.commit = "short";
  writeFileSync(ledger, JSON.stringify(saved));
  expect(run("inspect", ledger).items[1].merge_wait.reason).toBe(
    "missing_merge_commit",
  );
  saved.items.push(saved.items[0]);
  writeFileSync(ledger, JSON.stringify(saved));
  expect(run("inspect", ledger).items[1].merge_wait.reason).toBe(
    "missing_or_ambiguous_predecessor",
  );
});
