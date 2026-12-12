import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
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

describe("read-only checkout discovery", () => {
  it("rejects a redirected Git worktree namespace", async () => {
    await withRepository(async (raw, repo) => {
      const root = await realpath(raw);
      const outside = path.join(root, "outside");
      await mkdir(outside);
      await symlink(
        outside,
        path.join(repo, ".git", "worktrees"),
        process.platform === "win32" ? "junction" : "dir",
      );
      const result = await runGitWorkspaceCleanupCommand([
        "--repo",
        repo,
        "--discover-root",
        root,
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).not.toContain("ENTRY=");
    });
  });
  it("keeps a missing registration separate from a differently cased sibling", async () => {
    await withRepository(async (raw, repo) => {
      const root = await realpath(raw);
      const registered = path.join(root, "Topic");
      await git(["worktree", "add", "--detach", registered], repo);
      await rm(registered, { recursive: true });
      const other = path.join(root, "topic");
      await mkdir(other);
      const result = await runGitWorkspaceCleanupCommand([
        "--repo",
        repo,
        "--discover-root",
        root,
      ]);
      const entries = result.stdout
        .split("\n")
        .filter((line) => line.startsWith("ENTRY="))
        .map((line) => JSON.parse(line.slice(6)));
      if ((await canonicalPath(registered)) === null) {
        expect(entries).toContainEqual(
          expect.objectContaining({
            path: registered,
            reason: "missing-registered",
          }),
        );
        expect(entries).toContainEqual(
          expect.objectContaining({ path: other, registered: false }),
        );
      } else
        expect(
          entries.filter(
            (entry) => entry.path.toLowerCase() === other.toLowerCase(),
          ),
        ).toEqual([
          expect.objectContaining({ reason: "registration-mismatch" }),
        ]);
    });
  });
  it.each([true, false])(
    "stops size traversal on link swap with restoration %s",
    async (restore) => {
      await withRepository(async (raw, repo) => {
        const root = await realpath(raw);
        const parent = path.join(root, "approved");
        const target = path.join(parent, "output");
        const outside = path.join(root, "outside");
        await mkdir(target, { recursive: true });
        await mkdir(outside);
        await writeFile(path.join(outside, "private"), "abc");
        const open = fs.opendir;
        let swapped = false;
        const spy = vi
          .spyOn(fs, "opendir")
          .mockImplementation(async (input) => {
            if (input === target && !swapped) {
              swapped = true;
              await fs.rename(target, path.join(root, "saved"));
              await symlink(
                outside,
                target,
                process.platform === "win32" ? "junction" : "dir",
              );
              if (restore) {
                const redirected = await open(input);
                await fs.unlink(target);
                await fs.rename(path.join(root, "saved"), target);
                return redirected;
              }
            }
            return open(input);
          });
        try {
          const result = await runGitWorkspaceCleanupCommand([
            "--repo",
            repo,
            "--discover-root",
            parent,
            "--estimate-size",
          ]);
          expect(swapped).toBe(true);
          expect(result.stdout).toContain('"estimatedBytes":null');
        } finally {
          spy.mockRestore();
        }
      });
    },
  );
  it("compares only an approved parent without altering Git state or following pointers", async () => {
    await withRepository(async (raw, repo) => {
      const root = await realpath(raw);
      const linked = path.join(root, "linked");
      const missing = path.join(root, "missing");
      await git(["worktree", "add", "--detach", linked], repo);
      await git(["worktree", "add", "--detach", missing], repo);
      await rm(missing, { recursive: true });
      const stale = path.join(root, "stale");
      await git(["worktree", "add", "--detach", stale], repo);
      await rm(path.join(repo, ".git", "worktrees", "stale"), {
        recursive: true,
      });
      const leftover = path.join(root, "output");
      await mkdir(leftover);
      await writeFile(path.join(leftover, "artifact"), "abc");
      await git(["init", path.join(root, "foreign")], repo);
      await symlink(
        leftover,
        path.join(root, "redirect"),
        process.platform === "win32" ? "junction" : "dir",
      );
      const nested = path.join(root, "nested");
      await mkdir(nested);
      await git(["init", path.join(nested, "private")], repo);
      const before = await readPreviewState(
        repo,
        path.join(repo, ".git", "index"),
      );
      const args = ["--repo", repo, "--discover-root", root, "--dry-run"];
      const run = await runGitWorkspaceCleanupCommand([
        ...args,
        "--estimate-size",
      ]);
      expect(run.exitCode, run.stderr).toBe(0);
      const rows = run.stdout
        .split("\n")
        .filter((line) => line.startsWith("ENTRY="))
        .map((line) => JSON.parse(line.slice(6)));
      expect(
        rows.map((row) => [
          path.basename(row.path),
          row.reason,
          row.estimatedBytes,
        ]),
      ).toEqual([
        ["foreign", "other-repository", null],
        ["linked", "registered", null],
        ["missing", "missing-registered", null],
        ["nested", "residual-candidate", null],
        ["output", "residual-candidate", "3"],
        ["primary", "primary", null],
        ["redirect", "linked-path", null],
        ["stale", "stale-pointer", null],
      ]);
      expect(rows.every((row) => row.disposition === "retain")).toBe(true);
      const marker = path.join(linked, ".git");
      const original = await readFile(marker);
      await rm(marker);
      await writeFile(marker, "gitdir: ../primary/.git/worktrees/other\n");
      expect((await runGitWorkspaceCleanupCommand(args)).stdout).toContain(
        '"reason":"registration-mismatch"',
      );
      await writeFile(
        marker,
        original.toString().replace(/linked(?=\r?\n?$)/u, "LINKED"),
      );
      expect((await runGitWorkspaceCleanupCommand(args)).stdout).toContain(
        '"reason":"registration-mismatch"',
      );
      await writeFile(marker, original);
      if (process.platform === "win32") {
        const backlink = path.join(
          repo,
          ".git",
          "worktrees",
          "missing",
          "gitdir",
        );
        const old = await readFile(backlink, "utf8");
        await writeFile(
          backlink,
          old.replace(path.basename(root), path.basename(root).toUpperCase()),
        );
        expect((await runGitWorkspaceCleanupCommand(args)).stdout).toContain(
          "missing-registered",
        );
        await writeFile(backlink, old);
      }
      expect(
        await runGitWorkspaceCleanupCommand([...args, "--estimate-size"]),
      ).toEqual(run);
      for (const bad of [
        ["--execute"],
        ["--force-branches"],
        ["--branch-only"],
        ["--discover-root", root],
      ])
        expect(
          (await runGitWorkspaceCleanupCommand([...args, ...bad])).exitCode,
        ).toBe(2);
      expect(
        (
          await runGitWorkspaceCleanupCommand([
            "--repo",
            repo,
            "--discover-root",
            path.join(root, "redirect"),
          ])
        ).exitCode,
      ).toBe(2);
      expect(
        await readPreviewState(repo, path.join(repo, ".git", "index")),
      ).toEqual(before);
      expect(await readFile(path.join(leftover, "artifact"), "utf8")).toBe(
        "abc",
      );
    });
  });
});

describe("targeted local cleanup", () => {
  it("keeps an embedded repository while settling an independent released checkout once", async () => {
    await withRepository(async (root, repo) => {
      const head = await revParse(repo, "HEAD");
      await git(["update-ref", "refs/remotes/origin/main", head], repo);
      const run = (branch: string, registration: string) =>
        runGitWorkspaceCleanupCommand([
          "--repo",
          repo,
          "--worktree",
          path.join(root, branch),
          "--branch",
          branch,
          "--expected-head",
          head,
          "--expected-registration",
          registration,
          "--execute",
        ]);
      const kept = path.join(root, "kept");
      const released = path.join(root, "released");
      await git(["worktree", "add", "-b", "kept", kept], repo);
      await git(["worktree", "add", "-b", "released", released], repo);
      await writeFile(
        path.join(repo, ".git", "info", "exclude"),
        "/experiment/\n",
        { flag: "a" },
      );
      const nested = path.join(kept, "experiment");
      await git(["init", nested], kept);
      const original = path.join(nested, "result");
      await writeFile(original, "only copy");
      const blocked = await run("kept", await checkoutRegistration(kept));
      expect(blocked.exitCode).toBe(1);
      expect(blocked.stdout).toContain("embedded-repository");
      const settled = await run(
        "released",
        await checkoutRegistration(released),
      );
      expect(settled.exitCode).toBe(0);
      expect(settled.stdout).toContain("WORKTREE_STATUS=removed");
      const replay = await run("released", "absent");
      expect(replay.exitCode).toBe(0);
      expect(replay.stdout).toContain("WORKTREE_STATUS=already-absent");
      expect(replay.stdout).toContain("BRANCH_STATUS=already-absent");
      expect(await canonicalPath(released)).toBeNull();
      expect(await showRefExists(repo, "refs/heads/released")).toBe(false);
      expect(await revParse(repo, "refs/heads/kept")).toBe(head);
      expect(await readFile(original, "utf8")).toBe("only copy");
      expect(
        (await collectWorktrees(repo, true)).map((entry) => entry.branch),
      ).toEqual(["main", "kept"]);
    });
  });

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
