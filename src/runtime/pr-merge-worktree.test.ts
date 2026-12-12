import { beforeEach, describe, expect, it, vi } from "vitest";
import * as cleanupGit from "./cleanup-git.js";
import {
  reduceCleanup,
  reducePreflight,
  runPrMergeWorktreeCommand,
} from "./pr-merge-worktree.js";

vi.mock("./cleanup-git.js", { spy: true });
beforeEach(() => {
  vi.mocked(cleanupGit.withCleanupLock).mockImplementation(async (_repo, run) =>
    run(),
  );
});

describe("PR merge worktree preflight reducer", () => {
  const base = {
    metadataValid: true,
    outsideWorktree: false,
    currentWorktree: "/repo/main",
    currentBranch: "main",
    currentDetached: false,
    primaryWorktree: "/repo/main",
    headWorktree: "",
    baseWorktree: "/repo/main",
    knownCurrent: true,
  };

  it("routes base worktrees without local head worktrees to safe-direct", () => {
    expect(reducePreflight(base)).toMatchObject({
      mode: "safe-direct",
      reasonCode: "base-no-head-worktree",
    });
  });

  it("routes current head worktrees to remote-only", () => {
    expect(
      reducePreflight({
        ...base,
        currentWorktree: "/repo/feature",
        currentBranch: "feature/test",
        headWorktree: "/repo/feature",
      }),
    ).toMatchObject({
      mode: "remote-only",
      reasonCode: "current-head-worktree",
    });
  });

  it("stops on missing metadata, detached current worktrees, and unknown metadata", () => {
    expect(
      reducePreflight({
        ...base,
        metadataValid: false,
        metadataReason: "Missing or unsafe PR_HEAD_BRANCH",
      }),
    ).toMatchObject({ mode: "stop", reasonCode: "missing-pr-metadata" });
    expect(reducePreflight({ ...base, currentDetached: true })).toMatchObject({
      mode: "stop",
      reasonCode: "detached-current",
    });
    expect(reducePreflight({ ...base, knownCurrent: false })).toMatchObject({
      mode: "stop",
      reasonCode: "unclassifiable",
    });
    expect(reducePreflight({ ...base, primaryWorktree: "" })).toMatchObject({
      mode: "stop",
      reasonCode: "missing-primary",
    });
  });
});

describe("PR merge preflight command", () => {
  const primary = "/repo/main";
  const head = "/repo/feature";
  const unrelated = "/repo/alternate";
  const headBranch = "feature/test";

  it.each([
    {
      current: primary,
      branch: "main",
      hasHead: true,
      mode: "remote-only",
      reason: "base-with-head-worktree",
    },
    {
      current: unrelated,
      branch: "alternate",
      hasHead: false,
      mode: "cd-primary",
      reason: "unrelated-cd-primary",
    },
    {
      current: primary,
      branch: "main",
      hasHead: false,
      mode: "safe-direct",
      reason: "base-no-head-worktree",
    },
    {
      current: primary,
      branch: "",
      hasHead: false,
      mode: "stop",
      reason: "detached-current",
    },
    {
      current: "",
      branch: "",
      hasHead: false,
      mode: "stop",
      reason: "outside-worktree",
    },
    {
      current: primary,
      branch: "main",
      hasHead: false,
      mode: "stop",
      reason: "missing-pr-metadata",
    },
  ])(
    "reports $reason for the selected checkout",
    async ({ current, branch, hasHead, mode, reason }) => {
      vi.stubEnv(
        "PR_HEAD_BRANCH",
        reason === "missing-pr-metadata" ? "" : headBranch,
      );
      vi.stubEnv("PR_BASE_BRANCH", "main");
      vi.mocked(cleanupGit.isInsideWorktree).mockResolvedValue(
        Boolean(current),
      );
      vi.mocked(cleanupGit.showTopLevel).mockResolvedValue(current);
      vi.mocked(cleanupGit.canonicalPath).mockImplementation(
        async (entry) => entry,
      );
      vi.mocked(cleanupGit.currentBranch).mockResolvedValue(branch);
      vi.mocked(cleanupGit.validateBranchName).mockResolvedValue(true);
      vi.mocked(cleanupGit.collectWorktrees).mockResolvedValue(
        [
          [primary, current === primary ? branch : "main"],
          ...(hasHead ? [[head, headBranch]] : []),
          ...(current === unrelated ? [[unrelated, branch]] : []),
        ].map(([realPath, branch]) => ({
          path: realPath,
          realPath,
          branch,
          locked: false,
          lockedReason: "",
          prunable: false,
        })),
      );
      try {
        const result = await runPrMergeWorktreeCommand(["preflight"]);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(`MODE=${mode}\n`);
        expect(result.stdout).toContain(`REASON_CODE=${reason}\n`);
        if (current) {
          expect(result.stdout).toContain(`CURRENT_WORKTREE=${current}\n`);
          expect(result.stdout).toContain(
            `HEAD_WORKTREE=${hasHead ? head : ""}\n`,
          );
        } else {
          expect(cleanupGit.collectWorktrees).not.toHaveBeenCalled();
        }
      } finally {
        vi.resetAllMocks();
        vi.unstubAllEnvs();
      }
    },
  );
});

describe("PR merge cleanup reducer", () => {
  const base = {
    prState: "MERGED",
    headWorktreeReal: "/repo/feature",
    primaryWorktreeReal: "/repo/main",
    headWorktreeDirty: false,
    primaryWorktreeDirty: false,
    headWorktreeLockedReason: null,
    prHeadBranch: "feature/test",
    prBaseBranch: "main",
    prBaseDefaultBranch: "main",
    localBranchExists: true,
    localTipMatches: true,
    branchCheckedOut: false,
    headBranchProtected: false,
    headBranchProtectedReason: "",
    prHeadRepo: "owner/repo",
    prBaseRepo: "owner/repo",
    originMatchesBase: true,
    remoteLookupFailed: false,
    remoteSha: "a".repeat(40),
    remoteTipMatches: true,
  };

  const commandEnv = {
    PR_STATE: base.prState,
    PR_HEAD_BRANCH: base.prHeadBranch,
    PR_HEAD_SHA: "a".repeat(40),
    PR_BASE_BRANCH: base.prBaseBranch,
    PR_BASE_DEFAULT_BRANCH: base.prBaseDefaultBranch,
    PR_HEAD_REPO: "fork/repo",
    PR_BASE_REPO: base.prBaseRepo,
    PR_BASE_REMOTE_URL: "unused",
    PRIMARY_WORKTREE: base.primaryWorktreeReal,
    HEAD_WORKTREE: base.headWorktreeReal,
    CURRENT_WORKTREE: base.primaryWorktreeReal,
  };

  it("removes clean feature worktrees and deletes matching branches", () => {
    expect(reduceCleanup(base)).toMatchObject({
      worktreeCleanup: "removed",
      baseUpdate: "updated",
      localBranchCleanup: "deleted",
      remoteBranchCleanup: "deleted",
      manualActions: [],
    });
  });

  it("retains dirty worktrees and protects local branches", () => {
    expect(reduceCleanup({ ...base, headWorktreeDirty: true })).toMatchObject({
      worktreeCleanup: "retained",
      worktreeCleanupReason: "dirty-or-untracked-worktree",
      localBranchCleanup: "retained",
      localBranchCleanupReason: "dirty-or-untracked-head-worktree",
    });
  });

  it.each([
    {
      branch: "feature/unrelated",
      nested: [],
      ignored: "",
      reason: "head-worktree-binding-mismatch",
    },
    {
      branch: base.prHeadBranch,
      nested: [
        {
          path: "/repo/feature/module",
          kind: "submodule" as const,
          gitDir: "/repo/main/.git/worktrees/feature/modules/module",
          commonDir: "/repo/main/.git/worktrees/feature/modules/module",
          reason: "dirty-or-untracked-submodule",
        },
      ],
      ignored: "",
      reason: "dirty-or-untracked-submodule:/repo/feature/module",
    },
    {
      branch: base.prHeadBranch,
      nested: [],
      ignored: "ignored-content:ignored/fixture.json",
      reason: "ignored-content:ignored/fixture.json",
    },
  ])(
    "retains the worktree and branch on $reason",
    async ({ branch, nested, ignored, reason }) => {
      for (const [name, value] of Object.entries(commandEnv))
        vi.stubEnv(name, value);
      vi.mocked(cleanupGit.validateBranchName).mockResolvedValue(true);
      vi.mocked(cleanupGit.requireCanonicalDirectory).mockResolvedValue(
        base.primaryWorktreeReal,
      );
      vi.mocked(cleanupGit.canonicalPath).mockImplementation(
        async (root) => root,
      );
      vi.mocked(cleanupGit.worktreeStatus).mockResolvedValue("");
      vi.mocked(cleanupGit.collectWorktrees).mockResolvedValue(
        [
          { realPath: base.primaryWorktreeReal, branch: base.prBaseBranch },
          { realPath: base.headWorktreeReal, branch },
        ].map((entry) => ({
          ...entry,
          path: entry.realPath,
          locked: false,
          lockedReason: "",
          prunable: false,
        })),
      );
      vi.mocked(cleanupGit.showRefExists).mockResolvedValue(true);
      vi.mocked(cleanupGit.revParse).mockResolvedValue(commandEnv.PR_HEAD_SHA);
      vi.mocked(cleanupGit.inspectNestedRepositories).mockResolvedValue(nested);
      vi.mocked(cleanupGit.ignoredContentBlocker).mockResolvedValue(ignored);
      vi.mocked(cleanupGit.removeLinkedWorktree).mockResolvedValue(undefined);
      vi.mocked(cleanupGit.git).mockResolvedValue({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
      try {
        const result = await runPrMergeWorktreeCommand(["cleanup"]);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("WORKTREE_CLEANUP=retained");
        expect(result.stdout).toContain(`WORKTREE_CLEANUP_REASON=${reason}`);
        expect(result.stdout).toContain("LOCAL_BRANCH_CLEANUP=retained");
        expect(result.stdout).toContain(
          `LOCAL_BRANCH_CLEANUP_REASON=${reason}`,
        );
        expect(cleanupGit.removeLinkedWorktree).not.toHaveBeenCalled();
        expect(
          vi.mocked(cleanupGit.git).mock.calls.map(([args]) => args),
        ).not.toContainEqual(["branch", "-D", base.prHeadBranch]);
      } finally {
        vi.resetAllMocks();
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    {
      headBranch: base.prHeadBranch,
      listingCode: 0,
      reason: "remote-tip-mismatch",
      remoteStatus: "retained",
    },
    {
      headBranch: base.prHeadBranch,
      listingCode: 128,
      reason: "git-ls-remote-failed",
      remoteStatus: "failed",
    },
    {
      headBranch: base.prBaseBranch,
      listingCode: 0,
      reason: "head-is-base-or-default",
      remoteStatus: "retained",
    },
  ])(
    "applies remote deletion guard $reason without a push",
    async ({ headBranch, listingCode, reason, remoteStatus }) => {
      for (const [name, value] of Object.entries({
        ...commandEnv,
        PR_HEAD_BRANCH: headBranch,
        HEAD_WORKTREE: "",
        PR_HEAD_REPO: commandEnv.PR_BASE_REPO,
      }))
        vi.stubEnv(name, value);
      vi.mocked(cleanupGit.validateBranchName).mockResolvedValue(true);
      vi.mocked(cleanupGit.requireCanonicalDirectory).mockResolvedValue(
        base.primaryWorktreeReal,
      );
      vi.mocked(cleanupGit.canonicalPath).mockImplementation(
        async (entry) => entry,
      );
      vi.mocked(cleanupGit.worktreeStatus).mockResolvedValue("");
      vi.mocked(cleanupGit.collectWorktrees).mockResolvedValue([]);
      vi.mocked(cleanupGit.showRefExists).mockResolvedValue(true);
      vi.mocked(cleanupGit.revParse).mockResolvedValue(commandEnv.PR_HEAD_SHA);
      vi.mocked(cleanupGit.normalizeRemoteUrl).mockImplementation(
        async (url) => url,
      );
      const git = vi.mocked(cleanupGit.git).mockImplementation(async (args) => {
        const result = { exitCode: 0, stdout: "", stderr: "" };
        switch (args[0]) {
          case "checkout":
          case "pull":
          case "branch":
            return result;
          case "remote":
            return { ...result, stdout: commandEnv.PR_BASE_REMOTE_URL };
          case "ls-remote":
            return {
              ...result,
              exitCode: listingCode,
              stdout: `${"b".repeat(40)}\trefs/heads/${headBranch}\n`,
            };
          default:
            throw new Error(`unexpected Git command: ${args.join(" ")}`);
        }
      });
      try {
        const result = await runPrMergeWorktreeCommand(["cleanup"]);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(
          `REMOTE_BRANCH_CLEANUP=${remoteStatus}\n`,
        );
        expect(result.stdout).toContain(
          `REMOTE_BRANCH_CLEANUP_REASON=${reason}\n`,
        );
        const commands = git.mock.calls.map(([args]) => args);
        expect(commands.some(([command]) => command === "push")).toBe(false);
        if (headBranch === base.prBaseBranch) {
          expect(result.stdout).toContain("LOCAL_BRANCH_CLEANUP=retained");
          expect(commands.some(([command]) => command === "ls-remote")).toBe(
            false,
          );
        } else {
          expect(commands).toContainEqual(["ls-remote", "--heads", "origin"]);
        }
        if (listingCode !== 0)
          expect(result.stdout).toMatch(/origin lookup succeeds/i);
      } finally {
        vi.resetAllMocks();
        vi.unstubAllEnvs();
      }
    },
  );

  it("scopes clean nested worktree removal and branch deletion to the merged PR", async () => {
    for (const [name, value] of Object.entries(commandEnv))
      vi.stubEnv(name, value);
    const active = "/repo/active";
    const record = (realPath: string, branch: string) => ({
      path: realPath,
      realPath,
      branch,
      locked: false,
      lockedReason: "",
      prunable: false,
    });
    const registered = [
      record(base.primaryWorktreeReal, base.prBaseBranch),
      record(base.headWorktreeReal, base.prHeadBranch),
      record(active, "feature/active"),
    ];
    const list = vi
      .mocked(cleanupGit.collectWorktrees)
      .mockResolvedValue(registered);
    vi.mocked(cleanupGit.validateBranchName).mockResolvedValue(true);
    vi.mocked(cleanupGit.requireCanonicalDirectory).mockResolvedValue(
      base.primaryWorktreeReal,
    );
    vi.mocked(cleanupGit.canonicalPath).mockImplementation(
      async (entry) => entry,
    );
    vi.mocked(cleanupGit.worktreeStatus).mockResolvedValue("");
    vi.mocked(cleanupGit.showRefExists).mockResolvedValue(true);
    vi.mocked(cleanupGit.revParse).mockResolvedValue(commandEnv.PR_HEAD_SHA);
    vi.mocked(cleanupGit.inspectNestedRepositories).mockResolvedValue([
      {
        path: "/repo/feature/module",
        kind: "submodule",
        gitDir: "/repo/main/.git/worktrees/feature/modules/module",
        commonDir: "/repo/main/.git/worktrees/feature/modules/module",
        reason: "clean-initialized-submodule",
      },
    ]);
    vi.mocked(cleanupGit.ignoredContentBlocker).mockResolvedValue("");
    const remove = vi
      .mocked(cleanupGit.removeLinkedWorktree)
      .mockImplementation(async () => {
        list.mockResolvedValue(
          registered.filter(({ branch }) => branch !== base.prHeadBranch),
        );
      });
    const git = vi
      .mocked(cleanupGit.git)
      .mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    try {
      const result = await runPrMergeWorktreeCommand([
        "cleanup",
        "--disposable-file",
        "ignored/fixture.json",
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain("WORKTREE_CLEANUP=removed");
      expect(result.stdout).toContain("LOCAL_BRANCH_CLEANUP=deleted");
      expect(remove.mock.calls).toEqual([
        [
          base.primaryWorktreeReal,
          base.headWorktreeReal,
          false,
          [".ephemeral"],
          { head: commandEnv.PR_HEAD_SHA, branch: base.prHeadBranch },
          ["ignored/fixture.json"],
          "pr-merge",
        ],
      ]);
      expect(git.mock.calls.map(([args, cwd]) => [args, cwd])).toEqual([
        [["checkout", base.prBaseBranch], base.primaryWorktreeReal],
        [["pull", "--ff-only"], base.primaryWorktreeReal],
        [["branch", "-D", base.prHeadBranch], base.primaryWorktreeReal],
      ]);
    } finally {
      vi.resetAllMocks();
      vi.unstubAllEnvs();
    }
  });

  it("rejects a disposable path outside the worktree before inspecting Git", async () => {
    for (const [name, value] of Object.entries(commandEnv))
      vi.stubEnv(name, value);
    try {
      const result = await runPrMergeWorktreeCommand([
        "cleanup",
        "--disposable-file",
        "../outside",
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("must be a safe relative directory");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("retains local branches while recorded head worktrees are locked", () => {
    expect(
      reduceCleanup({
        ...base,
        headWorktreeLockedReason: "manual review",
      }),
    ).toMatchObject({
      worktreeCleanup: "retained",
      worktreeCleanupReason: "locked-worktree:manual review",
      localBranchCleanup: "retained",
      localBranchCleanupReason: "locked-worktree:manual review",
    });
  });

  it("retains branches on local tip, fork, and origin mismatch gates", () => {
    expect(reduceCleanup({ ...base, localTipMatches: false })).toMatchObject({
      localBranchCleanup: "retained",
      localBranchCleanupReason: "local-tip-mismatch",
    });
    expect(reduceCleanup({ ...base, prHeadRepo: "fork/repo" })).toMatchObject({
      remoteBranchCleanup: "retained",
      remoteBranchCleanupReason: "fork-head-repo",
    });
    expect(reduceCleanup({ ...base, originMatchesBase: false })).toMatchObject({
      remoteBranchCleanup: "retained",
      remoteBranchCleanupReason: "origin-not-base-remote",
    });
  });

  it("keeps PR-review lease cleanup out of the PR merge reducer surface", () => {
    expect(Object.keys(reduceCleanup(base)).join(" ")).not.toContain("lease");
  });
});
