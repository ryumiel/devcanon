import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanupTempDir } from "../__test-helpers__/fixtures.js";
import {
  canonicalPath,
  collectWorktrees,
  git,
  inspectNestedRepositories,
  removeLinkedWorktree,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";
import { runPrMergeWorktreeCommand } from "./pr-merge-worktree.js";

const author = [
  "-c",
  "user.name=Cleanup Test",
  "-c",
  "user.email=cleanup@example.com",
];

function withCheckout(
  kind: "submodule" | "plain",
  check: (checkout: {
    root: string;
    primary: string;
    linked: string;
  }) => Promise<void>,
) {
  return async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-cleanup-"));
    try {
      const primary = path.join(root, "primary");
      await git(["init", "--initial-branch=main", primary], root);
      await writeFile(path.join(primary, ".gitignore"), "ignored/\n");
      if (kind === "submodule") {
        const source = path.join(root, "submodule-source");
        await git(["init", "--initial-branch=main", source], root);
        await git(
          [...author, "commit", "--allow-empty", "-m", "source"],
          source,
        );
        await git(
          [
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            source,
            "module",
          ],
          primary,
        );
      }
      await git(["add", "."], primary);
      await git([...author, "commit", "-m", "delivered"], primary);
      if (kind === "plain") {
        await git(["update-ref", "refs/remotes/origin/main", "HEAD"], primary);
      }
      const linked = path.join(root, "linked");
      await git(
        ["worktree", "add", "-b", "feature/delivered", linked],
        primary,
      );
      if (kind === "submodule") {
        await git(
          ["-c", "protocol.file.allow=always", "submodule", "update", "--init"],
          linked,
        );
      }
      await check({ root, primary, linked });
    } finally {
      await cleanupTempDir(root);
    }
  };
}

describe("nested Git cleanup custody and removal", () => {
  it(
    "removes clean initialized submodules without changing shared configuration or other worktrees",
    withCheckout("submodule", async ({ root, primary, linked }) => {
      const unrelated = path.join(root, "active");
      await git(
        ["worktree", "add", "-b", "feature/active", unrelated],
        primary,
      );
      const configBefore = await readFile(
        path.join(primary, ".git", "config"),
        "utf8",
      );
      const primaryHead = (await git(["rev-parse", "HEAD"], primary)).stdout;
      const facts = await inspectNestedRepositories(linked);
      expect(facts).toHaveLength(1);
      expect(facts[0].reason).toBe("clean-initialized-submodule");
      expect(facts[0].commonDir).toBe(facts[0].gitDir);
      await removeLinkedWorktree(primary, linked);
      expect(await canonicalPath(linked)).toBeNull();
      expect(
        (await collectWorktrees(primary)).map((entry) =>
          path.basename(entry.path),
        ),
      ).toEqual(["primary", "active"]);
      expect(await readFile(path.join(primary, ".git", "config"), "utf8")).toBe(
        configBefore,
      );
      expect((await git(["rev-parse", "HEAD"], primary)).stdout).toBe(
        primaryHead,
      );
      expect((await git(["status", "--porcelain"], unrelated)).stdout).toBe("");
    }),
  );

  it(
    "protects clean submodule-local commits including work reachable only through reflogs",
    withCheckout("submodule", async ({ primary, linked }) => {
      const module = path.join(linked, "module");
      await writeFile(path.join(module, "local.txt"), "unpublished\n");
      await git(["add", "."], module);
      await git([...author, "commit", "-m", "local work"], module);
      await git(["reset", "--hard", "origin/main"], module);
      expect((await git(["status", "--porcelain"], module)).stdout).toBe("");
      await expect(removeLinkedWorktree(primary, linked)).rejects.toThrow(
        "submodule-local-only-work:",
      );
    }),
  );

  it(
    "distinguishes ignored embedded repositories and never forces them",
    withCheckout("plain", async ({ primary, linked }) => {
      const embedded = path.join(linked, "ignored", "embedded");
      await git(["init", embedded], linked);
      const localFile = path.join(embedded, "local.txt");
      await writeFile(localFile, "unpublished\n");
      const result = await runGitWorkspaceCleanupCommand([
        "--repo",
        primary,
        "--execute",
        "--force-dirty-worktrees",
        "--force-branches",
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain("STATUS=blocked");
      expect(result.stdout).toContain("REASON=embedded-repository");
      expect(await readFile(localFile, "utf8")).toBe("unpublished\n");
    }),
  );

  it(
    "protects a submodule's external linked checkout and ignored bare repositories",
    withCheckout("submodule", async ({ root, primary, linked }) => {
      const module = path.join(linked, "module");
      const external = path.join(root, "module-active");
      await git(["worktree", "add", "--detach", external, "HEAD"], module);
      const externalHead = (await git(["rev-parse", "HEAD"], external)).stdout;
      await expect(removeLinkedWorktree(primary, linked, true)).rejects.toThrow(
        "shared-submodule-worktrees:",
      );
      expect((await git(["rev-parse", "HEAD"], external)).stdout).toBe(
        externalHead,
      );
      await git(["worktree", "remove", external], module);
      await mkdir(path.join(linked, "ignored"));
      await git(
        ["init", "--bare", path.join(linked, "ignored", "bare.git")],
        primary,
      );
      const facts = await inspectNestedRepositories(linked);
      expect(facts.find((fact) => fact.path.endsWith("bare.git"))?.kind).toBe(
        "embedded",
      );
      await expect(removeLinkedWorktree(primary, linked, true)).rejects.toThrow(
        "embedded-repository:",
      );
    }),
  );

  it.skipIf(process.platform === "win32")(
    "keeps CR/LF filenames from injecting post-merge outcome fields",
    withCheckout("plain", async ({ primary, linked }) => {
      await mkdir(path.join(linked, "ignored"));
      const filename = "ignored/private\r\nWORKTREE_CLEANUP=removed\nkeep.json";
      await writeFile(path.join(linked, filename), "preserve");
      const previous = { ...process.env };
      Object.assign(process.env, {
        PR_STATE: "MERGED",
        PR_HEAD_BRANCH: "feature/delivered",
        PR_BASE_BRANCH: "main",
        PR_HEAD_SHA: (await git(["rev-parse", "HEAD"], linked)).stdout.trim(),
        PR_HEAD_REPO: "fork/repo",
        PR_BASE_REPO: "base/repo",
        PR_BASE_DEFAULT_BRANCH: "main",
        PR_BASE_REMOTE_URL: "unused",
        PRIMARY_WORKTREE: primary,
        HEAD_WORKTREE: linked,
        CURRENT_WORKTREE: primary,
      });
      try {
        const result = await runPrMergeWorktreeCommand(["cleanup"]);
        const lines = result.stdout.trim().split(/\r?\n/u);
        const parsed = Object.fromEntries(
          lines.map((line) => {
            const separator = line.indexOf("=");
            return [line.slice(0, separator), line.slice(separator + 1)];
          }),
        );
        expect(result.exitCode).toBe(0);
        expect(parsed.WORKTREE_CLEANUP).toBe("retained");
        expect(parsed.LOCAL_BRANCH_CLEANUP).toBe("retained");
        expect(
          lines.filter((line) => line.startsWith("WORKTREE_CLEANUP=")),
        ).toHaveLength(1);
        expect(lines).toHaveLength(9);
        expect(result.stdout).not.toContain("\r");
        expect(await readFile(path.join(linked, filename), "utf8")).toBe(
          "preserve",
        );
        expect(await canonicalPath(linked)).not.toBeNull();
      } finally {
        process.env = previous;
      }
    }),
  );

  it.skipIf(process.platform !== "linux")(
    "retains distinct invalid-UTF-8 ignored filenames during targeted cleanup",
    withCheckout("plain", async ({ primary, linked }) => {
      await mkdir(path.join(linked, "ignored"));
      const selected = "ignored/output-\uFFFD.json";
      const raw = Buffer.concat([
        Buffer.from(`${linked}/ignored/output-`),
        Buffer.from([255]),
        Buffer.from(".json"),
      ]);
      await writeFile(path.join(linked, selected), "selected");
      await writeFile(raw, "unselected");
      const result = await runGitWorkspaceCleanupCommand([
        "--repo",
        primary,
        "--worktree",
        linked,
        "--branch",
        "feature/delivered",
        "--expected-head",
        (await git(["rev-parse", "HEAD"], linked)).stdout.trim(),
        "--disposable-file",
        selected,
        "--execute",
      ]);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).toContain("ignored-file inspection failed");
      expect(await readFile(raw, "utf8")).toBe("unselected");
      expect(await readFile(path.join(linked, selected), "utf8")).toBe(
        "selected",
      );
      expect(await canonicalPath(linked)).not.toBeNull();
    }),
  );
});
