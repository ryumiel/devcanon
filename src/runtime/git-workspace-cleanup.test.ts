import { afterEach, describe, expect, it, vi } from "vitest";
import * as cleanupGit from "./cleanup-git.js";
import {
  reduceWorkspaceStatus,
  runGitWorkspaceCleanupCommand,
} from "./git-workspace-cleanup.js";

describe("git workspace cleanup reducer", () => {
  const base = {
    mode: "execute" as const,
    forceBranches: false,
    forceDirtyWorktrees: false,
    dirtyPrimaryCount: 0,
    dirtyLinkedCount: 0,
    lockedWorktreeCount: 0,
    uniqueBranchCount: 0,
    defaultBranchAheadCommits: 0,
  };

  it("allows clean execute plans", () => {
    expect(reduceWorkspaceStatus(base)).toBe("ok");
  });

  it("retains dirty primary and locked worktrees even with force flags", () => {
    expect(
      reduceWorkspaceStatus({
        ...base,
        forceDirtyWorktrees: true,
        dirtyPrimaryCount: 1,
      }),
    ).toBe("blocked");
    expect(
      reduceWorkspaceStatus({
        ...base,
        forceDirtyWorktrees: true,
        lockedWorktreeCount: 1,
      }),
    ).toBe("blocked");
  });

  it("requires the specific force flag for dirty linked worktrees and unique branches", () => {
    expect(reduceWorkspaceStatus({ ...base, dirtyLinkedCount: 1 })).toBe(
      "blocked",
    );
    expect(
      reduceWorkspaceStatus({
        ...base,
        dirtyLinkedCount: 1,
        forceDirtyWorktrees: true,
      }),
    ).toBe("ok");
    expect(reduceWorkspaceStatus({ ...base, uniqueBranchCount: 1 })).toBe(
      "blocked",
    );
    expect(
      reduceWorkspaceStatus({
        ...base,
        uniqueBranchCount: 1,
        forceBranches: true,
      }),
    ).toBe("ok");
  });

  it("keeps dry-run blocked even when force flags are supplied", () => {
    expect(
      reduceWorkspaceStatus({
        ...base,
        mode: "dry-run",
        forceBranches: true,
        forceDirtyWorktrees: true,
        dirtyLinkedCount: 1,
        uniqueBranchCount: 1,
      }),
    ).toBe("blocked");
  });
});

describe("git workspace cleanup command", () => {
  const primary = "/workspace/primary";
  const linked = "/workspace/linked";
  const feature = "feature/topic";
  const baseRef = "refs/heads/main";
  const featureRef = `refs/heads/${feature}`;
  const remoteRef = "refs/remotes/origin/main";
  const head = "a".repeat(40);
  const deleteRef = ["update-ref", "--no-deref", "-d", featureRef, head];
  const dirty = "?? dirty.txt";

  afterEach(() => vi.restoreAllMocks());

  function stubWorkspace({
    registration,
    merge = "ancestor",
    primaryBranch = "main",
    hasLocalDefault = true,
  }: {
    registration?: Partial<cleanupGit.WorktreeRecord>;
    merge?: "ancestor" | "squash" | "unique";
    primaryBranch?: string;
    hasLocalDefault?: boolean;
  } = {}) {
    const primaryRecord = {
      path: primary,
      realPath: primary,
      branch: primaryBranch,
      locked: false,
      lockedReason: "",
      prunable: false,
    };
    const records = [primaryRecord];
    if (registration)
      records.push({
        ...primaryRecord,
        path: linked,
        realPath: linked,
        branch: feature,
        ...registration,
      });

    const localRefs = hasLocalDefault ? [baseRef, featureRef] : [featureRef];
    const refs = new Set([...localRefs, remoteRef]);
    vi.spyOn(cleanupGit, "withCleanupLock").mockImplementation(
      async (_repo, run) => run(),
    );
    vi.spyOn(cleanupGit, "isInsideWorktree").mockResolvedValue(true);
    vi.spyOn(cleanupGit, "isBareRepository").mockResolvedValue(false);
    vi.spyOn(cleanupGit, "showTopLevel").mockResolvedValue(primary);
    vi.spyOn(cleanupGit, "resolveDefaultBranch").mockResolvedValue("main");
    vi.spyOn(cleanupGit, "collectWorktrees").mockResolvedValue(records);
    vi.spyOn(cleanupGit, "canonicalPath").mockImplementation(async (entry) =>
      entry === linked ? linked : null,
    );
    vi.spyOn(cleanupGit, "localBranches").mockResolvedValue(localRefs);
    vi.spyOn(cleanupGit, "showRefExists").mockImplementation(async (_, ref) =>
      refs.has(ref),
    );
    vi.spyOn(cleanupGit, "revParse").mockResolvedValue(head);
    vi.spyOn(cleanupGit, "commitIsMerged").mockResolvedValue(
      merge !== "unique",
    );
    vi.spyOn(cleanupGit, "inspectNestedRepositories").mockResolvedValue([]);
    vi.spyOn(cleanupGit, "ignoredContentBlocker").mockResolvedValue("");
    const status = vi.spyOn(cleanupGit, "worktreeStatus").mockResolvedValue("");
    const removeWorktree = vi
      .spyOn(cleanupGit, "removeLinkedWorktree")
      .mockRejectedValue(new Error("unexpected worktree removal"));
    const git = vi
      .spyOn(cleanupGit, "git")
      .mockImplementation(async (args, cwd) => {
        if (cwd !== primary) throw new Error(`unexpected Git cwd: ${cwd}`);
        const result = { exitCode: 0, stdout: "", stderr: "" };
        switch (args.join(" ")) {
          case "fetch origin --prune":
          case `merge --ff-only ${remoteRef}`:
            return result;
          case "checkout main":
          case `checkout -b main ${remoteRef}`:
            primaryRecord.branch = "main";
            refs.add(baseRef);
            return result;
          case `rev-list --count ${remoteRef}..${baseRef}`:
            return { ...result, stdout: "0\n" };
          case `merge-base --is-ancestor ${featureRef} ${remoteRef}`:
            return { ...result, exitCode: merge === "ancestor" ? 0 : 1 };
          case `symbolic-ref --quiet ${featureRef}`:
            return { ...result, exitCode: 1 };
          case deleteRef.join(" "):
            refs.delete(featureRef);
            return result;
          default:
            throw new Error(`unexpected Git command: ${args.join(" ")}`);
        }
      });

    return { git, removeWorktree, status };
  }

  const run = (...args: string[]) =>
    runGitWorkspaceCleanupCommand(["--repo", primary, ...args]);

  it("reports a dirty linked worktree and a unique branch on dry-run even with force flags", async () => {
    const { git, removeWorktree, status } = stubWorkspace({
      registration: {},
      merge: "unique",
    });
    status.mockImplementation(async (entry) => (entry === linked ? dirty : ""));

    const result = await run(
      "--dry-run",
      "--force-branches",
      "--force-dirty-worktrees",
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("STATUS=blocked");
    expect(result.stdout).toContain("DIRTY_WORKTREES=1");
    expect(result.stdout).toContain(
      `DIRTY_WORKTREE=${linked}|FILES=1|PRIMARY=false`,
    );
    expect(result.stdout).toContain("LOCAL_BRANCHES_WITH_UNIQUE_COMMITS=1");
    expect(result.stdout).toContain(`UNIQUE_BRANCH=${feature}`);
    expect(git.mock.calls.map(([args]) => args[0])).toEqual([
      "fetch",
      "merge-base",
      "symbolic-ref",
      "rev-list",
    ]);
    expect(removeWorktree).not.toHaveBeenCalled();
  });

  it("blocks a clean linked checkout with undeclared ignored content in preview and execution", async () => {
    const { git, removeWorktree } = stubWorkspace({ registration: {} });
    const ignored = vi.mocked(cleanupGit.ignoredContentBlocker);
    ignored.mockResolvedValue("ignored-content:cache/private.json");
    const file = "cache/output.json";
    const preview = await run("--dry-run", "--disposable-file", file);
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("STATUS=blocked");
    expect(preview.stdout).toContain("REMOVABLE_WORKTREES=0");
    expect(preview.stdout).toContain("ignored-content:cache/private.json");

    const result = await run("--execute", "--disposable-file", file);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("ignored-content:cache/private.json");
    expect(ignored).toHaveBeenCalledWith(linked, [".ephemeral"], [file]);
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(
      git.mock.calls.some(([command]) => command[0] === "update-ref"),
    ).toBe(false);
  });

  it("keeps a branch with unique commits on execute without branch force", async () => {
    const { git } = stubWorkspace({ merge: "unique" });

    const result = await run("--execute");

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `BRANCH_RESULT=${feature}|STATUS=retained|REASON=unique-commits`,
    );
    expect(git.mock.calls.some(([args]) => args[0] === "update-ref")).toBe(
      false,
    );
  });

  it.each([
    {
      registration: { locked: true, lockedReason: "manual review" },
      reason: "locked-worktree",
      report: `LOCKED_WORKTREE=${linked}|REASON=manual review`,
    },
    {
      registration: { prunable: true },
      reason: "unavailable-registration",
      report: `PRUNABLE_WORKTREE=${linked}`,
    },
  ])(
    "preserves $reason registrations and their branches",
    async ({ registration, reason, report }) => {
      const { git, removeWorktree } = stubWorkspace({ registration });

      const dryRun = await run("--dry-run");
      const execute = await run(
        "--execute",
        "--force-branches",
        "--force-dirty-worktrees",
      );

      expect(dryRun.exitCode).toBe(0);
      expect(dryRun.stdout).toContain("STATUS=blocked");
      expect(dryRun.stdout).toContain(report);
      expect(execute.exitCode).toBe(1);
      expect(execute.stdout).toContain(
        `WORKTREE_RESULT=${linked}|STATUS=retained|REASON=${reason}`,
      );
      expect(execute.stdout).toContain(
        `BRANCH_RESULT=${feature}|STATUS=retained|REASON=branch-in-retained-worktree`,
      );
      expect(removeWorktree).not.toHaveBeenCalled();
      expect(git.mock.calls.some(([args]) => args[0] === "update-ref")).toBe(
        false,
      );
    },
  );

  it("preserves a dirty primary worktree even with dirty-worktree force", async () => {
    const { git, status } = stubWorkspace();
    status.mockResolvedValue(dirty);

    const result = await run("--execute", "--force-dirty-worktrees");

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      "BASE_UPDATE_REASON=dirty-primary-worktree",
    );
    expect(result.stdout).toContain(
      `DIRTY_WORKTREE=${primary}|FILES=1|PRIMARY=true`,
    );
    expect(
      git.mock.calls.some(
        ([args]) => args[0] === "checkout" || args[0] === "merge",
      ),
    ).toBe(false);
  });

  it("rechecks linked worktree status before removal and preserves its branch on drift", async () => {
    const { git, removeWorktree, status } = stubWorkspace({ registration: {} });
    const linkedStatuses = ["", dirty];
    status.mockImplementation(async (entry) =>
      entry === linked ? (linkedStatuses.shift() ?? dirty) : "",
    );

    const result = await run("--execute");

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `WORKTREE_RESULT=${linked}|STATUS=retained|REASON=dirty-worktree`,
    );
    expect(result.stdout).toContain(
      `BRANCH_RESULT=${feature}|STATUS=retained|REASON=branch-in-retained-worktree`,
    );
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(git.mock.calls.some(([args]) => args[0] === "update-ref")).toBe(
      false,
    );
  });

  it("resolves the explicit repo and runs Git in its resolved top level", async () => {
    const requested = "/checkout with spaces/child";
    const { git } = stubWorkspace();

    const result = await runGitWorkspaceCleanupCommand([
      "--repo",
      requested,
      "--dry-run",
    ]);

    expect(result.exitCode).toBe(0);
    expect(cleanupGit.isInsideWorktree).toHaveBeenCalledWith(requested);
    expect(cleanupGit.showTopLevel).toHaveBeenCalledWith(requested);
    expect(git.mock.calls[0]).toEqual([
      ["fetch", "origin", "--prune"],
      primary,
    ]);
    expect(result.stdout).toContain(`PRIMARY_WORKTREE=${primary}\n`);
  });

  it("creates the missing local default branch from the full remote ref", async () => {
    const { git } = stubWorkspace({
      primaryBranch: feature,
      hasLocalDefault: false,
    });

    const result = await run("--execute");

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "BASE_UPDATE_REASON=default-checkout-fast-forwarded",
    );
    expect(result.stdout).toContain("DEFAULT_BRANCH_AHEAD_COMMITS=0");
    expect(
      git.mock.calls.filter(([args]) =>
        ["checkout", "merge", "rev-list"].includes(args[0]),
      ),
    ).toEqual([
      [["checkout", "-b", "main", remoteRef], primary],
      [["merge", "--ff-only", remoteRef], primary],
    ]);
  });

  it.each(["", "main"])(
    "removes a linked checkout (branch %j) before switching the primary and deleting the forced branch",
    async (linkedBranch) => {
      const { git, removeWorktree } = stubWorkspace({
        registration: { branch: linkedBranch },
        primaryBranch: feature,
        merge: "unique",
      });
      const linkedHead = "b".repeat(40);
      vi.mocked(cleanupGit.revParse).mockImplementation(async (dir) =>
        dir === linked ? linkedHead : head,
      );
      vi.mocked(cleanupGit.commitIsMerged).mockImplementation(
        async (_, tip) => tip === linkedHead,
      );
      removeWorktree.mockResolvedValue(undefined);

      const result = await run("--execute", "--force-branches");

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        "BASE_UPDATE_REASON=default-checkout-fast-forwarded",
      );
      expect(result.stdout).toContain(
        `WORKTREE_RESULT=${linked}|STATUS=removed|REASON=directory-and-registration-removal-verified`,
      );
      expect(result.stdout).toContain(
        `BRANCH_RESULT=${feature}|STATUS=removed|REASON=expected-local-ref-deleted`,
      );
      expect(removeWorktree.mock.calls).toEqual([
        [
          primary,
          linked,
          false,
          [".ephemeral"],
          { head: linkedHead, branch: linkedBranch },
          [],
          "workspace",
        ],
      ]);
      const checkoutCall = git.mock.calls.findIndex(
        ([args]) => args[0] === "checkout",
      );
      expect(git.mock.invocationCallOrder[checkoutCall]).toBeGreaterThan(
        removeWorktree.mock.invocationCallOrder[0],
      );
      expect(git.mock.calls.slice(checkoutCall)).toEqual([
        [["checkout", "main"], primary],
        [["merge", "--ff-only", remoteRef], primary],
        [["symbolic-ref", "--quiet", featureRef], primary, [0, 1]],
        [deleteRef, primary],
      ]);
    },
  );

  it.each(["ancestor", "squash"] as const)(
    "compares and deletes a branch matched by %s using its full ref and verified tip",
    async (merge) => {
      const { git } = stubWorkspace({ merge });

      const result = await run("--execute");

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(
        `BRANCH_RESULT=${feature}|STATUS=removed|REASON=expected-local-ref-deleted`,
      );
      expect(result.stdout).toContain(
        `MERGED_BRANCH=${feature}|REASON=${merge}`,
      );
      expect(
        git.mock.calls.filter(([args]) => args[0] === "update-ref"),
      ).toEqual([[deleteRef, primary]]);
      expect(git.mock.calls).toContainEqual([
        ["rev-list", "--count", `${remoteRef}..${baseRef}`],
        primary,
      ]);
    },
  );
});
