import { createHash } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPrReviewLeaseFixtures } from "../__test-helpers__/pr-review-lease-fixtures.js";
import { runPlayReviewSharedContextCommand } from "./play-review-shared-context.js";
import type { PrReviewLease } from "./pr-review-leases.js";
import * as resultAuthority from "./pr-review-result-validation.js";
import { anchorPath } from "./removal-owner.js";
import { encodeReviewFileIdentity } from "./review-artifacts.js";

type GitResponse = (args: readonly string[]) => Promise<string>;
let unexpectedGit: string[][] = [];
let sessionGit: GitResponse | undefined;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const execFile = Object.assign(actual.execFile.bind(null), {
    [promisify.custom]: async (
      file: string,
      args: string[],
      options?: object,
    ) => {
      if (file === "git") {
        if (!sessionGit) throw new Error("Missing Git fixture");
        return { stdout: await sessionGit(args), stderr: "" };
      }
      return promisify(actual.execFile)(file, args, options);
    },
  });
  return { ...actual, execFile };
});

vi.mock("./git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git.js")>();
  return {
    ...actual,
    async runGitStdoutSha256(args: readonly string[]) {
      if (!sessionGit) throw new Error("Missing Git fixture");
      const stdout = await sessionGit(args);
      return {
        stdoutSha256: createHash("sha256").update(stdout).digest("hex"),
        stderr: "",
      };
    },
  };
});

afterEach(() => {
  sessionGit = undefined;
  const unexpected = unexpectedGit;
  unexpectedGit = [];
  expect(unexpected).toEqual([]);
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: vi.fn(actual.link),
    open: vi.fn(actual.open),
    rm: vi.fn(actual.rm),
    writeFile: vi.fn(actual.writeFile),
  };
});

const {
  rm,
  runPrReviewLeasesCommand,
  readLease,
  sha256File,
  discoveryWorktreeDigest,
  abortedCommandLease,
  gatedCommandLease,
  setTerminalAdvanceEnv,
  postedCommandLease,
  writeResultArtifact,
  writeApprovedReviewArtifact,
  writeValidatedPayloadArtifact,
  reviewPayload,
  commandHarness,
  originalCwd,
} = createPrReviewLeaseFixtures({ scratchOnly: true });

async function setSessionCreateFixture(
  output?: "ignored-worktree" | "git-admin",
  retained = false,
  useCanonicalPath = true,
) {
  const root = await realpath(await commandHarness.createScratchRoot());
  const head = "1".repeat(40);
  const commonDir = path.join(root, ".git");
  const canonical = useCanonicalPath
    ? path.join(root, ".worktrees", "pr-432-review")
    : path.join(root, "noncanonical-review");
  const gitDir = path.join(commonDir, "worktrees", "pr-432-review");
  const ephemeral = path.join(root, ".ephemeral");
  const reservationPath = path.join(
    ephemeral,
    "pr-432-session-create-reservation.json",
  );
  const leasePath = path.join(
    ephemeral,
    `pr-432-${discoveryWorktreeDigest(canonical)}-lease.json`,
  );
  await mkdir(commonDir);
  await mkdir(ephemeral);
  process.chdir(root);
  Object.assign(process.env, {
    REPOSITORY: "owner/repo",
    PR_NUMBER: "432",
    PRIMARY_REPOSITORY_ROOT: root,
    HEAD_SHA: head,
    BASE_REF: "main",
    HEAD_REF: "topic",
    UPDATED_AT: "2026-07-31T00:00:00Z",
  });

  const outputPath =
    output === "git-admin"
      ? path.join(gitDir, "session-hook-output")
      : path.join(canonical, "ignored-session-hook-output.txt");
  const nextHead = "2".repeat(40);
  const tag = "3".repeat(40);
  const state = {
    partialRollback: false,
    unavailable: false,
    registrations: new Set(retained ? [canonical] : []),
    head,
    afterCheckout: async () => {},
    tracked: new Set<string>(),
  };
  if (retained) {
    await mkdir(path.join(canonical, ".ephemeral"), { recursive: true });
    await mkdir(gitDir, { recursive: true });
  }
  const calls: string[][] = [];
  const unexpected = unexpectedGit;
  sessionGit = async (args) => {
    calls.push([...args]);
    const [flag, cwd, ...command] =
      args[0] === "--no-optional-locks" ? args.slice(1) : args;
    if (
      process.cwd() === canonical &&
      args.join(" ") === "diff --no-ext-diff --no-textconv --binary HEAD --"
    )
      return "";
    if (process.cwd() === canonical && flag === "rev-parse") {
      if (cwd === "--abbrev-ref" && command.join(" ") === "HEAD")
        return "HEAD\n";
      if (cwd === "--show-toplevel" && command.length === 0)
        return `${canonical}\n`;
      if (cwd === "HEAD" && command.length === 0) return `${state.head}\n`;
    }
    const request = command.join(" ");
    if (flag === "-C" && cwd === root) {
      if (request === "rev-parse --path-format=absolute --show-toplevel")
        return `${root}\n`;
      if (request === "rev-parse --path-format=absolute --git-common-dir")
        return `${commonDir}\n`;
      if (
        request === "rev-parse --absolute-git-dir" ||
        request === "rev-parse --path-format=absolute --git-dir"
      )
        return `${commonDir}\n`;
      if (
        request === `cat-file -t ${head}` ||
        request === `cat-file -t ${nextHead}`
      )
        return "commit\n";
      if (request === `cat-file -t ${tag}`) return "tag\n";
      if (request === `cat-file -t ${"b".repeat(40)}`)
        throw Object.assign(new Error("missing object"), { code: 128 });
      if (request === "worktree list --porcelain -z") {
        if (state.unavailable) throw Error("registration unavailable");
        return [root, ...state.registrations]
          .map(
            (directory) =>
              `worktree ${directory}\0HEAD ${directory === root ? "4".repeat(40) : state.head}\0\0`,
          )
          .join("");
      }
      if (state.partialRollback && request === `worktree remove ${canonical}`) {
        state.registrations.delete(canonical);
        throw Object.assign(Error("simulated partial rollback"), { code: 128 });
      }
      if (request === `worktree add --detach ${canonical} ${head}`) {
        await mkdir(canonical, { recursive: true });
        await mkdir(gitDir, { recursive: true });
        if (output) await writeFile(outputPath, "retained\n");
        state.registrations.add(canonical);
        return "";
      }
    }
    if (flag === "-C" && state.registrations.has(cwd ?? "")) {
      if (request === "rev-parse --show-toplevel") return `${cwd}\n`;
      if (request === "rev-parse --path-format=absolute --git-common-dir")
        return `${commonDir}\n`;
      if (
        request === "rev-parse --absolute-git-dir" ||
        request === "rev-parse --path-format=absolute --git-dir"
      )
        return `${gitDir}\n`;
      if (request === "rev-parse HEAD") return `${state.head}\n`;
      if (
        request === `checkout --no-overwrite-ignore --detach ${nextHead}` &&
        cwd === canonical
      ) {
        state.head = nextHead;
        await state.afterCheckout();
        return "";
      }
      if (
        command[0] === "ls-files" &&
        command[1] === "-z" &&
        command[2] === "--" &&
        command.length === 4
      ) {
        const target = command[3] ?? "";
        return state.tracked.has(target) ? `${target}\0` : "";
      }
      if (
        command[0] === "ls-files" &&
        command[1] === "--error-unmatch" &&
        command[2] === "--" &&
        command.length === 4
      ) {
        const target = command[3] ?? "";
        if (state.tracked.has(target)) return `${target}\n`;
        throw Object.assign(new Error("untracked path"), { code: 1 });
      }
      if (request === "symbolic-ref -q HEAD")
        throw Object.assign(new Error("detached HEAD"), { code: 1 });
      if (
        request === "status --porcelain" ||
        request === "status --porcelain --ignored" ||
        request ===
          "--no-optional-locks status --porcelain=v1 --untracked-files=normal --ignore-submodules=none"
      ) {
        const entries = await readdir(cwd ?? canonical);
        if (entries.includes("dirty.txt")) return "?? dirty.txt\n";
        if (entries.includes("resumed-session.txt"))
          return "?? resumed-session.txt\n";
        if (output === "ignored-worktree" && request.endsWith("--ignored"))
          return "!! ignored-session-hook-output.txt\n";
        return "";
      }
    }
    unexpected.push([...args]);
    throw new Error(`Unexpected Git invocation: ${JSON.stringify(args)}`);
  };

  function expectGitCustody() {
    expect(unexpected).toEqual([]);
    expect(
      calls.filter((args) => args[2] === "worktree" && args[3] !== "list"),
    ).toEqual([["-C", root, "worktree", "add", "--detach", canonical, head]]);
  }
  return {
    root,
    nextHead,
    tag,
    state,
    calls,
    unexpected,
    canonical,
    head,
    leasePath,
    reservationPath,
    outputPath,
    expectGitCustody,
  };
}

async function makeTerminalAdvanceRefusalFixture({
  canonical,
}: { canonical: boolean }) {
  const git = await setSessionCreateFixture(undefined, true, canonical);
  const worktree = git.canonical;
  const worktreeDigest = discoveryWorktreeDigest(worktree);
  const leaseFile = path
    .relative(git.root, git.leasePath)
    .split(path.sep)
    .join("/");
  const handoffFile = ".ephemeral/pr-432-retained-handoff.json";
  const lease = abortedCommandLease(leaseFile, worktree, worktreeDigest);
  lease.artifacts.handoff_file = handoffFile;
  const leaseBytes = `${JSON.stringify(lease, null, 2)}\n`;
  const handoffBytes = `${JSON.stringify({ repository: "owner/repo", pr_number: 432, base_ref: "main", head_ref: "topic" })}\n`;
  await writeFile(git.leasePath, leaseBytes);
  await writeFile(path.join(worktree, handoffFile), handoffBytes);
  return {
    git,
    worktree,
    oldHead: git.head,
    newHead: git.nextHead,
    leasePath: git.leasePath,
    leaseBytes,
    archiveName: `pr-432-${worktreeDigest}-20260611T000100-aborted-archived-lease.json`,
    handoffFile,
    handoffBytes,
  };
}

type TerminalFixture = Awaited<
  ReturnType<typeof makeTerminalAdvanceRefusalFixture>
>;

async function addAmbiguousTerminalCandidate(fixture: TerminalFixture) {
  const worktree = path.join(fixture.git.root, "second-review");
  await mkdir(worktree);
  fixture.git.state.registrations.add(worktree);
  const digest = discoveryWorktreeDigest(worktree);
  const leaseFile = `.ephemeral/pr-432-${digest}-lease.json`;
  await writeFile(
    path.join(fixture.git.root, leaseFile),
    JSON.stringify(abortedCommandLease(leaseFile, worktree, digest)),
  );
}

async function expectTerminalAdvanceUnchanged(
  fixture: TerminalFixture,
  result: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>,
  error?: string,
  expectedLeaseBytes = fixture.leaseBytes,
) {
  if (error) {
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: `${error}\n` });
  } else {
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "conflict",
      reason: "discovery-not-create",
    });
  }
  expect(fixture.git.unexpected).toEqual([]);
  expect(
    fixture.git.calls.filter(
      (args) =>
        args.includes("checkout") ||
        (args.includes("worktree") && !args.includes("list")),
    ),
  ).toEqual([]);
  await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
    expectedLeaseBytes,
  );
  await expect(
    readFile(path.join(fixture.worktree, fixture.handoffFile), "utf8"),
  ).resolves.toBe(fixture.handoffBytes);
  await expect(lstat(fixture.git.reservationPath)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    lstat(path.join(fixture.git.root, ".ephemeral", fixture.archiveName)),
  ).rejects.toMatchObject({ code: "ENOENT" });
}

describe("pr-review lease command validation", () => {
  it("uses a fresh root-bound authority context for each Phase 6 status gate", async () => {
    const git = await setSessionCreateFixture(undefined, true);
    const worktreeRoot = git.canonical;
    const worktreeDigest = discoveryWorktreeDigest(worktreeRoot);
    const leaseFile = `.ephemeral/pr-432-${worktreeDigest}-lease.json`;
    const resultFile = `.ephemeral/pr-432-${git.head}-result.json`;
    const result = {
      repository: "owner/repo",
      pr_number: 432,
      review_head_sha: git.head,
      presentation: { status: "preview-current" },
    };
    const context = vi.spyOn(
      resultAuthority,
      "createPrReviewResultValidationContext",
    );
    const validate = vi
      .spyOn(resultAuthority, "validatePrReviewResultCommandAuthority")
      .mockResolvedValue({ result, handoff: {} });

    try {
      const resultPath = path.join(worktreeRoot, resultFile);
      await writeFile(resultPath, JSON.stringify(result));
      const lease = gatedCommandLease({
        leaseFile,
        worktreePath: worktreeRoot,
        worktreeDigest,
        resultFile,
        resultSha256: await sha256File(resultPath),
      });
      await writeFile(git.leasePath, JSON.stringify(lease));
      Object.assign(process.env, {
        LEASE_FILE: leaseFile,
        RESULT_FILE: resultFile,
        WORKTREE_PATH: worktreeRoot,
      });

      for (const invocation of [1, 2]) {
        const status = await runPrReviewLeasesCommand(["read-status"]);
        expect(status.exitCode, status.stderr).toBe(0);
        expect(context).toHaveBeenCalledTimes(invocation);
        expect(context).toHaveBeenLastCalledWith({ worktreeRoot });
        expect(validate).toHaveBeenCalledTimes(invocation);
        expect(validate).toHaveBeenLastCalledWith(
          expect.objectContaining({
            worktreeRoot,
            resultFile,
            reviewHeadSha: git.head,
            validationContext:
              await context.mock.results[invocation - 1]?.value,
          }),
        );
      }
      const [first, second] = validate.mock.calls;
      expect(first?.[0].validationContext).toBeDefined();
      expect(second?.[0].validationContext).not.toBe(
        first?.[0].validationContext,
      );
    } finally {
      context.mockRestore();
      validate.mockRestore();
      process.chdir(originalCwd);
    }
  });

  it("leaves retained terminals unchanged without exact terminal-advance opt-in", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    try {
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);
      Reflect.deleteProperty(process.env, "ALLOW_TERMINAL_ADVANCE");
      await expectTerminalAdvanceUnchanged(
        fixture,
        await runPrReviewLeasesCommand(["session-create"]),
      );
      process.env.ALLOW_TERMINAL_ADVANCE = "true";
      await expectTerminalAdvanceUnchanged(
        fixture,
        await runPrReviewLeasesCommand(["session-create"]),
        "ALLOW_TERMINAL_ADVANCE must be yes when supplied",
      );
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("advances a complete posted artifact family without retaining unmanaged evidence", async () => {
    const git = await setSessionCreateFixture(undefined, true);
    const workspace = {
      primary: git.root,
      physicalPrimary: git.root,
      worktree: git.canonical,
      physicalWorktree: git.canonical,
      reviewHead: git.head,
      resultFile: `.ephemeral/pr-432-${git.head}-result.json`,
      leaseFile: path
        .relative(git.root, git.leasePath)
        .split(path.sep)
        .join("/"),
      worktreeDigest: discoveryWorktreeDigest(git.canonical),
    };
    const approvedReviewFile = `.ephemeral/topic-${workspace.reviewHead}-approved-review.json`;
    const validatedPayloadFile = await writeValidatedPayloadArtifact(
      workspace.worktree,
      workspace.reviewHead,
    );
    const reviewPayloadFile = `.ephemeral/review-topic-${workspace.reviewHead}-review-payload.json`;

    try {
      await writeFile(path.join(workspace.worktree, "README.md"), "baseline\n");
      await writeResultArtifact(
        workspace.worktree,
        workspace.physicalWorktree,
        workspace.resultFile,
        workspace.reviewHead,
        "preview-current",
        true,
        "detached",
      );
      const inputFile = `.ephemeral/detached-${workspace.reviewHead}-review-context-input.json`;
      const contextFile = `.ephemeral/detached-${workspace.reviewHead}-review-context.md`;
      const detachedFindingsFile = `.ephemeral/detached-${workspace.reviewHead}-findings.json`;
      const contextInput = JSON.parse(
        await readFile(path.join(workspace.worktree, inputFile), "utf8"),
      );
      const originalDocBytes = Buffer.byteLength(
        await readFile(path.join(workspace.worktree, "README.md")),
      );
      contextInput.prior_review_context = {
        records: [
          {
            source: {
              kind: "verified-repository-doc-navigation",
              reference: "README.md",
            },
            bytes: originalDocBytes,
            summary: `head:${workspace.reviewHead}; side:head; verified read`,
            untrusted: true,
          },
          {
            source: { kind: "github-review-thread", reference: "README.md" },
            bytes: originalDocBytes,
            summary: "Earlier review prose is ordinary untrusted context.",
            untrusted: true,
          },
        ],
      };
      await writeFile(
        path.join(workspace.worktree, inputFile),
        `${JSON.stringify(contextInput)}\n`,
      );
      process.chdir(workspace.worktree);
      Object.assign(process.env, {
        HEAD_SHA: workspace.reviewHead,
        FINDINGS_FILE: detachedFindingsFile,
        REVIEW_CONTEXT_INPUT_FILE: inputFile,
        REVIEW_CONTEXT_OUTPUT_FILE: contextFile,
      });
      const rebuilt = await runPlayReviewSharedContextCommand([
        "build-review-context",
      ]);
      expect(rebuilt.exitCode, rebuilt.stderr).toBe(0);
      const resultArtifact = JSON.parse(
        await readFile(
          path.join(workspace.worktree, workspace.resultFile),
          "utf8",
        ),
      );
      resultArtifact.digests.context_sha256 = await sha256File(
        path.join(workspace.worktree, contextFile),
      );
      await writeFile(
        path.join(workspace.worktree, workspace.resultFile),
        `${JSON.stringify(resultArtifact, null, 2)}\n`,
      );
      const resultSha256 = await sha256File(
        path.join(workspace.worktree, workspace.resultFile),
      );
      await writeApprovedReviewArtifact(
        workspace.worktree,
        approvedReviewFile,
        workspace.reviewHead,
      );
      await writeFile(
        path.join(workspace.worktree, reviewPayloadFile),
        `${JSON.stringify(reviewPayload(workspace.reviewHead))}\n`,
      );
      const posted = postedCommandLease({
        leaseFile: workspace.leaseFile,
        worktreePath: workspace.physicalWorktree,
        worktreeDigest: workspace.worktreeDigest,
        resultFile: workspace.resultFile,
        resultSha256,
        approvedReviewFile,
        validatedPayloadFile,
      });
      const oldLeaseBytes = `${JSON.stringify(posted, null, 2)}\n`;
      await writeFile(
        path.join(workspace.primary, workspace.leaseFile),
        oldLeaseBytes,
      );
      const newHead = git.nextHead;
      const diagnosticsDirectory = path.join(
        workspace.physicalPrimary,
        ".ephemeral",
        "pr-432-controller-diagnostics-advance-run",
      );
      await mkdir(diagnosticsDirectory);
      const diagnosticsFile = path.join(
        diagnosticsDirectory,
        "terminal-report.txt",
      );
      const diagnosticBytes = "terminal report before advancement\n";
      await writeFile(diagnosticsFile, diagnosticBytes);
      process.chdir(workspace.physicalPrimary);
      setTerminalAdvanceEnv(workspace.primary, newHead);
      const skills = path.join(commandHarness.suiteRoot, "h", "skills");
      process.env.PR_REVIEW_DIR = path.join(skills, "pr-review");
      process.env.PR_REVIEW_MANIFEST_HELPER_SCRIPT = path.join(
        skills,
        "pr-review/scripts/review-manifests.sh",
      );
      process.env.PR_REVIEW_LEASE_HELPER_SCRIPT = path.join(
        skills,
        "pr-review/scripts/review-leases.sh",
      );
      process.env.PLAY_REVIEW_HELPER = path.join(
        skills,
        "play-review/scripts/review-artifacts.sh",
      );

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "success",
        canonical_worktree_path: workspace.physicalWorktree,
        immutable_head: newHead,
        lease_file: workspace.leaseFile,
      });
      await expect(readFile(diagnosticsFile, "utf8")).resolves.toBe(
        diagnosticBytes,
      );
      expect(await readLease(workspace.primary, workspace.leaseFile)).toEqual({
        schema: "pr-review/lease/v1",
        repository: "owner/repo",
        pr_number: 432,
        state: "created",
        base_ref: "main",
        head_ref: "topic",
        worktree_path: workspace.physicalWorktree,
        worktree_digest: workspace.worktreeDigest,
        lease_file: workspace.leaseFile,
        created_at: "2026-07-31T00:00:00Z",
        updated_at: "2026-07-31T00:00:00Z",
        artifacts: {
          handoff_file: null,
          result_file: null,
          approved_review_file: null,
          validated_payload_file: null,
        },
        validation: {
          result_manifest: { status: null, validated_at: null, sha256: null },
        },
        presentation: { presented_at: null, status: null },
        terminal: { finished_at: null, reason: null },
        failure: { phase: null, reason: null, recoverability: null },
        github: {
          github_post_attempted: false,
          github_post_result: "not-attempted",
          github_posted_at: null,
        },
      });
      await expect(
        readdir(path.join(workspace.worktree, ".ephemeral")),
      ).resolves.toEqual([]);
      expect(git.calls.filter((args) => args.includes("checkout"))).toEqual([
        [
          "-C",
          workspace.worktree,
          "checkout",
          "--no-overwrite-ignore",
          "--detach",
          newHead,
        ],
      ]);
      expect(git.unexpected).toEqual([]);
      await expect(
        readFile(
          path.join(
            workspace.primary,
            `.ephemeral/pr-432-${workspace.worktreeDigest}-20260611T000300-posted-archived-lease.json`,
          ),
          "utf8",
        ),
      ).resolves.toBe(oldLeaseBytes);
      await expect(
        lstat(
          path.join(
            workspace.primary,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("retains changed terminal artifacts and the reservation after head advancement", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const {
      worktree: canonical,
      newHead,
      handoffFile,
      leasePath,
      leaseBytes,
    } = fixture;
    const target = path.join(canonical, handoffFile);
    fixture.git.state.afterCheckout = () => writeFile(target, "changed\n");
    setTerminalAdvanceEnv(fixture.git.root, newHead);

    const result = await runPrReviewLeasesCommand(["session-create"]);

    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "manual-cleanup",
      reason: "rollback-incomplete",
      immutable_head: newHead,
    });
    expect(await readFile(leasePath, "utf8")).toBe(leaseBytes);
    await expect(
      readFile(path.join(canonical, handoffFile), "utf8"),
    ).resolves.toBe("changed\n");
    await expect(lstat(fixture.git.reservationPath)).resolves.toMatchObject({
      isFile: expect.any(Function),
    });
    const token = JSON.parse(result.stdout).invocation_token;
    const held = await runPrReviewLeasesCommand([
      "session-reconcile",
      "--invocation-token",
      token,
    ]);
    expect(held.exitCode).toBe(1);
    expect(await readFile(path.join(canonical, handoffFile), "utf8")).toBe(
      "changed\n",
    );
    await writeFile(target, fixture.handoffBytes);
    const resumed = await runPrReviewLeasesCommand([
      "session-reconcile",
      "--invocation-token",
      token,
    ]);
    expect(resumed.exitCode, resumed.stderr + resumed.stdout).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({
      outcome: "success",
      immutable_head: newHead,
    });
    expect(JSON.parse(await readFile(leasePath, "utf8"))).toMatchObject({
      state: "created",
      artifacts: {
        handoff_file: null,
        result_file: null,
        approved_review_file: null,
      },
    });
    expect(
      (
        await runPrReviewLeasesCommand([
          "session-reconcile",
          "--invocation-token",
          token,
        ])
      ).exitCode,
    ).toBe(0);
  });

  it.each(["unknown", "replaced", "absent"] as const)(
    "validates original targets after synchronous checkout hook: %s",
    async (effect) => {
      const fixture = await makeTerminalAdvanceRefusalFixture({
        canonical: true,
      });
      const primary = fixture.git.root;
      const originalTarget = path.join(fixture.worktree, fixture.handoffFile);
      const originalIdentity = await lstat(originalTarget, { bigint: true });
      const parked = path.join(primary, ".ephemeral/parked-hook-original.json");
      const unknown = path.join(
        fixture.worktree,
        ".ephemeral/hook-unknown.json",
      );
      fixture.git.state.afterCheckout = async () => {
        if (effect === "unknown") await writeFile(unknown, "foreign\n");
        else if (effect === "absent") await fsPromises.rm(originalTarget);
        else {
          await rename(originalTarget, parked);
          await copyFile(parked, originalTarget);
        }
      };
      process.chdir(primary);
      setTerminalAdvanceEnv(primary, fixture.newHead);
      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(fixture.git.state.head).toBe(fixture.newHead);
      const archivePath = path.join(primary, ".ephemeral", fixture.archiveName);
      expect(await readFile(archivePath, "utf8")).toBe(fixture.leaseBytes);
      if (effect === "absent") {
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
        expect(
          JSON.parse(await readFile(fixture.leasePath, "utf8")).state,
        ).toBe("created");
        await expect(lstat(originalTarget)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } else {
        expect(JSON.parse(result.stdout)).toMatchObject({
          outcome: "manual-cleanup",
          reason: "rollback-incomplete",
          immutable_head: fixture.newHead,
        });
        expect(await readFile(fixture.leasePath, "utf8")).toBe(
          fixture.leaseBytes,
        );
        expect(await readFile(originalTarget, "utf8")).toBe(
          fixture.handoffBytes,
        );
        const reservationPath = path.join(
          primary,
          ".ephemeral/pr-432-session-create-reservation.json",
        );
        const reservation = JSON.parse(await readFile(reservationPath, "utf8"));
        const intent = JSON.parse(
          await readFile(
            path.join(
              primary,
              `.ephemeral/pr-432-session-advance-${reservation.invocation_token}.json`,
            ),
            "utf8",
          ),
        );
        expect(intent.outcome).toBe("held");
        expect(intent.artifacts).toContainEqual({
          file: fixture.handoffFile,
          sha256: await sha256File(originalTarget),
          ...encodeReviewFileIdentity(originalIdentity),
        });
        if (effect === "unknown")
          expect(await readFile(unknown, "utf8")).toBe("foreign\n");
        else {
          const replacement = await lstat(originalTarget, { bigint: true });
          expect([replacement.dev, replacement.ino]).not.toEqual([
            originalIdentity.dev,
            originalIdentity.ino,
          ]);
          expect(await readFile(parked, "utf8")).toBe(fixture.handoffBytes);
          const parkedIdentity = await lstat(parked, { bigint: true });
          expect([parkedIdentity.dev, parkedIdentity.ino]).toEqual([
            originalIdentity.dev,
            originalIdentity.ino,
          ]);
        }
      }
    },
  );

  it.each([
    "same-head",
    "dirty",
    "unmanaged",
    "ambiguous",
    "noncanonical",
    "invalid-terminal-lease",
    "invalid-referenced-evidence",
    "unregistered",
    "unavailable-target-commit",
    "annotated-tag",
  ] as const)(
    "refuses opted terminal advancement before mutation: %s",
    async (kind) => {
      const fixture = await makeTerminalAdvanceRefusalFixture({
        canonical: kind !== "noncanonical",
      });
      try {
        let expectedLeaseBytes = fixture.leaseBytes;
        let targetHead = fixture.newHead;
        if (kind === "same-head") {
          targetHead = fixture.oldHead;
        }
        if (kind === "dirty") {
          await writeFile(path.join(fixture.worktree, "dirty.txt"), "dirty\n");
        }
        if (kind === "unmanaged") {
          await writeFile(
            path.join(fixture.worktree, ".ephemeral", "unmanaged.json"),
            "{}\n",
          );
        }
        if (kind === "ambiguous") {
          await addAmbiguousTerminalCandidate(fixture);
        }
        if (kind === "invalid-terminal-lease") {
          expectedLeaseBytes = "{invalid terminal lease}\n";
          await writeFile(fixture.leasePath, expectedLeaseBytes);
        }
        if (kind === "invalid-referenced-evidence") {
          fixture.handoffBytes = `${JSON.stringify({
            repository: "other/repo",
            pr_number: 432,
            base_ref: "main",
            head_ref: "topic",
          })}\n`;
          await writeFile(
            path.join(fixture.worktree, fixture.handoffFile),
            fixture.handoffBytes,
          );
        }
        if (kind === "unregistered")
          fixture.git.state.registrations.delete(fixture.worktree);
        if (kind === "unavailable-target-commit") targetHead = "b".repeat(40);
        if (kind === "annotated-tag") targetHead = fixture.git.tag;
        process.chdir(fixture.git.root);
        setTerminalAdvanceEnv(fixture.git.root, targetHead);

        const result = await runPrReviewLeasesCommand(["session-create"]);

        await expectTerminalAdvanceUnchanged(
          fixture,
          result,
          kind === "unavailable-target-commit" || kind === "annotated-tag"
            ? "HEAD_SHA must name an available commit"
            : undefined,
          expectedLeaseBytes,
        );
      } finally {
        process.chdir(originalCwd);
      }
    },
  );

  it("preserves every terminal artifact when a late target collision is detected", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const scopeDecisionFile = ".ephemeral/pr-432-retained-scope.json";
    const priorThreadsFile = ".ephemeral/pr-432-retained-prior.json";
    const providerEvidenceFile = ".ephemeral/pr-432-retained-provider.json";
    const scopeDecisionBytes = "retained scope\n";
    const priorThreadsBytes = "retained prior threads\n";
    const providerEvidenceBytes = "target-tracked collision\n";
    const handoffBytes = `${JSON.stringify({
      repository: "owner/repo",
      pr_number: 432,
      base_ref: "main",
      head_ref: "topic",
      artifacts: {
        scope_decision_file: scopeDecisionFile,
        prior_threads_file: priorThreadsFile,
        provider_scope_evidence_file: providerEvidenceFile,
      },
    })}\n`;
    try {
      const lease = JSON.parse(
        await readFile(fixture.leasePath, "utf8"),
      ) as PrReviewLease;
      const leaseBytes = `${JSON.stringify(lease, null, 2)}\n`;
      await writeFile(fixture.leasePath, leaseBytes);
      await writeFile(
        path.join(fixture.worktree, fixture.handoffFile),
        handoffBytes,
      );
      await writeFile(
        path.join(fixture.worktree, scopeDecisionFile),
        scopeDecisionBytes,
      );
      await writeFile(
        path.join(fixture.worktree, priorThreadsFile),
        priorThreadsBytes,
      );
      await writeFile(
        path.join(fixture.worktree, providerEvidenceFile),
        "old provider evidence\n",
      );
      await writeFile(
        path.join(fixture.git.root, providerEvidenceFile),
        providerEvidenceBytes,
      );
      const targetHead = fixture.newHead;
      fixture.git.state.afterCheckout = async () => {
        fixture.git.state.head = fixture.oldHead;
        throw Object.assign(new Error("checkout collision"), { code: 1 });
      };
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, targetHead);

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
        immutable_head: targetHead,
      });
      await expect(
        readFile(path.join(fixture.worktree, fixture.handoffFile), "utf8"),
      ).resolves.toBe(handoffBytes);
      await expect(
        readFile(path.join(fixture.worktree, scopeDecisionFile), "utf8"),
      ).resolves.toBe(scopeDecisionBytes);
      await expect(
        readFile(path.join(fixture.worktree, priorThreadsFile), "utf8"),
      ).resolves.toBe(priorThreadsBytes);
      await expect(
        readFile(path.join(fixture.worktree, providerEvidenceFile), "utf8"),
      ).resolves.toBe("old provider evidence\n");
      expect(fixture.git.state.head).toBe(fixture.oldHead);
      await expect(
        readFile(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
          "utf8",
        ),
      ).resolves.toBe(leaseBytes);
      await expect(
        lstat(
          path.join(
            fixture.git.root,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).resolves.toMatchObject({ isFile: expect.any(Function) });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("refuses a terminal artifact tracked at the old head before checkout", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    try {
      fixture.git.state.tracked.add(fixture.handoffFile);
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "conflict",
        reason: "discovery-not-create",
      });
      expect(fixture.git.calls.some((args) => args.includes("checkout"))).toBe(
        false,
      );
      await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
        fixture.leaseBytes,
      );
      await expect(
        readFile(path.join(fixture.worktree, fixture.handoffFile), "utf8"),
      ).resolves.toBe(fixture.handoffBytes);
      await expect(
        lstat(path.join(fixture.git.root, ".ephemeral", fixture.archiveName)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        lstat(
          path.join(
            fixture.git.root,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const actualFs =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      vi.mocked(fsPromises.rm).mockImplementationOnce(async (...args) => {
        await actualFs.rm(...args);
        throw Object.assign(new Error("reservation disappeared"), {
          code: "ENOENT",
        });
      });

      const missingReservation = await runPrReviewLeasesCommand([
        "session-create",
      ]);

      expect(JSON.parse(missingReservation.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
        observed_artifacts: [],
      });
      await expect(
        lstat(
          path.join(
            fixture.git.root,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it.each(["changes-lease", "deletes-lease", "deletes-reservation"] as const)(
    "reports actual evidence when a checkout hook %s",
    async (operation) => {
      const fixture = await makeTerminalAdvanceRefusalFixture({
        canonical: true,
      });
      const driftedLeaseBytes = "checkout-hook drift\\n";
      try {
        fixture.git.state.afterCheckout = async () => {
          if (operation === "changes-lease")
            await writeFile(fixture.leasePath, driftedLeaseBytes);
          else if (operation === "deletes-lease")
            await fsPromises.rm(fixture.leasePath);
          else await fsPromises.rm(fixture.git.reservationPath);
        };
        process.chdir(fixture.git.root);
        setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);

        const result = await runPrReviewLeasesCommand(["session-create"]);

        expect(JSON.parse(result.stdout)).toMatchObject({
          outcome: "manual-cleanup",
          reason: "rollback-incomplete",
          immutable_head: fixture.newHead,
          observed_artifacts:
            operation === "changes-lease"
              ? ["reservation", "worktree", "registration", "lease"]
              : operation === "deletes-lease"
                ? ["reservation", "worktree", "registration"]
                : ["worktree", "registration", "lease"],
        });
        if (operation === "changes-lease") {
          await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
            driftedLeaseBytes,
          );
        } else if (operation === "deletes-lease") {
          await expect(lstat(fixture.leasePath)).rejects.toMatchObject({
            code: "ENOENT",
          });
        } else {
          await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
            fixture.leaseBytes,
          );
        }
        await expect(
          readFile(
            path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
            "utf8",
          ),
        ).resolves.toBe(fixture.leaseBytes);
        await expect(
          readFile(path.join(fixture.worktree, fixture.handoffFile), "utf8"),
        ).resolves.toBe(fixture.handoffBytes);
        const reservationPath = path.join(
          fixture.git.root,
          ".ephemeral/pr-432-session-create-reservation.json",
        );
        if (operation === "deletes-reservation") {
          await expect(lstat(reservationPath)).rejects.toMatchObject({
            code: "ENOENT",
          });
        } else {
          await expect(lstat(reservationPath)).resolves.toMatchObject({
            isFile: expect.any(Function),
          });
        }
      } finally {
        process.chdir(originalCwd);
      }
    },
  );

  it("preserves checkout-hook archive drift after head advancement", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const driftedArchiveBytes = "checkout-hook archive drift\\n";
    try {
      fixture.git.state.afterCheckout = () =>
        writeFile(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
          driftedArchiveBytes,
        );
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
        immutable_head: fixture.newHead,
        observed_artifacts: [
          "reservation",
          "worktree",
          "registration",
          "lease",
        ],
      });
      await expect(
        readFile(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
          "utf8",
        ),
      ).resolves.toBe(driftedArchiveBytes);
      await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
        fixture.leaseBytes,
      );
      await expect(
        readFile(path.join(fixture.worktree, fixture.handoffFile), "utf8"),
      ).resolves.toBe(fixture.handoffBytes);
      await expect(
        lstat(
          path.join(
            fixture.git.root,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).resolves.toMatchObject({ isFile: expect.any(Function) });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("does not report a reservation removed during final cleanup", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const reservationPath = path.join(
      fixture.git.root,
      ".ephemeral/pr-432-session-create-reservation.json",
    );
    const actualFs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const mockedRm = vi.mocked(fsPromises.rm);
    try {
      mockedRm.mockImplementation(async (...args) => {
        if (args[0] === reservationPath) {
          await actualFs.rm(...args);
          throw Object.assign(new Error("reservation disappeared"), {
            code: "ENOENT",
          });
        }
        return await actualFs.rm(...args);
      });
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
        immutable_head: fixture.newHead,
        lease_sha256: expect.any(String),
        observed_artifacts: ["worktree", "registration", "lease"],
      });
      expect(fixture.git.state.head).toBe(fixture.newHead);
      await expect(readFile(fixture.leasePath, "utf8")).resolves.toContain(
        '"state": "created"',
      );
      await expect(
        readFile(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
          "utf8",
        ),
      ).resolves.toBe(fixture.leaseBytes);
      await expect(lstat(reservationPath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      mockedRm.mockImplementation(actualFs.rm);
      process.chdir(originalCwd);
    }
  });

  it("holds the reservation when a failed operation receipt is replaced", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const primary = fixture.git.root;
    const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
    let replaced: string | undefined;
    try {
      process.chdir(primary);
      setTerminalAdvanceEnv(primary, fixture.newHead);
      vi.mocked(fsPromises.open).mockImplementation(async (...args) => {
        const handle = await actual.open(...args);
        const opened = String(args[0]);
        if (!opened.includes("-session-advance-") || args[1] !== "wx")
          return handle;
        const close = handle.close.bind(handle);
        vi.spyOn(handle, "writeFile").mockRejectedValueOnce(
          new Error("publication failed"),
        );
        vi.spyOn(handle, "close").mockImplementationOnce(async () => {
          await close();
          await actual.rename(opened, `${opened}.original`);
          await actual.writeFile(opened, "replacement\n");
          replaced = opened;
        });
        return handle;
      });

      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
      });
      expect(replaced).toBeDefined();
      await expect(readFile(replaced as string, "utf8")).resolves.toBe(
        "replacement\n",
      );
      await expect(
        lstat(
          path.join(
            primary,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).resolves.toBeDefined();
      await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
        fixture.leaseBytes,
      );
    } finally {
      vi.mocked(fsPromises.open).mockImplementation(actual.open);
      process.chdir(originalCwd);
    }
  });

  it.each([
    "absent",
    "equal",
    "divergent",
    "partial",
    "open-refusal",
    "complete",
    "complete-owned-target-absent",
    "complete-unknown-old-head",
    "complete-unknown-pending-successor",
    "complete-unknown-coherent-successor",
    "complete-changed-old-head",
    "complete-changed-pending-successor",
    "complete-replaced-old-head",
    "changed-reservation",
    "changed-archive",
  ] as const)(
    "recovers first operation publication failure with %s archive evidence",
    async (archiveState) => {
      const fixture = await makeTerminalAdvanceRefusalFixture({
        canonical: true,
      });
      const primary = fixture.git.root;
      const archive = path.join(primary, ".ephemeral", fixture.archiveName);
      if (archiveState === "equal" || archiveState === "divergent")
        await writeFile(
          archive,
          archiveState === "equal" ? fixture.leaseBytes : "divergent archive\n",
        );
      process.chdir(primary);
      setTerminalAdvanceEnv(primary, fixture.newHead);
      const actual =
        await vi.importActual<typeof fsPromises>("node:fs/promises");
      let faulted = false;
      vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
        if (
          String(args[0]).includes("-session-advance-") &&
          String(args[0]).endsWith(".json")
        ) {
          faulted = true;
          throw new Error("first operation publication failed");
        }
        return actual.writeFile(...args);
      });
      vi.mocked(fsPromises.open).mockImplementation(async (...args) => {
        if (
          archiveState === "open-refusal" &&
          String(args[0]).includes("-session-advance-") &&
          String(args[0]).endsWith(".json")
        ) {
          faulted = true;
          throw new Error("exclusive operation open failed");
        }
        const handle = await actual.open(...args);
        if (
          String(args[0]).includes("-session-advance-") &&
          String(args[0]).endsWith(".json")
        ) {
          const originalWrite = handle.writeFile.bind(handle);
          vi.spyOn(handle, "writeFile").mockImplementationOnce(
            async (...writeArgs) => {
              faulted = true;
              if (archiveState.startsWith("complete"))
                await originalWrite(...writeArgs);
              if (
                archiveState === "partial" ||
                archiveState.startsWith("changed-")
              )
                await originalWrite("{invalid partial intent\n", "utf8");
              if (archiveState === "changed-reservation")
                await actual.writeFile(
                  path.join(
                    primary,
                    ".ephemeral/pr-432-session-create-reservation.json",
                  ),
                  "another owner's unknown reservation\n",
                );
              if (archiveState === "changed-archive")
                await actual.writeFile(
                  archive,
                  "changed archive during failure\n",
                );
              throw new Error("first operation publication failed");
            },
          );
        }
        return handle;
      });
      let failed: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
      try {
        failed = await runPrReviewLeasesCommand(["session-create"]);
      } finally {
        vi.mocked(fsPromises.writeFile).mockImplementation(actual.writeFile);
        vi.mocked(fsPromises.open).mockImplementation(actual.open);
      }
      expect(failed.exitCode).toBe(1);
      expect(await readFile(fixture.leasePath, "utf8")).toBe(
        fixture.leaseBytes,
      );
      expect(fixture.git.state.head).toBe(fixture.oldHead);
      expect(
        await readFile(
          path.join(fixture.worktree, fixture.handoffFile),
          "utf8",
        ),
      ).toBe(fixture.handoffBytes);
      expect(faulted).toBe(archiveState !== "divergent");
      const reservationPath = path.join(
        primary,
        ".ephemeral/pr-432-session-create-reservation.json",
      );
      const retained =
        archiveState.startsWith("complete") ||
        archiveState.startsWith("changed-");
      if (retained) {
        const reservationBytes = await readFile(reservationPath, "utf8");
        if (archiveState === "changed-reservation")
          expect(reservationBytes).toBe(
            "another owner's unknown reservation\n",
          );
        if (archiveState.startsWith("complete")) {
          const token = JSON.parse(reservationBytes).invocation_token;
          const intent = JSON.parse(
            await readFile(
              path.join(
                primary,
                `.ephemeral/pr-432-session-advance-${token}.json`,
              ),
              "utf8",
            ),
          );
          expect(intent).not.toHaveProperty("pending_file");
          expect(intent).not.toHaveProperty("removed_files");
          if (archiveState === "complete-owned-target-absent")
            await actual.rm(path.join(fixture.worktree, fixture.handoffFile));
          const unknown = path.join(
            fixture.worktree,
            ".ephemeral/provider-scope-capture.unrelated-replay",
          );
          if (archiveState.startsWith("complete-unknown")) {
            if (archiveState !== "complete-unknown-old-head")
              fixture.git.state.head = fixture.newHead;
            if (archiveState === "complete-unknown-coherent-successor")
              await actual.writeFile(fixture.leasePath, intent.successor_bytes);
            await mkdir(unknown);
            await actual.writeFile(
              path.join(unknown, "foreign.txt"),
              "unrelated ignored bytes\n",
            );
            const beforeLease = await readFile(fixture.leasePath);
            const beforeOwned = await readFile(
              path.join(fixture.worktree, fixture.handoffFile),
            );
            const beforeHead = fixture.git.state.head;
            const held = await runPrReviewLeasesCommand([
              "session-reconcile",
              "--invocation-token",
              token,
            ]);
            expect(held.exitCode, held.stderr + held.stdout).toBe(1);
            expect(fixture.git.state.head).toBe(beforeHead);
            expect(await readFile(fixture.leasePath)).toEqual(beforeLease);
            expect(
              await readFile(path.join(unknown, "foreign.txt"), "utf8"),
            ).toBe("unrelated ignored bytes\n");
            expect(await readFile(reservationPath, "utf8")).toBe(
              reservationBytes,
            );
            if (archiveState === "complete-unknown-coherent-successor") {
              // Already coherent successor cleanup is resource-local. The
              // separate final discovery still truthfully holds unknowns.
              await expect(
                lstat(path.join(fixture.worktree, fixture.handoffFile)),
              ).rejects.toMatchObject({ code: "ENOENT" });
              expect(JSON.parse(held.stdout).reason).toBe(
                "session reconciliation final state uncertain",
              );
            } else {
              expect(
                await readFile(
                  path.join(fixture.worktree, fixture.handoffFile),
                ),
              ).toEqual(beforeOwned);
              expect(JSON.parse(held.stdout).reason).toBe(
                "session reconciliation unknown artifacts before advancement",
              );
            }
            return;
          }
          if (
            archiveState.startsWith("complete-changed") ||
            archiveState === "complete-replaced-old-head"
          ) {
            if (archiveState === "complete-changed-pending-successor")
              fixture.git.state.head = fixture.newHead;
            const target = path.join(fixture.worktree, fixture.handoffFile);
            const parked = path.join(
              primary,
              ".ephemeral/parked-original-replay-target.json",
            );
            if (archiveState === "complete-replaced-old-head") {
              const original = await lstat(target);
              await fsPromises.rename(target, parked);
              await actual.writeFile(target, fixture.handoffBytes);
              const replacement = await lstat(target);
              expect([replacement.dev, replacement.ino]).not.toEqual([
                original.dev,
                original.ino,
              ]);
            } else
              await actual.writeFile(target, "changed known ignored bytes\n");
            const beforeLease = await readFile(fixture.leasePath);
            const beforeTarget = await readFile(target);
            const beforeHead = fixture.git.state.head;
            const held = await runPrReviewLeasesCommand([
              "session-reconcile",
              "--invocation-token",
              token,
            ]);
            expect(held.exitCode, held.stderr + held.stdout).toBe(1);
            expect(fixture.git.state.head).toBe(beforeHead);
            expect(await readFile(fixture.leasePath)).toEqual(beforeLease);
            expect(await readFile(target)).toEqual(beforeTarget);
            expect(await readFile(reservationPath, "utf8")).toBe(
              reservationBytes,
            );
            expect(JSON.parse(held.stdout).reason).toContain(
              archiveState === "complete-replaced-old-head"
                ? "physical identity changed"
                : "bytes changed",
            );
            if (archiveState === "complete-replaced-old-head")
              expect(await readFile(parked, "utf8")).toBe(fixture.handoffBytes);
            return;
          }
          const reconciled = await runPrReviewLeasesCommand([
            "session-reconcile",
            "--invocation-token",
            token,
          ]);
          expect(
            reconciled.exitCode,
            reconciled.stderr + reconciled.stdout,
          ).toBe(0);
          expect(fixture.git.state.head).toBe(fixture.newHead);
        } else {
          const retry = await runPrReviewLeasesCommand(["session-create"]);
          expect(retry.exitCode).toBe(1);
          expect(await readFile(reservationPath, "utf8")).toBe(
            reservationBytes,
          );
          expect(await readFile(fixture.leasePath, "utf8")).toBe(
            fixture.leaseBytes,
          );
        }
      } else {
        await expect(lstat(reservationPath)).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(await readFile(archive, "utf8")).toBe(
          archiveState === "divergent"
            ? "divergent archive\n"
            : fixture.leaseBytes,
        );
        if (archiveState === "partial") {
          const failedIntent = (
            await readdir(path.join(primary, ".ephemeral"))
          ).find((file) => file.includes("-session-advance-"));
          expect(failedIntent).toBeDefined();
          expect(
            await readFile(
              path.join(primary, ".ephemeral", failedIntent as string),
              "utf8",
            ),
          ).toBe("{invalid partial intent\n");
        }
        const retry = await runPrReviewLeasesCommand(["session-create"]);
        expect(JSON.parse(retry.stdout).outcome).toBe(
          archiveState === "divergent" ? "conflict" : "success",
        );
      }
    },
  );

  it("reports complete evidence when checkout advances then a hook fails", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    try {
      fixture.git.state.afterCheckout = async () => {
        await fsPromises.rm(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
        );
        throw Object.assign(new Error("post-checkout failed"), { code: 1 });
      };
      process.chdir(fixture.git.root);
      setTerminalAdvanceEnv(fixture.git.root, fixture.newHead);

      const result = await runPrReviewLeasesCommand(["session-create"]);

      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "manual-cleanup",
        reason: "rollback-incomplete",
        immutable_head: fixture.newHead,
        registration_identity: { worktree_path: fixture.worktree },
        observed_artifacts: [
          "reservation",
          "worktree",
          "registration",
          "lease",
        ],
      });
      expect(fixture.git.state.head).toBe(fixture.newHead);
      await expect(readFile(fixture.leasePath, "utf8")).resolves.toBe(
        fixture.leaseBytes,
      );
      await expect(
        readFile(
          path.join(fixture.git.root, ".ephemeral", fixture.archiveName),
          "utf8",
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        lstat(
          path.join(
            fixture.git.root,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).resolves.toMatchObject({ isFile: expect.any(Function) });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("preserves the published lease when final verification sees a resumed dirty session", async () => {
    const { canonical, head, leasePath, expectGitCustody } =
      await setSessionCreateFixture();
    const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
    const publish = vi.mocked(fsPromises.link);
    let result: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
    publish.mockImplementationOnce(async (source, target) => {
      expect(target).toBe(leasePath);
      await actual.link(source, target);
      await actual.writeFile(
        path.join(canonical, "resumed-session.txt"),
        "dirty\n",
      );
    });
    try {
      result = await runPrReviewLeasesCommand(["session-create"]);
    } finally {
      publish.mockImplementation(actual.link);
    }

    expectGitCustody();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "pr-review/session-create/v1",
      outcome: "manual-cleanup",
      reason: "lease-unverifiable",
      canonical_worktree_path: canonical,
      immutable_head: head,
      observed_artifacts: ["reservation", "worktree", "registration", "lease"],
    });
    await expect(readFile(leasePath, "utf8")).resolves.toContain(
      '"state": "created"',
    );
  });

  it("preserves manual-cleanup evidence for an unsupported publication primitive", async () => {
    const { canonical, head, reservationPath, expectGitCustody } =
      await setSessionCreateFixture();
    vi.mocked(fsPromises.link).mockRejectedValueOnce(
      Object.assign(new Error("unsupported hard link"), { code: "EOPNOTSUPP" }),
    );

    const result = await runPrReviewLeasesCommand(["session-create"]);

    expectGitCustody();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "pr-review/session-create/v1",
      outcome: "manual-cleanup",
      reason: "lease-unverifiable",
      canonical_worktree_path: canonical,
      immutable_head: head,
      lease_sha256: null,
      observed_artifacts: ["reservation", "worktree", "registration", "lease"],
    });
    await expect(readFile(reservationPath, "utf8")).resolves.toContain(
      '"schema":"pr-review/session-create-reservation/v1"',
    );
    await expect(lstat(canonical)).resolves.toMatchObject({
      isDirectory: expect.any(Function),
    });
  });

  it("preserves manual-cleanup evidence when failed staging cannot remove its temporary file", async () => {
    const { canonical, head, reservationPath, expectGitCustody } =
      await setSessionCreateFixture();
    const actualFs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const mockedOpen = vi.mocked(fsPromises.open);
    const mockedRm = vi.mocked(fsPromises.rm);
    mockedOpen.mockImplementation(async (...args) => {
      const handle = await actualFs.open(...args);
      if (
        typeof args[0] === "string" &&
        args[0].endsWith(".session-create.tmp")
      ) {
        vi.spyOn(handle, "writeFile").mockRejectedValueOnce(
          new Error("staging write failed"),
        );
      }
      return handle;
    });
    mockedRm.mockImplementation(async (...args) => {
      if (
        typeof args[0] === "string" &&
        args[0].endsWith(".session-create.tmp")
      ) {
        throw new Error("temporary cleanup failed");
      }
      return await actualFs.rm(...args);
    });

    let result: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
    try {
      result = await runPrReviewLeasesCommand(["session-create"]);
    } finally {
      mockedOpen.mockImplementation(actualFs.open);
      mockedRm.mockImplementation(actualFs.rm);
    }

    expectGitCustody();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "pr-review/session-create/v1",
      outcome: "manual-cleanup",
      reason: "lease-unverifiable",
      canonical_worktree_path: canonical,
      immutable_head: head,
      lease_sha256: null,
      observed_artifacts: ["reservation", "worktree", "registration", "lease"],
    });
    await expect(readFile(reservationPath, "utf8")).resolves.toContain(
      '"schema":"pr-review/session-create-reservation/v1"',
    );
    const temporaryEntries = (
      await readdir(path.dirname(reservationPath))
    ).filter((entry) => entry.endsWith(".session-create.tmp"));
    expect(temporaryEntries).toHaveLength(1);
  });

  it("[SC-F3] preserves ignored post-checkout output when lease staging fails", async () => {
    const { canonical, head, reservationPath, expectGitCustody, outputPath } =
      await setSessionCreateFixture("ignored-worktree");
    const actualFs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const mockedOpen = vi.mocked(fsPromises.open);
    mockedOpen.mockImplementation(async (...args) => {
      if (
        typeof args[0] === "string" &&
        args[0].endsWith(".session-create.tmp")
      ) {
        throw new Error("lease staging failed");
      }
      return await actualFs.open(...args);
    });

    let result: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
    try {
      result = await runPrReviewLeasesCommand(["session-create"]);
    } finally {
      mockedOpen.mockImplementation(actualFs.open);
    }

    expectGitCustody();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "pr-review/session-create/v1",
      outcome: "manual-cleanup",
      reason: "lease-unverifiable",
      canonical_worktree_path: canonical,
      immutable_head: head,
      lease_sha256: null,
      observed_artifacts: ["reservation", "worktree", "registration"],
    });
    await expect(readFile(outputPath, "utf8")).resolves.toBe("retained\n");
    await expect(readFile(reservationPath, "utf8")).resolves.toContain(
      '"schema":"pr-review/session-create-reservation/v1"',
    );
  });

  it.each([true, false])(
    "reports surviving checkout on rollback with unavailable registration %s",
    async (unavailable) => {
      const { state, root, canonical } = await setSessionCreateFixture();
      state.partialRollback = true;
      const fs =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      const mock = vi.mocked(fsPromises.open);
      mock.mockImplementation(async (...args) => {
        if (String(args[0]).endsWith(".session-create.tmp")) {
          state.unavailable = unavailable;
          throw Error("lease staging failed");
        }
        return fs.open(...args);
      });
      try {
        const result = await runPrReviewLeasesCommand(["session-create"]);
        if (!unavailable)
          expect(result.stderr).toContain("simulated partial rollback");
        expect(result.stderr).toContain(
          unavailable
            ? "directory=present registration=unverifiable"
            : "directory=present registration=absent",
        );
        expect(JSON.parse(result.stdout)).toMatchObject({
          outcome: "manual-cleanup",
          observed_artifacts: ["reservation", "worktree"],
        });
      } finally {
        mock.mockImplementation(fs.open);
        await fs.rm(await anchorPath(path.join(root, ".git"), canonical), {
          force: true,
        });
      }
    },
  );
  it("[SC-F3] preserves post-checkout per-worktree Git output", async () => {
    const { canonical, head, reservationPath, expectGitCustody, outputPath } =
      await setSessionCreateFixture("git-admin");
    const actualFs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const mockedOpen = vi.mocked(fsPromises.open);
    mockedOpen.mockImplementation(async (...args) => {
      if (
        typeof args[0] === "string" &&
        args[0].endsWith(".session-create.tmp")
      ) {
        throw new Error("lease staging failed");
      }
      return await actualFs.open(...args);
    });

    let result: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
    try {
      result = await runPrReviewLeasesCommand(["session-create"]);
    } finally {
      mockedOpen.mockImplementation(actualFs.open);
    }

    expectGitCustody();
    expect(result.exitCode, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "pr-review/session-create/v1",
      outcome: "manual-cleanup",
      reason: "lease-unverifiable",
      canonical_worktree_path: canonical,
      immutable_head: head,
      lease_sha256: null,
      observed_artifacts: ["reservation", "worktree", "registration"],
    });
    await expect(readFile(outputPath, "utf8")).resolves.toBe("retained\n");
    await expect(readFile(reservationPath, "utf8")).resolves.toContain(
      '"schema":"pr-review/session-create-reservation/v1"',
    );
  });
});
