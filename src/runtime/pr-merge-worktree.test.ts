import { describe, expect, it, vi } from "vitest";
import * as cleanupGit from "./cleanup-git.js";
import {
  reduceCleanup,
  reducePreflight,
  runPrMergeWorktreeCommand,
} from "./pr-merge-worktree.js";

vi.mock("./cleanup-git.js", { spy: true });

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
