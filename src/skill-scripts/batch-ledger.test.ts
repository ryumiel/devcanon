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
let actor: string;
let directory: string;
let ledger: string;
function run(...args: string[]) {
  return JSON.parse(
    execFileSync(process.execPath, [helper, ...args], {
      env: { ...process.env, CODEX_THREAD_ID: actor },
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
