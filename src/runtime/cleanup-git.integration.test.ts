import { spawn } from "node:child_process";
import { once } from "node:events";
import { link, lstat, symlink, unlink } from "node:fs/promises";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cleanupTempDir } from "../__test-helpers__/fixtures.js";
import {
  planJunctions,
  prepareJunctions,
  validateDestination,
} from "./checkout-junctions.js";
import {
  canonicalPath,
  checkoutRegistration,
  collectWorktrees,
  git,
  inspectNestedRepositories,
  removeLinkedWorktree,
  verifyRemoval,
  withCleanupLock,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";
import { runPrMergeWorktreeCommand } from "./pr-merge-worktree.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});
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

// Each child signals its first unsuccessful lock acquisition. The parent
// releases the barrier only after both processes have bound their targets.
function contender(primary: string, target: string, workspace = false) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
 import fs from "node:fs/promises";
 import {syncBuiltinESMExports} from "node:module";
 const mkdir=fs.mkdir;
 let notified=false;
 fs.mkdir=async (...args)=>{
 try{return await mkdir(...args)}catch(error){
 if(error.code==="EEXIST"&&!notified){notified=true;process.stdout.write("waiting");}
 throw error;
 }
 };
 syncBuiltinESMExports();
 const {removeLinkedWorktree}=await import("./src/runtime/cleanup-git.ts");
 if(process.argv[3]==="workspace"){
 const {runGitWorkspaceCleanupCommand}=await import("./src/runtime/git-workspace-cleanup.ts");
 const result=await runGitWorkspaceCleanupCommand(["--repo",process.argv[1],"--execute","--retain-worktree",process.argv[2]]);
 if(!result.stdout.includes("default-checkout-fast-forwarded"))throw Error(JSON.stringify(result));
 }else await removeLinkedWorktree(process.argv[1],process.argv[2]);
 `,
      primary,
      target,
      workspace ? "workspace" : "primitive",
    ],
    { windowsHide: true, timeout: 25000 },
  );
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  const finished = once(child, "close").then(([code]) => ({ code, errors }));
  const waiting = Promise.race([
    once(child.stdout, "data"),
    finished.then((result) => {
      throw Error(JSON.stringify(result));
    }),
  ]);
  return { waiting, finished };
}

describe("repository removal coordination", () => {
  it(
    "detects a detached sibling advancing in place",
    withCheckout("plain", async ({ primary, linked, root }) => {
      const sibling = path.join(root, "sibling");
      await git(["worktree", "add", "--detach", sibling], primary);
      const records = await collectWorktrees(primary, true, true);
      const selected = records.find((entry) => entry.realPath === linked);
      if (!selected) throw Error("missing fixture registration");
      await git(
        [...author, "commit", "--allow-empty", "-m", "advance"],
        sibling,
      );
      await git(["worktree", "remove", linked], primary);
      await expect(
        verifyRemoval(primary, selected, records, { exitCode: 0, stderr: "" }),
      ).rejects.toThrow("unrelated worktree changed");
    }),
  );
  it.skipIf(process.platform === "win32")(
    "preserves trailing spaces in Git admin paths",
    withCheckout("plain", async ({ primary, root }) => {
      const sibling = path.join(root, "trailing ");
      await git(["worktree", "add", "--detach", sibling], primary);
      expect(
        (await collectWorktrees(primary, true, true)).find(
          (entry) => entry.realPath === sibling,
        )?.physicalIdentity,
      ).toBeTruthy();
    }),
  );
  it(
    "protects a live branch used through a case alias",
    withCheckout("plain", async ({ primary, linked }) => {
      const branch = "feature/delivered";
      const ref = `refs/heads/${branch.toUpperCase()}`;
      if (
        (await git(["show-ref", "--verify", "--quiet", ref], primary, [0, 1]))
          .exitCode !== 0
      )
        return;
      await git(["symbolic-ref", "HEAD", ref], linked);
      await expect(
        withCleanupLock(primary, async () => true, { branch }),
      ).rejects.toThrow("branch in use");
      await expect(
        removeLinkedWorktree(primary, linked, false, []),
      ).rejects.toThrow("noncanonical branch spelling");
      expect(await canonicalPath(linked)).toBe(linked);
    }),
  );
  it(
    "holds only the unresolved branch across callers",
    withCheckout("plain", async ({ primary, linked }) => {
      const { createHash } = await import("node:crypto");
      const branch = "feature/delivered";
      await mkdir(
        path.join(
          primary,
          ".git",
          `devcanon-pending-${createHash("sha256").update(branch).digest("hex")}`,
        ),
      );
      await git(["worktree", "remove", linked], primary);
      const result = await runGitWorkspaceCleanupCommand([
        "--execute",
        "--repo",
        primary,
        "--branch-only",
        "--branch",
        branch,
        "--expected-head",
        (await git(["rev-parse", "HEAD"], primary)).stdout.trim(),
      ]);
      expect(result.stdout).toContain("Reconcile branch hold");
      const variant = branch.toUpperCase();
      const resolves =
        (
          await git(
            ["show-ref", "--verify", "--quiet", `refs/heads/${variant}`],
            primary,
            [0, 1],
          )
        ).exitCode === 0;
      const check = () =>
        withCleanupLock(primary, async () => true, { branch: variant });
      if (resolves)
        await expect(check()).rejects.toThrow("noncanonical branch spelling");
      else {
        await git(["branch", variant], primary);
        await expect(check()).resolves.toBe(true);
      }
      expect(result.exitCode).toBe(1);
      expect(
        (await git(["show-ref", "--verify", `refs/heads/${branch}`], primary))
          .exitCode,
      ).toBe(0);
      await expect(
        withCleanupLock(primary, async () => true, { branch: "other" }),
      ).resolves.toBe(true);
    }),
  );
  it(
    "blocks a workspace primary switch while another removal verifies",
    withCheckout("plain", async ({ primary, linked }) => {
      await git(["checkout", "-b", "pending"], primary);
      const result = await withCleanupLock(primary, async () => {
        const child = contender(primary, linked, true);
        await child.waiting;
        expect(
          (await git(["branch", "--show-current"], primary)).stdout.trim(),
        ).toBe("pending");
        return child;
      });
      expect(await result.finished).toEqual({
        code: 0,
        errors: expect.any(String),
      });
      expect(
        (await git(["branch", "--show-current"], primary)).stdout.trim(),
      ).toBe("main");
    }),
  );
  it(
    "preserves a locked offline sibling without treating it as drift",
    withCheckout("plain", async ({ root, primary, linked }) => {
      const offline = path.join(root, "offline");
      await git(["worktree", "add", "--detach", offline], primary);
      await git(["worktree", "lock", offline], primary);
      await rm(offline, { recursive: true });
      await removeLinkedWorktree(primary, linked);
      expect(
        (await collectWorktrees(primary, true)).some((entry) => entry.locked),
      ).toBe(true);
    }),
  );
  it(
    "detects replacement of a detached sibling with the same commit",
    withCheckout("plain", async ({ root, primary, linked }) => {
      const sibling = path.join(root, "other");
      await git(["worktree", "add", "--detach", sibling], primary);
      const records = await collectWorktrees(primary, true, true);
      const selected = records.find((entry) => entry.realPath === linked);
      if (!selected) throw Error("fixture");
      await git(["worktree", "remove", linked], primary);
      await git(
        ["worktree", "move", sibling, path.join(root, "moved")],
        primary,
      );
      await git(["worktree", "add", "--detach", sibling], primary);
      await expect(
        verifyRemoval(primary, selected, records, { exitCode: 0, stderr: "" }),
      ).rejects.toThrow("unrelated worktree changed");
    }),
  );
  it(
    "preserves operation failure if lock release also fails",
    withCheckout("plain", async ({ primary }) => {
      await expect(
        withCleanupLock(primary, async () => {
          await writeFile(
            path.join(primary, ".git", "devcanon-cleanup.lock", "held"),
            "hold",
          );
          throw Error("directory=present registration=absent");
        }),
      ).rejects.toThrow(
        /directory=present registration=absent.*cannot release/,
      );
    }),
  );
  it(
    "refuses a same-branch replacement while waiting",
    withCheckout("plain", async ({ root, primary, linked }) => {
      const processResult = await withCleanupLock(primary, async () => {
        const child = contender(primary, linked);
        await child.waiting;
        await git(
          ["worktree", "move", linked, path.join(root, "original")],
          primary,
        );
        await git(
          ["worktree", "add", "--force", linked, "feature/delivered"],
          primary,
        );
        return child;
      });
      expect((await processResult.finished).errors).toContain(
        "registration changed",
      );
      expect(await canonicalPath(linked)).toBe(linked);
    }),
  );
  it.each([false, true])(
    "serializes separate processes, same target %s",
    async (same) => {
      await withCheckout("plain", async ({ root, primary, linked }) => {
        const sibling = path.join(root, "sibling");
        await git(["worktree", "add", "--detach", sibling], primary);
        const processes = await withCleanupLock(sibling, async () => {
          const pair = [
            contender(primary, linked),
            contender(primary, same ? linked : sibling),
          ];
          await Promise.all(pair.map((p) => p.waiting));
          return pair;
        });
        const results = await Promise.all(processes.map((p) => p.finished));
        expect(
          results.filter((r) => r.code === 0),
          JSON.stringify(results),
        ).toHaveLength(same ? 1 : 2);
        expect(await canonicalPath(linked)).toBeNull();
        expect(Boolean(await canonicalPath(sibling))).toBe(same);
        expect(
          results.some((r) => r.errors.includes("unrelated worktree changed")),
        ).toBe(false);
      })();
    },
  );

  it(
    "keeps abandoned locks and lets other repositories proceed",
    withCheckout("plain", async ({ root, primary, linked }) => {
      const second = path.join(root, "second");
      await git(["init", second], root);
      await mkdir(path.join(primary, ".git", "devcanon-cleanup.lock"));
      await expect(
        withCleanupLock(linked, async () => true, { waitMs: 0 }),
      ).rejects.toThrow("Reconcile");
      await expect(
        withCleanupLock(second, async () => true, { waitMs: 0 }),
      ).resolves.toBe(true);
      expect(
        await canonicalPath(
          path.join(primary, ".git", "devcanon-cleanup.lock"),
        ),
      ).not.toBeNull();
    }),
  );

  it(
    "reports independent postconditions on Git failure and external drift",
    withCheckout("plain", async ({ primary, linked, root }) => {
      const sibling = path.join(root, "active");
      await git(["worktree", "add", "--detach", sibling], primary);
      const records = await collectWorktrees(primary);
      const record = records.find((entry) => entry.realPath === linked);
      if (!record) throw Error("missing fixture registration");
      const verify = () =>
        verifyRemoval(primary, record, records, {
          exitCode: 1,
          stderr: "locked by another process",
        });
      await git(["worktree", "remove", sibling], primary);
      await expect(verify()).rejects.toThrow(
        /directory=present registration=present.*locked by another process.*unrelated worktree changed/,
      );
      await rm(linked, { recursive: true });
      await expect(verify()).rejects.toThrow(
        /directory=absent registration=present/,
      );
      await git(["worktree", "prune"], primary);
      await expect(verify()).rejects.toThrow(
        /directory=absent registration=absent.*locked by another process/,
      );
      await mkdir(linked);
      await expect(verify()).rejects.toThrow(
        /directory=present registration=absent/,
      );
    }),
  );
});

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
describe("junction preparation", () => {
  it(
    "removes a hardlink name alone",
    withCheckout("plain", async ({ primary, linked, root }) => {
      const file = path.join(root, "shared");
      await writeFile(file, "shared");
      await mkdir(path.join(linked, "ignored"));
      await link(file, path.join(linked, "ignored", "leaf"));
      await removeLinkedWorktree(primary, linked, false, ["ignored"]);
      expect(await readFile(file, "utf8")).toBe("shared");
    }),
  );
  it("rejects ambiguous, cross-drive and escaping destinations", () => {
    for (const target of [
      "D:/else",
      "C:/tree-other",
      "C:/Tree/other",
      "C:/tree/../tree/a",
      "C:/tree/.Git/admin",
      "C:/tree/../other",
      "relative",
      "C:/tree",
    ])
      expect(() => validateDestination("C:/tree", target)).toThrow();
    expect(() =>
      validateDestination("C:/tree", "C:/tree/build/leaf"),
    ).not.toThrow();
  });
  it.runIf(process.platform === "win32")(
    "handles both traversal orders and dangling junctions without changing shared files",
    withCheckout("plain", async ({ primary, linked, root }) => {
      const dir = path.join(linked, "ignored");
      const sentinel = path.join(root, "shared");
      await writeFile(sentinel, "safe");
      await mkdir(dir);
      for (const name of ["a", "z"]) await mkdir(path.join(dir, name));
      await link(sentinel, path.join(dir, "a", "content"));
      for (const [name, to] of [
        ["b", "a"],
        ["c", "z"],
        ["d", "missing"],
      ])
        await symlink(path.join(dir, to), path.join(dir, name), "junction");
      const links = await planJunctions(linked, ["ignored"]);
      expect(links).toHaveLength(3);
      expect((await lstat(path.join(dir, "b"))).isSymbolicLink()).toBe(true);
      await expect(
        removeLinkedWorktree(primary, linked, false, ["ignored"]),
      ).rejects.toThrow(/exclusive custody/);
      const original = process.env.DEVCANON_CLEANUP_CUSTODY;
      try {
        process.env.DEVCANON_CLEANUP_CUSTODY =
          await checkoutRegistration(linked);
        const preview = await runGitWorkspaceCleanupCommand([
          "--repo",
          primary,
          "--worktree",
          linked,
          "--branch",
          "feature/delivered",
          "--expected-head",
          (await git(["rev-parse", "HEAD"], primary)).stdout.trim(),
          "--disposable-dir",
          "ignored",
          "--dry-run",
        ]);
        expect(preview.stdout).toContain("WORKTREE_STATUS=eligible");
        expect((await lstat(path.join(dir, "b"))).isSymbolicLink()).toBe(true);
        await removeLinkedWorktree(primary, linked, false, ["ignored"]);
      } finally {
        if (original === undefined)
          Reflect.deleteProperty(process.env, "DEVCANON_CLEANUP_CUSTODY");
        else process.env.DEVCANON_CLEANUP_CUSTODY = original;
      }
      expect(await canonicalPath(linked)).toBeNull();
      expect(await readFile(sentinel, "utf8")).toBe("safe");
    }),
  );
  it.runIf(process.platform === "win32")(
    "refuses unsafe scans and replaced junctions",
    withCheckout("plain", async ({ primary, linked, root }) => {
      const dir = path.join(linked, "ignored");
      await mkdir(dir);
      const a = path.join(dir, "a");
      const z = path.join(dir, "z");
      await symlink(path.join(dir, "missing"), a, "junction");
      const plan = await planJunctions(linked, ["ignored"]);
      await symlink(root, z, "junction");
      await expect(
        removeLinkedWorktree(primary, linked, false, ["ignored"]),
      ).rejects.toThrow(/junction/);
      expect((await lstat(a)).isSymbolicLink()).toBe(true);
      await unlink(z);
      await symlink(path.join(dir, "missing2"), z, "junction");
      const both = await planJunctions(linked, ["ignored"]);
      await unlink(a);
      await symlink(path.join(z, "child"), a, "junction");
      await expect(planJunctions(linked, ["ignored"])).rejects.toThrow(
        /junction/,
      );
      await expect(
        prepareJunctions(
          linked,
          [...both].sort((x) => (x.file === z ? -1 : 1)),
        ),
      ).rejects.toThrow(/removed=1 pending=1/);
      await expect(prepareJunctions(linked, plan)).rejects.toThrow(
        /incomplete/,
      );
      expect((await lstat(a)).isSymbolicLink()).toBe(true);
    }),
  );
});

it.runIf(process.platform === "win32")(
  "junction preparation holds the branch on mid-removal substitution",
  withCheckout("plain", async ({ primary, linked }) => {
    const dir = path.join(linked, "ignored");
    await mkdir(dir);
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    for (const file of [a, b])
      await symlink(path.join(dir, "missing"), file, "junction");
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const identity = await checkoutRegistration(linked);
    vi.stubEnv("DEVCANON_CLEANUP_CUSTODY", identity);
    vi.mocked(unlink).mockImplementationOnce(async (file) => {
      await actual.unlink(file);
      const next = file === a ? b : a;
      await actual.unlink(next);
      await writeFile(next, "retained");
    });
    try {
      await expect(
        removeLinkedWorktree(primary, linked, false, ["ignored"]),
      ).rejects.toThrow(/removed=1 pending=1.*branch hold=/);
      expect(await checkoutRegistration(linked)).toBe(identity);
      expect(
        (await git(["branch", "--show-current"], linked)).stdout.trim(),
      ).toBe("feature/delivered");
    } finally {
      vi.unstubAllEnvs();
      vi.mocked(unlink).mockReset();
    }
  }),
);
