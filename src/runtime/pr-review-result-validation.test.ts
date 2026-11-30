import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentReviewEnvelope } from "../__test-helpers__/review-evidence.js";
import {
  createPrReviewResultValidationContext,
  readPrReviewResultForBaseline,
  validatePrReviewHandoffFacts,
  validatePrReviewHandoffObject,
  validatePrReviewResultCommandAuthority,
  validatePrReviewResultCommandAuthorityForFindingsPublication,
  validatePrReviewResultCommandAuthorityForReviewBodyRecovery,
} from "./pr-review-result-validation.js";

const originalCwd = process.cwd();
const headSha = "2".repeat(40);
const baseSha = "b".repeat(40);
const alternateBaseSha = "c".repeat(40);

interface RepositoryFixture {
  branch: "topic" | "HEAD";
  helpers?: Pick<Workspace, "prReviewDir" | "playReviewHelper" | "countFile">;
}

const repositories = new Map<string, RepositoryFixture>();
const scopeCalls: NodeJS.ProcessEnv[] = [];
const unexpectedCommands: string[] = [];

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return {
    ...actual,
    execFile: Object.assign(
      () => unexpectedCommand("unhandled execFile callback"),
      {
        [promisify.custom]: executeFixtureCommand,
      },
    ),
    spawn: streamDirtyDiff,
  };
});

function unexpectedCommand(command: unknown): never {
  const detail = JSON.stringify(command);
  unexpectedCommands.push(detail);
  throw new Error(`Unexpected validation fixture command: ${detail}`);
}

async function executeFixtureCommand(
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
) {
  const cwd = options?.cwd ?? process.cwd();
  let stdout = "";
  if (command === "git") {
    const [flag, target, ...rest] = args;
    const root = await realpath(flag === "-C" && target ? target : cwd);
    const repository = repositories.get(root);
    if (!repository) unexpectedCommand([command, args]);
    const operands = flag === "-C" ? rest : args;
    switch (operands.join(" ")) {
      case "rev-parse --show-toplevel":
        stdout = `${root}\n`;
        break;
      case "rev-parse HEAD":
        stdout = `${headSha}\n`;
        break;
      case "rev-parse --abbrev-ref HEAD":
        stdout = `${repository.branch}\n`;
        break;
      case `cat-file -e ${headSha}^{commit}`:
        break;
      default:
        unexpectedCommand([command, args]);
    }
  } else if (command === "bash") {
    const fixture = repositories.get(await realpath(cwd))?.helpers;
    const env = options?.env ?? {};
    if (!fixture || args.length !== 2) unexpectedCommand([command, args]);
    const [helper, operation] = args;
    if (
      helper === fixture.playReviewHelper &&
      operation === "validate-findings"
    ) {
      expect(env.HEAD_SHA).toBe(headSha);
      expect(env.FINDINGS_FILE).toMatch(/-findings\.json$/u);
    } else if (
      helper ===
      path.join(fixture.prReviewDir, "scripts", "prior-thread-artifacts.sh")
    ) {
      expect(env.HEAD_SHA).toBe(headSha);
      expect(env.COUNT_FILE).toBe(fixture.countFile);
      if (operation === "validate-scope-decision") {
        scopeCalls.push(env);
        if (env.EXPECT_PRIOR_SCOPE === "1") {
          expect(env.PRIOR_THREADS_FILE).toBe(env.EXPECTED_PRIOR_THREADS_FILE);
        }
        if (env.FAIL_SCOPE === "1") throw new Error("fixture rejected scope");
        if (env.DRIFT_DURING_SCOPE_FILE) {
          await writeFile(env.DRIFT_DURING_SCOPE_FILE, "drift\n");
        }
        await appendFile(fixture.countFile, "scope\n");
      } else if (operation === "validate-prior-threads") {
        expect(env.PRIOR_THREADS_FILE).toMatch(/-prior-threads\.json$/u);
        await appendFile(fixture.countFile, "prior\n");
      } else unexpectedCommand([command, args]);
    } else unexpectedCommand([command, args]);
  } else unexpectedCommand([command, args]);
  return { stdout, stderr: "" };
}

function streamDirtyDiff(
  command: string,
  args: string[],
  options: { cwd: string },
) {
  if (
    command !== "git" ||
    args.join(" ") !== "diff --no-ext-diff --no-textconv --binary HEAD --"
  ) {
    unexpectedCommand([command, args]);
  }
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
  void (async () => {
    const root = await realpath(options.cwd);
    if (!repositories.has(root)) unexpectedCommand([command, args]);
    for (const [file, baseline] of [
      ["README.md", "baseline\n"],
      [".gitattributes", "*.ts text\n"],
    ] as const) {
      const dirty = await readFile(path.join(root, file), "utf8");
      if (dirty === baseline) continue;
      const bytes = Buffer.from(dirty);
      for (let start = 0; start < bytes.length; start += 65536) {
        child.stdout.emit("data", bytes.subarray(start, start + 65536));
      }
    }
    child.emit("close", 0);
  })().catch((error: unknown) => child.emit("error", error));
  return child;
}

afterEach(() => {
  process.chdir(originalCwd);
  repositories.clear();
  scopeCalls.length = 0;
  expect(unexpectedCommands.splice(0)).toEqual([]);
});

describe("historical result findings owner", () => {
  it("rejects malformed substantive findings even when their result-bound digest agrees", async () => {
    const workspace = await makeWorkspace();
    try {
      const findings = currentReviewEnvelope(workspace.headSha, [
        {
          path: "../outside",
          line: 1,
          start_line: null,
          severity: "Nit",
          category: "Documentation",
          critic: null,
          anchor: "natural",
          why: "Invalid path",
          recommendation: "Repair",
          body: "**Nit | Documentation** — Invalid path\n\n**Recommendation:** Repair",
        },
      ]);
      await writeJson(workspace.root, workspace.findingsFile, findings);
      const result = await readJson(workspace.root, workspace.resultFile);
      (result.digests as JsonObject).findings_sha256 = await sha256File(
        path.join(workspace.root, workspace.findingsFile),
      );
      await writeJson(workspace.root, workspace.resultFile, result);
      await expect(
        readPrReviewResultForBaseline({
          worktreeRoot: workspace.root,
          resultFile: workspace.resultFile,
          repository: "owner/repo",
          prNumber: 42,
        }),
      ).rejects.toThrow("findings envelope validation failed");
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });
});

describe("PR-review shared handoff validation", () => {
  it("validates canonical handoff evidence through exported object and fact validators", async () => {
    const workspace = await makeWorkspace();
    try {
      process.chdir(workspace.root);
      const handoff = await readJson(workspace.root, workspace.handoffFile);

      validatePrReviewHandoffObject(handoff, workspace.handoffFile);
      await validatePrReviewHandoffFacts(handoff, workspace.handoffFile, {
        repository: "owner/repo",
        prNumber: 42,
        reviewHeadSha: workspace.headSha,
      });
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: "unsupported mode",
      mutate: async (workspace: Workspace) => {
        const handoff = await readJson(workspace.root, workspace.handoffFile);
        handoff.mode = "unsupported";
        await writeJson(workspace.root, workspace.handoffFile, handoff);
        const result = await readJson(workspace.root, workspace.resultFile);
        (result.digests as JsonObject).handoff_sha256 = await sha256File(
          path.join(workspace.root, workspace.handoffFile),
        );
        await writeJson(workspace.root, workspace.resultFile, result);
      },
      error: "handoff schema mismatch",
    },
    {
      name: "extra key",
      mutate: async (workspace: Workspace) => {
        const handoff = await readJson(workspace.root, workspace.handoffFile);
        handoff.untrusted = true;
        await writeJson(workspace.root, workspace.handoffFile, handoff);
        const result = await readJson(workspace.root, workspace.resultFile);
        (result.digests as JsonObject).handoff_sha256 = await sha256File(
          path.join(workspace.root, workspace.handoffFile),
        );
        await writeJson(workspace.root, workspace.resultFile, result);
      },
      error: "handoff schema mismatch",
    },
    {
      name: "wrong repository",
      mutate: async (workspace: Workspace) => {
        const handoff = await readJson(workspace.root, workspace.handoffFile);
        handoff.repository = "other/repo";
        await writeJson(workspace.root, workspace.handoffFile, handoff);
        const result = await readJson(workspace.root, workspace.resultFile);
        (result.digests as JsonObject).handoff_sha256 = await sha256File(
          path.join(workspace.root, workspace.handoffFile),
        );
        await writeJson(workspace.root, workspace.resultFile, result);
      },
      error: "handoff repository mismatch",
    },
    {
      name: "wrong review head",
      mutate: async (workspace: Workspace) => {
        const handoff = await readJson(workspace.root, workspace.handoffFile);
        handoff.review_head_sha = "a".repeat(40);
        await writeJson(workspace.root, workspace.handoffFile, handoff);
        const result = await readJson(workspace.root, workspace.resultFile);
        (result.digests as JsonObject).handoff_sha256 = await sha256File(
          path.join(workspace.root, workspace.handoffFile),
        );
        await writeJson(workspace.root, workspace.resultFile, result);
      },
      error: "review head mismatch",
    },
    {
      name: "provider evidence digest drift",
      mutate: async (workspace: Workspace) => {
        const evidence = path.join(workspace.root, workspace.evidenceFile);
        await writeFile(evidence, `${await readFile(evidence, "utf8")}\n`);
      },
      error: "provider scope evidence digest mismatch",
    },
  ])("rejects $name through result consumption", async ({ mutate, error }) => {
    const workspace = await makeWorkspace();
    try {
      process.chdir(workspace.root);
      await mutate(workspace);
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });

      await expect(
        validatePrReviewResultCommandAuthority(
          authorityInput(workspace, validationContext),
        ),
      ).rejects.toThrow(error);
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.root, { recursive: true, force: true });
    }
  });
});

describe("PR-review result validation context", () => {
  it("forwards the result-bound inputs to scope authority", async () => {
    const workspace = await makeWorkspace();
    try {
      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      await validatePrReviewResultCommandAuthority(
        authorityInput(workspace, context),
      );
      expect(scopeCalls).toEqual([
        {
          COUNT_FILE: workspace.countFile,
          HEAD_SHA: workspace.headSha,
          BASE_REF: workspace.baseSha,
          SCOPE_DECISION_FILE: workspace.scopeFile,
          PROVIDER_SCOPE_EVIDENCE_FILE: workspace.evidenceFile,
        },
      ]);
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("reuses one common scope/provider proof while revalidating permissive findings locally", async () => {
    const workspace = await makeWorkspace();
    try {
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = {
        worktreeRoot: workspace.root,
        resultFile: workspace.resultFile,
        repository: "owner/repo",
        prNumber: 42,
        reviewHeadSha: workspace.headSha,
        prReviewDir: workspace.prReviewDir,
        playReviewHelper: workspace.playReviewHelper,
        helperEnv: { COUNT_FILE: workspace.countFile },
        validationContext,
      };

      await validatePrReviewResultCommandAuthority(input);
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe("scope\n");

      await writeFile(
        path.join(workspace.root, "README.md"),
        "tracked dirty state\n",
      );
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );

      await writeFile(
        path.join(workspace.root, workspace.findingsFile),
        '{"schema":"play-review/findings/v3","findings":[],"carry_forward":[],"incomplete_review_routes":[{"route":"independent-review","disposition":"NEEDS_CONTEXT"}]}\n',
      );
      const publishedDigest = await sha256File(
        path.join(workspace.root, workspace.findingsFile),
      );
      await validatePrReviewResultCommandAuthorityForFindingsPublication(
        input,
        publishedDigest,
      );
      await expect(
        validatePrReviewResultCommandAuthority(input),
      ).rejects.toThrow("findings digest mismatch");

      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("streams large dirty-worktree evidence without rejecting valid reviews", async () => {
    const workspace = await makeWorkspace();
    try {
      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, context);
      await validatePrReviewResultCommandAuthority(input);

      await writeFile(
        path.join(workspace.root, "README.md"),
        `${"x".repeat(1_200_000)}\n`,
      );
      await validatePrReviewResultCommandAuthority(input);

      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("binds successful reuse to the resolved helper and helper environment", async () => {
    const workspace = await makeWorkspace();
    try {
      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = {
        ...authorityInput(workspace, context),
        helperEnv: {
          COUNT_FILE: workspace.countFile,
          PATH: process.env.PATH ?? "",
        },
      };
      await validatePrReviewResultCommandAuthority(input);

      const scopeHelper = path.join(
        workspace.prReviewDir,
        "scripts/prior-thread-artifacts.sh",
      );
      await writeFile(
        scopeHelper,
        `${await readFile(scopeHelper, "utf8")}# changed helper bytes\n`,
      );
      await validatePrReviewResultCommandAuthority(input);
      await validatePrReviewResultCommandAuthority({
        ...input,
        helperEnv: {
          ...input.helperEnv,
          PATH: `${input.helperEnv.PATH}${path.delimiter}/changed`,
        },
      });

      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("does not let review-body recovery allowance satisfy later strict validation", async () => {
    const workspace = await makeWorkspace();
    try {
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, validationContext);
      await validatePrReviewResultCommandAuthority(input);
      await writeFile(
        path.join(workspace.root, workspace.reviewBodyFile),
        "Recovered body.\n",
      );

      await validatePrReviewResultCommandAuthorityForReviewBodyRecovery(input);
      await expect(
        validatePrReviewResultCommandAuthority(input),
      ).rejects.toThrow("review body digest mismatch");
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("fails closed when dirty worktree state drifts during common validation", async () => {
    const workspace = await makeWorkspace();
    try {
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const driftFile = path.join(workspace.root, ".gitattributes");
      await expect(
        validatePrReviewResultCommandAuthority({
          ...authorityInput(workspace, validationContext),
          helperEnv: {
            COUNT_FILE: workspace.countFile,
            DRIFT_DURING_SCOPE_FILE: driftFile,
          },
        }),
      ).rejects.toThrow("scope/provider authority changed during validation");
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("does not reuse cached scope authority after a byte-identical path substitution", async () => {
    const workspace = await makeWorkspace();
    try {
      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, context);
      await validatePrReviewResultCommandAuthority(input);
      await substituteScopePath(workspace);
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("does not reuse no-prior authority after the canonical prior artifact appears", async () => {
    const workspace = await makeWorkspace();
    try {
      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, context);
      await validatePrReviewResultCommandAuthority(input);
      await writeJson(
        workspace.root,
        `.ephemeral/topic-${workspace.headSha}-prior-threads.json`,
        { schema: "pr-review/prior-threads/v1" },
      );
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("uses the detached branch slug when canonical prior state appears", async () => {
    const workspace = await makeWorkspace();
    try {
      const fixture = repositories.get(workspace.root);
      if (!fixture) throw new Error("missing workspace fixture");
      fixture.branch = "HEAD";
      const detachedFindings = `.ephemeral/detached-${workspace.headSha}-findings.json`;
      await cp(
        path.join(workspace.root, workspace.findingsFile),
        path.join(workspace.root, detachedFindings),
      );
      const result = await readJson(workspace.root, workspace.resultFile);
      result.findings_file = detachedFindings;
      (result.digests as JsonObject).findings_sha256 = await sha256File(
        path.join(workspace.root, detachedFindings),
      );
      await writeJson(workspace.root, workspace.resultFile, result);

      const context = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, context);
      await validatePrReviewResultCommandAuthority({
        ...input,
        resultFile: workspace.resultFile,
      });
      await writeJson(
        workspace.root,
        `.ephemeral/detached-${workspace.headSha}-prior-threads.json`,
        { schema: "pr-review/prior-threads/v1" },
      );
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("retains a failed sequential authority proof", async () => {
    const workspace = await makeWorkspace();
    try {
      const rejectedContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const rejected = {
        ...authorityInput(workspace, rejectedContext),
        helperEnv: { COUNT_FILE: workspace.countFile, FAIL_SCOPE: "1" },
      };
      await expect(
        validatePrReviewResultCommandAuthority(rejected),
      ).rejects.toThrow("helper command failed");
      await expect(
        validatePrReviewResultCommandAuthority({
          ...rejected,
          helperEnv: { COUNT_FILE: workspace.countFile },
        }),
      ).rejects.toThrow("helper command failed");
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("validates a prior-bound scope decision once before reusing its proof", async () => {
    const workspace = await makeWorkspace({ withPriorThreads: true });
    try {
      await configurePriorFollowup(workspace);
      const priorThreadsFile = `.ephemeral/topic-${workspace.headSha}-prior-threads.json`;
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = {
        worktreeRoot: workspace.root,
        resultFile: workspace.resultFile,
        repository: "owner/repo",
        prNumber: 42,
        reviewHeadSha: workspace.headSha,
        prReviewDir: workspace.prReviewDir,
        playReviewHelper: workspace.playReviewHelper,
        helperEnv: {
          COUNT_FILE: workspace.countFile,
          EXPECT_PRIOR_SCOPE: "1",
          EXPECTED_PRIOR_THREADS_FILE: priorThreadsFile,
        },
        validationContext,
      };

      await validatePrReviewResultCommandAuthority(input);
      await validatePrReviewResultCommandAuthority(input);

      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nprior\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("does not reuse a proof after each bound scope/provider artifact changes", async () => {
    const workspace = await makeWorkspace();
    try {
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, validationContext);
      await validatePrReviewResultCommandAuthority(input);

      await rewriteScopeDecision(workspace, (scope) => ({
        ...scope,
        selection_reason: "Changed selection reason.",
      }));
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );

      await rewriteProviderEvidenceWhitespace(workspace);
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\nscope\n",
      );

      await bindPriorThreads(workspace);
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\nscope\nscope\nprior\n",
      );
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  });

  it("does not consume cached authority after base, head, or worktree identity drift", async () => {
    const workspace = await makeWorkspace();
    const cloneRoot = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-validation-clone-"),
    );
    try {
      const validationContext = await createPrReviewResultValidationContext({
        worktreeRoot: workspace.root,
      });
      const input = authorityInput(workspace, validationContext);
      await validatePrReviewResultCommandAuthority(input);

      await rewriteScopeDecision(workspace, (scope) => ({
        ...scope,
        full_range: `${workspace.alternateBaseSha}..${workspace.headSha}`,
        selected_range: `${workspace.alternateBaseSha}..${workspace.headSha}`,
        candidate_narrow_range: `${workspace.alternateBaseSha}..${workspace.headSha}`,
      }));
      await rewriteProviderEvidenceCanonical(
        workspace,
        workspace.alternateBaseSha,
      );
      await rewriteHandoffBase(workspace, workspace.alternateBaseSha);
      await validatePrReviewResultCommandAuthority(input);
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );

      await expect(
        validatePrReviewResultCommandAuthority({
          ...input,
          reviewHeadSha: "f".repeat(40),
        }),
      ).rejects.toThrow("review head mismatch");
      expect(await readFile(workspace.countFile, "utf8")).toBe(
        "scope\nscope\n",
      );

      repositories.set(await realpath(cloneRoot), {
        branch: "topic",
        helpers: repositories.get(workspace.root)?.helpers,
      });
      await mkdir(path.join(cloneRoot, ".ephemeral"));
      for (const file of [
        workspace.findingsFile,
        workspace.scopeFile,
        workspace.evidenceFile,
        workspace.handoffFile,
        workspace.resultFile,
        workspace.reviewBodyFile,
      ]) {
        await cp(path.join(workspace.root, file), path.join(cloneRoot, file));
      }
      await rewriteHandoffExecution(cloneRoot, workspace);
      await expect(
        validatePrReviewResultCommandAuthority({
          ...input,
          worktreeRoot: cloneRoot,
        }),
      ).rejects.toThrow("validation context worktree root mismatch");
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
      await rm(cloneRoot, { recursive: true, force: true });
    }
  });
});

interface Workspace {
  root: string;
  baseSha: string;
  alternateBaseSha: string;
  headSha: string;
  resultFile: string;
  handoffFile: string;
  scopeFile: string;
  evidenceFile: string;
  reviewBodyFile: string;
  findingsFile: string;
  countFile: string;
  prReviewDir: string;
  playReviewHelper: string;
}

async function makeWorkspace(
  options: { withPriorThreads?: boolean } = {},
): Promise<Workspace> {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "devcanon-validation-context-")),
  );
  await writeFile(path.join(root, "README.md"), "baseline\n");
  await writeFile(path.join(root, ".gitattributes"), "*.ts text\n");
  await mkdir(path.join(root, ".ephemeral"));

  const findingsFile = `.ephemeral/topic-${headSha}-findings.json`;
  const scopeFile = `.ephemeral/topic-${headSha}-scope-decision.json`;
  const evidenceFile = `.ephemeral/topic-${headSha}-provider-scope-evidence.json`;
  const handoffFile = `.ephemeral/pr-42-${headSha}-handoff.json`;
  const resultFile = `.ephemeral/pr-42-${headSha}-result.json`;
  const reviewBodyFile = `.ephemeral/pr-42-${headSha}-review-body.md`;
  const priorThreadsFile = options.withPriorThreads
    ? `.ephemeral/topic-${headSha}-prior-threads.json`
    : null;
  const range = `${baseSha}..${headSha}`;
  const physicalRoot = await realpath(root);

  await writeJson(
    root,
    evidenceFile,
    canonicalProviderScopeEvidence(baseSha, headSha),
  );
  const evidenceDigest = await sha256File(path.join(root, evidenceFile));
  await writeJson(root, findingsFile, {
    schema: "play-review/findings/v3",
    findings: [],
    carry_forward: [],
    incomplete_review_routes: [],
  });
  if (priorThreadsFile !== null) {
    await writeJson(root, priorThreadsFile, {
      schema: "pr-review/prior-threads/v1",
    });
  }
  await writeFile(path.join(root, reviewBodyFile), "Review body.\n");
  await writeJson(root, scopeFile, {
    schema: "pr-review/scope-decision/v1",
    surface: "pr-review",
    head_sha: headSha,
    selection_reason: "Initial review.",
    selected_range: range,
    full_range: range,
    is_followup_narrow: false,
    language_hints: ["ts"],
    changed_files: ["reviewed.ts"],
    escalation_reasons: ["not-followup"],
    candidate_narrow_range: range,
    mode: "initial",
    last_reviewed_sha: null,
    prior_context:
      priorThreadsFile === null
        ? { kind: "none", path: null }
        : { kind: "github-prior-threads", path: priorThreadsFile },
    mechanical_facts: {
      changed_file_count: 1,
      followup_sha_usable: false,
      mechanical_escalate_full: true,
      mechanical_escalation_reason: "not-followup",
    },
    semantic_decision: { checked: true, ambiguous: false, notes: "" },
    artifacts: {
      provider_scope_evidence_file: evidenceFile,
      provider_scope_evidence_sha256: evidenceDigest,
    },
  });
  await writeJson(root, handoffFile, {
    schema: "pr-review/handoff/v1",
    pr_number: 42,
    repository: "owner/repo",
    execution: { kind: "review-worktree", working_directory: physicalRoot },
    base_ref: "main",
    head_ref: "topic",
    review_scope_base_ref: baseSha,
    active_diff_range: range,
    full_pr_diff_range: range,
    review_head_sha: headSha,
    mode: "github-post",
    language_hints: ["ts"],
    follow_up: {
      state: "initial",
      last_reviewed_sha: null,
      is_followup_narrow: false,
    },
    artifacts: {
      scope_decision_file: scopeFile,
      prior_threads_file: priorThreadsFile,
      provider_scope_evidence_file: evidenceFile,
      provider_scope_evidence_sha256: evidenceDigest,
    },
  });
  await writeJson(root, resultFile, {
    schema: "pr-review/result/v1",
    pr_number: 42,
    repository: "owner/repo",
    review_head_sha: headSha,
    findings_file: findingsFile,
    review_body_file: reviewBodyFile,
    context_file: null,
    artifacts: {
      handoff_file: handoffFile,
      scope_decision_file: scopeFile,
      prior_threads_file: priorThreadsFile,
      rendered_preview_file: null,
      provider_scope_evidence_file: evidenceFile,
    },
    digests: {
      handoff_sha256: await sha256File(path.join(root, handoffFile)),
      findings_sha256: await sha256File(path.join(root, findingsFile)),
      review_body_sha256: await sha256File(path.join(root, reviewBodyFile)),
      context_sha256: null,
      scope_decision_sha256: await sha256File(path.join(root, scopeFile)),
      prior_threads_sha256:
        priorThreadsFile === null
          ? null
          : await sha256File(path.join(root, priorThreadsFile)),
      rendered_preview_sha256: null,
      provider_scope_evidence_sha256: evidenceDigest,
    },
    scope_decision: {
      summary: "Initial review.",
      selected_range: range,
      full_range: range,
      is_followup_narrow: false,
    },
    presentation: { status: "preview-current", notes: null },
    validation: {
      status: "valid",
      findings_validated: true,
      scope_decision_validated: true,
    },
  });
  const helpers = path.join(root, "helpers");
  const prReviewDir = path.join(helpers, "pr-review");
  const countFile = path.join(root, "scope-count.txt");
  await mkdir(path.join(prReviewDir, "scripts"), { recursive: true });
  await writeExecutable(
    path.join(prReviewDir, "scripts", "prior-thread-artifacts.sh"),
    "scope authority fixture\n",
  );
  const playReviewHelper = await writeExecutable(
    path.join(helpers, "play-review.sh"),
    "findings authority fixture\n",
  );
  repositories.set(root, {
    branch: "topic",
    helpers: { prReviewDir, playReviewHelper, countFile },
  });
  return {
    root,
    baseSha,
    alternateBaseSha,
    headSha,
    resultFile,
    handoffFile,
    scopeFile,
    evidenceFile,
    reviewBodyFile,
    findingsFile,
    countFile,
    prReviewDir,
    playReviewHelper,
  };
}

function canonicalProviderScopeEvidence(
  baseSha: string,
  headSha: string,
): JsonObject {
  const range = `${baseSha}..${headSha}`;
  const diffDigest = createHash("sha256")
    .update("reviewed source diff fixture")
    .digest("hex");
  const entry = {
    path: "reviewed.ts",
    status: "added",
    previous_path: null,
    additions: 1,
    deletions: 0,
    changes: 1,
    patch_sha256: diffDigest,
    patch_available: true,
  };
  return {
    schema: "pr-review/provider-scope-evidence/v2",
    provider: "github",
    repository: "owner/repo",
    pr_number: 42,
    baseRefOid: baseSha,
    headRefOid: headSha,
    provider_pr_diff_base_sha: baseSha,
    local_review_head_sha: headSha,
    full_pr_diff_range: range,
    evidence_complete: true,
    digest_provenance: {
      schema: "pr-review/digest-provenance/v1",
      provider_diff: "canonical-git-diff/v1",
      local_diff: "canonical-git-diff/v1",
      provider_patches: "canonical-git-diff/v1",
      local_patches: "canonical-git-diff/v1",
    },
    provider_files: [entry],
    local_files: [entry],
    provider_diff_sha256: diffDigest,
    local_diff_sha256: diffDigest,
  };
}

function authorityInput(
  workspace: Workspace,
  validationContext: Awaited<
    ReturnType<typeof createPrReviewResultValidationContext>
  >,
) {
  return {
    worktreeRoot: workspace.root,
    resultFile: workspace.resultFile,
    repository: "owner/repo",
    prNumber: 42,
    reviewHeadSha: workspace.headSha,
    prReviewDir: workspace.prReviewDir,
    playReviewHelper: workspace.playReviewHelper,
    helperEnv: { COUNT_FILE: workspace.countFile },
    validationContext,
  };
}

type JsonObject = Record<string, unknown>;

async function rewriteScopeDecision(
  workspace: Workspace,
  rewrite: (scope: JsonObject) => JsonObject,
): Promise<void> {
  const scope = rewrite(await readJson(workspace.root, workspace.scopeFile));
  await writeJson(workspace.root, workspace.scopeFile, scope);
  await synchronizeBindings(workspace);
}

async function rewriteProviderEvidence(
  workspace: Workspace,
  rewrite: (evidence: JsonObject) => JsonObject,
): Promise<void> {
  const evidence = rewrite(
    await readJson(workspace.root, workspace.evidenceFile),
  );
  await writeJson(workspace.root, workspace.evidenceFile, evidence);
  const scope = await readJson(workspace.root, workspace.scopeFile);
  const artifacts = scope.artifacts as JsonObject;
  artifacts.provider_scope_evidence_sha256 = await sha256File(
    path.join(workspace.root, workspace.evidenceFile),
  );
  await writeJson(workspace.root, workspace.scopeFile, scope);
  await synchronizeBindings(workspace);
}

async function rewriteProviderEvidenceWhitespace(
  workspace: Workspace,
): Promise<void> {
  const evidencePath = path.join(workspace.root, workspace.evidenceFile);
  await writeFile(evidencePath, `${await readFile(evidencePath, "utf8")}\n`);
  const scope = await readJson(workspace.root, workspace.scopeFile);
  const artifacts = scope.artifacts as JsonObject;
  artifacts.provider_scope_evidence_sha256 = await sha256File(evidencePath);
  await writeJson(workspace.root, workspace.scopeFile, scope);
  await synchronizeBindings(workspace);
}

async function rewriteProviderEvidenceCanonical(
  workspace: Workspace,
  baseSha: string,
): Promise<void> {
  await writeJson(
    workspace.root,
    workspace.evidenceFile,
    canonicalProviderScopeEvidence(baseSha, workspace.headSha),
  );
  const scope = await readJson(workspace.root, workspace.scopeFile);
  const artifacts = scope.artifacts as JsonObject;
  artifacts.provider_scope_evidence_sha256 = await sha256File(
    path.join(workspace.root, workspace.evidenceFile),
  );
  await writeJson(workspace.root, workspace.scopeFile, scope);
  await synchronizeBindings(workspace);
}

async function configurePriorFollowup(workspace: Workspace): Promise<void> {
  const priorThreadsFile = `.ephemeral/topic-${workspace.headSha}-prior-threads.json`;
  await writeJson(
    workspace.root,
    priorThreadsFile,
    priorThreadsEnvelope(workspace.headSha),
  );
  const scope = await readJson(workspace.root, workspace.scopeFile);
  const narrowRange = `${workspace.baseSha}..HEAD`;
  scope.mode = "follow-up";
  scope.last_reviewed_sha = workspace.baseSha;
  scope.is_followup_narrow = true;
  scope.selected_range = narrowRange;
  scope.candidate_narrow_range = narrowRange;
  scope.escalation_reasons = [];
  scope.prior_context = {
    kind: "github-prior-threads",
    path: priorThreadsFile,
  };
  scope.mechanical_facts = {
    changed_file_count: 1,
    followup_sha_usable: true,
    mechanical_escalate_full: false,
    mechanical_escalation_reason: "",
  };
  await writeJson(workspace.root, workspace.scopeFile, scope);
  const handoff = await readJson(workspace.root, workspace.handoffFile);
  handoff.follow_up = {
    state: "follow-up-narrow",
    last_reviewed_sha: workspace.baseSha,
    is_followup_narrow: true,
  };
  handoff.active_diff_range = narrowRange;
  await writeJson(workspace.root, workspace.handoffFile, handoff);
  await synchronizeBindings(workspace);
}

function priorThreadsEnvelope(headSha: string): JsonObject {
  return {
    schema: "pr-review/prior-threads/v1",
    provider: "github",
    pr_number: 42,
    head_sha: headSha,
    threads: [
      {
        thread_id: "PRRT_kwDOExample",
        is_resolved: false,
        is_outdated: false,
        path: "reviewed.ts",
        line: 1,
        original_line: 1,
        start_line: null,
        original_start_line: null,
        classification: "actionable",
        model_context: "include",
        staleness_reason: "",
        comments: [
          {
            author: "reviewer",
            author_association: "MEMBER",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:01Z",
            body: "Please check this.",
            is_bot: false,
            minimized_reason: null,
          },
        ],
        summary: "",
      },
    ],
    dropped: [
      {
        thread_id: "PRRT_kwDODropped",
        classification: "resolved",
        reason: "Thread is resolved.",
      },
    ],
  };
}

async function bindPriorThreads(workspace: Workspace): Promise<void> {
  const priorThreadsFile = `.ephemeral/topic-${workspace.headSha}-prior-threads.json`;
  await writeJson(workspace.root, priorThreadsFile, {
    schema: "pr-review/prior-threads/v1",
  });
  const scope = await readJson(workspace.root, workspace.scopeFile);
  scope.prior_context = {
    kind: "github-prior-threads",
    path: priorThreadsFile,
  };
  await writeJson(workspace.root, workspace.scopeFile, scope);
  await synchronizeBindings(workspace);
}

async function substituteScopePath(workspace: Workspace): Promise<void> {
  const replacement = `.ephemeral/substitute-${workspace.headSha}-scope-decision.json`;
  await cp(
    path.join(workspace.root, workspace.scopeFile),
    path.join(workspace.root, replacement),
  );
  const handoff = await readJson(workspace.root, workspace.handoffFile);
  (handoff.artifacts as JsonObject).scope_decision_file = replacement;
  await writeJson(workspace.root, workspace.handoffFile, handoff);
  const result = await readJson(workspace.root, workspace.resultFile);
  (result.artifacts as JsonObject).scope_decision_file = replacement;
  (result.digests as JsonObject).handoff_sha256 = await sha256File(
    path.join(workspace.root, workspace.handoffFile),
  );
  await writeJson(workspace.root, workspace.resultFile, result);
}

async function rewriteHandoffBase(
  workspace: Workspace,
  baseSha: string,
): Promise<void> {
  const handoff = await readJson(workspace.root, workspace.handoffFile);
  const range = `${baseSha}..${workspace.headSha}`;
  handoff.review_scope_base_ref = baseSha;
  handoff.active_diff_range = range;
  handoff.full_pr_diff_range = range;
  await writeJson(workspace.root, workspace.handoffFile, handoff);
  await synchronizeBindings(workspace);
}

async function rewriteHandoffExecution(
  cloneRoot: string,
  workspace: Workspace,
): Promise<void> {
  const handoff = await readJson(cloneRoot, workspace.handoffFile);
  (handoff.execution as JsonObject).working_directory =
    await realpath(cloneRoot);
  await writeJson(cloneRoot, workspace.handoffFile, handoff);
  const result = await readJson(cloneRoot, workspace.resultFile);
  (result.digests as JsonObject).handoff_sha256 = await sha256File(
    path.join(cloneRoot, workspace.handoffFile),
  );
  await writeJson(cloneRoot, workspace.resultFile, result);
}

async function synchronizeBindings(workspace: Workspace): Promise<void> {
  const scope = await readJson(workspace.root, workspace.scopeFile);
  const evidenceDigest = await sha256File(
    path.join(workspace.root, workspace.evidenceFile),
  );
  const scopeDigest = await sha256File(
    path.join(workspace.root, workspace.scopeFile),
  );
  const priorContext = scope.prior_context as JsonObject;
  const priorThreadsFile = priorContext.path as string | null;
  const handoff = await readJson(workspace.root, workspace.handoffFile);
  const handoffArtifacts = handoff.artifacts as JsonObject;
  handoffArtifacts.prior_threads_file = priorThreadsFile;
  handoffArtifacts.provider_scope_evidence_sha256 = evidenceDigest;
  await writeJson(workspace.root, workspace.handoffFile, handoff);

  const result = await readJson(workspace.root, workspace.resultFile);
  const artifacts = result.artifacts as JsonObject;
  const digests = result.digests as JsonObject;
  const summary = result.scope_decision as JsonObject;
  artifacts.prior_threads_file = priorThreadsFile;
  digests.handoff_sha256 = await sha256File(
    path.join(workspace.root, workspace.handoffFile),
  );
  digests.scope_decision_sha256 = scopeDigest;
  digests.provider_scope_evidence_sha256 = evidenceDigest;
  digests.prior_threads_sha256 =
    priorThreadsFile === null
      ? null
      : await sha256File(path.join(workspace.root, priorThreadsFile));
  summary.summary = scope.selection_reason;
  summary.selected_range = scope.selected_range;
  summary.full_range = scope.full_range;
  summary.is_followup_narrow = scope.is_followup_narrow;
  await writeJson(workspace.root, workspace.resultFile, result);
}

async function readJson(root: string, file: string): Promise<JsonObject> {
  return JSON.parse(
    await readFile(path.join(root, file), "utf8"),
  ) as JsonObject;
}

async function writeJson(
  root: string,
  file: string,
  value: unknown,
): Promise<void> {
  await writeFile(path.join(root, file), `${JSON.stringify(value)}\n`);
}

async function writeExecutable(
  file: string,
  contents: string,
): Promise<string> {
  await writeFile(file, contents);
  await chmod(file, 0o755);
  return file;
}

async function sha256File(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}
