import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { cleanupTempDir, createTempDir } from "../__test-helpers__/fixtures.js";
import * as cleanupGit from "./cleanup-git.js";
import {
  canonicalPath,
  checkoutRegistration,
  collectWorktrees,
  git,
  revParse,
  showRefExists,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";
import { checkMounts } from "./residual-storage.js";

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

async function residualFixture(raw: string, repo: string) {
  const root = await realpath(raw);
  const target = path.join(root, "former");
  await git(["worktree", "add", "--detach", target], repo);
  const discovery = await runGitWorkspaceCleanupCommand([
    "--repo",
    repo,
    "--discover-root",
    root,
  ]);
  const former = discovery.stdout.match(/"identity":"([0-9a-f]{64})"/u)?.[1];
  if (!former) throw Error(discovery.stdout + discovery.stderr);
  // Simulate a previous removal leaving exactly two known generated leaves.
  await rm(path.join(repo, ".git", "worktrees", "former"), { recursive: true });
  await rm(path.join(target, ".git"));
  await rm(path.join(target, "file"));
  await mkdir(path.join(target, "build"));
  const output = path.join(target, "build", "out");
  await writeFile(output, "verified build");
  await writeFile(path.join(target, "a.log"), "generated");
  const args = [
    "--repo",
    repo,
    "--residual-root",
    root,
    "--residual-target",
    target,
    "--former-checkout",
    former,
    "--confirm-released",
    ...(process.platform === "linux" ? ["--confirm-no-hidden-xattrs"] : []),
    "--disposable-file",
    "a.log",
    "--disposable-file",
    "build/out",
  ];
  const run = (...extra: string[]) =>
    runGitWorkspaceCleanupCommand([...args, ...extra]);
  const preview = await run("--dry-run");
  const token = preview.stdout.match(/^PREVIEW=(\w{128})$/mu)?.[1];
  if (!token) throw Error(preview.stdout + preview.stderr);
  const execute = () => run("--execute", "--approve-residual", token);
  return { target, output, execute, run, args, root, token };
}

describe("exact residual disposal", () => {
  it.runIf(process.platform === "linux")(
    "refuses user streams stored in extended attributes",
    async () => {
      await withRepository(async (raw, repo) => {
        const { output, run, execute } = await residualFixture(raw, repo);
        await promisify(execFile)("/usr/bin/python3", [
          "-I",
          "-S",
          "-c",
          "import os,sys; os.setxattr(sys.argv[1], 'user.DosStream.note', b'private')",
          output,
        ]);
        for (const result of [await run("--dry-run"), await execute()]) {
          expect(result.exitCode).toBe(1);
          expect(result.stdout).toContain("unassessed extended attributes");
          expect(result.stdout).toContain("REMOVED_COUNT=0");
        }
        expect(await readFile(output, "utf8")).toBe("verified build");
      });
    },
  );
  it.runIf(process.platform === "darwin")(
    "retains unassessed resource forks before preview and execution",
    async () => {
      await withRepository(async (raw, repo) => {
        const { output, execute, run } = await residualFixture(raw, repo);
        const fork = path.join(output, "..namedfork", "rsrc");
        await writeFile(fork, "keep");
        for (const result of [await run("--dry-run"), await execute()]) {
          expect(result.exitCode).toBe(1);
          expect(result.stdout).toContain(
            "unassessed macOS extended attributes",
          );
          expect(result.stdout).not.toContain("PREVIEW=");
          expect(result.stdout).toContain("REMOVED_COUNT=0");
        }
        expect(await readFile(fork, "utf8")).toBe("keep");
      });
    },
  );
  it("rejects Linux bind mounts including escaped paths and malformed observations", () => {
    expect(() =>
      checkMounts(
        "/work/out dir",
        "1 2 0:2 /other /work/out\\040dir/build rw - ext4 dev rw\n",
      ),
    ).toThrow("mounted");
    expect(() => checkMounts("/work/out", "")).toThrow("unavailable");
    expect(() =>
      checkMounts("/work/out", "1 2 0:2 /elsewhere /work rw - ext4 dev rw\n"),
    ).toThrow("ancestor");
    expect(() =>
      checkMounts(
        "/work/out",
        "1 2 0:2 / / rw - ext4 dev rw\n2 1 0:2 /work/out /alias rw - ext4 dev rw\n",
      ),
    ).toThrow("aliased");
    expect(() =>
      checkMounts(
        "/work/out",
        "1 2 0:2 /other /work/outside rw - ext4 dev rw\n",
      ),
    ).not.toThrow();
  });
  it.runIf(process.platform === "win32")(
    "refuses NTFS named streams on files and directories",
    async () => {
      await withRepository(async (raw, repo) => {
        const { target, output, execute } = await residualFixture(raw, repo);
        for (const file of [output, path.dirname(output)]) {
          const stream = `${file}:held`;
          await writeFile(stream, "user data");
          const result = await execute();
          expect(result.exitCode, result.stdout).toBe(1);
          expect(result.stdout).toContain("REMOVED_COUNT=0");
          expect(await readFile(stream, "utf8")).toBe("user data");
          expect(await readFile(path.join(target, "a.log"), "utf8")).toBe(
            "generated",
          );
          await rm(stream);
        }
      });
    },
  );
  it("holds a residual containing a registration under a junction alias", async () => {
    await withRepository(async (raw, repo) => {
      const { root, target, execute } = await residualFixture(raw, repo);
      const alias = path.join(root, "alias");
      await symlink(
        target,
        alias,
        process.platform === "win32" ? "junction" : "dir",
      );
      await git(["worktree", "add", "--detach", path.join(root, "old")], repo);
      await writeFile(
        path.join(repo, ".git", "worktrees", "old", "gitdir"),
        `${path.join(alias, "missing", ".git").replaceAll("\\", "/")}\n`,
      );
      const result = await execute();
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain("REGISTRATION=overlapping");
      expect(result.stdout).toContain("REMOVED_COUNT=0");
    });
  });

  it("retains the receipt even when releasing the lock fails", async () => {
    await withRepository(async (raw, repo) => {
      const { execute } = await residualFixture(raw, repo);
      const original = cleanupGit.withCleanupLock;
      const spy = vi
        .spyOn(cleanupGit, "withCleanupLock")
        .mockImplementation((cwd, run) =>
          original(cwd, async () => {
            const result = await run();
            await writeFile(
              path.join(repo, ".git", "devcanon-cleanup.lock", "busy"),
              "hold",
            );
            return result;
          }),
        );
      try {
        const result = await execute();
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("cannot release");
        expect(result.stdout).toContain("DIRECTORY=absent");
        expect(result.stdout).toContain("REGISTRATION=absent");
        expect(result.stdout).toContain("REMOVED_COUNT=4");
      } finally {
        spy.mockRestore();
      }
    });
  });
  it("requires exact new approval for an empty subdirectory left by partial removal", async () => {
    await withRepository(async (raw, repo) => {
      const { target, output, args, execute } = await residualFixture(
        raw,
        repo,
      );
      await rm(output);
      await rm(path.join(target, "a.log"));
      expect((await execute()).exitCode).toBe(1);
      const remaining = [
        ...args.slice(0, args.indexOf("--disposable-file")),
        "--empty-dir",
        "build",
      ];
      const preview = await runGitWorkspaceCleanupCommand(remaining);
      const approval = preview.stdout.match(/^PREVIEW=(\w{128})$/mu)?.[1];
      if (!approval) throw Error(preview.stdout + preview.stderr);
      expect(
        (
          await runGitWorkspaceCleanupCommand([
            ...remaining,
            "--execute",
            "--approve-residual",
            approval,
          ])
        ).stdout,
      ).toContain("STATUS=removed");
    });
  });
  it("rejects an approval replayed against a missing sibling or different repository", async () => {
    await withRepository(async (raw, repo) => {
      const { target, root, args, token, execute } = await residualFixture(
        raw,
        repo,
      );
      const replay = (from: string, to: string) =>
        runGitWorkspaceCleanupCommand([
          ...args.map((arg) => (arg === from ? to : arg)),
          "--execute",
          "--approve-residual",
          token,
        ]);
      expect((await replay(target, path.join(root, "typo"))).exitCode).toBe(1);
      expect(await canonicalPath(target)).toBe(target);
      expect((await execute()).exitCode).toBe(0);
      const other = path.join(root, "other");
      await git(["init", other], root);
      expect((await replay(repo, other)).exitCode).toBe(1);
      expect((await replay("build/out", "build/different")).exitCode).toBe(1);
      expect((await execute()).stdout).toContain("STATUS=already-absent");
    });
  });
  it("requires release and exact approval and removes only the verified former checkout once", async () => {
    await withRepository(async (raw, repo) => {
      const { target, output, execute, run, args } = await residualFixture(
        raw,
        repo,
      );
      const before = await readPreviewState(
        repo,
        path.join(repo, ".git", "index"),
      );
      expect((await run("--execute")).exitCode).toBe(2);
      if (process.platform === "linux") {
        const unassessed = args.filter(
          (arg) => arg !== "--confirm-no-hidden-xattrs",
        );
        for (const extra of [
          ["--dry-run"],
          ["--execute", "--approve-residual", "0".repeat(128)],
        ]) {
          const result = await runGitWorkspaceCleanupCommand([
            ...unassessed,
            ...extra,
          ]);
          expect(result.exitCode).toBe(2);
          expect(result.stderr).toContain("--confirm-no-hidden-xattrs");
        }
      }
      expect(
        (
          await runGitWorkspaceCleanupCommand(
            args.filter((arg) => arg !== "--confirm-released"),
          )
        ).exitCode,
      ).toBe(2);
      expect(
        (await run("--execute", "--approve-residual", "0".repeat(128)))
          .exitCode,
      ).toBe(1);
      expect(await readFile(output, "utf8")).toBe("verified build");
      expect((await execute()).stdout).toContain("STATUS=removed");
      expect(await canonicalPath(target)).toBeNull();
      expect((await execute()).stdout).toContain("STATUS=already-absent");
      expect(
        await readPreviewState(repo, path.join(repo, ".git", "index")),
      ).toEqual(before);
    });
  });
  it.each([
    "user",
    "changed",
    "stale",
    "swap",
    "redirect",
    "register",
    "nested",
  ])("retains a target after %s drift", async (drift) => {
    await withRepository(async (raw, repo) => {
      const { target, output, execute, root } = await residualFixture(
        raw,
        repo,
      );
      const moved = path.join(root, "moved");
      if (drift === "user")
        await writeFile(path.join(target, "private"), "preserve");
      if (drift === "changed") await writeFile(output, "changed");
      if (drift === "stale")
        await writeFile(path.join(target, ".git"), "gitdir: elsewhere");
      if (drift === "nested")
        await git(["init", path.join(target, "build")], repo);
      if (["swap", "redirect", "register"].includes(drift)) {
        await rename(target, moved);
        if (drift === "swap") await mkdir(target);
        if (drift === "redirect")
          await symlink(
            moved,
            target,
            process.platform === "win32" ? "junction" : "dir",
          );
        if (drift === "register")
          await git(["worktree", "add", "--detach", target], repo);
      }
      const result = await execute();
      expect(result.exitCode, result.stdout).toBe(1);
      expect(result.stdout).toContain("REMOVED_COUNT=0");
      expect(
        await readFile(
          path.join(
            ["swap", "redirect", "register"].includes(drift) ? moved : target,
            "a.log",
          ),
          "utf8",
        ),
      ).toBe("generated");
    });
  });
  it.runIf(process.platform === "win32")(
    "reports a partial deletion after a Windows sharing violation",
    async () => {
      await withRepository(async (raw, repo) => {
        const { execute, output } = await residualFixture(raw, repo);
        const holder = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$f=[IO.File]::Open($env:PROBE,'Open','Read','Read'); try { [Console]::WriteLine('ready'); [Console]::ReadLine() } finally { $f.Dispose() }",
          ],
          {
            env: { ...process.env, PROBE: output },
            windowsHide: true,
            timeout: 20000,
          },
        );
        const stopped = once(holder, "close");
        try {
          await Promise.race([
            once(holder.stdout, "data"),
            stopped.then(() => {
              throw Error("lock failed");
            }),
          ]);
          const result = await execute();
          expect(result.exitCode).toBe(1);
          expect(result.stdout).toContain("STATUS=partial");
          expect(result.stdout).toContain("REMOVED_COUNT=1");
          expect(result.stdout).toContain("DIRECTORY=present");
          expect(result.stdout).toContain("REGISTRATION=absent");
          expect(result.stdout).toContain("REMAINING=");
        } finally {
          holder.stdin.end("\n");
          await stopped;
        }
        expect(await readFile(output, "utf8")).toBe("verified build");
        expect((await execute()).exitCode).toBe(1);
      });
    },
  );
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
