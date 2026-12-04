import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanupTempDir, createTempDir } from "../__test-helpers__/fixtures.js";
import {
  canonicalPath,
  checkoutRegistration,
  collectWorktrees,
  git,
  revParse,
  showRefExists,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";

async function withRepository(
  run: (root: string, repo: string) => Promise<void>,
) {
  const root = await createTempDir();
  try {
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
    await run(root, repo);
  } finally {
    await cleanupTempDir(root);
  }
}

async function readPreviewState(repo: string, indexPath: string) {
  return {
    index: await readFile(indexPath),
    refs: (await git(["show-ref"], repo)).stdout,
    registrations: (await git(["worktree", "list", "--porcelain"], repo))
      .stdout,
  };
}

describe("targeted local cleanup", () => {
  it("rejects a missing expected commit without lazy-fetching from a promisor", async () => {
    await withRepository(async (root, repo) => {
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
  });

  it("previews without index, refs or registration writes and removes only selected local resources", async () => {
    await withRepository(async (root, repo) => {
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
      const indexPath = (
        await git(["rev-parse", "--git-path", "index"], target)
      ).stdout.trim();
      const before = await readPreviewState(repo, indexPath);
      const staleRegistration = await runGitWorkspaceCleanupCommand([
        ...args,
        "--execute",
        "--expected-registration",
        "0:0:0:0",
      ]);
      expect(staleRegistration.stdout).toContain("worktree-identity-mismatch");
      expect(await readPreviewState(repo, indexPath)).toEqual(before);
      const reappeared = await runGitWorkspaceCleanupCommand([
        ...args,
        "--execute",
        "--expected-registration",
        "absent",
      ]);
      expect(reappeared.stdout).toContain("worktree-identity-mismatch");
      expect(await readPreviewState(repo, indexPath)).toEqual(before);
      args.push("--expected-registration", await checkoutRegistration(target));
      const preview = await runGitWorkspaceCleanupCommand(args);
      expect(preview.exitCode).toBe(0);
      expect(preview.stdout).toContain("WORKTREE_STATUS=eligible");
      expect(await readPreviewState(repo, indexPath)).toEqual(before);
      const result = await runGitWorkspaceCleanupCommand([
        ...args,
        "--execute",
      ]);
      expect(result.stdout).toContain("WORKTREE_STATUS=removed");
      expect(result.stdout).toContain("BRANCH_STATUS=removed");
      expect(result.exitCode).toBe(0);
      expect(await canonicalPath(target)).toBeNull();
      await git(["branch", "feature/selected", head], repo);
      const gone = await runGitWorkspaceCleanupCommand([...args, "--execute"]);
      expect(gone.exitCode).toBe(1);
      expect(gone.stdout).toContain("expected-registration-disappeared");
      expect(await showRefExists(repo, "refs/heads/feature/selected")).toBe(
        true,
      );
      const finish = await runGitWorkspaceCleanupCommand([
        ...args.slice(0, -1),
        "absent",
        "--execute",
      ]);
      expect(finish.exitCode).toBe(0);
      expect(await showRefExists(repo, "refs/heads/feature/selected")).toBe(
        false,
      );
      expect(await revParse(repo, "HEAD")).toBe(head);
      expect(await revParse(repo, "refs/remotes/origin/feature/selected")).toBe(
        head,
      );
      expect(await readFile(path.join(other, "untracked"), "utf8")).toBe(
        "keep",
      );
      const remaining = await collectWorktrees(repo, true);
      expect(remaining.map((entry) => entry.branch)).toEqual([
        "main",
        "other",
        "stale",
      ]);
    });
  });
});
