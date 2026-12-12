import { createHash } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createPrReviewLeaseFixtures,
  relativeLeaseFile,
} from "../__test-helpers__/pr-review-lease-fixtures.js";
import * as artifacts from "./artifacts.js";
import {
  encodeReviewFileIdentity,
  runPrReviewProviderScopeEvidenceCommand,
} from "./review-artifacts.js";

const repositories = new Map<string, GitCheckout>();
const removedWorktrees = new Set<string>();
const unexpectedGit: string[][] = [];
let partialRemoval: string | undefined;
const worktreeRemovals: Array<{ primary: string; args: string[] }> = [];
const originalHead = "1".repeat(40);
const correctiveHead = "2".repeat(40);

interface GitCheckout {
  primary: string;
  worktree: string;
  head: string;
  branch: string;
  registered: boolean;
  tracked: Set<string>;
}

async function registerRepository(primary: string) {
  await mkdir(path.join(primary, ".git", "info"), { recursive: true });
  repositories.set(primary, {
    primary,
    worktree: primary,
    head: originalHead,
    branch: "main",
    registered: true,
    tracked: new Set(),
  });
}

async function registerWorktree(
  primary: string,
  worktree: string,
  head: string,
  branch: string,
) {
  await mkdir(worktree, { recursive: true });
  await mkdir(
    path.join(primary, ".git", "worktrees", path.basename(worktree)),
    {
      recursive: true,
    },
  );
  removedWorktrees.delete(worktree);
  repositories.set(worktree, {
    primary,
    worktree,
    registered: true,
    head,
    branch,
    tracked: new Set(),
  });
}

async function removeFixtureWorktree(worktree: string) {
  const checkout = repositories.get(worktree);
  if (!checkout || checkout.primary === checkout.worktree)
    throw new Error(`Missing registered worktree fixture: ${worktree}`);
  await fsPromises.rm(checkout.worktree, { recursive: true });
  await fsPromises.rm(
    path.join(
      checkout.primary,
      ".git",
      "worktrees",
      path.basename(checkout.worktree),
    ),
    { recursive: true },
  );
  repositories.delete(checkout.worktree);
  removedWorktrees.add(checkout.worktree);
}

function unexpectedCommand(args: readonly string[]): never {
  unexpectedGit.push([...args]);
  throw new Error(`Unexpected Git fixture command: ${JSON.stringify(args)}`);
}

async function executeGit(
  args: readonly string[],
  cwd = process.cwd(),
): Promise<string> {
  if (args[0] === "--no-optional-locks") return executeGit(args.slice(1), cwd);
  if (args[0] === "-C" && args[1]) return executeGit(args.slice(2), args[1]);
  const directory = path.normalize(cwd);
  const checkout = repositories.get(directory);
  if (
    !checkout &&
    removedWorktrees.has(directory) &&
    args.join(" ") === "rev-parse HEAD"
  ) {
    throw Object.assign(new Error("fixture worktree is absent"), { code: 128 });
  }
  if (!checkout) return unexpectedCommand(args);
  const [command, ...operands] = args;
  const request = operands.join(" ");
  const commonDir = path.join(checkout.primary, ".git");
  const gitDir =
    checkout.worktree === checkout.primary
      ? commonDir
      : path.join(commonDir, "worktrees", path.basename(checkout.worktree));
  switch (command) {
    case "show-ref":
      if (request === "--verify --quiet refs/heads/review-topic") return "";
      break;
    case "for-each-ref":
      if (request === "--format=%(refname) refs/heads")
        return "refs/heads/main\nrefs/heads/review-topic\n";
      break;
    case "rev-parse":
      switch (request) {
        case "--show-toplevel":
        case "--path-format=absolute --show-toplevel":
          return `${checkout.worktree}\n`;
        case "--path-format=absolute --git-common-dir":
          return `${commonDir}\n`;
        case "--absolute-git-dir":
        case "--path-format=absolute --git-dir":
          return `${gitDir}\n`;
        case "--abbrev-ref HEAD":
          return `${checkout.branch}\n`;
        case "HEAD":
          return `${checkout.head}\n`;
      }
      break;
    case "cat-file":
      if (
        (operands[0] === "-t" || operands[0] === "-e") &&
        (operands[1]?.replace(/\^\{commit\}$/u, "") === originalHead ||
          operands[1]?.replace(/\^\{commit\}$/u, "") === correctiveHead)
      ) {
        return operands[0] === "-t" ? "commit\n" : "";
      }
      break;
    case "status":
      if (request === "--porcelain" || request === "--porcelain --ignored")
        return "";
      break;
    case "symbolic-ref":
      if (request === "-q HEAD" && checkout.branch === "HEAD") {
        throw Object.assign(new Error("fixture detached HEAD"), { code: 1 });
      }
      break;
    case "add":
      if (request === "next.txt") return "";
      if (operands[0] === "-f" && operands[1]?.startsWith(".ephemeral/")) {
        checkout.tracked.add(operands[1]);
        return "";
      }
      break;
    case "commit":
      if (
        [
          "-m next head",
          "-m corrective commit",
          "-m fixture tracks scratch",
        ].includes(request)
      ) {
        checkout.head = correctiveHead;
        return "";
      }
      break;
    case "ls-files": {
      const target = operands.at(-1) ?? "";
      const tracked = [...checkout.tracked].some(
        (entry) => target === entry || target.startsWith(`${entry}/`),
      );
      if (operands[0] === "-z" && operands[1] === "--" && operands.length === 3)
        return tracked ? `${target}\0` : "";
      if (
        operands[0] === "--error-unmatch" &&
        operands[1] === "--" &&
        operands.length === 3
      ) {
        if (tracked) return `${target}\n`;
        throw Object.assign(new Error("fixture untracked file"), { code: 1 });
      }
      break;
    }
    case "checkout": {
      const next = operands.at(-1);
      if (
        next === correctiveHead &&
        (request === `--detach ${next}` ||
          request === `--no-overwrite-ignore --detach ${next}`)
      ) {
        checkout.head = next;
        checkout.branch = "HEAD";
        return "";
      }
      break;
    }
    case "worktree":
      if (request === "list --porcelain" || request === "list --porcelain -z") {
        const sep = request.endsWith(" -z") ? "\0" : "\n";
        return [...repositories.values()]
          .filter(
            (entry) => entry.primary === checkout.primary && entry.registered,
          )
          .map(
            (entry) =>
              `worktree ${entry.worktree}${sep}HEAD ${entry.head}${sep}${entry.branch === "HEAD" ? "detached" : `branch refs/heads/${entry.branch}`}${sep}${sep}`,
          )
          .join("");
      }
      if (operands[0] === "add") {
        const [mode, branch, target, ref] = operands.slice(1);
        const detached = mode === "--detach" && ref === undefined;
        const worktree = detached ? branch : target;
        const head = detached ? target : ref;
        if (
          worktree &&
          ((detached && [originalHead, correctiveHead].includes(head ?? "")) ||
            (mode === "-b" && branch === "review-topic" && head === "HEAD"))
        ) {
          await registerWorktree(
            checkout.primary,
            worktree,
            head === "HEAD" ? checkout.head : (head ?? originalHead),
            detached ? "HEAD" : "review-topic",
          );
          return "";
        }
      }
      if (
        operands[0] === "remove" &&
        operands[1] === "--force" &&
        operands.length === 3
      ) {
        const target = repositories.get(operands[2] ?? "");
        if (
          target?.primary === checkout.worktree &&
          target.worktree !== checkout.primary
        ) {
          worktreeRemovals.push({
            primary: checkout.primary,
            args: [...operands],
          });
          if (target.worktree === partialRemoval) {
            target.registered = false;
            throw Object.assign(Error("simulated sharing violation"), {
              code: 128,
            });
          }
          await removeFixtureWorktree(target.worktree);
          return "";
        }
      }
      if (
        operands[0] === "move" &&
        operands[1] &&
        operands[2] &&
        operands.length === 3
      ) {
        const moved = repositories.get(operands[1]);
        if (moved?.primary === checkout.primary) {
          await fsPromises.rename(operands[1], operands[2]);
          await fsPromises.rename(
            path.join(commonDir, "worktrees", path.basename(operands[1])),
            path.join(commonDir, "worktrees", path.basename(operands[2])),
          );
          repositories.delete(operands[1]);
          moved.worktree = operands[2];
          repositories.set(operands[2], moved);
          return "";
        }
      }
      break;
  }
  return unexpectedCommand(args);
}

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const execFile = Object.assign(actual.execFile.bind(null), {
    [promisify.custom]: async (
      file: string,
      args: string[],
      options?: { cwd?: string },
    ) => {
      if (file === "git")
        return { stdout: await executeGit(args, options?.cwd), stderr: "" };
      return promisify(actual.execFile)(file, args, options);
    },
  });
  return {
    ...actual,
    execFile,
    spawn: (...invocation: Parameters<typeof actual.spawn>) => {
      if (invocation[0] === "git")
        return unexpectedCommand(invocation[1] as string[]);
      return actual.spawn(...invocation);
    },
  };
});

vi.mock("./git.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./git.js")>()),
  async runGitStdoutSha256(args: readonly string[]) {
    if (args.join(" ") !== "diff --no-ext-diff --no-textconv --binary HEAD --")
      return unexpectedCommand(args);
    return {
      stdoutSha256: createHash("sha256").update("").digest("hex"),
      stderr: "",
    };
  },
}));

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
  execFileAsync,
  rm,
  runPrReviewLeasesCommand,
  discoverPrReviewSession,
  setLeaseCommandEnv,
  abortedCommandLease,
  postedCommandLease,
  writeApprovedReviewArtifact,
  writeValidatedPayloadArtifact,
  readLease,
  sha256File,
  makeGatedStatusWorkspace,
  setReadStatusEnv,
  makeResultAuthorityWorkspace,
  setHelperAuthorityEnv,
  writeLeaseCommandState,
  writeResultArtifact,
  setAuditFailureEnv,
  unsetEnv,
  makeTerminalAdvanceRefusalFixture,
  setTerminalAdvanceEnv,
  expectTerminalAdvanceUnchanged,
  makeAttemptRetirementFixture,
  writeContinuationRequest,
  makeEnrolledRetirementFixture,
  makeIncompleteContinuationFixture,
  makeGuardedScratchCleanupFixture,
  originalCwd,
} = createPrReviewLeaseFixtures({
  controlledGit: { register: registerRepository, run: executeGit },
});

beforeEach(() => {
  onTestFinished(() => {
    repositories.clear();
    removedWorktrees.clear();
    worktreeRemovals.length = 0;
    expect(unexpectedGit.splice(0)).toEqual([]);
  });
});

describe("pr-review lease command validation", () => {
  it("retains enrolled preparation failure history through verified successful posting", async () => {
    const fixture = await makeEnrolledRetirementFixture("posted", true);
    const posted = await readLease(fixture.physicalPrimary, fixture.leaseFile);
    expect(posted).toMatchObject({
      state: "posted",
      github: { github_post_attempted: true, github_post_result: "succeeded" },
      preparation_failures: [{ directory: fixture.resource }],
    });
    const heldByHistory = await runPrReviewLeasesCommand(["inspect-worktree"]);
    expect(heldByHistory.stdout).toContain(
      "REFUSAL_REASON=preparation-failure-history",
    );
  }, 20_000);

  it("retires original-proven enrolled failures after verified successful posting without erasing accepted authority", async () => {
    const fixture = await makeEnrolledRetirementFixture("posted");
    const before = await readLease(fixture.physicalPrimary, fixture.leaseFile);
    const acceptedFiles = [
      before.artifacts.handoff_file,
      before.artifacts.result_file,
      before.artifacts.approved_review_file,
      before.artifacts.validated_payload_file,
    ].map((file) => file as string);
    const acceptedBytes = await Promise.all(
      acceptedFiles.map((file) => readFile(path.join(fixture.worktree, file))),
    );
    const actualRemove = (
      await vi.importActual<typeof fsPromises>("node:fs/promises")
    ).rm;
    const scratch = path.join(fixture.worktree, fixture.resource);
    vi.mocked(fsPromises.rm).mockImplementation(async (...args) => {
      await actualRemove(...args);
      if (typeof args[0] === "string" && path.dirname(args[0]) === scratch)
        throw new Error("interrupt posted retirement after leaf removal");
    });
    const retireArgs = [
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ];
    try {
      const held = await runPrReviewLeasesCommand(retireArgs);
      expect(held.exitCode, held.stderr + held.stdout).toBe(1);
      expect(JSON.parse(held.stdout)).toMatchObject({
        outcome: "held",
        reason: "interrupt posted retirement after leaf removal",
      });
      expect(await readdir(scratch)).toEqual(["validator.stderr"]);
    } finally {
      vi.mocked(fsPromises.rm).mockImplementation(actualRemove);
    }
    const retired = await runPrReviewLeasesCommand(retireArgs);
    expect(retired.exitCode, retired.stderr + retired.stdout).toBe(0);
    expect(JSON.parse(retired.stdout)).toMatchObject({
      outcome: "retired",
      targets: [
        { resource: fixture.resource, status: "completed", present: [] },
      ],
    });
    await expect(lstat(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    const after = await readLease(fixture.physicalPrimary, fixture.leaseFile);
    expect(after.preparation_failures).toBeUndefined();
    expect(after.state).toBe("posted");
    expect(after.artifacts).toEqual(before.artifacts);
    expect(after.github).toEqual(before.github);
    expect(after.validation).toEqual(before.validation);
    expect(after.presentation).toEqual(before.presentation);
    for (const [index, file] of acceptedFiles.entries())
      expect(await readFile(path.join(fixture.worktree, file))).toEqual(
        acceptedBytes[index],
      );
    expect(
      (await runPrReviewLeasesCommand(["inspect-worktree"])).stdout,
    ).toContain("CAN_REMOVE=yes");
  }, 20_000);

  // All indirect members share the accepted-resource set guard; posted adds
  // the completed-posting branch, exercised once with the provider member.
  it.each([
    ["reviewed", "provider"],
    ["reviewed", "scope"],
    ["reviewed", "findings"],
    ["posted", "provider"],
  ] as const)(
    "protects accepted indirect %s evidence member %s before retirement effects",
    async (state, member) => {
      const fixture = await makeEnrolledRetirementFixture(state);
      const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
      const leaseBytes = await readFile(leasePath, "utf8");
      const result = JSON.parse(
        await readFile(path.join(fixture.worktree, fixture.resultFile), "utf8"),
      );
      const resource =
        member === "findings"
          ? result.findings_file
          : result.artifacts[
              member === "provider"
                ? "provider_scope_evidence_file"
                : "scope_decision_file"
            ];
      const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
      Reflect.deleteProperty(request, "original_records");
      request.schema = "pr-review/provider-scope-cleanup/v1";
      const accepted = await fsPromises.lstat(
        path.join(fixture.worktree, resource),
        { bigint: true },
      );
      request.expected_scratch = [
        { resource, ...encodeReviewFileIdentity(accepted), entries: [] },
      ];
      await writeFile(fixture.requestFile, JSON.stringify(request));
      const before = new Map<string, Buffer>();
      for (const file of await readdir(
        path.join(fixture.worktree, ".ephemeral"),
      )) {
        const absolute = path.join(fixture.worktree, ".ephemeral", file);
        if ((await lstat(absolute)).isFile())
          before.set(absolute, await readFile(absolute));
      }
      const retired = await runPrReviewProviderScopeEvidenceCommand([
        "remove-scratch",
        "--scratch-dir",
        resource,
        "--expected-snapshot-file",
        fixture.requestFile,
      ]);
      expect(retired.exitCode, retired.stdout).toBe(1);
      expect(retired.stderr).not.toBe("");
      expect(await readFile(leasePath, "utf8")).toBe(leaseBytes);
      for (const [file, bytes] of before)
        expect(await readFile(file)).toEqual(bytes);
      await expect(
        lstat(
          path.join(
            fixture.physicalPrimary,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    },
    20_000,
  );

  it("retains enrolled diagnostics when posting remains unsuccessful or unresolved", async () => {
    const fixture = await makeEnrolledRetirementFixture("post-failed");
    const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
    const before = await readFile(leasePath, "utf8");
    expect(JSON.parse(before)).toMatchObject({
      state: "failed",
      github: { github_post_attempted: true, github_post_result: "failed" },
      failure: { phase: "github-post", recoverability: "unknown" },
    });
    // Deliberately contradictory negative input: the caller claims exhausted
    // purposes while the authoritative lease still needs post reconciliation.
    // That assertion must not override the unsettled posting boundary.
    const result = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).reason).toContain("attempted-post");
    expect(await readFile(leasePath, "utf8")).toBe(before);
    expect(
      await readdir(path.join(fixture.worktree, fixture.resource)),
    ).toEqual(["failed-scope.json", "validator.stderr"]);
  });

  it("retains posted diagnostic history when accepted posting evidence changes", async () => {
    const fixture = await makeEnrolledRetirementFixture("posted");
    const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
    const before = await readFile(leasePath, "utf8");
    const approvedFile = JSON.parse(before).artifacts.approved_review_file;
    const approvedPath = path.join(fixture.worktree, approvedFile);
    const approved = JSON.parse(await readFile(approvedPath, "utf8"));
    approved.payload.body = "changed approved body";
    await writeFile(approvedPath, JSON.stringify(approved));
    const result = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout).reason).toContain(
      "approved-review mismatch",
    );
    expect(await readFile(leasePath, "utf8")).toBe(before);
    expect(
      await readdir(path.join(fixture.worktree, fixture.resource)),
    ).toEqual(["failed-scope.json", "validator.stderr"]);
  });

  it("reports released current custody and valid lease after interrupted enrolled deletion", async () => {
    const fixture = await makeEnrolledRetirementFixture("aborted");
    const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
    const originalBytes = await readFile(leasePath, "utf8");
    const actualRemove = (
      await vi.importActual<typeof fsPromises>("node:fs/promises")
    ).rm;
    vi.mocked(fsPromises.rm).mockImplementationOnce(async () => {
      throw new Error("interrupt enrolled retirement");
    });
    const held = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(held.exitCode).toBe(1);
    expect(await readFile(leasePath, "utf8")).not.toBe(originalBytes);
    expect(
      (await readLease(fixture.physicalPrimary, fixture.leaseFile))
        .preparation_failures,
    ).toBeUndefined();
    const valid = await runPrReviewLeasesCommand(["validate"]);
    expect(valid.exitCode, valid.stderr).toBe(0);
    expect(JSON.parse(held.stdout)).toMatchObject({
      outcome: "held",
      lease_sha256: await sha256File(leasePath),
    });
    vi.mocked(fsPromises.rm).mockImplementation(actualRemove);
    const resumed = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(resumed.exitCode, resumed.stderr + resumed.stdout).toBe(0);
    expect(JSON.parse(resumed.stdout).lease_sha256).toBe(
      await sha256File(leasePath),
    );
    expect(
      (await readLease(fixture.physicalPrimary, fixture.leaseFile))
        .preparation_failures,
    ).toBeUndefined();
  });

  it("guarded scratch cleanup removes an existing aborted directory without changing its lease", async () => {
    const fixture = await makeGuardedScratchCleanupFixture();
    const leaseBytes = await readFile(fixture.leasePath);
    const result = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(result.exitCode, result.stderr + result.stdout).toBe(0);
    expect(await readFile(fixture.leasePath)).toEqual(leaseBytes);
    await expect(
      fsPromises.lstat(path.join(fixture.worktree, fixture.resource)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    const replay = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(replay.exitCode, replay.stderr + replay.stdout).toBe(0);
    expect(await readFile(fixture.leasePath)).toEqual(leaseBytes);
  });

  it.each(["leaf", "directory", "head-change"] as const)(
    "cleans an independently owned target with absent %s before first invocation",
    async (absent) => {
      const fixture = await makeGuardedScratchCleanupFixture(true);
      const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
      request.expected_scratch = request.expected_scratch.slice(0, 1);
      await writeFile(fixture.requestFile, JSON.stringify(request));
      const target = path.join(fixture.worktree, fixture.resource);
      if (absent !== "head-change")
        await fsPromises.rm(
          absent === "leaf" ? path.join(target, "failed-scope.json") : target,
          { recursive: absent === "directory" },
        );
      else
        await execFileAsync("git", [
          "-C",
          fixture.worktree,
          "checkout",
          "--detach",
          fixture.newHead,
        ]);
      await writeFile(
        path.join(fixture.worktree, "README.md"),
        "leave unchanged\n",
      );
      const unrelated = path.join(
        fixture.worktree,
        fixture.resources[1] as string,
      );
      const unrelatedBytes = await Promise.all(
        (await readdir(unrelated)).map((name) =>
          readFile(path.join(unrelated, name)),
        ),
      );
      const beforeLease = await readFile(fixture.leasePath);
      for (let retry = 0; retry < 2; retry++) {
        const result = await runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          fixture.resource,
          "--expected-snapshot-file",
          fixture.requestFile,
        ]);
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
        expect(await readFile(fixture.leasePath)).toEqual(beforeLease);
      }
      await expect(fsPromises.lstat(target)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(
        await readFile(path.join(fixture.worktree, "README.md"), "utf8"),
      ).toBe("leave unchanged\n");
      expect(
        await Promise.all(
          (await readdir(unrelated)).map((name) =>
            readFile(path.join(unrelated, name)),
          ),
        ),
      ).toEqual(unrelatedBytes);
    },
  );

  it.each(["unused", "active-consumer", "pending-publication"] as const)(
    "applies finite retirement to synthetic completed evidence: %s",
    async (purpose) => {
      // Tiny stand-ins for a completed evidence tree, allocated and sealed
      // through its actual scratch producer. This does not enroll a historical
      // primary-root archive or establish live #842 ownership/cleanup authority.
      const leaves = {
        "source-history.bundle": "synthetic source identity\n",
        "copied-guidance.md": "synthetic copied guidance\n",
        "review.log": "synthetic completed review detail\n",
      };
      const fixture = await makeAttemptRetirementFixture(leaves);
      const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
      request.publication = {
        status: "published",
        references: ["https://github.com/owner/repo/pull/432"],
      };
      if (purpose === "active-consumer")
        request.active_consumers = ["changed-head-comparison"];
      if (purpose === "pending-publication")
        request.publication = { status: "pending", references: [] };
      await writeFile(fixture.requestFile, JSON.stringify(request));
      const primaryEphemeral = path.join(
        fixture.repository.physicalRepository,
        ".ephemeral",
      );
      const primaryEntries = (await readdir(primaryEphemeral)).sort();
      const scratchEntries = (
        await readdir(path.join(fixture.worktree, ".ephemeral"))
      ).sort();
      const leaseBytes = await readFile(fixture.leasePath);
      const originalBytes = await readFile(fixture.recordFile);

      for (let invocation = 0; invocation < 2; invocation++) {
        const result = await runPrReviewLeasesCommand([
          "retire-attempt",
          "--request-file",
          fixture.requestFile,
        ]);
        expect(result.exitCode, result.stderr + result.stdout).toBe(
          purpose === "unused" ? 0 : 1,
        );
        if (purpose === "unused")
          expect(JSON.parse(result.stdout)).toMatchObject({
            outcome: "retired",
          });
        else
          expect(result.stderr).toContain(
            purpose === "active-consumer"
              ? "exhausted consumers/effects"
              : "retirement requires verified durable publication",
          );
        expect(await readFile(fixture.leasePath)).toEqual(leaseBytes);
        expect(await readFile(fixture.recordFile)).toEqual(originalBytes);
        // Neither cleanup nor repeat reporting creates replacement evidence.
        expect((await readdir(primaryEphemeral)).sort()).toEqual(
          primaryEntries,
        );
        expect(
          (await readdir(path.join(fixture.worktree, ".ephemeral"))).sort(),
        ).toEqual(
          purpose === "unused"
            ? scratchEntries.filter(
                (entry) => entry !== path.basename(fixture.resource),
              )
            : scratchEntries,
        );
        if (purpose === "unused")
          await expect(
            lstat(path.join(fixture.worktree, fixture.resource)),
          ).rejects.toMatchObject({ code: "ENOENT" });
        else
          for (const [name, bytes] of Object.entries(leaves))
            expect(
              await readFile(
                path.join(fixture.worktree, fixture.resource, name),
                "utf8",
              ),
            ).toBe(bytes);
      }
    },
  );

  it.each([
    "changed",
    "extra",
    "symlink",
    "replaced",
    "leaf-replaced",
    "lease",
    "concurrent",
    "tracked",
    "consumers",
    "pending",
    "publication",
    "unregistered",
    "argument",
  ] as const)(
    "guarded scratch cleanup preserves custody on %s refusal",
    async (dimension) => {
      const fixture = await makeGuardedScratchCleanupFixture();
      const directory = path.join(fixture.worktree, fixture.resource);
      const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
      const reservationPath = path.join(
        fixture.primary,
        ".ephemeral/pr-432-session-create-reservation.json",
      );
      if (dimension === "changed")
        await writeFile(
          path.join(directory, "failed-scope.json"),
          "changed original bytes\n",
        );
      if (dimension === "extra")
        await writeFile(path.join(directory, "extra.txt"), "extra bytes\n");
      if (dimension === "symlink") {
        const target = path.join(
          fixture.primary,
          ".ephemeral/foreign-source.json",
        );
        await writeFile(target, "foreign bytes\n");
        await fsPromises.rm(path.join(directory, "failed-scope.json"));
        await symlink(target, path.join(directory, "failed-scope.json"));
      }
      if (dimension === "replaced") {
        await fsPromises.rename(directory, `${directory}.parked-original`);
        await mkdir(directory);
        await writeFile(
          path.join(directory, "foreign.txt"),
          "foreign replacement\n",
        );
      }
      if (dimension === "leaf-replaced") {
        const leaf = path.join(directory, "failed-scope.json");
        const original = await fsPromises.lstat(leaf);
        const parked = path.join(
          fixture.primary,
          ".ephemeral/parked-original-leaf.json",
        );
        await fsPromises.rename(leaf, parked);
        await writeFile(leaf, await readFile(parked));
        const replacement = await fsPromises.lstat(leaf);
        expect([replacement.dev, replacement.ino]).not.toEqual([
          original.dev,
          original.ino,
        ]);
      }
      if (dimension === "lease") {
        const lease = JSON.parse(fixture.leaseBytes);
        lease.state = "created";
        lease.terminal.reason = null;
        await writeFile(fixture.leasePath, JSON.stringify(lease));
      }

      if (dimension === "concurrent")
        await writeFile(reservationPath, "another owner's reservation\n");
      if (dimension === "tracked") {
        await execFileAsync("git", [
          "-C",
          fixture.worktree,
          "add",
          "-f",
          fixture.resource,
        ]);
        await execFileAsync("git", [
          "-C",
          fixture.worktree,
          "commit",
          "-m",
          "fixture tracks scratch",
        ]);
        request.old_head = (
          await execFileAsync("git", [
            "-C",
            fixture.worktree,
            "rev-parse",
            "HEAD",
          ])
        ).stdout.trim();
      }
      // These truthful fixture-owner facts are unresolved cleanup obligations;
      // neither a matching snapshot nor the authority locator resolves them.
      if (dimension === "consumers")
        request.active_consumers = ["fixture-reviewer"];
      if (dimension === "pending")
        request.pending_effects = ["fixture-publication"];
      if (dimension === "publication")
        request.publication = { status: "pending", references: [] };

      if (dimension === "unregistered") {
        const checkout = repositories.get(fixture.worktree);
        if (!checkout) throw new Error("Missing fixture checkout");
        checkout.registered = false;
      }
      await writeFile(fixture.requestFile, JSON.stringify(request));
      const beforeLease = await readFile(fixture.leasePath);
      const beforeReservation = await readFile(reservationPath).catch(
        () => null,
      );
      const before = new Map<string, Buffer>();
      for (const name of await readdir(directory).catch(() => []))
        before.set(name, await readFile(path.join(directory, name)));
      const result = await runPrReviewProviderScopeEvidenceCommand([
        "remove-scratch",
        "--scratch-dir",
        dimension === "argument"
          ? `${fixture.resource}-wrong`
          : fixture.resource,
        "--expected-snapshot-file",
        fixture.requestFile,
      ]);
      expect(result.exitCode, result.stdout).toBe(1);
      expect(await readFile(fixture.leasePath)).toEqual(beforeLease);
      expect(await readFile(reservationPath).catch(() => null)).toEqual(
        beforeReservation,
      );
      for (const [name, bytes] of before)
        expect(await readFile(path.join(directory, name))).toEqual(bytes);
      if (dimension === "leaf-replaced")
        expect(
          await readFile(
            path.join(fixture.primary, ".ephemeral/parked-original-leaf.json"),
            "utf8",
          ),
        ).toBe("original never-accepted bytes\n");
      if (dimension === "replaced")
        expect(
          await readFile(
            path.join(`${directory}.parked-original`, "failed-scope.json"),
            "utf8",
          ),
        ).toBe("original never-accepted bytes\n");
    },
  );

  it("guarded scratch cleanup retries current remaining targets after partial effects", async () => {
    const fixture = await makeGuardedScratchCleanupFixture();
    const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
    vi.mocked(fsPromises.rm).mockImplementationOnce(async (...args) => {
      await actual.rm(...args);
      throw new Error("interrupt exact guarded leaf removal");
    });
    const held = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(JSON.parse(held.stdout)).toMatchObject({
      outcome: "held",
      reason: "interrupt exact guarded leaf removal",
    });
    const directory = path.join(fixture.worktree, fixture.resource);
    expect(await readdir(directory)).toEqual(["validator.stderr"]);
    const reservationPath = path.join(
      fixture.primary,
      ".ephemeral/pr-432-session-create-reservation.json",
    );
    await expect(fsPromises.lstat(reservationPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    vi.mocked(fsPromises.rm).mockImplementation(actual.rm);
    const resumed = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(resumed.exitCode, resumed.stderr + resumed.stdout).toBe(0);
    expect(await readFile(fixture.leasePath, "utf8")).toBe(fixture.leaseBytes);
    await expect(fsPromises.lstat(reservationPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([true, false])(
    "guarded cleanup selects a directory family or independent subset: %s",
    async (complete) => {
      const fixture = await makeGuardedScratchCleanupFixture(true);
      const original = await readFile(fixture.leasePath);
      if (!complete) {
        const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
        request.expected_scratch = request.expected_scratch.slice(0, 1);
        await writeFile(fixture.requestFile, JSON.stringify(request));
      }
      const result = await runPrReviewProviderScopeEvidenceCommand([
        "remove-scratch",
        "--scratch-dir",
        fixture.resource,
        "--expected-snapshot-file",
        fixture.requestFile,
      ]);
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(await readFile(fixture.leasePath)).toEqual(original);
      for (const resource of fixture.resources) {
        if (complete || resource === fixture.resource)
          await expect(
            fsPromises.lstat(path.join(fixture.worktree, resource)),
          ).rejects.toMatchObject({ code: "ENOENT" });
        else
          expect(await readdir(path.join(fixture.worktree, resource))).toEqual([
            "failed-scope.json",
            "validator.stderr",
          ]);
      }
    },
  );

  it("guarded family recovery preserves partial effects across both directories", async () => {
    const fixture = await makeGuardedScratchCleanupFixture(true);
    const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
    let count = 0;
    vi.mocked(fsPromises.rm).mockImplementation(async (...args) => {
      await actual.rm(...args);
      if (++count === 3) throw new Error("interrupt second guarded directory");
    });
    const held = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(JSON.parse(held.stdout)).toMatchObject({
      outcome: "held",
      reason: "interrupt second guarded directory",
    });
    await expect(
      fsPromises.lstat(
        path.join(fixture.worktree, fixture.resources[0] as string),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await readdir(
        path.join(fixture.worktree, fixture.resources[1] as string),
      ),
    ).toEqual(["validator.stderr"]);
    expect(await readFile(fixture.leasePath, "utf8")).toBe(fixture.leaseBytes);
    expect(JSON.parse(held.stdout).targets).toEqual([
      { resource: fixture.resources[0], status: "completed", present: [] },
      {
        resource: fixture.resources[1],
        status: "remaining",
        present: [`${fixture.resources[1]}/validator.stderr`],
      },
    ]);
    vi.mocked(fsPromises.rm).mockImplementation(actual.rm);
    const resumed = await runPrReviewProviderScopeEvidenceCommand([
      "remove-scratch",
      "--scratch-dir",
      fixture.resource,
      "--expected-snapshot-file",
      fixture.requestFile,
    ]);
    expect(resumed.exitCode, resumed.stderr + resumed.stdout).toBe(0);
    expect(await readFile(fixture.leasePath, "utf8")).toBe(fixture.leaseBytes);
  });

  it.each(["before", "after"] as const)(
    "current producer retries interruption %s custody release without persistent history",
    async (when) => {
      const fixture = await makeEnrolledRetirementFixture("aborted");
      const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
      const original = await readFile(leasePath, "utf8");
      const actualWrite = artifacts.writeTextAtomically;
      const spy = vi
        .spyOn(artifacts, "writeTextAtomically")
        .mockImplementationOnce(async (target, bytes) => {
          expect(target).toBe(leasePath);
          if (when === "after") await actualWrite(target, bytes);
          throw new Error(`interrupt ${when} custody release`);
        });
      let held: Awaited<ReturnType<typeof runPrReviewLeasesCommand>>;
      try {
        held = await runPrReviewLeasesCommand([
          "retire-attempt",
          "--request-file",
          fixture.requestFile,
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(JSON.parse(held.stdout)).toMatchObject({
        outcome: "held",
        reason: `interrupt ${when} custody release`,
      });
      expect(
        await readdir(path.join(fixture.worktree, fixture.resource)),
      ).toEqual(["failed-scope.json", "validator.stderr"]);
      const current = await readFile(leasePath, "utf8");
      if (when === "before") expect(current).toBe(original);
      else {
        expect(JSON.parse(current).preparation_failures).toBeUndefined();
        const valid = await runPrReviewLeasesCommand(["validate"]);
        expect(valid.exitCode, valid.stderr).toBe(0);
      }
      for (let retry = 0; retry < 2; retry++) {
        const result = await runPrReviewLeasesCommand([
          "retire-attempt",
          "--request-file",
          fixture.requestFile,
        ]);
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      }
      const valid = await runPrReviewLeasesCommand(["validate"]);
      expect(valid.exitCode, valid.stderr).toBe(0);
      expect(
        (await readdir(path.join(fixture.physicalPrimary, ".ephemeral"))).some(
          (name) => name.includes("-retirement-enrolled-retirement"),
        ),
      ).toBe(false);
    },
  );

  it.each(["leaf", "directory", "missing-original-record"] as const)(
    "requires original association for first-call enrolled absence: %s",
    async (dimension) => {
      const fixture = await makeEnrolledRetirementFixture("aborted");
      const target = path.join(fixture.worktree, fixture.resource);
      await fsPromises.rm(
        dimension === "leaf" ? path.join(target, "failed-scope.json") : target,
        { recursive: dimension !== "leaf" },
      );
      if (dimension === "missing-original-record")
        await fsPromises.rm(fixture.recordFile);
      const before = await readFile(
        path.join(fixture.physicalPrimary, fixture.leaseFile),
      );
      const result = await runPrReviewLeasesCommand([
        "retire-attempt",
        "--request-file",
        fixture.requestFile,
      ]);
      if (dimension === "missing-original-record") {
        expect(result.exitCode).toBe(1);
        expect(
          await readFile(path.join(fixture.physicalPrimary, fixture.leaseFile)),
        ).toEqual(before);
        expect(
          (await readLease(fixture.physicalPrimary, fixture.leaseFile))
            .preparation_failures,
        ).toHaveLength(1);
      } else {
        expect(result.exitCode, result.stderr + result.stdout).toBe(0);
        expect(
          (await readLease(fixture.physicalPrimary, fixture.leaseFile))
            .preparation_failures,
        ).toBeUndefined();
        const valid = await runPrReviewLeasesCommand(["validate"]);
        expect(valid.exitCode, valid.stderr).toBe(0);
        await expect(fsPromises.lstat(target)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    },
  );

  it.each(["conflict", "after-release-changed"] as const)(
    "holds selected enrolled target on %s without inventing custody",
    async (dimension) => {
      const fixture = await makeEnrolledRetirementFixture("aborted");
      const leasePath = path.join(fixture.physicalPrimary, fixture.leaseFile);
      const actual =
        await vi.importActual<typeof fsPromises>("node:fs/promises");
      if (dimension === "conflict") {
        const lease = await readLease(
          fixture.physicalPrimary,
          fixture.leaseFile,
        );
        const record = lease.preparation_failures?.[0];
        if (!record) throw new Error("fixture must retain enrolled custody");
        record.scope_sha256 = "a".repeat(64);
        await writeFile(leasePath, JSON.stringify(lease));
      } else {
        vi.mocked(fsPromises.rm).mockImplementationOnce(async (...args) => {
          await actual.rm(...args);
          throw new Error("interrupt after first enrolled leaf");
        });
        const held = await runPrReviewLeasesCommand([
          "retire-attempt",
          "--request-file",
          fixture.requestFile,
        ]);
        expect(held.exitCode).toBe(1);
        expect(
          (await readLease(fixture.physicalPrimary, fixture.leaseFile))
            .preparation_failures,
        ).toBeUndefined();
        const valid = await runPrReviewLeasesCommand(["validate"]);
        expect(valid.exitCode, valid.stderr).toBe(0);
        await writeFile(
          path.join(fixture.worktree, fixture.resource, "validator.stderr"),
          "changed remaining bytes\n",
        );
      }
      const before = await readFile(leasePath);
      const present = await Promise.all(
        (await readdir(path.join(fixture.worktree, fixture.resource))).map(
          (name) =>
            readFile(path.join(fixture.worktree, fixture.resource, name)),
        ),
      );
      const result = await runPrReviewLeasesCommand([
        "retire-attempt",
        "--request-file",
        fixture.requestFile,
      ]);
      expect(result.exitCode, result.stderr + result.stdout).toBe(1);
      expect(JSON.parse(result.stdout).reason).toContain(
        dimension === "conflict" ? "custody conflicts" : "bytes changed",
      );
      expect(await readFile(leasePath)).toEqual(before);
      expect(
        await Promise.all(
          (await readdir(path.join(fixture.worktree, fixture.resource))).map(
            (name) =>
              readFile(path.join(fixture.worktree, fixture.resource, name)),
          ),
        ),
      ).toEqual(present);
    },
  );

  it("retires two source-produced failed directories before canonical continuation", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    try {
      const records: { file: string; sha256: string }[] = [];
      process.chdir(fixture.worktree);
      Object.assign(process.env, {
        REPOSITORY: "owner/repo",
        PR_NUMBER: "432",
      });
      for (const index of [1, 2]) {
        const record = path.join(
          fixture.repository.physicalRepository,
          `.ephemeral/original-${index}.json`,
        );
        const allocation = await runPrReviewProviderScopeEvidenceCommand([
          "allocate-original",
          "--record-file",
          record,
        ]);
        expect(allocation.exitCode, allocation.stderr).toBe(0);
        const directory = allocation.stdout.trim();
        await writeFile(
          path.join(fixture.worktree, directory, "failed-scope.json"),
          `{ "invalid": ${index} }\n`,
        );
        await writeFile(
          path.join(fixture.worktree, directory, "validator.stderr"),
          "semantic check failed\n",
        );
        const sealed = await runPrReviewProviderScopeEvidenceCommand([
          "seal-original",
          "--record-file",
          record,
        ]);
        expect(sealed.exitCode, sealed.stderr).toBe(0);
        records.push({ file: record, sha256: await sha256File(record) });
      }
      process.chdir(fixture.repository.physicalRepository);
      setTerminalAdvanceEnv(
        fixture.repository.physicalRepository,
        fixture.newHead,
      );
      await expectTerminalAdvanceUnchanged(
        fixture,
        await runPrReviewLeasesCommand(["session-create"]),
      );
      const requestFile = path.join(
        fixture.repository.physicalRepository,
        ".ephemeral/retirement-request.json",
      );
      await writeFile(
        requestFile,
        JSON.stringify({
          schema: "pr-review/attempt-retirement/v1",
          repository: "owner/repo",
          pr_number: 432,
          worktree_path: fixture.worktree,
          old_head: fixture.oldHead,
          lease_file: relativeLeaseFile(
            fixture.repository.physicalRepository,
            fixture.leasePath,
          ),
          original_records: records,
          authority_ref: "original-owner/current-correction",
          active_consumers: [],
          pending_effects: [],
          publication: { status: "not-required", references: [] },
        }),
      );
      const retired = await runPrReviewLeasesCommand([
        "retire-attempt",
        "--request-file",
        requestFile,
      ]);
      expect(retired.exitCode, retired.stderr).toBe(0);
      expect(JSON.parse(retired.stdout)).toMatchObject({ outcome: "retired" });
      const replay = await runPrReviewLeasesCommand([
        "retire-attempt",
        "--request-file",
        requestFile,
      ]);
      expect(replay.exitCode, replay.stderr).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({ outcome: "retired" });
      const continued = await runPrReviewLeasesCommand(["session-create"]);
      expect(continued.exitCode, continued.stderr).toBe(0);
      expect(JSON.parse(continued.stdout)).toMatchObject({
        outcome: "success",
        immutable_head: fixture.newHead,
      });
      const successor = JSON.parse(await readFile(fixture.leasePath, "utf8"));
      expect(successor).toMatchObject({
        state: "created",
        artifacts: {
          handoff_file: null,
          result_file: null,
          approved_review_file: null,
        },
        github: { github_post_attempted: false },
      });
    } finally {
      process.chdir(originalCwd);
    }
  });

  it.each([
    "changed",
    "extra",
    "symlink",
    "active-reader",
    "publication",
    "concurrent",
    "obsolete-lease-digest",
    "unknown-producer",
    "current-hash-only",
    "duplicate-member",
  ])(
    "holds original scratch without destructive effects: %s",
    async (dimension) => {
      const fixture = await makeAttemptRetirementFixture();
      const before = await readFile(fixture.recordFile, "utf8");
      const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
      const scopeFile = path.join(
        fixture.worktree,
        fixture.resource,
        "failed-scope.json",
      );
      if (dimension === "changed") await writeFile(scopeFile, "changed");
      if (dimension === "extra")
        await writeFile(
          path.join(fixture.worktree, fixture.resource, "extra"),
          "unknown",
        );
      if (dimension === "symlink")
        await symlink(
          scopeFile,
          path.join(fixture.worktree, fixture.resource, "extra"),
        );
      if (dimension === "active-reader")
        request.active_consumers = ["reviewer"];
      if (dimension === "publication")
        request.publication = { status: "pending", references: [] };

      if (dimension === "concurrent")
        await writeFile(
          path.join(
            fixture.repository.physicalRepository,
            ".ephemeral/pr-432-session-create-reservation.json",
          ),
          "unknown reservation",
        );
      if (dimension === "obsolete-lease-digest")
        request.lease_sha256 = "a".repeat(64);
      if (
        dimension === "unknown-producer" ||
        dimension === "current-hash-only"
      ) {
        const record = JSON.parse(before);
        if (dimension === "unknown-producer") record.producer = "unknown";
        else {
          record.production = "allocated";
        }
        await writeFile(fixture.recordFile, JSON.stringify(record));
        request.original_records[0].sha256 = await sha256File(
          fixture.recordFile,
        );
      }
      let text = JSON.stringify(request);
      if (dimension === "duplicate-member")
        text = text.replace('"pr_number":', '"pr_number":999, "pr_number":');
      await writeFile(fixture.requestFile, text);
      const expectedScope = await readFile(scopeFile, "utf8");
      const result = await runPrReviewLeasesCommand([
        "retire-attempt",
        "--request-file",
        fixture.requestFile,
      ]);
      expect(result.exitCode, result.stdout).toBe(1);
      expect(await readFile(scopeFile, "utf8")).toBe(expectedScope);
      expect(await readFile(fixture.leasePath, "utf8")).toBe(
        fixture.leaseBytes,
      );
    },
  );

  it("retries interrupted retirement using present targets and current custody", async () => {
    const fixture = await makeAttemptRetirementFixture();
    const realRemove = (
      await vi.importActual<typeof fsPromises>("node:fs/promises")
    ).rm;
    vi.mocked(fsPromises.rm).mockImplementationOnce(async () => {
      throw new Error("interrupted destructive step");
    });
    const held = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(JSON.parse(held.stdout)).toMatchObject({ outcome: "held" });
    Object.assign(process.env, {
      WORKTREE_PATH: fixture.worktree,
      LEASE_FILE: relativeLeaseFile(
        fixture.repository.physicalRepository,
        fixture.leasePath,
      ),
    });
    expect(await readFile(fixture.leasePath, "utf8")).toBe(fixture.leaseBytes);
    const inspected = await runPrReviewLeasesCommand(["inspect-worktree"]);
    expect(inspected.exitCode, inspected.stderr).toBe(0);
    expect(inspected.stdout).toContain("CAN_REMOVE=no");

    vi.mocked(fsPromises.rm).mockImplementation(realRemove);
    const resumed = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(resumed.exitCode, resumed.stderr + resumed.stdout).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ outcome: "retired" });
    const request = JSON.parse(await readFile(fixture.requestFile, "utf8"));
    request.authority_ref = "different action";
    await writeFile(fixture.requestFile, JSON.stringify(request));
    const divergent = await runPrReviewLeasesCommand([
      "retire-attempt",
      "--request-file",
      fixture.requestFile,
    ]);
    expect(divergent.exitCode, divergent.stderr + divergent.stdout).toBe(0);
  });

  it("continues an exhausted failed attempt without fabricating an abort or approval", async () => {
    const fixture = await makeTerminalAdvanceRefusalFixture({
      canonical: true,
    });
    const old = JSON.parse(fixture.leaseBytes);
    old.state = "failed";
    old.terminal.reason = null;
    old.failure = {
      phase: "review",
      reason: "incomplete route",
      recoverability: "recoverable",
    };
    await writeFile(fixture.leasePath, `${JSON.stringify(old, null, 2)}\n`);
    await writeContinuationRequest(fixture, "incomplete");
    const result = await runPrReviewLeasesCommand(["session-create"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcome: "success",
      immutable_head: fixture.newHead,
    });
    const successor = JSON.parse(await readFile(fixture.leasePath, "utf8"));
    expect(successor).toMatchObject({
      state: "created",
      failure: { phase: null },
      github: { github_post_attempted: false },
      artifacts: {
        handoff_file: null,
        result_file: null,
        approved_review_file: null,
      },
    });
    const archives = (await readdir(path.dirname(fixture.leasePath))).filter(
      (name) => name.endsWith("-failed-archived-lease.json"),
    );
    expect(archives).toHaveLength(1);
    expect(
      JSON.parse(
        await readFile(
          path.join(path.dirname(fixture.leasePath), archives[0]),
          "utf8",
        ),
      ),
    ).toMatchObject({
      state: "failed",
      terminal: { reason: null },
      failure: { reason: "incomplete route" },
    });
  });

  it.each(["reviewed", "gated", "failed"] as const)(
    "replaces completed unposted %s truthfully and clears successor authority",
    async (state) => {
      const workspace = await makeGatedStatusWorkspace(
        `pr-review-completed-${state}-`,
        true,
      );
      await writeFile(
        path.join(workspace.physicalPrimary, ".git", "info", "exclude"),
        ".ephemeral/\n.worktrees/\n",
      );
      const leasePath = path.join(
        workspace.physicalPrimary,
        workspace.leaseFile,
      );
      const old = JSON.parse(await readFile(leasePath, "utf8"));
      old.state = state;
      if (state === "failed") {
        old.failure = {
          phase: "preview-render",
          reason: "mechanical finalization failed",
          recoverability: "recoverable",
        };
        old.terminal.finished_at = "2026-06-11T00:03:00Z";
        old.updated_at = "2026-06-11T00:03:00Z";
      }
      const oldBytes = `${JSON.stringify(old, null, 2)}\n`;
      await writeFile(leasePath, oldBytes);
      await writeFile(
        path.join(workspace.physicalPrimary, "next.txt"),
        "corrective commit\n",
      );
      await execFileAsync("git", [
        "-C",
        workspace.physicalPrimary,
        "add",
        "next.txt",
      ]);
      await execFileAsync("git", [
        "-C",
        workspace.physicalPrimary,
        "commit",
        "-m",
        "corrective commit",
      ]);
      const newHead = (
        await execFileAsync("git", [
          "-C",
          workspace.physicalPrimary,
          "rev-parse",
          "HEAD",
        ])
      ).stdout.trim();
      setReadStatusEnv(workspace);
      await writeContinuationRequest(
        {
          repository: { physicalRepository: workspace.physicalPrimary },
          leasePath,
          worktree: workspace.physicalWorktree,
          oldHead: workspace.reviewHead,
          newHead,
        },
        "completed",
      );
      const discovery = await runPrReviewLeasesCommand(["discover"]);
      expect(
        JSON.parse(discovery.stdout).active,
        discovery.stdout,
      ).toMatchObject([
        {
          classification: "resumable",
          worktree_dirty: false,
          unmanaged_ephemeral_artifacts: false,
        },
      ]);
      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        outcome: "success",
        immutable_head: newHead,
      });
      const successor = JSON.parse(await readFile(leasePath, "utf8"));
      expect(successor).toMatchObject({
        state: "created",
        artifacts: {
          result_file: null,
          approved_review_file: null,
          validated_payload_file: null,
        },
        validation: { result_manifest: { status: null } },
        presentation: { status: null },
        failure: { phase: null },
        github: { github_post_attempted: false },
      });
      const archive = (await readdir(path.dirname(leasePath))).find((name) =>
        name.endsWith(`-${state}-archived-lease.json`),
      );
      expect(archive).toBeDefined();
      expect(
        await readFile(
          path.join(path.dirname(leasePath), archive as string),
          "utf8",
        ),
      ).toBe(oldBytes);
    },
  );

  it.each([
    "active",
    "provider-head",
    "frozen",
    "attempted-post",
    "false-completion",
    "unavailable-continuity",
  ])(
    "refuses unqualified continuation before head or lease mutation: %s",
    async (dimension) => {
      const fixture = await makeTerminalAdvanceRefusalFixture({
        canonical: true,
      });
      const old = JSON.parse(fixture.leaseBytes);
      old.state = "failed";
      old.terminal.reason = null;
      old.failure = {
        phase: "review",
        reason: "incomplete route",
        recoverability: "recoverable",
      };
      await writeFile(fixture.leasePath, `${JSON.stringify(old, null, 2)}\n`);
      await writeContinuationRequest(fixture, "incomplete");
      const requestFile = process.env.CONTINUATION_REQUEST_FILE as string;
      const request = JSON.parse(await readFile(requestFile, "utf8"));
      if (dimension === "active") request.active_consumers = ["reviewer"];
      if (dimension === "provider-head") request.target_head = fixture.oldHead;
      if (dimension === "false-completion") request.baseline = "completed";
      if (dimension === "unavailable-continuity")
        request.continuity = [
          {
            file: path.join(
              fixture.repository.physicalRepository,
              ".ephemeral/missing.json",
            ),
            sha256: "a".repeat(64),
          },
        ];
      if (dimension === "frozen")
        old.artifacts.approved_review_file =
          ".ephemeral/frozen-approved-review.json";
      if (dimension === "attempted-post") {
        old.github.github_post_attempted = true;
        old.github.github_post_result = "failed";
      }
      if (["frozen", "attempted-post"].includes(dimension)) {
        await writeFile(fixture.leasePath, `${JSON.stringify(old, null, 2)}\n`);
        request.lease_sha256 = await sha256File(fixture.leasePath);
      }
      await writeFile(requestFile, JSON.stringify(request));
      const bytes = await readFile(fixture.leasePath, "utf8");
      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(result.exitCode).toBe(1);
      expect(await readFile(fixture.leasePath, "utf8")).toBe(bytes);
      expect(
        (
          await execFileAsync("git", [
            "-C",
            fixture.worktree,
            "rev-parse",
            "HEAD",
          ])
        ).stdout.trim(),
      ).toBe(fixture.oldHead);
    },
  );

  it.each(["primary", "sibling"] as const)(
    "reads usable existing continuation baseline from accessible custody: %s",
    async (location) => {
      const fixture = await makeIncompleteContinuationFixture();
      const primary = fixture.repository.physicalRepository;
      let custodyRoot = primary;
      if (location === "sibling") {
        custodyRoot = path.join(primary, ".worktrees", "continuity-sibling");
        await execFileAsync("git", [
          "-C",
          primary,
          "worktree",
          "add",
          "--detach",
          custodyRoot,
          fixture.oldHead,
        ]);
        custodyRoot = await realpath(custodyRoot);
        await mkdir(path.join(custodyRoot, ".ephemeral"));
      }
      const file = path.join(custodyRoot, ".ephemeral/continuity.json");
      await writeFile(file, fixture.handoffBytes);
      const requestFile = process.env.CONTINUATION_REQUEST_FILE as string;
      const request = JSON.parse(await readFile(requestFile, "utf8"));
      request.continuity = [{ file, sha256: await sha256File(file) }];
      await writeFile(requestFile, JSON.stringify(request));
      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      expect(await readFile(file, "utf8")).toBe(fixture.handoffBytes);
      expect(
        (
          await execFileAsync("git", [
            "-C",
            fixture.worktree,
            "rev-parse",
            "HEAD",
          ])
        ).stdout.trim(),
      ).toBe(fixture.newHead);
    },
  );

  it.each([
    ["https://github.com/owner/repo/not-an-issue", false],
    ["https://github.com/owner/repo/issues/no-number", false],
    ["https://github.com/owner/repo/pull/123/extra", false],
    ["https://github.com/other/repo/issues/123", false],
    ["https://github.com/owner/repo/issues/123#issuecomment-456", true],
    ["https://github.com/owner/repo/pull/789", true],
  ] as const)(
    "validates continuation publication grammar before effects: %s",
    async (reference, valid) => {
      const fixture = await makeIncompleteContinuationFixture();
      const requestFile = process.env.CONTINUATION_REQUEST_FILE as string;
      const request = JSON.parse(await readFile(requestFile, "utf8"));
      request.publication = { status: "published", references: [reference] };
      await writeFile(requestFile, JSON.stringify(request));
      const before = await readFile(fixture.leasePath, "utf8");
      const result = await runPrReviewLeasesCommand(["session-create"]);
      expect(result.exitCode, result.stderr + result.stdout).toBe(
        valid ? 0 : 1,
      );
      expect(
        (
          await execFileAsync("git", [
            "-C",
            fixture.worktree,
            "rev-parse",
            "HEAD",
          ])
        ).stdout.trim(),
      ).toBe(valid ? fixture.newHead : fixture.oldHead);
      if (!valid) {
        expect(await readFile(fixture.leasePath, "utf8")).toBe(before);
        expect(
          await readFile(
            path.join(fixture.worktree, fixture.handoffFile),
            "utf8",
          ),
        ).toBe(fixture.handoffBytes);
        await expect(
          lstat(
            path.join(
              fixture.repository.physicalRepository,
              ".ephemeral/pr-432-session-create-reservation.json",
            ),
          ),
        ).rejects.toMatchObject({ code: "ENOENT" });
      }
    },
  );
});

describe("pr-review lease terminal archival", () => {
  function configureFreshLease(
    workspace: Awaited<ReturnType<typeof makeGatedStatusWorkspace>>,
  ) {
    process.chdir(workspace.physicalPrimary);
    setLeaseCommandEnv(workspace.physicalPrimary, workspace.physicalWorktree);
    Object.assign(process.env, {
      LEASE_FILE: workspace.leaseFile,
      STATE: "created",
      BASE_REF: "main",
      HEAD_REF: "topic",
      CREATED_AT: "2026-06-11T00:04:00Z",
      UPDATED_AT: "2026-06-11T00:04:00Z",
    });
  }

  it("rejects invalid cleanup chronology before discovery reentry or terminal archive writes", async () => {
    for (const state of ["posted", "aborted"] as const) {
      const workspace = await makeGatedStatusWorkspace(
        `pr-review-${state}-archive-cleanup-chronology-`,
        true,
      );

      try {
        const terminal =
          state === "posted"
            ? postedCommandLease({
                leaseFile: workspace.leaseFile,
                worktreePath: workspace.physicalWorktree,
                worktreeDigest: workspace.worktreeDigest,
                resultFile: workspace.resultFile,
                resultSha256: workspace.resultSha256,
                approvedReviewFile: `.ephemeral/topic-${workspace.reviewHead}-approved-review.json`,
                validatedPayloadFile: `.ephemeral/pr-432-${workspace.reviewHead}-validated-review-payload.json`,
              })
            : abortedCommandLease(
                workspace.leaseFile,
                workspace.physicalWorktree,
                workspace.worktreeDigest,
              );
        const finishedAt = terminal.terminal.finished_at ?? "";
        terminal.cleanup = {
          last_outcome: "removed",
          last_checked_at: "2026-06-11T00:00:00Z",
          removed_at: finishedAt,
        };
        const terminalBytes = `${JSON.stringify(terminal, null, 2)}\n`;
        await writeFile(
          path.join(workspace.primary, workspace.leaseFile),
          terminalBytes,
        );
        const archiveFile = `.ephemeral/pr-432-${workspace.worktreeDigest}-${finishedAt.replace(/[-:Z]/gu, "")}-${state}-archived-lease.json`;
        const archivePath = path.join(workspace.primary, archiveFile);
        await writeFile(archivePath, terminalBytes);
        await removeFixtureWorktree(workspace.physicalWorktree);

        process.chdir(workspace.physicalPrimary);
        setLeaseCommandEnv(
          workspace.physicalPrimary,
          workspace.physicalWorktree,
        );
        expect(await discoverPrReviewSession()).toMatchObject({
          disposition: "invalid",
          active: [
            {
              lease_file: workspace.leaseFile,
              classification: "invalid",
            },
          ],
        });
        await expect(
          readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
        ).resolves.toBe(terminalBytes);
        await expect(readFile(archivePath, "utf8")).resolves.toBe(
          terminalBytes,
        );

        await registerWorktree(
          workspace.physicalPrimary,
          workspace.physicalWorktree,
          workspace.reviewHead,
          "review-topic",
        );
        configureFreshLease(workspace);
        const write = await runPrReviewLeasesCommand(["write"]);
        expect(write.exitCode, state).toBe(1);
        expect(write.stderr, state).toContain(
          "cleanup.last_checked_at cannot precede terminal.finished_at",
        );
        await expect(
          readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
        ).resolves.toBe(terminalBytes);
        await expect(readFile(archivePath, "utf8")).resolves.toBe(
          terminalBytes,
        );
      } finally {
        process.chdir(originalCwd);
        await rm(workspace.tempRoot, { recursive: true, force: true });
      }
    }
  });

  it("reports both effects when lease cleanup loses registration but Git fails", async () => {
    const workspace = await makeGatedStatusWorkspace(
      "pr-review-partial-removal-",
      true,
    );
    try {
      process.chdir(workspace.physicalPrimary);
      setReadStatusEnv(workspace);
      vi.stubEnv("ALLOW_POLICY_OVERRIDE", "yes");
      partialRemoval = workspace.physicalWorktree;
      const result = await runPrReviewLeasesCommand(["cleanup-worktree"]);
      expect(result.stdout, result.stderr).toContain("OUTCOME=failed");
      expect(result.stdout).toContain("directory=present registration=absent");
      expect(result.stdout).toContain("simulated sharing violation");
      expect(result.stdout).toContain("Reconcile branch hold");
    } finally {
      partialRemoval = undefined;
      vi.unstubAllEnvs();
      process.chdir(originalCwd);
      await rm(workspace.tempRoot, { recursive: true, force: true });
    }
  });
  it("retries helper-recorded terminal archival after fresh creation is interrupted", async () => {
    for (const state of ["posted", "aborted"] as const) {
      const workspace = await makeGatedStatusWorkspace(
        `pr-review-${state}-archive-after-cleanup-`,
        true,
      );

      try {
        const prior =
          state === "posted"
            ? postedCommandLease({
                leaseFile: workspace.leaseFile,
                worktreePath: workspace.physicalWorktree,
                worktreeDigest: workspace.worktreeDigest,
                resultFile: workspace.resultFile,
                resultSha256: workspace.resultSha256,
                approvedReviewFile: `.ephemeral/topic-${workspace.reviewHead}-approved-review.json`,
                validatedPayloadFile: `.ephemeral/pr-432-${workspace.reviewHead}-validated-review-payload.json`,
              })
            : {
                ...(await readLease(workspace.primary, workspace.leaseFile)),
                state: "aborted" as const,
                updated_at: "2026-06-11T00:03:00Z",
                terminal: {
                  finished_at: "2026-06-11T00:03:00Z",
                  reason: "user-aborted",
                },
              };
        if (state === "posted") {
          await writeApprovedReviewArtifact(
            workspace.worktree,
            prior.artifacts.approved_review_file ?? "",
            workspace.reviewHead,
          );
          await writeValidatedPayloadArtifact(
            workspace.worktree,
            workspace.reviewHead,
          );
        }
        await writeFile(
          path.join(workspace.primary, workspace.leaseFile),
          `${JSON.stringify(prior, null, 2)}\n`,
        );
        const diagnosticsDirectory = path.join(
          workspace.physicalPrimary,
          ".ephemeral",
          `pr-432-controller-diagnostics-${state}-cleanup-run`,
        );
        await mkdir(diagnosticsDirectory);
        const diagnosticsFile = path.join(
          diagnosticsDirectory,
          "terminal-report.txt",
        );
        const diagnosticBytes = `terminal report before ${state} cleanup\n`;
        await writeFile(diagnosticsFile, diagnosticBytes);
        process.chdir(workspace.physicalPrimary);
        setReadStatusEnv(workspace);
        const removalCount = worktreeRemovals.length;
        const cleanup = await runPrReviewLeasesCommand(["cleanup-worktree"]);
        expect(cleanup.exitCode, cleanup.stderr).toBe(0);
        expect(cleanup.stdout, state).toContain("OUTCOME=removed");
        expect(worktreeRemovals.slice(removalCount)).toEqual([
          {
            primary: workspace.physicalPrimary,
            args: ["remove", "--force", workspace.physicalWorktree],
          },
        ]);
        await expect(readFile(diagnosticsFile, "utf8")).resolves.toBe(
          diagnosticBytes,
        );
        const removedLease = await readLease(
          workspace.primary,
          workspace.leaseFile,
        );
        expect(removedLease.cleanup).toMatchObject({ last_outcome: "removed" });
        expect(removedLease.cleanup?.removed_at).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u,
        );
        const removedAt = removedLease.cleanup?.removed_at;
        const retry = await runPrReviewLeasesCommand(["cleanup-worktree"]);
        expect(retry.exitCode, state).toBe(0);
        expect(retry.stdout, state).toContain("OUTCOME=skipped");
        expect(worktreeRemovals).toHaveLength(removalCount + 1);
        const retriedLease = await readLease(
          workspace.primary,
          workspace.leaseFile,
        );
        expect(retriedLease.cleanup).toMatchObject({
          last_outcome: "skipped",
          removed_at: removedAt,
        });
        await registerWorktree(
          workspace.physicalPrimary,
          workspace.physicalWorktree,
          workspace.reviewHead,
          "review-topic",
        );
        configureFreshLease(workspace);

        const before = await readFile(
          path.join(workspace.primary, workspace.leaseFile),
          "utf8",
        );
        const writeSpy = vi
          .spyOn(artifacts, "writeTextAtomically")
          .mockRejectedValueOnce(new Error("interrupted fresh lease write"));
        const interrupted = await runPrReviewLeasesCommand(["write"]).finally(
          () => writeSpy.mockRestore(),
        );
        expect(interrupted.exitCode).toBe(1);
        expect(interrupted.stderr).toContain("interrupted fresh lease write");
        await expect(
          readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
        ).resolves.toBe(before);
        const interruptedEntries = await readdir(
          path.join(workspace.primary, ".ephemeral"),
        );
        const interruptedArchive = interruptedEntries.find((entry) =>
          entry.includes(`-${state}-archived-lease.json`),
        );
        expect(interruptedArchive).toBeDefined();
        await expect(
          readFile(
            path.join(
              workspace.primary,
              ".ephemeral",
              interruptedArchive ?? "",
            ),
            "utf8",
          ),
        ).resolves.toBe(before);
        expect(await discoverPrReviewSession()).toMatchObject({
          disposition: "create",
          canonical_worktree_present: true,
          active: [
            {
              lease_file: workspace.leaseFile,
              state,
              classification: "reentry",
              worktree_dirty: false,
              unmanaged_ephemeral_artifacts: false,
            },
          ],
          resume: null,
        });

        const archivePath = path.join(
          workspace.primary,
          ".ephemeral",
          interruptedArchive ?? "",
        );
        await writeFile(archivePath, '{"collision":true}\n');
        const collision = await runPrReviewLeasesCommand(["write"]);
        expect(collision.exitCode, state).toBe(1);
        expect(collision.stderr, state).toContain("archived lease collision");
        await expect(
          readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
        ).resolves.toBe(before);
        await expect(readFile(archivePath, "utf8")).resolves.toBe(
          '{"collision":true}\n',
        );
        await writeFile(archivePath, before);

        const result = await runPrReviewLeasesCommand(["write"]);
        expect(result.exitCode, state).toBe(0);
        const fresh = await readLease(workspace.primary, workspace.leaseFile);
        expect(fresh).toMatchObject({
          state: "created",
          artifacts: {
            handoff_file: null,
            result_file: null,
            approved_review_file: null,
            validated_payload_file: null,
          },
        });
        expect("cleanup" in fresh).toBe(false);
        await expect(readFile(archivePath, "utf8")).resolves.toBe(before);
        await expect(readFile(diagnosticsFile, "utf8")).resolves.toBe(
          diagnosticBytes,
        );
      } finally {
        process.chdir(originalCwd);
        await rm(workspace.tempRoot, { recursive: true, force: true });
      }
    }
  });

  it("keeps noncanonical helper-recorded removed terminal leases under strict archive validation", async () => {
    const workspace = await makeGatedStatusWorkspace(
      "pr-review-noncanonical-archive-after-cleanup-",
    );

    try {
      const prior = postedCommandLease({
        leaseFile: workspace.leaseFile,
        worktreePath: workspace.physicalWorktree,
        worktreeDigest: workspace.worktreeDigest,
        resultFile: workspace.resultFile,
        resultSha256: workspace.resultSha256,
        approvedReviewFile: `.ephemeral/topic-${workspace.reviewHead}-approved-review.json`,
        validatedPayloadFile: `.ephemeral/pr-432-${workspace.reviewHead}-validated-review-payload.json`,
      });
      prior.cleanup = {
        last_outcome: "removed",
        last_checked_at: "2026-06-11T00:03:00Z",
        removed_at: "2026-06-11T00:03:00Z",
      };
      const leasePath = path.join(workspace.primary, workspace.leaseFile);
      const priorBytes = `${JSON.stringify(prior, null, 2)}\n`;
      await writeFile(leasePath, priorBytes);
      await fsPromises.unlink(
        path.join(workspace.worktree, workspace.resultFile),
      );
      configureFreshLease(workspace);

      const result = await runPrReviewLeasesCommand(["write"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        "result file missing or not a regular file",
      );
      await expect(readFile(leasePath, "utf8")).resolves.toBe(priorBytes);
      expect(
        await readdir(path.join(workspace.primary, ".ephemeral")),
      ).not.toEqual(
        expect.arrayContaining([
          expect.stringContaining("-posted-archived-lease.json"),
        ]),
      );
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps legacy removed cleanup observations under strict archive validation", async () => {
    const workspace = await makeGatedStatusWorkspace(
      "pr-review-legacy-cleanup-authority-",
    );

    try {
      const lease = await readLease(workspace.primary, workspace.leaseFile);
      const legacy = {
        ...lease,
        state: "aborted" as const,
        updated_at: "2026-06-11T00:03:00Z",
        terminal: {
          finished_at: "2026-06-11T00:03:00Z",
          reason: "user-aborted",
        },
        cleanup: {
          last_outcome: "removed" as const,
          last_checked_at: "2026-06-11T00:03:00Z",
        },
      };
      await writeFile(
        path.join(workspace.primary, workspace.leaseFile),
        `${JSON.stringify(legacy, null, 2)}\n`,
      );
      const before = await readFile(
        path.join(workspace.primary, workspace.leaseFile),
        "utf8",
      );
      process.chdir(workspace.physicalPrimary);
      setReadStatusEnv(workspace);
      const validation = await runPrReviewLeasesCommand(["validate"]);
      expect(validation.exitCode, validation.stderr).toBe(0);
      await expect(
        readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
      ).resolves.toBe(before);
      expect(
        (await readLease(workspace.primary, workspace.leaseFile)).cleanup,
      ).toEqual(legacy.cleanup);
      await fsPromises.unlink(
        path.join(workspace.worktree, workspace.resultFile),
      );
      configureFreshLease(workspace);

      const result = await runPrReviewLeasesCommand(["write"]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("result file missing");
      await expect(
        readFile(path.join(workspace.primary, workspace.leaseFile), "utf8"),
      ).resolves.toBe(before);
      const entries = await readdir(path.join(workspace.primary, ".ephemeral"));
      expect(
        entries.some((entry) => entry.includes("-archived-lease.json")),
      ).toBe(false);
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.tempRoot, { recursive: true, force: true });
    }
  });
});

describe("pr-review lease status and failure evidence", () => {
  it("emits the exact status envelope without cleanup fields or lease mutation", async () => {
    const workspace = await makeGatedStatusWorkspace("pr-review-status-");

    try {
      process.chdir(workspace.physicalPrimary);
      setReadStatusEnv(workspace);
      const before = await readFile(
        path.join(workspace.primary, workspace.leaseFile),
        "utf8",
      );
      const result = await runPrReviewLeasesCommand(["read-status"]);
      const after = await readFile(
        path.join(workspace.primary, workspace.leaseFile),
        "utf8",
      );

      expect(result.exitCode).toBe(0);
      expect(after).toBe(before);
      const status = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(Object.keys(status)).toEqual([
        "lease_state",
        "worktree_path",
        "worktree_digest",
        "worktree_exists",
        "worktree_registered",
        "worktree_dirty",
        "identity_match",
        "result_file",
        "result_sha256",
        "result_validated_at",
        "lease_updated_at",
        "presentation_status",
        "presented_at",
      ]);
      expect(status).toMatchObject({
        lease_state: "gated",
        worktree_path: workspace.physicalWorktree,
        worktree_digest: workspace.worktreeDigest,
        worktree_exists: true,
        worktree_registered: true,
        identity_match: true,
        result_file: workspace.resultFile,
        result_sha256: workspace.resultSha256,
        result_validated_at: "2026-06-11T00:02:00Z",
        lease_updated_at: "2026-06-11T00:02:00Z",
        presentation_status: "preview-current",
        presented_at: "2026-06-11T00:02:00Z",
      });
      expect(typeof status.worktree_dirty).toBe("boolean");
      for (const forbidden of [
        "can_remove",
        "force_remove_allowed",
        "refusal_reason",
        "requires_confirmation",
        "metadata_outcome",
      ]) {
        expect(status).not.toHaveProperty(forbidden);
      }
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.tempRoot, { recursive: true, force: true });
    }
  });

  it("records post-gated preview-render failure without invalid recovery artifacts", async () => {
    const {
      tempRoot,
      primary,
      worktree,
      physicalPrimary,
      physicalWorktree,
      reviewHead,
      prReviewDir,
      prReviewManifestHelperScript,
      prReviewLeaseHelperScript,
      playReviewHelper,
    } = await makeResultAuthorityWorkspace("pr-review-preview-failure-");
    const resultFile = `.ephemeral/pr-432-${reviewHead}-result.json`;

    try {
      process.chdir(physicalPrimary);
      setLeaseCommandEnv(physicalPrimary, physicalWorktree);
      setHelperAuthorityEnv({
        prReviewDir,
        prReviewManifestHelperScript,
        prReviewLeaseHelperScript,
        playReviewHelper,
      });
      const pathResult = await runPrReviewLeasesCommand(["derive-path"]);
      expect(pathResult.exitCode).toBe(0);
      const leaseFile = pathResult.stdout.trim();
      process.env.LEASE_FILE = leaseFile;
      await writeLeaseCommandState({
        state: "created",
        updatedAt: "2026-06-11T00:00:00Z",
      });
      await writeResultArtifact(
        worktree,
        physicalWorktree,
        resultFile,
        reviewHead,
        "preview-current",
      );
      process.env.RESULT_FILE = resultFile;
      await writeLeaseCommandState({
        state: "reviewed",
        updatedAt: "2026-06-11T00:01:00Z",
      });
      process.env.PRESENTED_AT = "2026-06-11T00:02:00Z";
      process.env.PRESENTATION_STATUS = "preview-current";
      await writeLeaseCommandState({
        state: "gated",
        updatedAt: "2026-06-11T00:02:00Z",
      });
      await rm(path.join(worktree, resultFile), { force: true });

      unsetEnv("RESULT_FILE");
      unsetEnv("PRESENTED_AT");
      unsetEnv("PRESENTATION_STATUS");
      process.env.EXPECTED_STATE = "gated";
      process.env.FINISHED_AT = "2026-06-11T00:03:00Z";
      process.env.FAILURE_PHASE = "preview-render";
      process.env.FAILURE_REASON = "audit summary render failed";
      process.env.FAILURE_RECOVERABILITY = "recoverable";
      await writeLeaseCommandState({
        state: "failed",
        updatedAt: "2026-06-11T00:03:00Z",
      });

      const failed = await readLease(primary, leaseFile);
      expect(failed).toMatchObject({
        state: "failed",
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
        failure: {
          phase: "preview-render",
          reason: "audit summary render failed",
          recoverability: "recoverable",
        },
      });
      const validateResult = await runPrReviewLeasesCommand(["validate"]);
      expect(validateResult.exitCode, validateResult.stderr).toBe(0);
    } finally {
      process.chdir(originalCwd);
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("preserves valid failed recovery evidence without requiring failure timestamp freshness", async () => {
    const workspace = await makeGatedStatusWorkspace(
      "pr-review-repeated-failure-preserve-",
    );
    const approvedReviewFile = `.ephemeral/topic-${workspace.reviewHead}-approved-review.json`;

    try {
      process.chdir(workspace.physicalPrimary);
      setAuditFailureEnv(workspace, "2026-06-11T00:03:00Z");
      process.env.FAILURE_PHASE = "github-post";
      process.env.FAILURE_REASON = "GitHub API rejected review";
      process.env.GITHUB_POST_ATTEMPTED = "true";
      process.env.GITHUB_POST_RESULT = "failed";
      process.env.APPROVED_REVIEW_FILE = approvedReviewFile;
      await writeApprovedReviewArtifact(
        workspace.worktree,
        approvedReviewFile,
        workspace.reviewHead,
      );

      let result = await runPrReviewLeasesCommand(["write"]);
      expect(result.exitCode, result.stderr).toBe(0);
      let failed = await readLease(workspace.primary, workspace.leaseFile);
      expect(failed.updated_at).toBe("2026-06-11T00:03:00Z");
      expect(failed.validation.result_manifest.validated_at).toBe(
        "2026-06-11T00:02:00Z",
      );
      expect(failed.artifacts).toMatchObject({
        result_file: workspace.resultFile,
        approved_review_file: approvedReviewFile,
      });

      setLeaseCommandEnv(workspace.physicalPrimary, workspace.physicalWorktree);
      setHelperAuthorityEnv({
        prReviewDir: workspace.prReviewDir,
        prReviewManifestHelperScript: workspace.prReviewManifestHelperScript,
        prReviewLeaseHelperScript: workspace.prReviewLeaseHelperScript,
        playReviewHelper: workspace.playReviewHelper,
      });
      process.env.LEASE_FILE = workspace.leaseFile;
      process.env.STATE = "failed";
      process.env.EXPECTED_STATE = "failed";
      process.env.BASE_REF = "main";
      process.env.HEAD_REF = "topic";
      process.env.UPDATED_AT = "2026-06-11T00:04:00Z";
      process.env.FINISHED_AT = "2026-06-11T00:04:00Z";
      process.env.FAILURE_PHASE = "github-post";
      process.env.FAILURE_REASON = "GitHub API rejected retry";
      process.env.FAILURE_RECOVERABILITY = "recoverable";
      process.env.GITHUB_POST_ATTEMPTED = "true";
      process.env.GITHUB_POST_RESULT = "failed";

      result = await runPrReviewLeasesCommand(["write"]);
      expect(result.exitCode, result.stderr).toBe(0);
      failed = await readLease(workspace.primary, workspace.leaseFile);
      expect(failed).toMatchObject({
        state: "failed",
        updated_at: "2026-06-11T00:04:00Z",
        artifacts: {
          result_file: workspace.resultFile,
          approved_review_file: approvedReviewFile,
        },
        validation: {
          result_manifest: {
            status: "valid",
            validated_at: "2026-06-11T00:02:00Z",
            sha256: workspace.resultSha256,
          },
        },
        presentation: {
          presented_at: "2026-06-11T00:02:00Z",
          status: "preview-current",
        },
        failure: {
          phase: "github-post",
          reason: "GitHub API rejected retry",
          recoverability: "recoverable",
        },
      });
    } finally {
      process.chdir(originalCwd);
      await rm(workspace.tempRoot, { recursive: true, force: true });
    }
  });
});
