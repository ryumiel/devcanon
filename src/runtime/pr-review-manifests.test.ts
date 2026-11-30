import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  captureGitEnv,
  captureGitFixtures,
  makeCaptureWorkspace,
} from "../__test-helpers__/pr-review-capture-fixture.js";
import { PrReviewCommandHarness } from "../__test-helpers__/pr-review-command-harness.js";
import { createReviewEnvelope } from "../__test-helpers__/review-evidence.js";
import { runResolveBashCommand } from "./bash.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const fixtureModule = new URL(
    "../__test-helpers__/pr-review-capture-git.mjs",
    import.meta.url,
  ).href;
  const { createGitFixtureProcesses } = await import(fixtureModule);
  const fixture = createGitFixtureProcesses(actual);
  const { promisify } = await import("node:util");
  const execute = promisify(fixture.execFile);
  return {
    ...actual,
    ...fixture,
    execFile: Object.assign(fixture.execFile, {
      [promisify.custom]: async (
        command: string,
        args: string[],
        options?: { env?: NodeJS.ProcessEnv },
      ) => {
        const helper = args[0];
        if (
          command === "bash" &&
          helper &&
          (helper === sharedPlayReviewHelper || publishers.has(helper))
        ) {
          expect(args.slice(1)).toEqual(["validate-findings"]);
          expect(options?.env?.FINDINGS_FILE).toMatch(/-findings\.json$/u);
          expect(options?.env?.HEAD_SHA).toMatch(/^[a-f0-9]{40}$/u);
          return { stdout: "", stderr: "" };
        }
        if (command === "bash" && helper) {
          const scope = scopeHelpers.get(helper);
          if (scope) {
            expect(args).toHaveLength(2);
            expect(options?.env?.HEAD_SHA).toMatch(/^[a-f0-9]{40}$/u);
            if (args[1] === "validate-prior-threads") {
              expect(options?.env?.PRIOR_THREADS_FILE).toMatch(
                /-prior-threads\.json$/u,
              );
            } else {
              expect(args[1]).toBe("validate-scope-decision");
              expect(options?.env?.SCOPE_DECISION_FILE).toMatch(
                /-scope-decision\.json$/u,
              );
              if (scope.log)
                await appendFile(scope.log, "validate-scope-decision\n");
              if (scope.refuse) {
                throw Object.assign(new Error("scope authority refused"), {
                  stderr: "scope authority refused\n",
                });
              }
            }
            return { stdout: "", stderr: "" };
          }
        }
        return execute(command, args, options);
      },
    }),
    spawn: (
      command: string,
      args: string[],
      options?: { cwd?: string; env?: NodeJS.ProcessEnv },
    ) => {
      const behavior =
        command === "bash" ? publishers.get(args[0] ?? "") : undefined;
      if (behavior === undefined) return fixture.spawn(command, args, options);
      expect(args.slice(1)).toEqual(["publish-findings"]);
      return publisherProcess(behavior, options);
    },
  };
});

type PublisherBehavior =
  | "publish"
  | "interrupt"
  | "record-entry"
  | "noop"
  | "refuse-after-stdin";
const publishers = new Map<string, PublisherBehavior>();
const scopeHelpers = new Map<string, { log?: string; refuse?: boolean }>();

function publisherProcess(
  behavior: PublisherBehavior,
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
) {
  const stderr = Object.assign(new EventEmitter(), {
    setEncoding: () => stderr,
  });
  const stdin = Object.assign(new EventEmitter(), {
    end(input: Buffer) {
      void publish(input).catch((error: unknown) => child.emit("error", error));
    },
  });
  const child = Object.assign(new EventEmitter(), { stdin, stderr });

  async function publish(input: Buffer) {
    const env = options?.env;
    const cwd = options?.cwd;
    const target = env?.FINDINGS_FILE;
    expect(cwd).toBe(process.cwd());
    expect(env?.HEAD_SHA).toMatch(/^[a-f0-9]{40}$/u);
    expect(target).toMatch(/-findings\.json$/u);
    if (behavior === "refuse-after-stdin") {
      // Model separate stdin failure and terminal child events in that order.
      stdin.emit(
        "error",
        Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
      );
      await writeFile(env?.DELAYED_REFUSAL_MARKER ?? "", "closed\n");
      stderr.emit("data", "delayed publisher refusal\n");
      child.emit("close", 1);
      return;
    }
    if (behavior === "record-entry") {
      await writeFile(env?.DRIFT_FILE ?? "", "entered\n");
    }
    if (behavior !== "noop") {
      await writeFile(path.join(cwd ?? "", target ?? ""), input);
      if (env?.DRIFT_FILE) {
        await writeFile(
          env.DRIFT_FILE,
          "Changed after findings publication.\n",
        );
      }
    }
    if (behavior === "interrupt") {
      stderr.emit("data", "publisher interrupted after publication\n");
      child.emit("close", 143);
    } else {
      child.emit("close", 0);
    }
  }
  return child;
}

let useControlledGit = false;

const originalCwd = process.cwd();
const reviewArtifactsHelper = path.join(
  originalCwd,
  "skills/play-review/scripts/review-artifacts.sh",
);
const managedEnvKeys = [
  "REPOSITORY",
  "REVIEW_ANALYSIS_BINDING",
  "PROVIDER_BASE_SHA",
  "PR_NUMBER",
  "HEAD_SHA",
  "HANDOFF_FILE",
  "EXECUTION_WORKING_DIRECTORY",
  "BASE_REF",
  "HEAD_REF",
  "REVIEW_SCOPE_BASE_REF",
  "ACTIVE_DIFF_RANGE",
  "FULL_PR_DIFF_RANGE",
  "MODE",
  "LANGUAGE_HINTS_JSON",
  "FOLLOW_UP_STATE",
  "IS_FOLLOWUP_NARROW",
  "SCOPE_DECISION_FILE",
  "RESULT_FILE",
  "FINDINGS_FILE",
  "CONTEXT_FILE",
  "REVIEW_BODY_FILE",
  "RENDERED_PREVIEW_FILE",
  "PRIOR_THREADS_FILE",
  "PRESENTATION_STATUS",
  "PRESENTATION_NOTES",
  "PRIMARY_REPOSITORY_ROOT",
  "WORKTREE_PATH",
  "LEASE_FILE",
  "PR_REVIEW_DIR",
  "PLAY_REVIEW_HELPER",
  "DRIFT_FILE",
  "DELAYED_REFUSAL_MARKER",
  "DEVCANON_TEST_GIT_ROOT",
  "DEVCANON_TEST_GIT_WORKTREE",
  "DEVCANON_TEST_GIT_BRANCH",
  "DEVCANON_TEST_GIT_HEAD",
  "DEVCANON_TEST_GIT_BASE_TIP",
  "DEVCANON_TEST_GIT_CHANGED_FILE",
  "DEVCANON_TEST_GIT_PRELOAD",
  "DEVCANON_TEST_REAL_NODE",
  "BASH_ENV",
  "NODE_OPTIONS",
  "PATH",
] as const;
const commandHarness = new PrReviewCommandHarness({
  envKeys: managedEnvKeys,
  seed: "review",
});
let sharedPrReviewDir = "";
let sharedPlayReviewHelper = "";
let originalNodeOptions: string | undefined;

beforeAll(async () => {
  await commandHarness.setup();
  const helperRoot = path.join(commandHarness.suiteRoot, "h");
  commandHarness.assertOwnedPath(
    path.join(helperRoot, "pr-review", "scripts", "prior-thread-artifacts.sh"),
  );
  sharedPrReviewDir = await writePrReviewHelper(helperRoot);
  sharedPlayReviewHelper = await writeExecutable(
    path.join(helperRoot, "play-review-helper.sh"),
    ["#!/usr/bin/env bash", "set -euo pipefail", "exit 0", ""].join("\n"),
  );
});

beforeEach(() => {
  originalNodeOptions = process.env.NODE_OPTIONS;
  commandHarness.beginTest();
});

type RuntimeCommandOutcome =
  | { exitCode: 0; stdout: string; stderr: string }
  | { exitCode: 1; stdout: string; stderr: string };

interface ManifestWorkspace {
  tempRoot: string;
  primary: string;
  worktree: string;
  physicalPrimary: string;
  physicalWorktree: string;
  prReviewDir: string;
  playReviewHelper: string;
  baseSha: string;
  headSha: string;
  resultFile: string;
  leaseFile: string;
  resultSha256: string;
  worktreeDigest: string;
  findingsFile: string;
  reviewBodyFile: string;
  providerScopeEvidenceFile: string;
}

afterEach(async () => {
  useControlledGit = false;
  publishers.clear();
  for (const [helper, scope] of scopeHelpers) {
    if (scope.log) scopeHelpers.delete(helper);
  }
  await commandHarness.endTest();
  vi.doUnmock("node:fs/promises");
  vi.doUnmock("./pr-review-leases.js");
  vi.doUnmock("./pr-review-result-validation.js");
  vi.resetModules();
  expect(process.env.NODE_OPTIONS).toBe(originalNodeOptions);
});

afterAll(async () => {
  await commandHarness.dispose();
});

describe("current independent analysis result", () => {
  it.each([
    { label: "passing", findings: [], verdict: "passing", incomplete: false },
    {
      label: "blocking",
      findings: [auditFinding("F1", "Finding")],
      verdict: "blocking",
      incomplete: false,
    },
    {
      label: "incomplete",
      findings: [],
      verdict: "incomplete",
      incomplete: true,
    },
  ])(
    "classifies a $label result from sealed custody",
    async ({ findings, verdict, incomplete }) => {
      const workspace = await makeManifestWorkspace(
        "analysis-current-",
        findings,
      );
      setSummaryEnv(workspace);
      process.chdir(workspace.worktree);
      await rm(path.join(workspace.primary, workspace.leaseFile));
      const { runPrReviewProviderScopeEvidenceCommand } = await import(
        "./review-artifacts.js"
      );
      const allocation = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      expect(allocation.exitCode, allocation.stderr).toBe(0);
      process.env.REVIEW_ANALYSIS_BINDING = allocation.stdout.trim();
      const root = JSON.parse(allocation.stdout).resource as string;
      const leaf = (file: string) => `${root}/${path.posix.basename(file)}`;
      const scope = `.ephemeral/topic-${workspace.headSha}-scope-decision.json`;
      const handoff = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
      const preview = `.ephemeral/topic-${workspace.headSha}-review-preview.md`;
      for (const file of [
        workspace.findingsFile,
        workspace.reviewBodyFile,
        preview,
        workspace.providerScopeEvidenceFile,
      ]) {
        await writeFile(
          path.join(workspace.worktree, leaf(file)),
          await readFile(path.join(workspace.worktree, file)),
        );
      }
      if (incomplete) {
        const file = path.join(
          workspace.worktree,
          leaf(workspace.findingsFile),
        );
        const envelope = JSON.parse(await readFile(file, "utf8"));
        envelope.incomplete_review_routes = [
          { route: "independent-review", disposition: "NEEDS_CONTEXT" },
        ];
        await writeFile(file, JSON.stringify(envelope));
      }
      const relocate = async (file: string) =>
        JSON.parse(
          (
            await readFile(path.join(workspace.worktree, file), "utf8")
          ).replaceAll(".ephemeral/", `${root}/`),
        );
      const scopeData = await relocate(scope);
      await writeJson(workspace.worktree, leaf(scope), scopeData);
      const handoffData = await relocate(handoff);
      await writeJson(workspace.worktree, leaf(handoff), handoffData);
      const result = await relocate(workspace.resultFile);
      result.digests.findings_sha256 = await sha256File(
        path.join(workspace.worktree, leaf(workspace.findingsFile)),
      );
      result.digests.scope_decision_sha256 = await sha256File(
        path.join(workspace.worktree, leaf(scope)),
      );
      result.digests.handoff_sha256 = await sha256File(
        path.join(workspace.worktree, leaf(handoff)),
      );
      await writeJson(workspace.worktree, leaf(workspace.resultFile), result);
      const sealed = await runPrReviewProviderScopeEvidenceCommand([
        "seal-analysis",
      ]);
      expect(sealed.exitCode, sealed.stderr).toBe(0);
      Object.assign(process.env, {
        REVIEW_ANALYSIS_BINDING: sealed.stdout.trim(),
        RESULT_FILE: leaf(workspace.resultFile),
        PROVIDER_BASE_SHA: workspace.baseSha,
        REVIEW_SCOPE_BASE_REF: workspace.baseSha,
        ACTIVE_DIFF_RANGE: `${workspace.baseSha}..${workspace.headSha}`,
      });
      const current = await runManifestCommand(["read-result-for-analysis"]);
      expect(current.exitCode, current.stderr).toBe(0);
      expect(JSON.parse(current.stdout)).toMatchObject({
        complete: !incomplete,
        verdict,
      });
      process.env.PROVIDER_BASE_SHA = "a".repeat(40);
      expect(
        (await runManifestCommand(["read-result-for-analysis"])).exitCode,
      ).toBe(1);
    },
  );
});

// Historical consumption owns coverage evidence; terminal completion remains wrapper policy.
describe("pr-review historical baseline consumption", () => {
  it("reads a relocated local docs finding after a repair without current publication authority", async () => {
    const workspace = await makeManifestWorkspace("baseline-", [
      {
        ...auditFinding("F1", "Documentation blocker"),
        category: "Documentation",
        body: String(auditFinding("F1", "Documentation blocker").body).replace(
          "| Tests",
          "| Documentation",
        ),
      },
    ]);
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const result = JSON.parse(await readFile(workspace.resultFile, "utf8"));
    result.presentation = { notes: "finalization failed" };
    result.approval = "historical approval must not escape";
    result.review_body_file = ".ephemeral/missing.md";
    const relocated = ".ephemeral/retained-local-review.json";
    await writeFile(relocated, JSON.stringify(result));
    await writeFile("README.md", "Documentation repair\n");
    await commandHarness.run("git", ["add", "README.md"]);
    await commandHarness.run("git", ["commit", "-m", "docs repair"]);
    const repairedHead = (
      await commandHarness.run("git", ["rev-parse", "HEAD"])
    ).stdout.trim();
    process.env.RESULT_FILE = relocated;
    Reflect.deleteProperty(process.env, "HEAD_SHA");

    const outcome = await runManifestCommand(["read-result-for-baseline"]);
    expect(outcome.exitCode, outcome.stderr).toBe(0);
    const evidence = JSON.parse(outcome.stdout);
    expect(evidence.review_head_sha).toBe(workspace.headSha);
    expect(evidence.findings.findings[0]).toMatchObject({
      category: "Documentation",
      id: "F1",
    });
    expect(evidence).not.toHaveProperty("approval");
    expect(evidence).not.toHaveProperty("presentation");
    expect(await readFile(relocated, "utf8")).toBe(JSON.stringify(result));
    await expect(
      commandHarness.run("git", [
        "merge-base",
        "--is-ancestor",
        evidence.review_head_sha,
        repairedHead,
      ]),
    ).resolves.toMatchObject({ stdout: "" });
    expect(
      (
        await commandHarness.run("git", [
          "diff",
          "--name-only",
          `${evidence.review_head_sha}..${repairedHead}`,
        ])
      ).stdout.trim(),
    ).toBe("README.md");
    process.env.HEAD_SHA = repairedHead;
    const preview = await runManifestCommand(["read-result-for-preview"]);
    expect(preview.exitCode).toBe(1);
  });

  it.each([
    ["repository", "result repository mismatch"],
    ["pr", "result PR number mismatch"],
    ["commit", "reviewed commit unavailable"],
    ["findings-missing", "findings file missing"],
    ["findings-digest", "findings digest mismatch"],
    ["scope-digest", "scope decision digest mismatch"],
    ["incomplete", "incomplete review routes"],
    ["findings-head", "findings review head mismatch"],
    ["symlink", "must not be a symlink"],
  ])(
    "refuses historical %s evidence without writes",
    async (dimension, diagnostic) => {
      const workspace = await makeManifestWorkspace(
        "baseline-invalid-",
        dimension === "incomplete" ? [] : undefined,
      );
      setSummaryEnv(workspace);
      process.chdir(workspace.worktree);
      const result = JSON.parse(await readFile(workspace.resultFile, "utf8"));
      if (dimension === "repository") process.env.REPOSITORY = "other/repo";
      if (dimension === "pr") process.env.PR_NUMBER = "433";
      if (dimension === "commit") result.review_head_sha = "f".repeat(40);
      if (dimension === "findings-missing") await rm(workspace.findingsFile);
      if (dimension === "findings-digest")
        await writeFile(
          workspace.findingsFile,
          `${await readFile(workspace.findingsFile, "utf8")}\n`,
        );
      if (dimension === "scope-digest") {
        const scopeFile = result.artifacts.scope_decision_file;
        await writeFile(scopeFile, `${await readFile(scopeFile, "utf8")}\n`);
      }
      if (dimension === "incomplete" || dimension === "findings-head") {
        const findings = JSON.parse(
          await readFile(workspace.findingsFile, "utf8"),
        );
        if (dimension === "incomplete")
          findings.incomplete_review_routes = [
            { route: "independent-review", disposition: "FAILED" },
          ];
        else findings.review_head_sha = "f".repeat(40);
        await writeJson(workspace.worktree, workspace.findingsFile, findings);
        result.digests.findings_sha256 = await sha256File(
          workspace.findingsFile,
        );
      }
      if (dimension === "symlink") {
        const link = ".ephemeral/linked.json";
        await symlink(path.basename(workspace.resultFile), link);
        process.env.RESULT_FILE = link;
      }
      await writeJson(workspace.worktree, workspace.resultFile, result);
      const before = await readFile(workspace.resultFile, "utf8");
      const outcome = await runManifestCommand(["read-result-for-baseline"]);
      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(diagnostic);
      expect(await readFile(workspace.resultFile, "utf8")).toBe(before);
    },
  );
});

describe("pr-review manifest handoff validation", () => {
  beforeEach(() => {
    useControlledGit = true;
  });

  it.each([
    {
      name: "canonical evidence",
      mutate: async () => undefined,
      exitCode: 0,
      stderr: "",
    },
    {
      name: "unsupported mode",
      mutate: async (workspace: ManifestWorkspace, handoffFile: string) => {
        const handoff = JSON.parse(
          await readFile(path.join(workspace.worktree, handoffFile), "utf8"),
        ) as Record<string, unknown>;
        handoff.mode = "unsupported";
        await writeJson(workspace.worktree, handoffFile, handoff);
      },
      exitCode: 1,
      stderr: "handoff schema mismatch",
    },
    {
      name: "extra key",
      mutate: async (workspace: ManifestWorkspace, handoffFile: string) => {
        const handoff = JSON.parse(
          await readFile(path.join(workspace.worktree, handoffFile), "utf8"),
        ) as Record<string, unknown>;
        handoff.untrusted = true;
        await writeJson(workspace.worktree, handoffFile, handoff);
      },
      exitCode: 1,
      stderr: "handoff schema mismatch",
    },
    {
      name: "wrong repository",
      mutate: async (workspace: ManifestWorkspace, handoffFile: string) => {
        const handoff = JSON.parse(
          await readFile(path.join(workspace.worktree, handoffFile), "utf8"),
        ) as Record<string, unknown>;
        handoff.repository = "other/repo";
        await writeJson(workspace.worktree, handoffFile, handoff);
      },
      exitCode: 1,
      stderr: "handoff repository mismatch",
    },
    {
      name: "wrong review head",
      mutate: async (workspace: ManifestWorkspace, handoffFile: string) => {
        const handoff = JSON.parse(
          await readFile(path.join(workspace.worktree, handoffFile), "utf8"),
        ) as Record<string, unknown>;
        handoff.review_head_sha = "a".repeat(40);
        await writeJson(workspace.worktree, handoffFile, handoff);
      },
      exitCode: 1,
      stderr: "review head mismatch",
    },
    {
      name: "provider evidence digest drift",
      mutate: async (workspace: ManifestWorkspace) => {
        const evidenceFile = path.join(
          workspace.worktree,
          workspace.providerScopeEvidenceFile,
        );
        await writeFile(
          evidenceFile,
          `${await readFile(evidenceFile, "utf8")}\n`,
        );
      },
      exitCode: 1,
      stderr: "provider scope evidence digest mismatch",
    },
  ])("accepts or rejects $name", async ({ mutate, exitCode, stderr }) => {
    const workspace = await makeManifestWorkspace("pr-review-handoff-");
    const handoffFile = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
    setSummaryEnv(workspace);
    process.env.HANDOFF_FILE = handoffFile;
    process.chdir(workspace.worktree);
    await mutate(workspace, handoffFile);

    const outcome = await runManifestCommand(["validate-handoff"]);

    expect(outcome.exitCode).toBe(exitCode);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain(stderr);
  });

  it("retains helper-backed scope authority after shared validation", async () => {
    const workspace = await makeManifestWorkspace("pr-review-handoff-scope-");
    const handoffFile = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
    const scopeValidationLog = path.join(
      workspace.tempRoot,
      "scope-validation.log",
    );
    setSummaryEnv(workspace);
    process.env.HANDOFF_FILE = handoffFile;
    process.env.PR_REVIEW_DIR = await writeCountingPrReviewHelper(
      workspace.tempRoot,
      scopeValidationLog,
    );
    process.chdir(workspace.worktree);

    await expect(runManifestCommand(["validate-handoff"])).resolves.toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\n",
    );
  });

  it.each([undefined, "initial"])(
    "writes the fixed publication mode with ambient MODE=%s",
    async (mode) => {
      const workspace = await makeManifestWorkspace("pr-review-handoff-mode-");
      const handoffFile = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
      setSummaryEnv(workspace);
      Object.assign(process.env, {
        EXECUTION_WORKING_DIRECTORY: workspace.physicalWorktree,
        BASE_REF: "main",
        HEAD_REF: "topic",
        REVIEW_SCOPE_BASE_REF: workspace.baseSha,
        ACTIVE_DIFF_RANGE: `${workspace.baseSha}..${workspace.headSha}`,
        FULL_PR_DIFF_RANGE: `${workspace.baseSha}..${workspace.headSha}`,
        LANGUAGE_HINTS_JSON: "[]",
        FOLLOW_UP_STATE: "initial",
        IS_FOLLOWUP_NARROW: "false",
        SCOPE_DECISION_FILE: `.ephemeral/topic-${workspace.headSha}-scope-decision.json`,
      });
      if (mode === undefined) Reflect.deleteProperty(process.env, "MODE");
      else process.env.MODE = mode;
      process.chdir(workspace.worktree);
      await rm(handoffFile);

      const outcome = await runManifestCommand(["write-handoff"]);

      expect(outcome.exitCode, outcome.stderr).toBe(0);
      expect(outcome.stdout).toBe(`${handoffFile}\n`);
      const handoff = JSON.parse(await readFile(handoffFile, "utf8"));
      expect(handoff.mode).toBe("github-post");
      expect(handoff.follow_up.state).toBe("initial");
      process.env.HANDOFF_FILE = handoffFile;
      await expect(runManifestCommand(["validate-handoff"])).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    },
  );

  it("does not write a handoff when retained scope authority refuses it", async () => {
    const workspace = await makeManifestWorkspace("pr-review-handoff-refuse-");
    const handoffFile = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
    const scopeValidationLog = path.join(
      workspace.tempRoot,
      "scope-validation.log",
    );
    const scopeFile = `.ephemeral/topic-${workspace.headSha}-scope-decision.json`;
    const handoffPath = path.join(workspace.worktree, handoffFile);
    const before = await readFile(handoffPath, "utf8");
    setSummaryEnv(workspace);
    Object.assign(process.env, {
      EXECUTION_WORKING_DIRECTORY: workspace.physicalWorktree,
      BASE_REF: "main",
      HEAD_REF: "topic",
      REVIEW_SCOPE_BASE_REF: workspace.baseSha,
      ACTIVE_DIFF_RANGE: `${workspace.baseSha}..${workspace.headSha}`,
      FULL_PR_DIFF_RANGE: `${workspace.baseSha}..${workspace.headSha}`,
      LANGUAGE_HINTS_JSON: "[]",
      FOLLOW_UP_STATE: "initial",
      IS_FOLLOWUP_NARROW: "false",
      SCOPE_DECISION_FILE: scopeFile,
    });
    process.env.PR_REVIEW_DIR = await writeCountingPrReviewHelper(
      workspace.tempRoot,
      scopeValidationLog,
      true,
    );
    process.chdir(workspace.worktree);

    await expect(runManifestCommand(["write-handoff"])).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "scope authority refused\n",
    });
    await expect(readFile(handoffPath, "utf8")).resolves.toBe(before);
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\n",
    );
  });
});

describe("pr-review Phase 5 audit summary renderer", () => {
  beforeEach(() => {
    useControlledGit = true;
  });
  // Lease usage owns UTC grammar; this consumer previously refused fractional
  // read-status timestamps independently of runtime lease validation.
  it("accepts fractional lease audit timestamps without weakening exact freshness", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-summary-fractions-",
    );
    setSummaryEnv(workspace);
    const timestamp = "2026-10-06T00:00:00.1234567Z";
    vi.doMock("./pr-review-leases.js", () => ({
      runPrReviewLeasesCommand: vi.fn(async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          ...validStatus(workspace),
          result_validated_at: timestamp,
          lease_updated_at: timestamp,
          presented_at: timestamp,
        }),
        stderr: "",
      })),
    }));
    try {
      const result = await runManifestCommand(["render-phase5-audit-summary"]);
      expect(result.exitCode, result.stderr).toBe(0);
    } finally {
      vi.doUnmock("./pr-review-leases.js");
      vi.resetModules();
    }
  });

  it("refuses extraneous arguments before reading a result preview", async () => {
    const outcome = await runManifestCommand([
      "read-result-for-preview",
      "unexpected",
    ]);

    expect(outcome).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "read-result-for-preview does not accept arguments\n",
    });
  });

  it("reads a result-owned preview with the exact stable schema and nullable paths", async () => {
    const workspace = await makeManifestWorkspace("pr-review-result-preview-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const result = JSON.parse(
      await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      ),
    ) as {
      digests: Record<string, unknown>;
    };
    await writeJson(workspace.worktree, workspace.resultFile, {
      ...result,
      review_body_file: null,
      digests: { ...result.digests, review_body_sha256: null },
    });

    const outcome = await runManifestCommand(["read-result-for-preview"]);

    expect(outcome.exitCode, outcome.stderr).toBe(0);
    expect(outcome.stderr).toBe("");
    expect(JSON.parse(outcome.stdout)).toEqual({
      schema: "pr-review/result-preview/v1",
      review_head_sha: workspace.headSha,
      handoff_file: `.ephemeral/pr-432-${workspace.headSha}-handoff.json`,
      head_ref: "topic",
      findings_file: workspace.findingsFile,
      review_body_file: null,
      scope_decision_file: `.ephemeral/topic-${workspace.headSha}-scope-decision.json`,
      prior_threads_file: null,
      rendered_preview_file: `.ephemeral/topic-${workspace.headSha}-review-preview.md`,
    });
    expect(Object.keys(JSON.parse(outcome.stdout))).toEqual([
      "schema",
      "review_head_sha",
      "handoff_file",
      "head_ref",
      "findings_file",
      "review_body_file",
      "scope_decision_file",
      "prior_threads_file",
      "rendered_preview_file",
    ]);
  });

  it("rejects stale result evidence before emitting a preview", async () => {
    const workspace = await makeManifestWorkspace("pr-review-stale-preview-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    await writeFile(
      path.join(workspace.worktree, workspace.reviewBodyFile),
      "Changed after validation.\n",
    );

    const outcome = await runManifestCommand(["read-result-for-preview"]);

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("review body digest mismatch");
  });

  it("projects the preview from validator-accepted result and handoff evidence", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-preview-evidence-",
    );
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const acceptedResult = JSON.parse(
      await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const acceptedHandoff = JSON.parse(
      await readFile(
        path.join(
          workspace.worktree,
          `.ephemeral/pr-432-${workspace.headSha}-handoff.json`,
        ),
        "utf8",
      ),
    ) as Record<string, unknown>;
    await writeJson(workspace.worktree, workspace.resultFile, {
      ...acceptedResult,
      findings_file: ".ephemeral/replaced-findings.json",
    });
    await writeJson(
      workspace.worktree,
      `.ephemeral/pr-432-${workspace.headSha}-handoff.json`,
      { ...acceptedHandoff, head_ref: "replaced-head" },
    );
    vi.doMock("./pr-review-result-validation.js", async (importOriginal) => ({
      ...(await importOriginal<
        typeof import("./pr-review-result-validation.js")
      >()),
      validatePrReviewResultCommandAuthority: vi.fn(async () => ({
        result: acceptedResult,
        handoff: acceptedHandoff,
      })),
    }));

    const outcome = await runManifestCommand(["read-result-for-preview"]);

    expect(outcome.exitCode, outcome.stderr).toBe(0);
    expect(JSON.parse(outcome.stdout)).toMatchObject({
      findings_file: workspace.findingsFile,
      head_ref: "topic",
    });
  });

  it("keeps POSIX single-letter roots as operational paths", async () => {
    const { toOperationalPathText } = await import("./pr-review-manifests.js");
    expect(toOperationalPathText("/c/repo")).toBe("/c/repo");
    expect(toOperationalPathText("/w/worktree")).toBe("/w/worktree");
    expect(toOperationalPathText("C:\\repo")).toBe("C:/repo");
  });

  it.each([
    { name: "zero findings", findings: [], carryForward: [] },
    {
      name: "one active finding",
      findings: [auditFinding("F1", "Finding")],
      carryForward: [],
    },
    {
      name: "multiple active and carry-forward findings",
      findings: [
        auditFinding("F1", "First finding"),
        auditFinding("F2", "Second finding"),
      ],
      carryForward: [auditFinding("CF1", "Carry-forward finding")],
    },
  ])(
    "renders dense mandatory audit families for $name without preview-owned identities",
    async ({ findings, carryForward }) => {
      const workspace = await makeManifestWorkspace(
        "pr-review-manifest-summary-",
        findings,
        carryForward,
      );
      setSummaryEnv(workspace);
      process.chdir(workspace.tempRoot);

      const result = await runManifestCommand(["render-phase5-audit-summary"]);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain("## Phase 5 Artifact Audit Summary");
      expect(result.stdout).toContain("### Review scope");
      expect(result.stdout).toContain("Repository and PR: `owner/repo#432`");
      expect(result.stdout).toContain("Base/head refs: `main` -> `topic`");
      expect(result.stdout).toContain(
        `Active diff range: \`${workspace.baseSha}..${workspace.headSha}\``,
      );
      expect(result.stdout).toContain(
        `Full PR diff range: \`${workspace.baseSha}..${workspace.headSha}\``,
      );
      expect(result.stdout).toContain("### Validated artifacts");
      expect(result.stdout).toContain(
        `Result manifest: \`${workspace.resultFile}\``,
      );
      expect(result.stdout).toContain(
        `Finding counts: \`${findings.length}\` active, \`${carryForward.length}\` carry-forward`,
      );
      expect(result.stdout).toContain(
        `Result artifacts: handoff \`.ephemeral/pr-432-${workspace.headSha}-handoff.json\`, scope \`.ephemeral/topic-${workspace.headSha}-scope-decision.json\`, prior threads \`none\`, review body \`${workspace.reviewBodyFile}\`, context \`none\`, rendered preview \`.ephemeral/topic-${workspace.headSha}-review-preview.md\``,
      );
      expect(result.stdout).toContain(
        `Validation status: result \`valid\`; findings validated \`true\`; scope validated \`true\`; lease result digest \`${workspace.resultSha256}\`; lease validated at \`2026-06-11T00:02:00Z\``,
      );
      expect(result.stdout).toContain("### Presentation and lifecycle");
      expect(result.stdout).toContain(
        "Presentation status: result `preview-current`; lease `preview-current`; presented at `2026-06-11T00:02:00Z`",
      );
      expect(result.stdout).toContain(
        `Lease/worktree status: lease \`gated\`; worktree \`${workspace.physicalWorktree}\`; digest \`${workspace.worktreeDigest}\`; exists \`true\`; registered \`true\`; dirty \`false\`; identity match \`true\``,
      );
      expect(result.stdout).toContain("### Cleanup");
      expect(result.stdout).toContain(
        "Cleanup note: lease-gated cleanup pending; cleanup not attempted in Phase 5.",
      );
      expect(result.stdout).not.toContain("Reviewed head SHA:");
      expect(result.stdout).not.toContain("Findings file:");
      expect(result.stdout).not.toContain(
        `Findings: \`${workspace.findingsFile}\``,
      );
    },
  );

  it("uses one fresh scope authority context per Phase 5 audit", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-summary-validation-reuse-",
    );
    const scopeValidationLog = path.join(
      workspace.tempRoot,
      "scope-validation.log",
    );
    setSummaryEnv(workspace);
    process.env.PR_REVIEW_DIR = await writeCountingPrReviewHelper(
      workspace.tempRoot,
      scopeValidationLog,
    );

    await expect(
      runManifestCommand(["render-phase5-audit-summary"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\n",
    );

    await expect(
      runManifestCommand(["render-phase5-audit-summary"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\nvalidate-scope-decision\n",
    );
  });

  it("uses WORKTREE_PATH for result artifacts and PRIMARY_REPOSITORY_ROOT for lease status", async () => {
    const workspace = await makeManifestWorkspace("pr-review-distinct-roots-");
    setSummaryEnv(workspace);
    process.chdir(workspace.tempRoot);

    const result = await runManifestCommand(["render-phase5-audit-summary"]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `worktree \`${workspace.physicalWorktree}\``,
    );
    await expect(
      readFile(path.join(workspace.primary, workspace.resultFile), "utf8"),
    ).rejects.toThrow();
  });

  it("does not mutate the lease file or result artifacts", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-summary-readonly-",
    );
    setSummaryEnv(workspace);
    const leasePath = path.join(workspace.primary, workspace.leaseFile);
    const resultPath = path.join(workspace.worktree, workspace.resultFile);
    const bodyPath = path.join(workspace.worktree, workspace.reviewBodyFile);
    const before = {
      lease: await readFile(leasePath, "utf8"),
      result: await readFile(resultPath, "utf8"),
      body: await readFile(bodyPath, "utf8"),
    };

    const result = await runManifestCommand(["render-phase5-audit-summary"]);

    expect(result.exitCode, result.stderr).toBe(0);
    await expect(readFile(leasePath, "utf8")).resolves.toBe(before.lease);
    await expect(readFile(resultPath, "utf8")).resolves.toBe(before.result);
    await expect(readFile(bodyPath, "utf8")).resolves.toBe(before.body);
  });

  it.each([
    {
      name: "non-json",
      stdout: () => "not json\n",
      expectStderr: "single JSON object",
    },
    {
      name: "missing-field",
      stdout: (workspace: ManifestWorkspace) => {
        const { presented_at: _presentedAt, ...status } =
          validStatus(workspace);
        return `${JSON.stringify(status)}\n`;
      },
      expectStderr: "schema mismatch",
    },
    {
      name: "unknown-field",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), can_remove: true })}\n`,
      expectStderr: "schema mismatch",
    },
    {
      name: "invalid-domain",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), lease_state: "reviewed" })}\n`,
      expectStderr: "lease state must be gated",
    },
    {
      name: "digest-mismatch",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), result_sha256: "0".repeat(64) })}\n`,
      expectStderr: "result digest mismatch",
    },
    {
      name: "stale-status",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), result_validated_at: "2026-06-11T00:01:00Z" })}\n`,
      expectStderr: "validation timestamp is stale",
    },
    {
      name: "malformed-calendar",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), presented_at: "2026-02-30T00:00:00Z" })}\n`,
      expectStderr: "timestamp mismatch",
    },
    {
      name: "equivalent-instant-different-string",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), result_validated_at: "2026-06-11T00:02:00.0Z" })}\n`,
      expectStderr: "validation timestamp is stale",
    },
    {
      name: "presentation-mismatch",
      stdout: (workspace: ManifestWorkspace) =>
        `${JSON.stringify({ ...validStatus(workspace), presentation_status: "edited" })}\n`,
      expectStderr: "presentation status mismatch",
    },
    {
      name: "status-diagnostic",
      stderr: "result manifest digest mismatch\n",
      expectStderr: "read-status failed",
    },
  ] satisfies Array<{
    name: string;
    stdout?: (workspace: ManifestWorkspace) => string;
    stderr?: string;
    expectStderr: string;
  }>)(
    "fails closed for malformed or inconsistent read-status output: $name",
    async (testCase) => {
      useControlledGit = true;
      const workspace = await makeManifestWorkspace(
        `pr-review-summary-${testCase.name}-`,
      );
      setSummaryEnv(workspace);
      const leasePath = path.join(workspace.primary, workspace.leaseFile);
      const resultPath = path.join(workspace.worktree, workspace.resultFile);
      const leaseBefore = await readFile(leasePath);
      const resultBefore = await readFile(resultPath);
      vi.doMock("./pr-review-leases.js", () => ({
        runPrReviewLeasesCommand: vi.fn(async () => ({
          exitCode: testCase.stderr === undefined ? 0 : 1,
          stdout: testCase.stdout?.(workspace) ?? "",
          stderr: testCase.stderr ?? "",
        })),
      }));

      try {
        const result = await runManifestCommand([
          "render-phase5-audit-summary",
        ]);

        expect(result.exitCode, testCase.name).toBe(1);
        expect(result.stdout, testCase.name).toBe("");
        expect(result.stderr, testCase.name).toContain(testCase.expectStderr);
        await expect(readFile(leasePath)).resolves.toEqual(leaseBefore);
        await expect(readFile(resultPath)).resolves.toEqual(resultBefore);
      } finally {
        vi.doUnmock("./pr-review-leases.js");
        vi.resetModules();
      }
    },
  );

  it("reports dirty-but-valid worktree status", async () => {
    const dirty = await makeManifestWorkspace("pr-review-summary-dirty-");
    await writeFile(path.join(dirty.worktree, "README.md"), "local changes\n");
    setSummaryEnv(dirty);
    const result = await runManifestCommand(["render-phase5-audit-summary"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("dirty `true`");
  });

  it.each([
    ["worktree_exists", "worktree does not exist"],
    ["worktree_registered", "worktree is not registered"],
    ["identity_match", "identity mismatch"],
  ] as const)("fails closed when %s is false", async (field, expected) => {
    const falseStatusWorkspace = await makeManifestWorkspace(
      "pr-review-summary-false-status-",
    );
    setSummaryEnv(falseStatusWorkspace);
    vi.resetModules();
    vi.doMock("./pr-review-leases.js", () => ({
      runPrReviewLeasesCommand: vi.fn(async () => ({
        exitCode: 0,
        stdout: `${JSON.stringify({ ...validStatus(falseStatusWorkspace), [field]: false })}\n`,
        stderr: "",
      })),
    }));

    try {
      const result = await runManifestCommand(["render-phase5-audit-summary"]);

      expect(result.exitCode, field).toBe(1);
      expect(result.stderr, field).toContain(expected);
    } finally {
      vi.doUnmock("./pr-review-leases.js");
      vi.resetModules();
    }
  });

  it("escapes backticks in dynamic audit summary code spans", async () => {
    const workspace = await makeManifestWorkspace("pr-review-summary-`ticks-");
    const resultPath = path.join(workspace.worktree, workspace.resultFile);
    const resultManifest = JSON.parse(
      await readFile(resultPath, "utf8"),
    ) as Record<string, unknown>;
    const artifacts = resultManifest.artifacts as Record<string, unknown>;
    const digests = resultManifest.digests as Record<string, unknown>;
    const handoffFile = artifacts.handoff_file as string;
    const handoffPath = path.join(workspace.worktree, handoffFile);
    const handoff = JSON.parse(await readFile(handoffPath, "utf8")) as Record<
      string,
      unknown
    >;
    await writeJson(workspace.worktree, handoffFile, {
      ...handoff,
      head_ref: "topic`review",
    });
    await writeJson(workspace.worktree, workspace.resultFile, {
      ...resultManifest,
      digests: {
        ...digests,
        handoff_sha256: await sha256File(handoffPath),
      },
    });
    const leasePath = path.join(workspace.primary, workspace.leaseFile);
    const lease = JSON.parse(await readFile(leasePath, "utf8")) as Record<
      string,
      unknown
    >;
    const validation = lease.validation as Record<string, unknown>;
    const resultValidation = validation.result_manifest as Record<
      string,
      unknown
    >;
    await writeJson(workspace.primary, workspace.leaseFile, {
      ...lease,
      head_ref: "topic`review",
      validation: {
        ...validation,
        result_manifest: {
          ...resultValidation,
          sha256: await sha256File(resultPath),
        },
      },
    });
    setSummaryEnv(workspace);

    const result = await runManifestCommand(["render-phase5-audit-summary"]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "Base/head refs: `main` -> `` topic`review ``",
    );
    expect(result.stdout).toContain(
      `worktree ${formatExpectedMarkdownCodeSpan(workspace.physicalWorktree)}`,
    );
  });

  it("uses only Phase 5-safe cleanup wording", async () => {
    const workspace = await makeManifestWorkspace("pr-review-cleanup-wording-");
    setSummaryEnv(workspace);

    const result = await runManifestCommand(["render-phase5-audit-summary"]);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("cleanup pending");
    expect(result.stdout).toContain("cleanup not attempted");
    expect(result.stdout).not.toMatch(
      /can remove|force remove|removed|cleanup complete/i,
    );
  });

  it.each([
    {
      name: "a forbidden approval field",
      change: () => ({ approval_state: "approved" }),
    },
    {
      name: "an unexpected field",
      change: () => ({ extra: true }),
    },
    {
      name: "a path escaping the artifact directory",
      change: () => ({ context_file: ".ephemeral/../escaped-context.md" }),
    },
    {
      name: "a digest for a null artifact path",
      change: (result: { digests: Record<string, unknown> }) => ({
        digests: { ...result.digests, context_sha256: "a".repeat(64) },
      }),
    },
  ])("rejects $name in a pr-review/result/v1", async ({ change }) => {
    const workspace = await makeManifestWorkspace("pr-review-result-shape-");
    setSummaryEnv(workspace);
    const resultPath = path.join(workspace.worktree, workspace.resultFile);
    const result = JSON.parse(await readFile(resultPath, "utf8")) as {
      digests: Record<string, unknown>;
    };
    await writeJson(workspace.worktree, workspace.resultFile, {
      ...result,
      ...change(result),
    });

    await expect(
      runManifestCommand(["render-phase5-audit-summary"]),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `result schema mismatch: ${workspace.resultFile}\n`,
    });
  });

  it("rejects provider evidence digest drift during Phase 5 result validation", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-provider-evidence-drift-",
    );
    setSummaryEnv(workspace);
    await writeJson(workspace.worktree, workspace.providerScopeEvidenceFile, {
      schema: "pr-review/provider-scope-evidence/v2",
      provider: "github",
      repository: "owner/repo",
      pr_number: 432,
      baseRefOid: workspace.baseSha,
      headRefOid: workspace.headSha,
      provider_pr_diff_base_sha: workspace.baseSha,
      local_review_head_sha: workspace.headSha,
      full_pr_diff_range: `${workspace.baseSha}..${workspace.headSha}`,
      evidence_complete: true,
      digest_provenance: {
        schema: "pr-review/digest-provenance/v1",
        provider_diff: "canonical-git-diff/v1",
        local_diff: "canonical-git-diff/v1",
        provider_patches: "canonical-git-diff/v1",
        local_patches: "canonical-git-diff/v1",
      },
      provider_files: [],
      local_files: [],
      provider_diff_sha256: "0".repeat(64),
      local_diff_sha256: "1".repeat(64),
    });

    const result = await runManifestCommand(["render-phase5-audit-summary"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("provider scope evidence digest mismatch");
  });

  it.each([
    {
      name: "repository",
      patch: { repository: "other/repo" },
      stderr: "provider evidence repository mismatch",
    },
    {
      name: "PR number",
      patch: { pr_number: 433 },
      stderr: "provider evidence PR number mismatch",
    },
    {
      name: "schema",
      patch: { schema: "pr-review/provider-scope-evidence/v1" },
      stderr: "provider evidence schema mismatch",
    },
    {
      name: "provider",
      patch: { provider: "gitlab" },
      stderr: "provider evidence provider must be github",
    },
    {
      name: "baseRefOid",
      patch: { baseRefOid: "main" },
      stderr: "provider evidence baseRefOid is malformed",
    },
    {
      name: "full range",
      patch: { full_pr_diff_range: `${"0".repeat(40)}..${"1".repeat(40)}` },
      stderr: "provider evidence full range mismatch",
    },
  ])(
    "rejects provider evidence $name mismatch during Phase 5 result validation",
    async ({ patch, stderr }) => {
      const workspace = await makeManifestWorkspace(
        "pr-review-provider-evidence-identity-",
      );
      setSummaryEnv(workspace);
      const evidence = JSON.parse(
        await readFile(
          path.join(workspace.worktree, workspace.providerScopeEvidenceFile),
          "utf8",
        ),
      ) as Record<string, unknown>;
      await writeJson(workspace.worktree, workspace.providerScopeEvidenceFile, {
        ...evidence,
        ...patch,
      });
      const providerScopeEvidenceSha256 = await sha256File(
        path.join(workspace.worktree, workspace.providerScopeEvidenceFile),
      );
      const scopeFile = `.ephemeral/topic-${workspace.headSha}-scope-decision.json`;
      const handoffFile = `.ephemeral/pr-432-${workspace.headSha}-handoff.json`;
      const scope = JSON.parse(
        await readFile(path.join(workspace.worktree, scopeFile), "utf8"),
      ) as Record<string, unknown>;
      await writeJson(workspace.worktree, scopeFile, {
        ...scope,
        artifacts: {
          ...(scope.artifacts as Record<string, unknown>),
          provider_scope_evidence_sha256: providerScopeEvidenceSha256,
        },
      });
      const scopeSha256 = await sha256File(
        path.join(workspace.worktree, scopeFile),
      );
      const handoff = JSON.parse(
        await readFile(path.join(workspace.worktree, handoffFile), "utf8"),
      ) as Record<string, unknown>;
      await writeJson(workspace.worktree, handoffFile, {
        ...handoff,
        artifacts: {
          ...(handoff.artifacts as Record<string, unknown>),
          provider_scope_evidence_sha256: providerScopeEvidenceSha256,
        },
      });
      const handoffSha256 = await sha256File(
        path.join(workspace.worktree, handoffFile),
      );
      const resultManifest = JSON.parse(
        await readFile(
          path.join(workspace.worktree, workspace.resultFile),
          "utf8",
        ),
      ) as Record<string, unknown>;
      await writeJson(workspace.worktree, workspace.resultFile, {
        ...resultManifest,
        digests: {
          ...(resultManifest.digests as Record<string, unknown>),
          handoff_sha256: handoffSha256,
          scope_decision_sha256: scopeSha256,
          provider_scope_evidence_sha256: providerScopeEvidenceSha256,
        },
      });
      const resultSha256 = await sha256File(
        path.join(workspace.worktree, workspace.resultFile),
      );
      const lease = JSON.parse(
        await readFile(
          path.join(workspace.primary, workspace.leaseFile),
          "utf8",
        ),
      ) as Record<string, unknown>;
      const validation = lease.validation as Record<string, unknown>;
      await writeJson(workspace.primary, workspace.leaseFile, {
        ...lease,
        validation: {
          ...validation,
          result_manifest: {
            ...(validation.result_manifest as Record<string, unknown>),
            sha256: resultSha256,
          },
        },
      });

      const result = await runManifestCommand(["render-phase5-audit-summary"]);

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(stderr);
    },
  );

  it("requires explicit provider evidence input for adapter scope validation", async () => {
    const cwd = await commandHarness.createScratchRoot();
    const headSha = "2".repeat(40);
    const helper = await writeExecutable(
      path.join(cwd, "pass-validator.sh"),
      ["#!/usr/bin/env bash", "set -euo pipefail", "exit 0", ""].join("\n"),
    );
    const adapter = path.join(
      originalCwd,
      "skills/pr-review/scripts/prior-thread-artifacts.sh",
    );
    const refuseGit = await writeExecutable(
      path.join(cwd, "refuse-git.sh"),
      'git() { printf "%s\\n" "Git must not run for missing provider input" >&2; return 1; }\n',
    );

    // Ambient bash.exe may be the Windows WSL launcher, not Git-for-Windows Bash.
    const bash = await runResolveBashCommand([]);
    expect(bash.exitCode, bash.stderr).toBe(0);
    await expect(
      commandHarness.run(
        bash.stdout.trim(),
        [adapter, "validate-scope-decision"],
        {
          cwd,
          env: {
            ...process.env,
            HEAD_SHA: headSha,
            BASE_REF: headSha,
            SCOPE_DECISION_FILE: `.ephemeral/main-${headSha}-scope-decision.json`,
            PLAY_VALIDATE_REVIEW_ARTIFACTS_SCRIPT: helper,
            PROVIDER_SCOPE_EVIDENCE_FILE: "",
            BASH_ENV: refuseGit,
          },
        },
      ),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "PROVIDER_SCOPE_EVIDENCE_FILE is required",
      ),
    });
  });
});

describe("pr-review manifest result writer", () => {
  beforeEach(() => {
    useControlledGit = true;
  });

  it("validates result shape before replacing the existing v1 manifest", async () => {
    const workspace = await makeManifestWorkspace("pr-review-result-write-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const resultPath = path.join(workspace.worktree, workspace.resultFile);
    const previous = await readFile(resultPath, "utf8");
    const existing = JSON.parse(previous) as {
      artifacts: {
        scope_decision_file: string;
        rendered_preview_file: string;
      };
    };
    process.env.FINDINGS_FILE = workspace.findingsFile;
    process.env.SCOPE_DECISION_FILE = existing.artifacts.scope_decision_file;
    process.env.REVIEW_BODY_FILE = workspace.reviewBodyFile;
    process.env.RENDERED_PREVIEW_FILE =
      existing.artifacts.rendered_preview_file;
    process.env.PRESENTATION_STATUS = "invalid";
    Reflect.deleteProperty(process.env, "CONTEXT_FILE");
    Reflect.deleteProperty(process.env, "PRIOR_THREADS_FILE");
    Reflect.deleteProperty(process.env, "PRESENTATION_NOTES");

    await expect(runManifestCommand(["write-result"])).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `result schema mismatch: ${workspace.resultFile}\n`,
    });
    await expect(readFile(resultPath, "utf8")).resolves.toBe(previous);

    process.env.PRESENTATION_STATUS = "preview-current";

    await expect(runManifestCommand(["write-result"])).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    await expect(readFile(resultPath, "utf8")).resolves.toBe(previous);
    await expect(runManifestCommand(["validate-result"])).resolves.toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });
});

describe("pr-review manifest review body writer", () => {
  beforeEach(() => {
    useControlledGit = true;
  });

  it("derives, creates, and reports the canonical body for an initial null target", async () => {
    const workspace = await makeManifestWorkspace("pr-review-body-null-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const result = JSON.parse(
      await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      ),
    ) as { digests: Record<string, unknown> };
    await writeJson(workspace.worktree, workspace.resultFile, {
      ...result,
      review_body_file: null,
      digests: { ...result.digests, review_body_sha256: null },
    });
    await rm(path.join(workspace.worktree, workspace.reviewBodyFile));

    const outcome = await runManifestCommandWithStdin(
      ["write-review-body"],
      "Initial body.\n",
    );

    expect(outcome).toEqual({
      exitCode: 0,
      stdout: `${workspace.reviewBodyFile}\n`,
      stderr: "",
    });
    await expect(
      readFile(path.join(workspace.worktree, workspace.reviewBodyFile), "utf8"),
    ).resolves.toBe("Initial body.\n");
    await expect(
      runManifestCommand(["recover-review-body-publication"]),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    const preview = await runManifestCommand(["read-result-for-preview"]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      review_body_file: workspace.reviewBodyFile,
    });
  });

  it("replaces the canonical result-bound review body from complete Markdown stdin", async () => {
    const workspace = await makeManifestWorkspace("pr-review-body-write-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);

    const outcome = await runManifestCommandWithStdin(
      ["write-review-body"],
      "# Replacement\n\nBody text.\n",
    );

    expect(outcome).toEqual({
      exitCode: 0,
      stdout: `${workspace.reviewBodyFile}\n`,
      stderr: "",
    });
    await expect(
      readFile(path.join(workspace.worktree, workspace.reviewBodyFile), "utf8"),
    ).resolves.toBe("# Replacement\n\nBody text.\n");
  });

  it("recovers an interrupted body publication before validating, reading, and retrying", async () => {
    const workspace = await makeManifestWorkspace("pr-review-body-recovery-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);

    const publication = await runManifestCommandWithStdin(
      ["write-review-body"],
      "Published before interruption.\n",
    );
    expect(publication.exitCode, publication.stderr).toBe(0);

    const staleValidation = await runManifestCommand(["validate-result"]);
    expect(staleValidation.exitCode).toBe(1);
    expect(staleValidation.stderr).toContain("review body digest mismatch");

    const recovery = await runManifestCommand([
      "recover-review-body-publication",
    ]);
    expect(recovery).toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });

    await expect(runManifestCommand(["validate-result"])).resolves.toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    await expect(
      runManifestCommand(["read-result-for-preview"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    const result = JSON.parse(
      await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      ),
    ) as {
      artifacts: Record<string, unknown>;
      digests: Record<string, unknown>;
      presentation: Record<string, unknown>;
    };
    expect(result.artifacts.rendered_preview_file).toBeNull();
    expect(result.digests.rendered_preview_sha256).toBeNull();
    expect(result.presentation.status).toBe("edited");

    const retry = await runManifestCommandWithStdin(
      ["write-review-body"],
      "Retried body publication.\n",
    );
    expect(retry).toEqual({
      exitCode: 0,
      stdout: `${workspace.reviewBodyFile}\n`,
      stderr: "",
    });
    await expect(
      runManifestCommand(["recover-review-body-publication"]),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    await expect(
      runManifestCommand(["read-result-for-preview"]),
    ).resolves.toMatchObject({
      exitCode: 0,
    });
  });

  it("reuses unchanged scope authority while recovering a published body", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-body-recovery-validation-reuse-",
    );
    const scopeValidationLog = path.join(
      workspace.tempRoot,
      "scope-validation.log",
    );
    setSummaryEnv(workspace);
    process.env.PR_REVIEW_DIR = await writeCountingPrReviewHelper(
      workspace.tempRoot,
      scopeValidationLog,
    );
    process.chdir(workspace.worktree);

    await expect(
      runManifestCommandWithStdin(
        ["write-review-body"],
        "Published before interruption.\n",
      ),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      runManifestCommand(["recover-review-body-publication"]),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\nvalidate-scope-decision\n",
    );
  });

  it.each([
    {
      name: "stale findings authority",
      input: "Replacement\n",
      mutate: async (workspace: ManifestWorkspace) =>
        writeFile(
          path.join(workspace.worktree, workspace.findingsFile),
          '{"invalid":true}\n',
        ),
      stderr: "findings digest mismatch",
    },
    {
      name: "a noncanonical result body path",
      input: "Replacement\n",
      mutate: async (workspace: ManifestWorkspace) => {
        const result = JSON.parse(
          await readFile(
            path.join(workspace.worktree, workspace.resultFile),
            "utf8",
          ),
        ) as Record<string, unknown>;
        await writeJson(workspace.worktree, workspace.resultFile, {
          ...result,
          review_body_file: ".ephemeral/other-review-body.md",
        });
      },
      stderr: "review body path mismatch",
    },
    {
      name: "malformed UTF-8 stdin",
      input: Buffer.from([0xff]),
      mutate: async () => undefined,
      stderr: "review body stdin must be valid UTF-8 Markdown",
    },
  ])("preserves the body for $name", async ({ input, mutate, stderr }) => {
    const workspace = await makeManifestWorkspace("pr-review-body-reject-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    const before = await readFile(
      path.join(workspace.worktree, workspace.reviewBodyFile),
      "utf8",
    );
    await mutate(workspace);

    const outcome = await runManifestCommandWithStdin(
      ["write-review-body"],
      input,
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain(stderr);
    await expect(
      readFile(path.join(workspace.worktree, workspace.reviewBodyFile), "utf8"),
    ).resolves.toBe(before);
  });

  it.each([
    {
      name: "directory",
      prepare: async (workspace: ManifestWorkspace) => {
        const body = path.join(workspace.worktree, workspace.reviewBodyFile);
        await rm(body);
        await mkdir(body);
      },
      stderr: "review body file missing or not a regular file",
    },
    {
      name: "symlink",
      prepare: async (workspace: ManifestWorkspace) => {
        const body = path.join(workspace.worktree, workspace.reviewBodyFile);
        const externalBody = path.join(workspace.worktree, "external-body.md");
        await rm(body);
        await writeFile(externalBody, "External.\n");
        await symlink(externalBody, body);
      },
      stderr: "review body file must not be a symlink",
    },
  ])(
    "rejects a $name review body before writing",
    async ({ prepare, stderr }) => {
      const workspace = await makeManifestWorkspace("pr-review-body-hostile-");
      setSummaryEnv(workspace);
      process.chdir(workspace.worktree);
      await prepare(workspace);

      const outcome = await runManifestCommandWithStdin(
        ["write-review-body"],
        "Replacement\n",
      );

      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(stderr);
      const body = await lstat(
        path.join(workspace.worktree, workspace.reviewBodyFile),
      );
      expect(body.isDirectory() || body.isSymbolicLink()).toBe(true);
    },
  );
});

describe("pr-review findings publication rebinder", () => {
  beforeEach(() => {
    useControlledGit = true;
  });

  it("refuses without the public findings helper input", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-input-");
    setSummaryEnv(workspace);
    process.chdir(workspace.worktree);
    Reflect.deleteProperty(process.env, "PLAY_REVIEW_HELPER");

    await expect(
      runManifestCommandWithStdin(["replace-findings"], "{}"),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "PLAY_REVIEW_HELPER is required\n",
    });
  });

  it("rebinds presentation edits without changing the raw blocker", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-presentation-rebind-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const file = path.join(workspace.worktree, workspace.findingsFile);
    const original = JSON.parse(await readFile(file, "utf8"));
    const edited = {
      ...original,
      presentation_overrides: [
        {
          id: original.findings[0].id,
          action: "reclassify",
          severity: "Nit",
          category: "Documentation",
        },
      ],
    };

    for (const next of [edited, { ...original, presentation_overrides: [] }]) {
      await expect(
        runManifestCommandWithStdin(["replace-findings"], JSON.stringify(next)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: `${workspace.resultFile}\n`,
        stderr: "",
      });
      const stored = JSON.parse(await readFile(file, "utf8"));
      expect(stored).toEqual(next);
      expect(stored.findings).toEqual(original.findings);
    }
  });

  it.each(["raw-drop", "raw-reclassify", "unknown", "invalid-target"])(
    "rejects presentation edit %s before publication",
    async (mutation) => {
      const workspace = await makeManifestWorkspace(
        "pr-review-presentation-invalid-",
        [
          {
            ...auditFinding("F1", "Finding"),
            critic: mutation === "invalid-target" ? "INVALID" : "VALID",
          },
        ],
      );
      setSummaryEnv(workspace);
      process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
        workspace.tempRoot,
      );
      process.chdir(workspace.worktree);
      const file = path.join(workspace.worktree, workspace.findingsFile);
      const before = await readFile(file, "utf8");
      const next = JSON.parse(before);
      const id = next.findings[0].id;
      next.presentation_overrides = [{ id, action: "drop" }];
      if (mutation === "raw-drop") {
        next.findings = [];
        next.verification = {
          state: "not-required",
          selected_ids: [],
          reason: "Removed",
        };
        next.presentation_overrides = [];
      }
      if (mutation === "raw-reclassify") {
        next.findings[0].category = "Logic";
        next.findings[0].body = `**Blocking | Logic** — ${next.findings[0].why}\n\n**Recommendation:** ${next.findings[0].recommendation}`;
      }
      if (mutation === "unknown") next.presentation_overrides[0].id = "missing";
      const marker = path.join(workspace.tempRoot, "publisher-dispatched");
      process.env.DRIFT_FILE = marker;
      const outcome = await runManifestCommandWithStdin(
        ["replace-findings"],
        JSON.stringify(next),
      );
      expect(outcome.exitCode).toBe(1);
      expect(await readFile(file, "utf8")).toBe(before);
      expect(await lstat(marker).catch(() => null)).toBeNull();
      expect(
        await lstat(
          path.join(
            workspace.worktree,
            workspace.resultFile.replace(
              /-result\.json$/u,
              "-replace-findings.lock",
            ),
          ),
        ).catch(() => null),
      ).toBeNull();
    },
  );

  it("rebinds published findings and invalidates the rendered preview", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-rebind-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const replacement = await presentationReplacement(workspace);

    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });

    const result = JSON.parse(
      await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      ),
    ) as {
      artifacts: Record<string, unknown>;
      digests: Record<string, unknown>;
      presentation: Record<string, unknown>;
    };
    expect(result.digests.findings_sha256).toBe(
      await sha256File(path.join(workspace.worktree, workspace.findingsFile)),
    );
    expect(result.artifacts.rendered_preview_file).toBeNull();
    expect(result.digests.rendered_preview_sha256).toBeNull();
    expect(result.presentation.status).toBe("edited");
    await expect(runManifestCommand(["validate-result"])).resolves.toEqual({
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).catch(() => null),
    ).resolves.toBeNull();
  });

  it("reuses unchanged scope authority across a guarded findings rebind", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-validation-reuse-",
    );
    const scopeValidationLog = path.join(
      workspace.tempRoot,
      "scope-validation.log",
    );
    setSummaryEnv(workspace);
    process.env.PR_REVIEW_DIR = await writeCountingPrReviewHelper(
      workspace.tempRoot,
      scopeValidationLog,
    );
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);

    const replacement = await presentationReplacement(workspace);

    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    await expect(readFile(scopeValidationLog, "utf8")).resolves.toBe(
      "validate-scope-decision\n",
    );
  });

  it("does not require hard-link support to acquire the publication guard", async () => {
    const fsPromises =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const unsupportedLink = vi.fn().mockRejectedValue(
      Object.assign(new Error("hard links unsupported"), {
        code: "EOPNOTSUPP",
      }),
    );
    vi.doMock("node:fs/promises", () => ({
      ...fsPromises,
      link: unsupportedLink,
    }));
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-no-link-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const replacement = await presentationReplacement(workspace);

    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: `${workspace.resultFile}\n`,
      stderr: "",
    });
    expect(unsupportedLink).not.toHaveBeenCalled();
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).catch(() => null),
    ).resolves.toBeNull();
  });

  it("refuses a live findings publication guard before invoking the publisher", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-live-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const beforeFindings = await readFile(
      path.join(workspace.worktree, workspace.findingsFile),
      "utf8",
    );
    const replacement = await presentationReplacement(workspace);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );
    await writeFile(
      path.join(workspace.worktree, guardFile),
      `${JSON.stringify({
        schema: "pr-review/replace-findings-guard/v1",
        result_file: workspace.resultFile,
        findings_sha256: createHash("sha256").update(replacement).digest("hex"),
        pid: process.pid,
        owner_token: randomUUID(),
      })}\n`,
    );

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      replacement,
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain(
      "findings publication guard requires manual recovery",
    );
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
    ).resolves.toBe(beforeFindings);
  });

  it("refuses a dead findings publication guard before invoking the publisher", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-dead-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const publisherMarker = path.join(workspace.tempRoot, "publisher-marker");
    process.env.DRIFT_FILE = publisherMarker;
    const published = await presentationReplacement(workspace);
    await writeFile(
      path.join(workspace.worktree, workspace.findingsFile),
      published,
    );
    const ownerToken = randomUUID();
    const exitedOwner = spawn(process.execPath, ["-e", ""]);
    const exitedOwnerPid = exitedOwner.pid;
    if (exitedOwnerPid === undefined) throw new Error("missing child pid");
    await once(exitedOwner, "close");
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );
    await writeFile(
      path.join(workspace.worktree, guardFile),
      `${JSON.stringify({
        schema: "pr-review/replace-findings-guard/v1",
        result_file: workspace.resultFile,
        findings_sha256: createHash("sha256").update(published).digest("hex"),
        pid: exitedOwnerPid,
        owner_token: ownerToken,
      })}\n`,
    );

    await expect(
      runManifestCommandWithStdin(["replace-findings"], published),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings publication guard requires manual recovery: ${workspace.resultFile}\n`,
    });
    await expect(lstat(publisherMarker).catch(() => null)).resolves.toBeNull();
  });

  it("refuses a retained generated findings publication guard", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-generated-guard-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const publisherMarker = path.join(workspace.tempRoot, "publisher-marker");
    process.env.DRIFT_FILE = publisherMarker;
    const replacement = await presentationReplacement(workspace);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );
    const generatedGuardFile = guardFile.replace(
      /\.lock$/,
      `-${"a".repeat(64)}.lock`,
    );
    await writeFile(
      path.join(workspace.worktree, generatedGuardFile),
      "retained guard evidence\n",
    );

    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings publication guard requires manual recovery: ${workspace.resultFile}\n`,
    });
    await expect(lstat(publisherMarker).catch(() => null)).resolves.toBeNull();
  });

  it.each(["malformed", "symlink"])(
    "fails closed for a %s findings publication guard",
    async (kind) => {
      const workspace = await makeManifestWorkspace(
        `pr-review-findings-${kind}-`,
      );
      setSummaryEnv(workspace);
      process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
        workspace.tempRoot,
      );
      process.chdir(workspace.worktree);
      const guardPath = path.join(
        workspace.worktree,
        workspace.resultFile.replace(
          /-result\.json$/,
          "-replace-findings.lock",
        ),
      );
      if (kind === "malformed") {
        await writeFile(guardPath, "{}\n");
      } else {
        const external = path.join(workspace.tempRoot, "foreign-guard");
        await writeFile(external, "{}\n");
        await symlink(external, guardPath);
      }

      const outcome = await runManifestCommandWithStdin(
        ["replace-findings"],
        JSON.stringify({
          schema: "play-review/findings/v3",
          findings: [],
          carry_forward: [],
        }),
      );

      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(
        "findings publication guard requires manual recovery",
      );
    },
  );

  it("refuses a successful publisher that leaves the old findings canonical", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-noop-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writeNoopPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const beforeFindings = await readFile(
      path.join(workspace.worktree, workspace.findingsFile),
      "utf8",
    );
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
      "utf8",
    );
    const replacement = await presentationReplacement(workspace);

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      replacement,
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("published findings digest mismatch");
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
    ).resolves.toBe(beforeFindings);
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
    ).resolves.toBe(beforeResult);
  });

  it("retains the guard when findings verification fails after publisher success", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-verification-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.env.DRIFT_FILE = path.join(
      workspace.worktree,
      workspace.findingsFile,
    );
    process.chdir(workspace.worktree);
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
      "utf8",
    );
    const replacement = await presentationReplacement(workspace);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      replacement,
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("published findings digest mismatch");
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
    ).resolves.toBe(beforeResult);
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).then((stat) =>
        stat.isFile(),
      ),
    ).resolves.toBe(true);

    const retryPublisherMarker = path.join(
      workspace.tempRoot,
      "verification-retry-publisher",
    );
    process.env.DRIFT_FILE = retryPublisherMarker;
    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings publication guard requires manual recovery: ${workspace.resultFile}\n`,
    });
    await expect(
      lstat(retryPublisherMarker).catch(() => null),
    ).resolves.toBeNull();
  });

  it("retains the guard when the publisher fails after canonical publication", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-publisher-failure-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER =
      await writePostPublicationFailurePlayReviewHelper(workspace.tempRoot);
    process.chdir(workspace.worktree);
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
      "utf8",
    );
    const replacement = await presentationReplacement(workspace);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      replacement,
    );

    expect(outcome).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "publisher interrupted after publication\n",
    });
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
    ).resolves.toBe(replacement);
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
    ).resolves.toBe(beforeResult);
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).then((stat) =>
        stat.isFile(),
      ),
    ).resolves.toBe(true);

    const retryPublisherMarker = path.join(
      workspace.tempRoot,
      "publisher-failure-retry-entered",
    );
    process.env.PLAY_REVIEW_HELPER =
      await writePublisherEntryRecordingPlayReviewHelper(workspace.tempRoot);
    process.env.DRIFT_FILE = retryPublisherMarker;
    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings publication guard requires manual recovery: ${workspace.resultFile}\n`,
    });
    await expect(
      lstat(retryPublisherMarker).catch(() => null),
    ).resolves.toBeNull();
  });

  it("refuses invalid UTF-8 findings before publisher entry", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-invalid-utf8-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER =
      await writePublisherEntryRecordingPlayReviewHelper(workspace.tempRoot);
    const publisherMarker = path.join(
      workspace.tempRoot,
      "invalid-utf8-publisher-entered",
    );
    process.env.DRIFT_FILE = publisherMarker;
    process.chdir(workspace.worktree);
    const beforeFindings = await readFile(
      path.join(workspace.worktree, workspace.findingsFile),
    );
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
    );
    const invalidUtf8 = Buffer.concat([
      Buffer.from(
        '{"schema":"play-review/findings/v3","findings":[{"id":"F2","title":"invalid ',
      ),
      Buffer.from([0x80]),
      Buffer.from('"}],"carry_forward":[]}'),
    ]);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );

    await expect(
      runManifestCommandWithStdin(["replace-findings"], invalidUtf8),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "findings stdin must be valid UTF-8\n",
    });
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile)),
    ).resolves.toEqual(beforeFindings);
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile)),
    ).resolves.toEqual(beforeResult);
    await expect(lstat(publisherMarker).catch(() => null)).resolves.toBeNull();
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).catch(() => null),
    ).resolves.toBeNull();
  });

  it("requires manual recovery when preexisting canonical findings are not result-bound", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-retry-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const published = await presentationReplacement(workspace);
    await writeFile(
      path.join(workspace.worktree, workspace.findingsFile),
      published,
    );

    const stale = await runManifestCommand(["validate-result"]);
    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain("findings digest mismatch");

    await expect(
      runManifestCommandWithStdin(["replace-findings"], published),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings digest mismatch: ${workspace.findingsFile}\n`,
    });
    expect((await runManifestCommand(["validate-result"])).exitCode).toBe(1);
  });

  it.each(["erase", "reclassify"])(
    "rejects overwritten raw evidence (%s) before invoking the real publisher",
    async (mutation) => {
      const workspace = await makeManifestWorkspace(
        "pr-review-overwritten-evidence-",
      );
      setSummaryEnv(workspace);
      process.chdir(workspace.worktree);
      const marker = path.join(workspace.tempRoot, "publisher-entered");
      process.env.PUBLISH_MARKER = marker;
      process.env.REAL_PLAY_REVIEW_HELPER = reviewArtifactsHelper;
      process.env.PLAY_REVIEW_HELPER = await writeExecutable(
        path.join(workspace.tempRoot, "record-real-publisher.sh"),
        '#!/usr/bin/env bash\nset -euo pipefail\nif [ "$1" = "publish-findings" ]; then printf entered > "$PUBLISH_MARKER"; fi\nexec bash "$REAL_PLAY_REVIEW_HELPER" "$@"\n',
      );
      const resultPath = path.join(workspace.worktree, workspace.resultFile);
      const beforeResult = await readFile(resultPath, "utf8");
      const findingsPath = path.join(
        workspace.worktree,
        workspace.findingsFile,
      );
      const next = JSON.parse(await readFile(findingsPath, "utf8"));
      if (mutation === "erase") {
        next.findings = [];
        next.carry_forward = [];
        next.prior_dispositions = [];
        next.incomplete_review_routes = [];
        next.verification = {
          state: "not-required",
          selected_ids: [],
          reason: "Erased",
        };
      } else {
        next.findings[0].category = "Documentation";
        next.findings[0].body = `**Blocking | Documentation** — ${next.findings[0].why}\n\n**Recommendation:** ${next.findings[0].recommendation}`;
      }
      const overwritten = JSON.stringify(next);
      await writeFile(findingsPath, overwritten);
      const outcome = await runManifestCommandWithStdin(
        ["replace-findings"],
        overwritten,
      );
      expect(outcome).toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining("findings digest mismatch"),
      });
      expect(await readFile(resultPath, "utf8")).toBe(beforeResult);
      expect(await readFile(findingsPath, "utf8")).toBe(overwritten);
      expect(await lstat(marker).catch(() => null)).toBeNull();
      expect(
        await lstat(
          path.join(
            workspace.worktree,
            workspace.resultFile.replace(
              /-result\.json$/u,
              "-replace-findings.lock",
            ),
          ),
        ).catch(() => null),
      ).toBeNull();
    },
  );

  it("refuses retry authority when canonical findings drift differs from stdin", async () => {
    const workspace = await makeManifestWorkspace(
      "pr-review-findings-unrelated-drift-",
    );
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.chdir(workspace.worktree);
    const drifted = JSON.stringify({
      schema: "play-review/findings/v3",
      findings: [{ id: "F2", title: "Unrelated canonical drift" }],
      carry_forward: [],
    });
    const replacement = await presentationReplacement(workspace);
    await writeFile(
      path.join(workspace.worktree, workspace.findingsFile),
      drifted,
    );
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
      "utf8",
    );

    await expect(
      runManifestCommandWithStdin(["replace-findings"], replacement),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings digest mismatch: ${workspace.findingsFile}\n`,
    });
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
    ).resolves.toBe(drifted);
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
    ).resolves.toBe(beforeResult);
  });

  it("refuses to overwrite a result when publication causes unrelated drift", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-race-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
      workspace.tempRoot,
    );
    process.env.DRIFT_FILE = path.join(
      workspace.worktree,
      workspace.reviewBodyFile,
    );
    process.chdir(workspace.worktree);
    const beforeResult = await readFile(
      path.join(workspace.worktree, workspace.resultFile),
      "utf8",
    );
    const beforeReviewBody = await readFile(
      path.join(workspace.worktree, workspace.reviewBodyFile),
      "utf8",
    );
    const replacement = await presentationReplacement(workspace);
    const guardFile = workspace.resultFile.replace(
      /-result\.json$/,
      "-replace-findings.lock",
    );

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      replacement,
    );

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toContain("review body digest mismatch");
    await expect(
      readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
    ).resolves.toBe(beforeResult);
    await expect(
      readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
    ).resolves.toBe(replacement);
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).then((stat) =>
        stat.isFile(),
      ),
    ).resolves.toBe(true);

    await writeFile(
      path.join(workspace.worktree, workspace.reviewBodyFile),
      beforeReviewBody,
    );
    const publisherMarker = path.join(
      workspace.tempRoot,
      "post-publication-retry-publisher",
    );
    process.env.DRIFT_FILE = publisherMarker;
    await expect(
      runManifestCommandWithStdin(
        ["replace-findings"],
        JSON.stringify({
          schema: "play-review/findings/v3",
          findings: [{ id: "F3", title: "Blocked retry" }],
          carry_forward: [],
        }),
      ),
    ).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `findings publication guard requires manual recovery: ${workspace.resultFile}\n`,
    });
    await expect(lstat(publisherMarker).catch(() => null)).resolves.toBeNull();
    await expect(
      lstat(path.join(workspace.worktree, guardFile)).then((stat) =>
        stat.isFile(),
      ),
    ).resolves.toBe(true);
  });

  it("waits for a delayed publisher refusal after stdin closes early", async () => {
    const workspace = await makeManifestWorkspace("pr-review-findings-epipe-");
    setSummaryEnv(workspace);
    process.env.PLAY_REVIEW_HELPER = await writeEarlyStdinRefusalHelper(
      workspace.tempRoot,
    );
    const marker = path.join(workspace.tempRoot, "publisher-terminal-marker");
    process.env.DELAYED_REFUSAL_MARKER = marker;
    process.chdir(workspace.worktree);

    const outcome = await runManifestCommandWithStdin(
      ["replace-findings"],
      await presentationReplacement(workspace),
    );

    expect(outcome).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "delayed publisher refusal\n",
    });
    await expect(readFile(marker, "utf8")).resolves.toBe("closed\n");
  });

  it.each([
    {
      name: "invalid input",
      input: "",
      mutate: async () => undefined,
      stderr: "findings stdin must be one JSON envelope",
      retainedGuard: false,
    },
    {
      name: "stale immutable identity",
      input: JSON.stringify({
        schema: "play-review/findings/v3",
        findings: [],
        carry_forward: [],
      }),
      mutate: async () => {
        process.env.HEAD_SHA = "a".repeat(40);
      },
      stderr: "review head mismatch",
      retainedGuard: false,
    },
    {
      name: "unrelated result drift",
      input: JSON.stringify({
        schema: "play-review/findings/v3",
        findings: [],
        carry_forward: [],
      }),
      mutate: async (workspace: ManifestWorkspace) =>
        writeFile(
          path.join(workspace.worktree, workspace.reviewBodyFile),
          "Changed outside findings publication.\n",
        ),
      stderr: "review body digest mismatch",
      retainedGuard: false,
    },
  ])(
    "preserves artifacts for $name",
    async ({ input, mutate, stderr, retainedGuard }) => {
      const workspace = await makeManifestWorkspace(
        "pr-review-findings-refuse-",
      );
      setSummaryEnv(workspace);
      process.env.PLAY_REVIEW_HELPER = await writePublishingPlayReviewHelper(
        workspace.tempRoot,
      );
      process.chdir(workspace.worktree);
      const beforeFindings = await readFile(
        path.join(workspace.worktree, workspace.findingsFile),
        "utf8",
      );
      const beforeResult = await readFile(
        path.join(workspace.worktree, workspace.resultFile),
        "utf8",
      );
      await mutate(workspace);

      const outcome = await runManifestCommandWithStdin(
        ["replace-findings"],
        input,
      );

      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(stderr);
      await expect(
        readFile(path.join(workspace.worktree, workspace.findingsFile), "utf8"),
      ).resolves.toBe(beforeFindings);
      await expect(
        readFile(path.join(workspace.worktree, workspace.resultFile), "utf8"),
      ).resolves.toBe(beforeResult);
      const guardFile = workspace.resultFile.replace(
        /-result\.json$/,
        "-replace-findings.lock",
      );
      await expect(
        lstat(path.join(workspace.worktree, guardFile)).catch(() => null),
      ).resolves.toSatisfy((guard) =>
        retainedGuard ? guard?.isFile() === true : guard === null,
      );
    },
  );
});

async function runManifestCommand(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const { runPrReviewManifestsCommand } = await import(
    "./pr-review-manifests.js"
  );
  return commandHarness.trackOuter(
    runPrReviewManifestsCommand(args),
    `pr-review-manifests ${args.join(" ")}`,
  );
}

async function runManifestCommandWithStdin(
  args: readonly string[],
  input: string | Buffer,
): Promise<RuntimeCommandOutcome> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", {
    configurable: true,
    value: Readable.from([input]),
  });
  try {
    return await runManifestCommand(args);
  } finally {
    if (descriptor === undefined) {
      Reflect.deleteProperty(process, "stdin");
    } else {
      Object.defineProperty(process, "stdin", descriptor);
    }
  }
}

async function presentationReplacement(
  workspace: ManifestWorkspace,
): Promise<string> {
  const envelope = JSON.parse(
    await readFile(
      path.join(workspace.worktree, workspace.findingsFile),
      "utf8",
    ),
  );
  return JSON.stringify({
    ...envelope,
    presentation_overrides: [{ id: envelope.findings[0].id, action: "drop" }],
  });
}

async function makeManifestGitFixture() {
  const tempRoot = await commandHarness.createScratchRoot();
  const { cwd: primary, headSha } = await makeCaptureWorkspace({}, tempRoot);
  const worktree = path.join(primary, "review");
  await mkdir(path.join(worktree, ".ephemeral"), { recursive: true });
  await mkdir(path.join(primary, ".git", "worktrees", "review"), {
    recursive: true,
  });
  await writeFile(path.join(worktree, "README.md"), "baseline\n");
  captureGitFixtures.set(worktree, { root: primary, worktree });
  captureGitFixtures.set(primary, { root: primary, worktree });
  const env = captureGitEnv(worktree);
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) process.env[key] = value;
  }
  return {
    tempRoot,
    primary,
    worktree,
    physicalPrimary: primary,
    physicalWorktree: worktree,
    baseSha: headSha,
    headSha,
  };
}

async function makeRegisteredManifestWorkspace() {
  const workspace = await commandHarness.createRegisteredReviewWorkspace();
  const baseSha = (
    await commandHarness.run("git", ["rev-parse", "HEAD"], {
      cwd: workspace.primary,
    })
  ).stdout.trim();
  const headSha = (
    await commandHarness.run("git", ["rev-parse", "HEAD"], {
      cwd: workspace.worktree,
    })
  ).stdout.trim();
  return { ...workspace, baseSha, headSha };
}

async function makeManifestWorkspace(
  _prefix: string,
  findings: Array<Record<string, unknown>> = [auditFinding("F1", "Finding")],
  carryForward: Array<Record<string, unknown>> = [],
): Promise<ManifestWorkspace> {
  const {
    tempRoot,
    primary,
    worktree,
    physicalPrimary,
    physicalWorktree,
    baseSha,
    headSha,
  } = useControlledGit
    ? await makeManifestGitFixture()
    : await makeRegisteredManifestWorkspace();
  const prReviewDir = sharedPrReviewDir;
  const playReviewHelper = sharedPlayReviewHelper;

  await mkdir(path.join(primary, ".ephemeral"), { recursive: true });
  await mkdir(path.join(worktree, ".ephemeral"), { recursive: true });
  const findingsFile = `.ephemeral/topic-${headSha}-findings.json`;
  const scopeFile = `.ephemeral/topic-${headSha}-scope-decision.json`;
  const handoffFile = `.ephemeral/pr-432-${headSha}-handoff.json`;
  const resultFile = `.ephemeral/pr-432-${headSha}-result.json`;
  const reviewBodyFile = `.ephemeral/pr-432-${headSha}-review-body.md`;
  const previewFile = `.ephemeral/topic-${headSha}-review-preview.md`;
  const providerScopeEvidenceFile = `.ephemeral/topic-${headSha}-provider-scope-evidence.json`;
  const providerPrDiffRange = `${baseSha}..${headSha}`;
  await writeJson(worktree, providerScopeEvidenceFile, {
    schema: "pr-review/provider-scope-evidence/v2",
    provider: "github",
    repository: "owner/repo",
    pr_number: 432,
    baseRefOid: baseSha,
    headRefOid: headSha,
    provider_pr_diff_base_sha: baseSha,
    local_review_head_sha: headSha,
    full_pr_diff_range: providerPrDiffRange,
    evidence_complete: true,
    digest_provenance: {
      schema: "pr-review/digest-provenance/v1",
      provider_diff: "canonical-git-diff/v1",
      local_diff: "canonical-git-diff/v1",
      provider_patches: "canonical-git-diff/v1",
      local_patches: "canonical-git-diff/v1",
    },
    provider_files: [],
    local_files: [],
    provider_diff_sha256: "0".repeat(64),
    local_diff_sha256: "0".repeat(64),
  });
  const providerScopeEvidenceSha256 = await sha256File(
    path.join(worktree, providerScopeEvidenceFile),
  );

  await writeJson(
    worktree,
    findingsFile,
    createReviewEnvelope(
      {
        schema: "play-review/findings/v3",
        findings,
        carry_forward: carryForward,
        incomplete_review_routes: [],
      },
      headSha,
    ),
  );
  await writeFile(path.join(worktree, reviewBodyFile), "Review body.\n");
  await writeFile(path.join(worktree, previewFile), "Rendered preview.\n");
  await writeJson(worktree, scopeFile, {
    head_sha: headSha,
    selection_reason: "Initial review covers the full pull request.",
    selected_range: providerPrDiffRange,
    full_range: providerPrDiffRange,
    is_followup_narrow: false,
    language_hints: [],
    mode: "initial",
    last_reviewed_sha: null,
    prior_context: { kind: "none", path: null },
    artifacts: {
      provider_scope_evidence_file: providerScopeEvidenceFile,
      provider_scope_evidence_sha256: providerScopeEvidenceSha256,
    },
  });
  await writeJson(worktree, handoffFile, {
    schema: "pr-review/handoff/v1",
    pr_number: 432,
    repository: "owner/repo",
    execution: {
      kind: "review-worktree",
      working_directory: physicalWorktree,
    },
    base_ref: "main",
    head_ref: "topic",
    review_scope_base_ref: baseSha,
    active_diff_range: providerPrDiffRange,
    full_pr_diff_range: providerPrDiffRange,
    review_head_sha: headSha,
    mode: "github-post",
    language_hints: [],
    follow_up: {
      state: "initial",
      last_reviewed_sha: null,
      is_followup_narrow: false,
    },
    artifacts: {
      scope_decision_file: scopeFile,
      prior_threads_file: null,
      provider_scope_evidence_file: providerScopeEvidenceFile,
      provider_scope_evidence_sha256: providerScopeEvidenceSha256,
    },
  });
  const resultManifest = {
    schema: "pr-review/result/v1",
    pr_number: 432,
    repository: "owner/repo",
    review_head_sha: headSha,
    findings_file: findingsFile,
    review_body_file: reviewBodyFile,
    context_file: null,
    artifacts: {
      handoff_file: handoffFile,
      scope_decision_file: scopeFile,
      prior_threads_file: null,
      rendered_preview_file: previewFile,
      provider_scope_evidence_file: providerScopeEvidenceFile,
    },
    digests: {
      handoff_sha256: await sha256File(path.join(worktree, handoffFile)),
      findings_sha256: await sha256File(path.join(worktree, findingsFile)),
      review_body_sha256: await sha256File(path.join(worktree, reviewBodyFile)),
      context_sha256: null,
      scope_decision_sha256: await sha256File(path.join(worktree, scopeFile)),
      prior_threads_sha256: null,
      rendered_preview_sha256: await sha256File(
        path.join(worktree, previewFile),
      ),
      provider_scope_evidence_sha256: providerScopeEvidenceSha256,
    },
    scope_decision: {
      summary: "Initial review covers the full pull request.",
      selected_range: providerPrDiffRange,
      full_range: providerPrDiffRange,
      is_followup_narrow: false,
    },
    presentation: {
      status: "preview-current",
      notes: null,
    },
    validation: {
      status: "valid",
      findings_validated: true,
      scope_decision_validated: true,
    },
  };
  await writeJson(worktree, resultFile, resultManifest);
  const resultSha256 = await sha256File(path.join(worktree, resultFile));
  const worktreeDigest = digestPath(physicalWorktree);
  const leaseFile = `.ephemeral/pr-432-${worktreeDigest}-lease.json`;
  await writeJson(primary, leaseFile, {
    schema: "pr-review/lease/v1",
    repository: "owner/repo",
    pr_number: 432,
    state: "gated",
    base_ref: "main",
    head_ref: "topic",
    worktree_path: physicalWorktree,
    worktree_digest: worktreeDigest,
    lease_file: leaseFile,
    created_at: "2026-06-11T00:00:00Z",
    updated_at: "2026-06-11T00:02:00Z",
    artifacts: {
      handoff_file: handoffFile,
      result_file: resultFile,
      approved_review_file: null,
      validated_payload_file: null,
    },
    validation: {
      result_manifest: {
        status: "valid",
        validated_at: "2026-06-11T00:02:00Z",
        sha256: resultSha256,
      },
    },
    presentation: {
      presented_at: "2026-06-11T00:02:00Z",
      status: "preview-current",
    },
    terminal: { finished_at: null, reason: null },
    failure: { phase: null, reason: null, recoverability: null },
    github: {
      github_post_attempted: false,
      github_post_result: "not-attempted",
      github_posted_at: null,
    },
  });

  return {
    tempRoot,
    primary,
    worktree,
    physicalPrimary,
    physicalWorktree,
    prReviewDir,
    playReviewHelper,
    baseSha,
    headSha,
    resultFile,
    leaseFile,
    resultSha256,
    worktreeDigest,
    findingsFile,
    reviewBodyFile,
    providerScopeEvidenceFile,
  };
}

function setSummaryEnv(workspace: ManifestWorkspace): void {
  process.env.REPOSITORY = "owner/repo";
  process.env.PR_NUMBER = "432";
  process.env.HEAD_SHA = workspace.headSha;
  process.env.RESULT_FILE = workspace.resultFile;
  process.env.PRIMARY_REPOSITORY_ROOT = workspace.physicalPrimary;
  process.env.WORKTREE_PATH = workspace.physicalWorktree;
  process.env.LEASE_FILE = workspace.leaseFile;
  process.env.PR_REVIEW_DIR = workspace.prReviewDir;
  process.env.PLAY_REVIEW_HELPER = workspace.playReviewHelper;
}

function auditFinding(id: string, title: string): Record<string, unknown> {
  const why = `${title} requires review.`;
  const recommendation = "Address the reviewed behavior.";
  return {
    id,
    title,
    path: "README.md",
    line: 1,
    start_line: null,
    severity: "Blocking",
    category: "Tests",
    critic: "VALID",
    anchor: "natural",
    why,
    recommendation,
    body: `**Blocking | Tests** — ${why}\n\n**Recommendation:** ${recommendation}`,
  };
}

function validStatus(workspace: ManifestWorkspace): Record<string, unknown> {
  return {
    lease_state: "gated",
    worktree_path: workspace.physicalWorktree,
    worktree_digest: workspace.worktreeDigest,
    worktree_exists: true,
    worktree_registered: true,
    worktree_dirty: true,
    identity_match: true,
    result_file: workspace.resultFile,
    result_sha256: workspace.resultSha256,
    result_validated_at: "2026-06-11T00:02:00Z",
    lease_updated_at: "2026-06-11T00:02:00Z",
    presentation_status: "preview-current",
    presented_at: "2026-06-11T00:02:00Z",
  };
}

async function writePrReviewHelper(tempRoot: string): Promise<string> {
  const prReviewDir = path.join(tempRoot, "pr-review");
  await mkdir(path.join(prReviewDir, "scripts"), { recursive: true });
  const scopeHelper = await writeExecutable(
    path.join(prReviewDir, "scripts/prior-thread-artifacts.sh"),
    "scope helper fixture\n",
  );
  scopeHelpers.set(scopeHelper, {});
  return prReviewDir;
}

async function writeCountingPrReviewHelper(
  tempRoot: string,
  scopeValidationLog: string,
  refuseScope = false,
): Promise<string> {
  const prReviewDir = path.join(tempRoot, "counting-pr-review");
  await mkdir(path.join(prReviewDir, "scripts"), { recursive: true });
  const scopeHelper = await writeExecutable(
    path.join(prReviewDir, "scripts/prior-thread-artifacts.sh"),
    "counting scope helper fixture\n",
  );
  scopeHelpers.set(scopeHelper, {
    log: scopeValidationLog,
    refuse: refuseScope,
  });
  return prReviewDir;
}

async function registerPublisher(
  tempRoot: string,
  behavior: PublisherBehavior,
) {
  const file = path.join(tempRoot, `publisher-${behavior}.sh`);
  await writeExecutable(file, `publisher fixture: ${behavior}\n`);
  publishers.set(file, behavior);
  return file;
}

function writePublishingPlayReviewHelper(tempRoot: string) {
  return registerPublisher(tempRoot, "publish");
}

function writePostPublicationFailurePlayReviewHelper(tempRoot: string) {
  return registerPublisher(tempRoot, "interrupt");
}

function writePublisherEntryRecordingPlayReviewHelper(tempRoot: string) {
  return registerPublisher(tempRoot, "record-entry");
}

function writeNoopPlayReviewHelper(tempRoot: string) {
  return registerPublisher(tempRoot, "noop");
}

function writeEarlyStdinRefusalHelper(tempRoot: string) {
  return registerPublisher(tempRoot, "refuse-after-stdin");
}

async function writeExecutable(file: string, content: string): Promise<string> {
  await writeFile(file, content);
  await chmod(file, 0o755);
  return file;
}

async function writeJson(
  root: string,
  relPath: string,
  value: unknown,
): Promise<void> {
  await mkdir(path.dirname(path.join(root, relPath)), { recursive: true });
  await writeFile(
    path.join(root, relPath),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}

async function sha256File(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

function digestPath(value: string): string {
  return createHash("sha256")
    .update(normalizeComparablePath(value))
    .digest("hex");
}

function formatExpectedMarkdownCodeSpan(value: string): string {
  const backtickRuns = value.match(/`+/gu) ?? [];
  if (backtickRuns.length === 0) {
    return `\`${value}\``;
  }
  const delimiter = "`".repeat(
    Math.max(...backtickRuns.map((run) => run.length)) + 1,
  );
  return `${delimiter} ${value} ${delimiter}`;
}

function normalizeComparablePath(value: string): string {
  const normalized = value.replace(/\\/gu, "/");
  return /^[A-Za-z]:\//u.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}
