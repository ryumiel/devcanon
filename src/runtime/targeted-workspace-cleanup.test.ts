import * as fs from "node:fs/promises";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as cleanupGit from "./cleanup-git.js";
import {
  canonicalPath,
  collectWorktrees,
  git,
  revParse,
  showRefExists,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, lstat: vi.fn(actual.lstat) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(fs.lstat).mockImplementation(
    (await vi.importActual<typeof fs>("node:fs/promises")).lstat,
  );
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "target-cleanup-"));
  roots.push(root);
  const repo = path.join(root, "primary");
  await mkdir(repo);
  await git(["init", "--initial-branch=main"], repo);
  await writeFile(path.join(repo, "file"), "delivered\n");
  await git(["add", "."], repo);
  await git(
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "initial",
    ],
    repo,
  );
  const head = await revParse(repo, "HEAD");
  await git(["update-ref", "refs/remotes/origin/main", head], repo);
  const target = path.join(root, "selected worktree");
  await git(["worktree", "add", "-b", "feature/selected", target], repo);
  const args = [
    "--repo",
    repo,
    "--worktree",
    target,
    "--branch",
    "feature/selected",
    "--expected-head",
    head,
  ];
  return { root, repo, target, head, args };
}

async function controlledTarget() {
  const root = await fs.realpath(
    await mkdtemp(path.join(os.tmpdir(), "target-cleanup-")),
  );
  roots.push(root);
  const repo = path.join(root, "primary");
  const target = path.join(root, "selected worktree");
  await mkdir(repo);
  await mkdir(target);
  const head = "a".repeat(40);
  const changedHead = "b".repeat(40);
  const branch = "feature/selected";
  const ref = `refs/heads/${branch}`;
  const args = [
    "--repo",
    repo,
    "--worktree",
    target,
    "--branch",
    branch,
    "--expected-head",
    head,
  ];
  const state = {
    location: target,
    registered: true,
    locked: false,
    dirty: false,
    worktreeHead: head,
    branchHead: head,
    defaultBranch: "main",
    symbolic: false,
    branchDeleteError: "",
  };
  function record(
    directory: string,
    name: string,
    locked = false,
  ): cleanupGit.WorktreeRecord {
    return {
      path: directory,
      realPath: directory,
      branch: name,
      locked,
      lockedReason: locked ? "fixture lock" : "",
      prunable: false,
    };
  }

  vi.spyOn(cleanupGit, "showTopLevel").mockResolvedValue(repo);
  vi.spyOn(cleanupGit, "isBareRepository").mockResolvedValue(false);
  vi.spyOn(cleanupGit, "collectWorktrees").mockImplementation(
    async (cwd, includeUnavailable) => {
      expect([cwd, includeUnavailable]).toEqual([repo, true]);
      return [
        record(repo, "main"),
        ...(state.registered
          ? [record(state.location, branch, state.locked)]
          : []),
      ];
    },
  );
  vi.spyOn(cleanupGit, "resolveDefaultBranch").mockImplementation(
    async () => state.defaultBranch,
  );
  vi.spyOn(cleanupGit, "showRefExists").mockImplementation(
    async (cwd, selectedRef) => {
      expect([cwd, selectedRef]).toEqual([repo, ref]);
      return Boolean(state.branchHead);
    },
  );
  vi.spyOn(cleanupGit, "revParse").mockImplementation(async (cwd, revision) => {
    if (cwd === repo && revision === ref) return state.branchHead;
    expect([cwd, revision]).toEqual([state.location, "HEAD"]);
    return state.worktreeHead;
  });
  vi.spyOn(cleanupGit, "commitIsMerged").mockImplementation(
    async (cwd, tip, base) => {
      expect([cwd, tip, base]).toEqual([
        repo,
        head,
        "refs/remotes/origin/main",
      ]);
      return true;
    },
  );
  vi.spyOn(cleanupGit, "inspectNestedRepositories").mockResolvedValue([]);
  vi.spyOn(cleanupGit, "ignoredContentBlocker").mockResolvedValue("");
  vi.spyOn(cleanupGit, "worktreeStatus").mockImplementation(
    async (directory) => {
      expect(directory).toBe(state.location);
      return state.dirty ? "?? untracked" : "";
    },
  );
  const remove = vi
    .spyOn(cleanupGit, "removeLinkedWorktree")
    .mockImplementation(
      async (cwd, directory, force, directories, identity, files) => {
        expect([cwd, directory, force, directories, identity, files]).toEqual([
          repo,
          state.location,
          false,
          [".ephemeral"],
          { head, branch },
          [],
        ]);
        await rm(directory, { recursive: true });
        state.registered = false;
      },
    );
  const command = vi
    .spyOn(cleanupGit, "git")
    .mockImplementation(async (operands, cwd, allowed) => {
      expect(cwd).toBe(repo);
      const result = { stdout: "", stderr: "", exitCode: 0 };
      if (operands[0] === "check-ref-format" && operands.length === 2) {
        expect(operands[1]).toMatch(
          /^refs\/heads\/(?:feature\/selected|main|other)$/u,
        );
        expect(allowed).toEqual([0, 1]);
        return result;
      }
      if (operands.join(" ") === `cat-file -t ${head}`) {
        expect(allowed).toEqual([0, 128]);
        return { ...result, stdout: "commit\n" };
      }
      if (operands.join(" ") === `symbolic-ref --quiet ${ref}`) {
        expect(allowed).toEqual([0, 1]);
        return { ...result, exitCode: state.symbolic ? 0 : 1 };
      }
      if (operands.join(" ") === `update-ref --no-deref -d ${ref} ${head}`) {
        if (state.branchDeleteError) throw new Error(state.branchDeleteError);
        state.branchHead = "";
        return result;
      }
      throw new Error(
        `Unexpected targeted cleanup Git request: ${JSON.stringify(operands)}`,
      );
    });
  return {
    root,
    repo,
    target,
    args,
    head,
    changedHead,
    state,
    remove,
    command,
  };
}

describe("targeted local cleanup", () => {
  it("refuses an unavailable filesystem root instead of repeating ancestor traversal", async () => {
    const { repo, args, remove, command } = await controlledTarget();
    const root = path.parse(repo).root;
    const unavailable = path.join(
      root,
      `unavailable-${path.basename(path.dirname(repo))}`,
    );
    args[3] = path.join(unavailable, "checkout");
    const originalLstat = (await vi.importActual<typeof fs>("node:fs/promises"))
      .lstat;
    let rootVisits = 0;
    vi.mocked(fs.lstat).mockImplementation(async (...parameters) => {
      const candidate = String(parameters[0]);
      if (candidate === root || candidate === unavailable) {
        if (candidate === root && ++rootVisits > 1)
          throw new Error("ancestor traversal repeated the unavailable root");
        throw Object.assign(new Error("unavailable root"), { code: "ENOENT" });
      }
      return originalLstat(...parameters);
    });
    const result = await runGitWorkspaceCleanupCommand([...args, "--execute"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("no existing ancestor for cleanup target");
    expect(rootVisits).toBe(1);
    expect(remove).not.toHaveBeenCalled();
    expect(command.mock.calls.some(([args]) => args[0] === "update-ref")).toBe(
      false,
    );
  });

  it("rejects a missing expected commit without lazy-fetching from a promisor", async () => {
    const { root, repo } = await fixture();
    await git(["config", "uploadpack.allowFilter", "true"], repo);
    const partial = path.join(root, "partial");
    await git(
      ["clone", "--filter=blob:none", pathToFileURL(repo).href, partial],
      root,
    );
    await writeFile(path.join(repo, "file"), "remote-only commit");
    await git(
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-am",
        "remote update",
      ],
      repo,
    );
    const missing = await revParse(repo, "HEAD");
    const packs = path.join(partial, ".git", "objects", "pack");
    const before = (await readdir(packs)).sort();
    const result = await runGitWorkspaceCleanupCommand([
      "--repo",
      partial,
      "--worktree",
      path.join(root, "absent"),
      "--branch",
      "feature/missing",
      "--expected-head",
      missing,
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("expected HEAD is not a commit");
    expect((await readdir(packs)).sort()).toEqual(before);
    // Positive control: the same object lookup without suppression really fetches it.
    expect(
      (await git(["cat-file", "-t", missing], partial)).stdout.trim(),
    ).toBe("commit");
    expect((await readdir(packs)).sort()).not.toEqual(before);
  });

  it("retries branch deletion after all checkout parent directories disappear", async () => {
    const fixture = await controlledTarget();
    await rm(fixture.target, { recursive: true });
    fixture.state.registered = false;
    fixture.args[3] = path.join(fixture.root, "removed", "nested", "checkout");
    const result = await runGitWorkspaceCleanupCommand([
      ...fixture.args,
      "--execute",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("WORKTREE_STATUS=already-absent");
    expect(result.stdout).toContain("BRANCH_STATUS=removed");
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.state.branchHead).toBe("");
  });

  it("rejects incomplete target selection and broad force overrides before any cleanup", async () => {
    const { target, args, command, remove, state, head } =
      await controlledTarget();
    for (const invalid of [
      args.slice(0, -2),
      args.slice(2),
      [...args, "--force-branches"],
      [...args, "--force-dirty-worktrees"],
      [...args, "--branch", "other"],
      [...args.slice(0, -1), "HEAD"],
    ]) {
      expect(
        (await runGitWorkspaceCleanupCommand([...invalid, "--execute"]))
          .exitCode,
      ).toBe(2);
      expect(await canonicalPath(target)).not.toBeNull();
      expect(state.branchHead).toBe(head);
    }
    expect(remove).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
  });

  it("previews without index, refs or registration writes and removes only selected local resources", async () => {
    const { root, repo, target, head, args } = await fixture();
    const other = path.join(root, "active");
    await git(["worktree", "add", "-b", "other", other], repo);
    await writeFile(path.join(other, "untracked"), "keep");
    await git(
      ["update-ref", "refs/remotes/origin/feature/selected", head],
      repo,
    );
    // A missing origin makes accidental fetch fail; stale registrations must not be pruned.
    const stale = path.join(root, "stale");
    await git(["worktree", "add", "-b", "stale", stale], repo);
    await rm(stale, { recursive: true });
    const [indexPath, refs, registrations] = await Promise.all([
      git(["rev-parse", "--git-path", "index"], target).then(({ stdout }) =>
        stdout.trim(),
      ),
      git(["show-ref"], repo).then(({ stdout }) => stdout),
      git(["worktree", "list", "--porcelain"], repo).then(
        ({ stdout }) => stdout,
      ),
    ]);
    const indexBefore = await readFile(indexPath);
    const preview = await runGitWorkspaceCleanupCommand(args);
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("WORKTREE_STATUS=eligible");
    const [indexAfter, refsAfter, registrationsAfter] = await Promise.all([
      readFile(indexPath),
      git(["show-ref"], repo),
      git(["worktree", "list", "--porcelain"], repo),
    ]);
    expect(indexAfter).toEqual(indexBefore);
    expect(refsAfter.stdout).toBe(refs);
    expect(registrationsAfter.stdout).toBe(registrations);
    const result = await runGitWorkspaceCleanupCommand([...args, "--execute"]);
    expect(result.stdout).toContain("WORKTREE_STATUS=removed");
    expect(result.stdout).toContain("BRANCH_STATUS=removed");
    expect(result.exitCode).toBe(0);
    const [removed, mainHead, originHead, otherData, remaining] =
      await Promise.all([
        canonicalPath(target),
        revParse(repo, "HEAD"),
        revParse(repo, "refs/remotes/origin/feature/selected"),
        readFile(path.join(other, "untracked"), "utf8"),
        collectWorktrees(repo, true),
      ]);
    expect(removed).toBeNull();
    expect(mainHead).toBe(head);
    expect(originHead).toBe(head);
    expect(otherData).toBe("keep");
    expect(remaining.map((entry) => entry.branch)).toEqual([
      "main",
      "other",
      "stale",
    ]);
  });

  it.each([
    ["dirty", "dirty-worktree"],
    ["locked", "locked-worktree"],
    ["primary", "primary-worktree"],
    ["wrong-branch", "worktree-identity-mismatch"],
    ["wrong-head", "worktree-identity-mismatch"],
    ["missing-locked", "directory-registration-mismatch"],
    ["missing", "directory-registration-mismatch"],
    ["unregistered", "directory-registration-mismatch"],
    ["default", "protected-branch"],
  ] as const)("retains %s targets", async (kind, reason) => {
    const fixture = await controlledTarget();
    const { state, args } = fixture;
    if (kind === "dirty") {
      state.dirty = true;
      await writeFile(path.join(fixture.target, "untracked"), "keep");
    }
    if (kind === "locked" || kind === "missing-locked") state.locked = true;
    if (kind === "primary") {
      args[3] = fixture.repo;
      args[5] = "main";
    }
    if (kind === "wrong-branch") args[5] = "other";
    if (kind === "wrong-head") state.worktreeHead = fixture.changedHead;
    if (kind === "missing" || kind === "missing-locked")
      await rm(fixture.target, { recursive: true });
    if (kind === "unregistered") state.registered = false;
    if (kind === "default") state.defaultBranch = "feature/selected";

    const result = await runGitWorkspaceCleanupCommand([...args, "--execute"]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toContain(`WORKTREE_REASON=${reason}\n`);
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(
      fixture.command.mock.calls.some(
        ([command]) => command[0] === "update-ref",
      ),
    ).toBe(false);
    expect(state.branchHead).toBe(fixture.head);
    if (kind === "dirty")
      await expect(
        readFile(path.join(fixture.target, "untracked"), "utf8"),
      ).resolves.toBe("keep");
  });

  it.each([
    "dirty-or-untracked-submodule",
    "submodule-local-only-work",
    "shared-submodule-worktrees",
  ])("blocks targeted removal on %s", async (reason) => {
    const fixture = await controlledTarget();
    const module = path.join(fixture.target, "module");
    vi.mocked(cleanupGit.inspectNestedRepositories).mockResolvedValue([
      {
        path: module,
        kind: "submodule",
        gitDir: module,
        commonDir: module,
        reason,
      },
    ]);
    const result = await runGitWorkspaceCleanupCommand([
      ...fixture.args,
      "--execute",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(`WORKTREE_REASON=${reason}:${module}`);
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.state.branchHead).toBe(fixture.head);
    expect(
      fixture.command.mock.calls.some(([args]) => args[0] === "update-ref"),
    ).toBe(false);
  });

  it("reports branch failure after verified removal and retries only that ref", async () => {
    const fixture = await controlledTarget();
    fixture.state.branchDeleteError = "cannot lock fixture ref";
    const args = [...fixture.args, "--execute"];
    const first = await runGitWorkspaceCleanupCommand(args);
    expect(first.exitCode).toBe(1);
    expect(first.stdout).toContain("WORKTREE_STATUS=removed");
    expect(first.stdout).toContain("BRANCH_STATUS=failed");
    expect(first.stdout).toContain("BRANCH_REASON=cannot lock fixture ref");
    expect(await canonicalPath(fixture.target)).toBeNull();
    expect(fixture.state.branchHead).toBe(fixture.head);
    fixture.state.branchDeleteError = "";
    const retry = await runGitWorkspaceCleanupCommand(args);
    expect(retry.exitCode).toBe(0);
    expect(retry.stdout).toContain("WORKTREE_STATUS=already-absent");
    expect(retry.stdout).toContain("BRANCH_STATUS=removed");
    expect(fixture.remove).toHaveBeenCalledOnce();
    expect(
      fixture.command.mock.calls.filter(([args]) => args[0] === "update-ref"),
    ).toHaveLength(2);
  });

  it("reports an already-absent checkout and branch without retrying either removal", async () => {
    const fixture = await controlledTarget();
    await rm(fixture.target, { recursive: true });
    fixture.state.registered = false;
    fixture.state.branchHead = "";
    const result = await runGitWorkspaceCleanupCommand([
      ...fixture.args,
      "--execute",
    ]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("WORKTREE_STATUS=already-absent");
    expect(result.stdout).toContain("BRANCH_STATUS=already-absent");
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(
      fixture.command.mock.calls.some(
        ([command]) => command[0] === "update-ref",
      ),
    ).toBe(false);
  });

  it("does not dereference a symbolic branch during an absent-target retry", async () => {
    const fixture = await controlledTarget();
    await rm(fixture.target, { recursive: true });
    fixture.state.registered = false;
    fixture.state.symbolic = true;
    const result = await runGitWorkspaceCleanupCommand([
      ...fixture.args,
      "--execute",
    ]);
    expect(result.exitCode, result.stderr).toBe(1);
    expect(result.stdout).toContain("BRANCH_REASON=symbolic-branch");
    expect(
      fixture.command.mock.calls.some(
        ([command]) => command[0] === "update-ref",
      ),
    ).toBe(false);
    expect(fixture.state.branchHead).toBe(fixture.head);
  });

  it.each(["changed-tip", "used-elsewhere", "replacement"] as const)(
    "retains %s during absent-target retry",
    async (kind) => {
      const fixture = await controlledTarget();
      const { state, target, root } = fixture;
      if (kind !== "replacement") await rm(target, { recursive: true });
      if (kind === "used-elsewhere") {
        state.location = path.join(root, "elsewhere");
        await mkdir(state.location);
      } else if (kind === "changed-tip") {
        state.registered = false;
        state.branchHead = fixture.changedHead;
      } else {
        state.worktreeHead = fixture.changedHead;
      }

      const result = await runGitWorkspaceCleanupCommand([
        ...fixture.args,
        "--execute",
      ]);
      expect(result.exitCode, result.stderr).toBe(1);
      const explanation = {
        "used-elsewhere": "BRANCH_REASON=branch-in-use",
        "changed-tip": "BRANCH_REASON=branch-tip-mismatch",
        replacement: "WORKTREE_REASON=worktree-identity-mismatch",
      };
      expect(result.stdout).toContain(explanation[kind]);
      expect(fixture.remove).not.toHaveBeenCalled();
      expect(
        fixture.command.mock.calls.some(
          ([command]) => command[0] === "update-ref",
        ),
      ).toBe(false);
    },
  );
});
