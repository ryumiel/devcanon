import { createHash } from "node:crypto";
import {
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
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as cleanupGit from "./cleanup-git.js";
import {
  canonicalPath,
  collectWorktrees,
  git,
  revParse,
  showRefExists,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand as cleanup } from "./git-workspace-cleanup.js";
import { runPrReviewLeasesCommand as review } from "./pr-review-leases.js";

const roots: string[] = [];
const cwd = process.cwd();
let seedRoot: string | undefined;
let seed: Promise<{ root: string; head: string }> | undefined;

async function createSessionSeed() {
  const root = await createScratchRoot();
  seedRoot = root;
  const repo = path.join(root, "primary");
  await mkdir(repo);
  await git(["init", "--initial-branch=main"], repo);
  await git(["config", "user.name", "Test"], repo);
  await git(["config", "user.email", "test@example.com"], repo);
  await writeFile(path.join(repo, ".gitignore"), ".ephemeral/\n.env\ncache/\n");
  await writeFile(path.join(repo, "source"), "base\n");
  await git(["add", "."], repo);
  await git(["commit", "-m", "initial"], repo);
  const origin = path.join(root, "origin.git");
  await git(["init", "--bare", "--initial-branch=main", origin], root);
  await git(["remote", "add", "origin", origin], repo);
  await git(["push", "origin", "main"], repo);
  return { root, head: await revParse(repo, "HEAD") };
}

afterAll(async () => {
  if (seedRoot) await rm(seedRoot, { recursive: true, force: true });
});

afterEach(async () => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function createScratchRoot(): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), "session-cleanup-")));
}

async function fixture() {
  seed ??= createSessionSeed();
  const { root: source, head } = await seed;
  const root = await createScratchRoot();
  roots.push(root);
  const repo = path.join(root, "primary");
  const origin = path.join(root, "origin.git");
  await Promise.all([
    cp(path.join(source, "primary"), repo, { recursive: true }),
    cp(path.join(source, "origin.git"), origin, { recursive: true }),
  ]);
  await git(["remote", "set-url", "origin", origin], repo);
  async function detached(name: string) {
    const target = path.join(root, name);
    await git(["worktree", "add", "--detach", target, head], repo);
    await mkdir(path.join(target, ".ephemeral"));
    await writeFile(
      path.join(target, ".ephemeral", "session-data.json"),
      "obsolete session data",
    );
    return target;
  }
  return { root, repo, head, detached };
}

async function controlledCleanup(primaryBranch = "main") {
  const root = await createScratchRoot();
  roots.push(root);
  const primary = path.join(root, "primary");
  await mkdir(primary);
  const head = "a".repeat(40);
  const uniqueHead = "b".repeat(40);
  const tips = new Map<string, string>();
  const remoteDefault = "refs/remotes/origin/main";
  const branches = new Set(["refs/heads/main", `refs/heads/${primaryBranch}`]);
  const worktrees = new Map<string, cleanupGit.WorktreeRecord>();
  const dirty = new Set<string>();
  const rejectedDeletes = new Set<string>();

  function register(worktree: string, branch: string, locked = false) {
    worktrees.set(worktree, {
      path: worktree,
      realPath: worktree,
      branch,
      locked,
      lockedReason: locked ? "fixture lock" : "",
      prunable: false,
    });
  }
  register(primary, primaryBranch);

  vi.spyOn(cleanupGit, "isInsideWorktree").mockImplementation(async (repo) =>
    worktrees.has(repo),
  );
  vi.spyOn(cleanupGit, "isBareRepository").mockResolvedValue(false);
  vi.spyOn(cleanupGit, "showTopLevel").mockImplementation(async (repo) => repo);
  vi.spyOn(cleanupGit, "resolveDefaultBranch").mockResolvedValue("main");
  const inventory = vi
    .spyOn(cleanupGit, "collectWorktrees")
    .mockImplementation(async (repo, includeUnavailable) => {
      expect(worktrees.has(repo)).toBe(true);
      expect(includeUnavailable).toBe(true);
      return [...worktrees.values()].map((record) => ({ ...record }));
    });
  vi.spyOn(cleanupGit, "showRefExists").mockImplementation(
    async (repo, ref) => {
      if (ref === remoteDefault) return worktrees.has(repo);
      expect(repo).toBe(primary);
      return branches.has(ref);
    },
  );
  vi.spyOn(cleanupGit, "revParse").mockImplementation(
    async (repo, revision) => {
      expect(worktrees.has(repo)).toBe(true);
      expect(
        revision === "HEAD" || (repo === primary && branches.has(revision)),
      ).toBe(true);
      return tips.get(revision === "HEAD" ? repo : revision) ?? head;
    },
  );
  const status = vi
    .spyOn(cleanupGit, "worktreeStatus")
    .mockImplementation(async (worktree) =>
      dirty.has(worktree) ? "?? untracked.txt\n" : "",
    );
  vi.spyOn(cleanupGit, "localBranches").mockImplementation(async (repo) => {
    expect(repo).toBe(primary);
    return [...branches].sort();
  });
  vi.spyOn(cleanupGit, "commitIsMerged").mockImplementation(
    async (repo, tip, base) => {
      expect([repo, base]).toEqual([primary, remoteDefault]);
      expect([head, uniqueHead]).toContain(tip);
      return tip === head;
    },
  );
  vi.spyOn(cleanupGit, "inspectNestedRepositories").mockResolvedValue([]);
  vi.spyOn(cleanupGit, "ignoredContentBlocker").mockResolvedValue("");
  const remove = vi
    .spyOn(cleanupGit, "removeLinkedWorktree")
    .mockImplementation(
      async (repo, target, force, directories, identity, files) => {
        const record = worktrees.get(target);
        expect([
          repo,
          force,
          directories ?? [".ephemeral"],
          identity,
          files ?? [],
        ]).toEqual([
          primary,
          false,
          [".ephemeral"],
          { head, branch: record?.branch },
          [],
        ]);
        expect(record && !record.locked && !dirty.has(target)).toBe(true);
        await rm(target, { recursive: true });
        worktrees.delete(target);
      },
    );
  const command = vi
    .spyOn(cleanupGit, "git")
    .mockImplementation(async (args, repo, accepted) => {
      expect(repo).toBe(primary);
      const ok = { stdout: "", stderr: "", exitCode: 0 };
      switch (args.join(" ")) {
        case "fetch origin --prune":
        case "checkout main":
        case `merge --ff-only ${remoteDefault}`:
          return ok;
        case `rev-list --count ${remoteDefault}..refs/heads/main`:
          return { ...ok, stdout: "0\n" };
        case `cat-file -t ${head}`:
        case `cat-file -t ${uniqueHead}`:
          expect(accepted).toEqual([0, 128]);
          return { ...ok, stdout: "commit\n" };
      }
      const [action, flag, operation, ref, tip] = args;
      if (
        action === "check-ref-format" &&
        flag === "refs/heads/feature" &&
        args.length === 2
      ) {
        expect(accepted).toEqual([0, 1]);
        return ok;
      }
      if (
        action === "merge-base" &&
        flag === "--is-ancestor" &&
        branches.has(operation ?? "") &&
        ref === remoteDefault &&
        args.length === 4
      ) {
        expect(accepted).toEqual([0, 1]);
        return {
          ...ok,
          exitCode: tips.get(operation ?? "") === uniqueHead ? 1 : 0,
        };
      }
      if (
        action === "symbolic-ref" &&
        flag === "--quiet" &&
        operation?.startsWith("refs/heads/") &&
        args.length === 3
      ) {
        expect(accepted).toEqual([0, 1]);
        return { ...ok, exitCode: 1 };
      }
      if (
        action === "update-ref" &&
        flag === "--no-deref" &&
        operation === "-d" &&
        ref &&
        tip === head &&
        args.length === 5
      ) {
        if (rejectedDeletes.has(ref)) throw new Error("fixture ref locked");
        expect(branches.delete(ref)).toBe(true);
        return ok;
      }
      throw new Error(
        `Unexpected cleanup Git request: ${JSON.stringify(args)}`,
      );
    });

  return {
    primary,
    head,
    uniqueHead,
    tips,
    branches,
    dirty,
    worktrees,
    rejectedDeletes,
    inventory,
    status,
    remove,
    command,
    async checkout(name: string, { branch = "", locked = false } = {}) {
      const directory = path.join(root, name);
      await mkdir(directory);
      register(directory, branch, locked);
      if (branch) branches.add(`refs/heads/${branch}`);
      return directory;
    },
  };
}

describe("independent completed-session cleanup", () => {
  it("retains a linked checkout that becomes dirty after status collection", async () => {
    const fixture = await controlledCleanup();
    const target = await fixture.checkout("drift");
    const driftFile = path.join(target, "drift.txt");
    fixture.status.mockImplementationOnce(async (worktree) => {
      expect(worktree).toBe(target);
      await writeFile(driftFile, "dirty\n");
      fixture.dirty.add(target);
      return "";
    });
    const result = await cleanup(["--repo", fixture.primary, "--execute"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `${target}|STATUS=retained|REASON=dirty-worktree`,
    );
    expect(fixture.remove).not.toHaveBeenCalled();
    await expect(readFile(driftFile, "utf8")).resolves.toBe("dirty\n");
  });

  it("continues from the primary checkout after removing the selected linked repository", async () => {
    const fixture = await controlledCleanup();
    const selected = await fixture.checkout("a-selected");
    const other = await fixture.checkout("b-other");
    fixture.branches.add("refs/heads/delivered");
    const result = await cleanup(["--repo", selected, "--execute"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(
      fixture.remove.mock.calls.map(([repo, target]) => [repo, target]),
    ).toEqual([
      [fixture.primary, selected],
      [fixture.primary, other],
    ]);
    expect(fixture.branches.has("refs/heads/delivered")).toBe(false);
  });

  it("retains the current checkout while removing completed detached reviews and unused merged branches", async () => {
    const fixture = await controlledCleanup();
    const current = await fixture.checkout("current");
    const first = await fixture.checkout("review-one");
    const second = await fixture.checkout("review-two");
    fixture.branches.add("refs/heads/delivered");
    const args = ["--repo", fixture.primary, "--retain-worktree", current];
    const preview = await cleanup([...args, "--dry-run"]);
    expect(preview.exitCode, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("CANDIDATE_WORKTREES=3");
    expect(preview.stdout).toContain("REMOVABLE_WORKTREES=2");
    expect(preview.stdout).toContain(
      `${current}|STATUS=retained|REASON=caller-retained`,
    );
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.command.mock.calls.map(([args]) => args[0])).not.toContain(
      "update-ref",
    );

    const result = await cleanup([...args, "--execute"]);
    expect(result.exitCode).toBe(1);
    expect(fixture.remove.mock.calls.map(([, target]) => target)).toEqual([
      first,
      second,
    ]);
    expect(fixture.branches.has("refs/heads/delivered")).toBe(false);
    const retry = await cleanup([...args, "--execute"]);
    expect(retry.stdout).toContain("CANDIDATE_WORKTREES=1");
    expect([...fixture.worktrees.keys()]).toEqual([fixture.primary, current]);
    expect(fixture.remove).toHaveBeenCalledTimes(2);
  });

  it("preserves an explicitly retained primary while completing independent cleanup", async () => {
    const fixture = await controlledCleanup("active");
    const completed = await fixture.checkout("completed");
    fixture.branches.add("refs/heads/delivered");
    const result = await cleanup([
      "--repo",
      fixture.primary,
      "--retain-worktree",
      fixture.primary,
      "--execute",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("BASE_UPDATE_REASON=caller-retained");
    expect(result.stdout).toContain(
      "active|STATUS=retained|REASON=branch-in-retained-worktree",
    );
    expect(fixture.remove.mock.calls.map(([, target]) => target)).toEqual([
      completed,
    ]);
    expect([...fixture.branches]).toEqual([
      "refs/heads/main",
      "refs/heads/active",
    ]);
    expect(fixture.command.mock.calls.map(([args]) => args[0])).not.toContain(
      "checkout",
    );
  });

  it("continues after a branch deletion failure and protects dirty and locked worktrees", async () => {
    const fixture = await controlledCleanup();
    const locked = await fixture.checkout("locked", { locked: true });
    const dirty = await fixture.checkout("dirty");
    const source = path.join(dirty, "source");
    await writeFile(source, "preserve changes");
    fixture.dirty.add(dirty);
    const done = await fixture.checkout("done");
    const rejected = "refs/heads/a-locked-ref";
    for (const ref of [rejected, "refs/heads/z-delivered"])
      fixture.branches.add(ref);
    fixture.rejectedDeletes.add(rejected);
    const result = await cleanup(["--repo", fixture.primary, "--execute"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      "a-locked-ref|STATUS=failed|REASON=fixture ref locked",
    );
    expect(result.stdout).toContain("z-delivered|STATUS=removed");
    expect(result.stdout).toContain(`${done}|STATUS=removed`);
    expect(fixture.remove.mock.calls.map(([, target]) => target)).toEqual([
      done,
    ]);
    await expect(readFile(source, "utf8")).resolves.toBe("preserve changes");
    expect(fixture.worktrees.has(locked)).toBe(true);

    fixture.rejectedDeletes.delete(rejected);
    const retry = await cleanup(["--repo", fixture.primary, "--execute"]);
    expect(retry.stdout).toContain("a-locked-ref|STATUS=removed");
    expect(fixture.remove).toHaveBeenCalledTimes(1);
  });

  it("retains a failed checkout's original branch after detachment and removes independent branches", async () => {
    const fixture = await controlledCleanup();
    const target = await fixture.checkout("completed", { branch: "dependent" });
    fixture.branches.add("refs/heads/unrelated");
    const collect = fixture.inventory.getMockImplementation();
    if (!collect) throw new Error("Missing fixture inventory");
    fixture.inventory
      .mockImplementationOnce(collect)
      .mockImplementationOnce(async (...args) => {
        const record = fixture.worktrees.get(target);
        if (!record) throw new Error("Missing fixture registration");
        record.branch = "";
        return collect(...args);
      });
    const result = await cleanup(["--repo", fixture.primary, "--execute"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `${target}|STATUS=failed|REASON=worktree registration changed`,
    );
    expect(result.stdout).toContain(
      "dependent|STATUS=retained|REASON=branch-in-retained-worktree",
    );
    expect(result.stdout).toContain("unrelated|STATUS=removed");
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.branches.has("refs/heads/dependent")).toBe(true);
    expect(fixture.branches.has("refs/heads/unrelated")).toBe(false);
  });

  it("protects arbitrary ignored files and permits explicit disposable directories", async () => {
    const { repo, head, detached } = await fixture();
    const target = await detached("review");
    const args = [
      "--repo",
      repo,
      "--detached",
      "--worktree",
      target,
      "--expected-head",
      head,
    ];
    await writeFile(path.join(target, ".env"), "private user config");
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "ignored-content:.env",
    );
    await rm(path.join(target, ".env"));
    await mkdir(path.join(target, "cache"));
    await writeFile(path.join(target, "cache", "generated"), "cache");
    expect((await cleanup([...args, "--dry-run"])).stdout).toContain(
      "ignored-content:cache/",
    );
    const result = await cleanup([
      ...args,
      "--disposable-dir",
      "cache",
      "--execute",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("BRANCH_STATUS=skipped");
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "WORKTREE_STATUS=already-absent",
    );
  });

  it.each(["targeted", "repository-wide"])(
    "removes only designated ignored leaves in %s cleanup",
    async (mode) => {
      const { repo, head, detached } = await fixture();
      const target = await detached("generated");
      await mkdir(path.join(target, "cache"));
      await writeFile(path.join(target, "cache", "output.json"), "generated");
      await writeFile(path.join(target, "cache", "private.json"), "preserve");
      const args = [
        "--repo",
        repo,
        ...(mode === "targeted"
          ? ["--detached", "--worktree", target, "--expected-head", head]
          : []),
        "--disposable-file",
        "cache/output.json",
      ];
      const held = await cleanup([...args, "--execute"]);
      expect(held.exitCode).toBe(1);
      expect(held.stdout).toContain("ignored-content:cache/private.json");
      expect(
        await readFile(path.join(target, "cache", "private.json"), "utf8"),
      ).toBe("preserve");
      await rm(path.join(target, "cache", "private.json"));
      const preview = await cleanup([...args, "--dry-run"]);
      expect(preview.stdout).toContain("STATUS=ok");
      expect(await canonicalPath(target)).not.toBeNull();
      expect((await cleanup([...args, "--execute"])).exitCode).toBe(0);
      expect(await canonicalPath(target)).toBeNull();
    },
  );

  it.each([
    "../outside",
    "/absolute",
    "cache/../private",
    ".git/config",
    "cache\\leaf",
  ])("rejects unsafe disposable file %s before effects", async (file) => {
    const root = await createScratchRoot();
    roots.push(root);
    const result = await cleanup([
      "--repo",
      path.join(root, "no-repository"),
      "--detached",
      "--worktree",
      path.join(root, "no-worktree"),
      "--expected-head",
      "a".repeat(40),
      "--disposable-file",
      file,
      "--execute",
    ]);
    expect(result).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: "ERROR=disposable directory must be a safe relative directory\n",
    });
  });

  it("guards branch-only identity, unique commits, and branches used by retained worktrees", async () => {
    const fixture = await controlledCleanup();
    const target = await fixture.checkout("active", { branch: "feature" });
    const ref = "refs/heads/feature";
    const { primary, head, uniqueHead } = fixture;
    const args = [
      "--repo",
      primary,
      "--branch-only",
      "--branch",
      "feature",
      "--expected-head",
      head,
    ];
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "branch-in-use",
    );
    fixture.tips.set(ref, uniqueHead);
    fixture.worktrees.delete(target);
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "branch-tip-mismatch",
    );
    expect(
      (await cleanup([...args.slice(0, -1), uniqueHead, "--execute"])).stdout,
    ).toContain("unique-commits");
    expect(
      fixture.command.mock.calls.some(
        ([command]) => command[0] === "update-ref",
      ),
    ).toBe(false);
    fixture.tips.set(ref, head);
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "BRANCH_STATUS=removed",
    );
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "BRANCH_STATUS=already-absent",
    );
    expect(
      fixture.command.mock.calls.filter(
        ([command]) => command[0] === "update-ref",
      ),
    ).toHaveLength(1);
    expect(fixture.remove).not.toHaveBeenCalled();
  });

  it("protects a changed detached HEAD and detached local-only commits", async () => {
    const fixture = await controlledCleanup();
    const target = await fixture.checkout("review");
    const { primary, head, uniqueHead } = fixture;
    fixture.tips.set(target, uniqueHead);
    const args = [
      "--repo",
      primary,
      "--detached",
      "--worktree",
      target,
      "--expected-head",
      head,
    ];
    expect((await cleanup([...args, "--execute"])).stdout).toContain(
      "worktree-identity-mismatch",
    );
    expect(
      (await cleanup([...args.slice(0, -1), uniqueHead, "--execute"])).stdout,
    ).toContain("unique-commits");
    expect(
      (await cleanup(["--repo", primary, "--execute", "--force-branches"]))
        .stdout,
    ).toContain(`${target}|STATUS=retained|REASON=unique-commits`);
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(await canonicalPath(target)).toBe(target);
  });

  it("accepts squash-merged detached work without writing synthetic commit objects", async () => {
    const { repo, detached } = await fixture();
    const target = await detached("review");
    await writeFile(path.join(target, "source"), "delivered\n");
    await git(["commit", "-am", "feature"], target);
    const head = await revParse(target, "HEAD");
    await git(["merge", "--squash", head], repo);
    await git(["commit", "-m", "squash delivery"], repo);
    await git(["push", "origin", "main"], repo);
    const args = [
      "--repo",
      repo,
      "--detached",
      "--worktree",
      target,
      "--expected-head",
      head,
    ];
    const before = (await git(["count-objects", "-v"], repo)).stdout;
    expect((await cleanup([...args, "--dry-run"])).stdout).toContain(
      "WORKTREE_STATUS=eligible",
    );
    expect((await git(["count-objects", "-v"], repo)).stdout).toBe(before);
    expect((await cleanup([...args, "--execute"])).exitCode).toBe(0);
  });

  it.each(["missing", "invalid"])(
    "disposes completed review data with %s lifecycle records and honors explicit retention",
    async (kind) => {
      const fixture = await controlledCleanup();
      const { primary: repo, head } = fixture;
      const target = await fixture.checkout("review");
      process.chdir(repo);
      for (const [key, value] of Object.entries({
        REPOSITORY: "owner/repo",
        PR_NUMBER: "432",
        PRIMARY_REPOSITORY_ROOT: repo,
        WORKTREE_PATH: target,
        HEAD_SHA: head,
        SESSION_COMPLETED: "yes",
      }))
        vi.stubEnv(key, value);
      const comparableTarget =
        process.platform === "win32"
          ? target.replaceAll("\\", "/").toLowerCase()
          : target;
      const lease = `.ephemeral/pr-432-${createHash("sha256").update(comparableTarget).digest("hex")}-lease.json`;
      vi.stubEnv("LEASE_FILE", lease);
      if (kind === "invalid") {
        await mkdir(path.join(repo, ".ephemeral"));
        await writeFile(path.join(repo, lease), "invalid historical record");
      }
      for (const reason of [
        "explicit user retention",
        "active consumer",
        "unresolved posting operation",
      ]) {
        vi.stubEnv("RETAIN_SESSION_REASON", reason);
        const result = await review(["cleanup-worktree"]);
        expect(result.stdout, result.stderr).toContain(
          "REFUSAL_REASON=session-retained",
        );
        expect(result.stdout).toContain(reason);
        expect(await canonicalPath(target)).not.toBeNull();
      }
      vi.stubEnv("RETAIN_SESSION_REASON", "");
      expect(fixture.remove).not.toHaveBeenCalled();
      const preview = await review(["inspect-worktree"]);
      expect(preview.stdout, preview.stderr).toContain(
        "WORKTREE_STATUS=eligible",
      );
      const result = await review(["cleanup-worktree"]);
      expect(result.stdout, result.stderr).toContain("WORKTREE_STATUS=removed");
      expect(fixture.remove).toHaveBeenCalledOnce();
      if (kind === "invalid")
        expect(await readFile(path.join(repo, lease), "utf8")).toBe(
          "invalid historical record",
        );
      else
        expect(
          await readFile(path.join(repo, lease)).catch(() => null),
        ).toBeNull();
    },
  );
});
