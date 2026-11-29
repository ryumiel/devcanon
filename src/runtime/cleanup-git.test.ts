import * as childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canCreateSymlinks } from "../__test-helpers__/fixtures.js";
import {
  canonicalPath,
  collectWorktrees,
  commitIsMerged,
  git,
  ignoredContentBlocker,
  inspectNestedRepositories,
  nestedRepositoryBlocker,
  removeLinkedWorktree,
  withoutLazyFetch,
} from "./cleanup-git.js";
import { runGitWorkspaceCleanupCommand } from "./git-workspace-cleanup.js";
import { runPrMergeWorktreeCommand } from "./pr-merge-worktree.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  const { promisify } = await import("node:util");
  const invoke = promisify(actual.execFile);
  const execFile = Object.assign(actual.execFile.bind(null), {
    [promisify.custom]: async (
      file: string,
      args: string[],
      options: { cwd: string },
    ) => {
      if (file === "git" && controlledGit)
        return { stdout: controlledGit(args, options.cwd), stderr: "" };
      return invoke(file, args, options);
    },
  });
  return { ...actual, execFile, spawn: vi.fn(actual.spawn) };
});

const symlinkAvailable = await canCreateSymlinks();
const roots: string[] = [];
let controlledGit: ((args: string[], cwd: string) => string) | undefined;
const unexpectedCommands: string[][] = [];
afterEach(async () => {
  controlledGit = undefined;
  const unexpected = unexpectedCommands.splice(0);
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
  expect(unexpected).toEqual([]);
});

async function initRepo(directory: string) {
  await mkdir(directory, { recursive: true });
  await git(["init", "--initial-branch=main"], directory);
  await git(["config", "user.name", "Cleanup Test"], directory);
  await git(["config", "user.email", "cleanup@example.com"], directory);
  await writeFile(path.join(directory, "tracked.txt"), "delivered\n");
  await git(["add", "."], directory);
  await git(["commit", "-m", "initial"], directory);
}

async function fixture({
  nested = false,
  ownedRoot,
  withOrigin = true,
}: {
  nested?: boolean;
  ownedRoot?: string;
  withOrigin?: boolean;
} = {}) {
  const root =
    ownedRoot ?? (await mkdtemp(path.join(os.tmpdir(), "devcanon-cleanup-")));
  if (ownedRoot === undefined) roots.push(root);
  const source = path.join(root, "submodule-source");
  await initRepo(source);
  if (nested) {
    const inner = path.join(root, "inner-source");
    await initRepo(inner);
    await git(
      ["-c", "protocol.file.allow=always", "submodule", "add", inner, "inner"],
      source,
    );
    await git(["commit", "-am", "nested module"], source);
  }
  const primary = path.join(root, "primary");
  await initRepo(primary);
  await git(
    ["-c", "protocol.file.allow=always", "submodule", "add", source, "module"],
    primary,
  );
  await writeFile(path.join(primary, ".gitignore"), "ignored/\n");
  await git(["add", "."], primary);
  await git(["commit", "-m", "module delivered"], primary);
  if (withOrigin) {
    const origin = path.join(root, "origin.git");
    await git(["clone", "--bare", primary, origin], root);
    await git(["remote", "add", "origin", origin], primary);
    await git(["fetch", "origin"], primary);
    await git(["branch", "--set-upstream-to=origin/main", "main"], primary);
  }
  const linked = path.join(root, "linked");
  await git(["worktree", "add", "-b", "feature/delivered", linked], primary);
  await git(
    [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "--recursive",
    ],
    linked,
  );
  return { root, primary, linked, source };
}

async function scopedCleanupEnv(primary: string, linked: string) {
  return {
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
  };
}

async function nestedPolicyFixture() {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-cleanup-policy-"),
  );
  roots.push(root);
  const primary = path.join(root, "primary");
  const linked = path.join(root, "linked");
  const module = path.join(linked, "module");
  const linkedAdmin = path.join(primary, ".git", "worktrees", "linked");
  const privateModule = path.join(linkedAdmin, "modules", "module");
  const sharedModule = path.join(primary, ".git", "modules", "module");
  for (const directory of [module, privateModule, sharedModule]) {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(path.join(module, ".git"), "fixture admin pointer\n");
  for (const file of ["HEAD", "config"]) {
    await writeFile(path.join(privateModule, file), "fixture administration\n");
  }
  const state = { moduleAdmin: privateModule, status: "", locked: false };
  const record = (directory: string) =>
    `worktree ${directory}\0branch refs/heads/main\0\0`;
  const attempts: string[][] = [];
  controlledGit = (args, cwd) => {
    const [flag, selected, ...operands] = args;
    if (flag === "-C" && selected === cwd) {
      const request = operands.join(" ");
      if (cwd === primary && request === "worktree list --porcelain -z") {
        const lock = state.locked ? "locked fixture lock\0" : "";
        return `${record(primary)}worktree ${linked}\0branch refs/heads/topic\0${lock}\0`;
      }
      if (cwd === linked) {
        if (request === "rev-parse --absolute-git-dir")
          return `${linkedAdmin}\n`;
        if (request === "ls-files --stage -z")
          return `160000 ${"a".repeat(40)} 0\tmodule\0`;
      }
      if (cwd === module) {
        if (
          request === "rev-parse --absolute-git-dir" ||
          request === "rev-parse --git-common-dir"
        ) {
          return `${state.moduleAdmin}\n`;
        }
        if (request === "worktree list --porcelain -z") return record(module);
        if (request === "ls-files --stage -z") return "";
        if (
          request ===
          "--no-optional-locks status --porcelain=v1 --untracked-files=all --ignored --ignore-submodules=none"
        )
          return state.status;
      }
      if (
        cwd === primary &&
        operands[0] === "worktree" &&
        operands[1] === "remove"
      ) {
        attempts.push(operands);
        throw new Error("fixture blocks an unexpected removal");
      }
    }
    unexpectedCommands.push(args);
    throw new Error(`Unexpected nested inspection: ${JSON.stringify(args)}`);
  };
  return {
    primary,
    linked,
    module,
    privateModule,
    sharedModule,
    state,
    attempts,
  };
}

async function producer(script: string, inspect: () => Promise<void>) {
  const actual = (
    await vi.importActual<typeof childProcess>("node:child_process")
  ).spawn;
  const children: ReturnType<typeof actual>[] = [];
  vi.mocked(childProcess.spawn).mockImplementation(
    (...args: Parameters<typeof actual>) => {
      const child = (args[1] as string[]).includes("ls-files")
        ? actual(process.execPath, ["-e", script], args[2])
        : actual(...args);
      children.push(child);
      return child;
    },
  );
  try {
    await inspect();
    expect(children.length).toBeGreaterThan(0);
    expect(
      children.every(
        (child) => child.exitCode !== null || child.signalCode !== null,
      ),
    ).toBe(true);
  } finally {
    vi.mocked(childProcess.spawn).mockImplementation(actual);
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
  }
}

describe("nested Git cleanup custody and removal", () => {
  it("removes clean initialized submodules without changing shared configuration or other worktrees", async () => {
    const { root, primary, linked } = await fixture();
    const unrelated = path.join(root, "active");
    await git(["worktree", "add", "-b", "feature/active", unrelated], primary);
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
  });

  it("removes recursive clean submodules and classifies each separately", async () => {
    const { primary, linked } = await fixture({ nested: true });
    const facts = await inspectNestedRepositories(linked);
    expect(facts.map((fact) => fact.reason)).toEqual([
      "clean-initialized-submodule",
      "clean-initialized-submodule",
    ]);
    await removeLinkedWorktree(primary, linked);
    expect(await canonicalPath(linked)).toBeNull();
  });

  it.each([
    [false, "?? untracked.txt", "untracked.txt"],
    [true, "!! artifact.cache", "artifact.cache"],
  ] as const)(
    "protects nested content with force=%s and status %s",
    async (force, status, name) => {
      const fixture = await nestedPolicyFixture();
      fixture.state.status = `${status}\n`;
      const artifact = path.join(fixture.module, name);
      await writeFile(artifact, "required local artifact\n");
      await expect(
        removeLinkedWorktree(fixture.primary, fixture.linked, force),
      ).rejects.toThrow(`dirty-or-untracked-submodule:${fixture.module}`);
      expect(fixture.attempts).toEqual([]);
      await expect(readFile(artifact, "utf8")).resolves.toBe(
        "required local artifact\n",
      );
    },
  );

  it("protects clean submodule-local commits including work reachable only through reflogs", async () => {
    const { primary, linked } = await fixture();
    const module = path.join(linked, "module");
    await git(["config", "user.name", "Cleanup Test"], module);
    await git(["config", "user.email", "cleanup@example.com"], module);
    await writeFile(path.join(module, "local.txt"), "unpublished\n");
    await git(["add", "."], module);
    await git(["commit", "-m", "local work"], module);
    await git(["reset", "--hard", "origin/main"], module);
    expect((await git(["status", "--porcelain"], module)).stdout).toBe("");
    await expect(removeLinkedWorktree(primary, linked)).rejects.toThrow(
      "submodule-local-only-work:",
    );
  });

  it(
    "distinguishes ignored embedded repositories and never forces them",
    { timeout: 20_000 },
    async () => {
      const { primary, linked } = await fixture();
      await initRepo(path.join(linked, "ignored", "embedded"));
      const facts = await inspectNestedRepositories(linked);
      expect(
        facts.some(
          (fact) =>
            fact.kind === "embedded" && fact.reason === "embedded-repository",
        ),
      ).toBe(true);
      await expect(removeLinkedWorktree(primary, linked, true)).rejects.toThrow(
        "embedded-repository:",
      );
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
    },
  );

  it("protects submodule administration shared with another checkout", async () => {
    const fixture = await nestedPolicyFixture();
    fixture.state.moduleAdmin = fixture.sharedModule;
    await expect(
      removeLinkedWorktree(fixture.primary, fixture.linked),
    ).rejects.toThrow(`shared-or-external-submodule-git-dir:${fixture.module}`);
    expect(fixture.attempts).toEqual([]);
    expect(await canonicalPath(fixture.sharedModule)).toBe(
      fixture.sharedModule,
    );
  });

  it("protects a submodule's external linked checkout and ignored bare repositories", async () => {
    const { root, primary, linked, source } = await fixture();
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
      ["clone", "--bare", source, path.join(linked, "ignored", "bare.git")],
      primary,
    );
    const facts = await inspectNestedRepositories(linked);
    expect(facts.find((fact) => fact.path.endsWith("bare.git"))?.kind).toBe(
      "embedded",
    );
    await expect(removeLinkedWorktree(primary, linked, true)).rejects.toThrow(
      "embedded-repository:",
    );
  });

  it("protects cached administration after a submodule checkout is deinitialized", async () => {
    const fixture = await nestedPolicyFixture();
    await rm(path.join(fixture.module, ".git"));
    await expect(
      removeLinkedWorktree(fixture.primary, fixture.linked),
    ).rejects.toThrow(
      `uninitialized-submodule-administration:${fixture.privateModule}`,
    );
    expect(fixture.attempts).toEqual([]);
    await expect(
      readFile(path.join(fixture.privateModule, "HEAD"), "utf8"),
    ).resolves.toBe("fixture administration\n");
  });

  it("protects primary and locked checkouts even through the shared removal primitive", async () => {
    const fixture = await nestedPolicyFixture();
    fixture.state.locked = true;
    for (const target of [fixture.primary, fixture.linked]) {
      await expect(
        removeLinkedWorktree(fixture.primary, target, true),
      ).rejects.toThrow(`protected or unregistered worktree: ${target}`);
    }
    expect(fixture.attempts).toEqual([]);
  });

  it("does not treat exact-file selections as directories", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-exact-ignored-"),
    );
    roots.push(root);
    await mkdir(path.join(root, "ignored"));
    await writeFile(path.join(root, "ignored", "output"), "generated");
    await producer("process.stdout.write('ignored/output\\0')", async () => {
      expect(await ignoredContentBlocker(root, [], ["ignored"])).toBe(
        "ignored-content:ignored/output",
      );
    });
  });

  it.skipIf(!symlinkAvailable)(
    "does not follow exact disposable symlink leaves",
    async () => {
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-exact-symlink-"),
      );
      roots.push(root);
      const outside = path.join(root, "private");
      await mkdir(path.join(root, "ignored"));
      await writeFile(outside, "preserve");
      await symlink(outside, path.join(root, "ignored", "output"));
      await producer("process.stdout.write('ignored/output\\0')", async () => {
        expect(await ignoredContentBlocker(root, [], ["ignored/output"])).toBe(
          "unsafe-disposable-file:ignored/output",
        );
      });
      expect(await readFile(outside, "utf8")).toBe("preserve");
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps CR/LF filenames from injecting post-merge outcome fields",
    async () => {
      const { primary, linked } = await fixture();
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
    },
  );

  it.skipIf(process.platform !== "linux")(
    "retains distinct invalid-UTF-8 ignored filenames during targeted cleanup",
    async () => {
      const { primary, linked } = await fixture();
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
    },
  );

  it("uses nested handling in scoped PR cleanup and leaves an unrelated active worktree", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-scoped-"));
    const previous = { ...process.env };
    try {
      const { primary, linked } = await fixture({
        ownedRoot: root,
        withOrigin: false,
      });
      const unrelated = path.join(root, "active");
      await git(
        ["worktree", "add", "-b", "feature/active", unrelated],
        primary,
      );
      Object.assign(process.env, await scopedCleanupEnv(primary, linked));
      await mkdir(path.join(linked, "ignored"));
      await writeFile(
        path.join(linked, "ignored", "fixture.json"),
        "generated",
      );
      const result = await runPrMergeWorktreeCommand([
        "cleanup",
        "--disposable-file",
        "ignored/fixture.json",
      ]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("WORKTREE_CLEANUP=removed");
      expect(result.stdout).toContain("LOCAL_BRANCH_CLEANUP=deleted");
      expect(await canonicalPath(linked)).toBeNull();
      expect(await canonicalPath(unrelated)).not.toBeNull();
      expect(
        (await git(["branch", "--show-current"], unrelated)).stdout.trim(),
      ).toBe("feature/active");
    } finally {
      process.env = previous;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("raw squash equivalence", () => {
  // CLEANUP-04, shared runtime proof: small patches lacked large-history coverage.
  it.each(["single", "aggregate"])(
    "recognizes squash delivery through %s history above the buffered limit",
    async (kind) => {
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-large-patch-"),
      );
      roots.push(root);
      await initRepo(root);
      await git(["checkout", "-b", "feature"], root);
      await writeFile(path.join(root, "tracked.txt"), "small feature\n");
      await git(["commit", "-am", "feature"], root);
      await git(["checkout", "main"], root);
      const count = kind === "single" ? 1 : 2;
      const size = kind === "single" ? 11 : 6;
      for (let index = 0; index < count; index++) {
        await writeFile(
          path.join(root, `unrelated-${index}`),
          "unrelated text line\n".repeat(Math.ceil((size * 1024 * 1024) / 20)),
        );
        await git(["add", "."], root);
        await git(["commit", "-m", "unrelated history"], root);
      }
      await git(["merge", "--squash", "feature"], root);
      await git(["commit", "-m", "squash delivery"], root);
      expect(await commitIsMerged(root, "feature", "main")).toBe(true);
    },
  );

  // CLEANUP-04 shared proof owns complete producer/consumer termination, even after a match.
  it.each(["producer", "consumer"])(
    "rejects a failed %s after matching output and observes both child closes",
    async (failure) => {
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-failed-patch-"),
      );
      roots.push(root);
      const patchId = "a".repeat(40);
      const ancestor = "b".repeat(40);
      const patch = "fixture patch bytes\n";
      function inspectionChild() {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          exitCode: null as number | null,
          kill: vi.fn(() => true),
        });
        function close(code: number) {
          if (child.exitCode !== null) return;
          child.exitCode = code;
          child.stdout.end();
          child.stderr.end();
          child.emit("close", code, null);
        }
        return { child, close };
      }
      const children: ReturnType<typeof inspectionChild>[] = [];
      let deliveredMatches = 0;
      let releaseSibling: (() => void) | undefined;
      const observation = new EventEmitter();
      const failureClosed = once(observation, "failed-close");
      const flags = [
        "--binary",
        "--no-textconv",
        "--no-ext-diff",
        "--ignore-submodules=none",
        "--submodule=short",
      ];
      controlledGit = (args, cwd) => {
        expect(cwd).toBe(root);
        if (
          args.join(" ") === `-C ${root} merge-base --is-ancestor feature main`
        ) {
          throw Object.assign(new Error("not an ancestor"), {
            code: 1,
            stdout: "",
            stderr: "",
          });
        }
        expect(args).toEqual(["-C", root, "merge-base", "main", "feature"]);
        return `${ancestor}\n`;
      };
      const spy = vi
        .mocked(childProcess.spawn)
        .mockImplementation((file, args, options) => {
          expect(file).toBe("git");
          expect(args?.slice(0, 2)).toEqual(["-C", root]);
          expect(options).toMatchObject({
            cwd: root,
            shell: false,
            stdio: "pipe",
          });
          const command = args?.slice(2);
          const fixture = inspectionChild();
          children.push(fixture);
          if (command?.[0] === "patch-id") {
            expect(command).toEqual(["patch-id", "--stable"]);
            const producer = children.at(-2);
            if (!producer) throw new Error("Missing patch producer");
            const second = children.length === 4;
            let input = "";
            fixture.child.stdin.setEncoding("utf8");
            fixture.child.stdin.on("data", (chunk: string) => {
              input += chunk;
            });
            fixture.child.stdin.once("end", () => {
              if (input !== patch) {
                observation.emit("error", new Error("Patch input differed"));
                producer.close(0);
                fixture.close(2);
                return;
              }
              // Deliver the match synchronously before either close event.
              fixture.child.stdout.write(`${patchId} ${ancestor}\n`);
              deliveredMatches++;
              if (!second) {
                producer.close(0);
                fixture.close(0);
                return;
              }
              const [failed, sibling] =
                failure === "producer"
                  ? [producer, fixture]
                  : [fixture, producer];
              releaseSibling = () => sibling.close(0);
              failed.close(1);
              observation.emit("failed-close");
            });
          } else {
            if (command?.[0] === "log") {
              expect(command).toEqual([
                "log",
                "--no-merges",
                "--format=%H",
                ...flags,
                "-p",
                `${ancestor}..main`,
              ]);
            } else {
              expect(command).toEqual(["diff", ...flags, ancestor, "feature"]);
            }
            fixture.child.stdout.end(patch);
          }
          return fixture.child as unknown as ReturnType<
            typeof childProcess.spawn
          >;
        });
      try {
        const outcome = commitIsMerged(root, "feature", "main");
        let settled = false;
        const settlement = outcome.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await Promise.race([failureClosed, settlement]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(deliveredMatches).toBe(2);
        expect(settled).toBe(false);
        expect(releaseSibling).toBeDefined();
        releaseSibling?.();
        await expect(outcome).rejects.toThrow(
          "patch equivalence inspection failed",
        );
        expect(children.map(({ child }) => child.exitCode)).toEqual(
          failure === "producer" ? [0, 0, 1, 0] : [0, 0, 0, 1],
        );
      } finally {
        spy.mockImplementation(
          (await vi.importActual<typeof childProcess>("node:child_process"))
            .spawn,
        );
        for (const fixture of children) fixture.close(1);
      }
    },
  );

  it("retains unique content hidden by a configured text conversion", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-raw-patch-"));
    roots.push(root);
    await initRepo(root);
    await writeFile(path.join(root, "document"), "title\noriginal bytes\n");
    await writeFile(
      path.join(root, ".gitattributes"),
      "document diff=summary\n",
    );
    await git(
      [
        "config",
        "diff.summary.textconv",
        'node -e "process.stdout.write(1+String.fromCharCode(10))"',
      ],
      root,
    );
    await git(["add", "."], root);
    await git(["commit", "-m", "document"], root);
    await git(["checkout", "-b", "feature"], root);
    await writeFile(path.join(root, "tracked.txt"), "updated\n");
    await writeFile(path.join(root, "document"), "title\nunique work\n");
    await git(["commit", "-am", "mixed changes"], root);
    await git(["checkout", "main"], root);
    await writeFile(path.join(root, "tracked.txt"), "updated\n");
    await git(["commit", "-am", "delivered change"], root);
    expect(await commitIsMerged(root, "feature", "main")).toBe(false);
    await writeFile(path.join(root, "document"), "title\nunique work\n");
    await git(["commit", "--amend", "--no-edit", "-a"], root);
    await git(["config", "diff.external", "false"], root);
    expect(await commitIsMerged(root, "feature", "main")).toBe(true);
  });
});

describe("streamed ignored-file inventory", () => {
  async function inventoryRepo() {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-ignored-"));
    roots.push(root);
    await mkdir(path.join(root, "build"));
    return root;
  }

  it.each(["collision", "truncated-codepoint"])(
    "rejects %s instead of authorizing a decoded filename alias",
    async (kind) => {
      const root = await inventoryRepo();
      const selected = "build/output-\uFFFD.json";
      await writeFile(path.join(root, selected), "selected");
      const bytes =
        kind === "collision"
          ? Buffer.concat([
              Buffer.from(`${selected}\0build/output-`),
              Buffer.from([255]),
              Buffer.from(".json\0"),
            ])
          : Buffer.concat([
              Buffer.from(`${selected}\0`),
              Buffer.from([0xe2, 0x82]),
            ]);
      await producer(
        `process.stdout.write(Buffer.from('${bytes.toString("hex")}', 'hex'));`,
        async () => {
          await expect(
            ignoredContentBlocker(root, [], [selected]),
          ).rejects.toThrow("ignored-file inspection failed:");
        },
      );
      expect(await readFile(path.join(root, selected), "utf8")).toBe(
        "selected",
      );
    },
  );

  it("preserves a leading BOM and literal replacement character in valid selected filenames", async () => {
    const root = await inventoryRepo();
    const selected = "\uFEFFoutput-\uFFFD.json";
    await writeFile(path.join(root, selected), "selected");
    const bytes = Buffer.from(`${selected}\0`);
    await producer(
      `process.stdout.write(Buffer.from('${bytes.toString("hex")}', 'hex'));`,
      async () => {
        expect(await ignoredContentBlocker(root, [], [selected])).toBe("");
      },
    );
  });

  it("reassembles split NUL paths and UTF-8 codepoints with no implicit fetch", async () => {
    const root = await inventoryRepo();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      kill: vi.fn(),
    });
    const actual = (
      await vi.importActual<typeof childProcess>("node:child_process")
    ).spawn;
    vi.mocked(childProcess.spawn).mockReturnValueOnce(
      child as unknown as ReturnType<typeof actual>,
    );
    const promise = withoutLazyFetch(() =>
      ignoredContentBlocker(root, ["build"]),
    );
    const bytes = Buffer.from("build/잘린\0private/보존\nfile\0");
    // Force individual byte chunks to exercise every UTF-8 and record boundary.
    for (const byte of bytes) {
      stdout.write(Buffer.from([byte]));
      await new Promise((resolve) => setImmediate(resolve));
    }
    stdout.end();
    stderr.end();
    child.emit("close", 0, null);
    expect(await promise).toBe("ignored-content:private/보존\nfile");
    expect(vi.mocked(childProcess.spawn).mock.calls.at(-1)?.[1]).toContain(
      "--no-lazy-fetch",
    );
  });

  it.each([
    "exit",
    "signal",
    "truncated",
    "diagnostics",
    "missing-directory",
  ] as const)("rejects %s failures after valid output", async (failure) => {
    const root = await inventoryRepo();
    const script = {
      exit: "process.stdout.write('build/safe\\0'); process.stderr.write('inventory failure'); process.exitCode = 2;",
      signal:
        "process.stdout.write('private/keep\\0', () => process.kill(process.pid, 'SIGTERM'));",
      truncated: "process.stdout.write('build/safe\\0build/unfinished');",
      diagnostics:
        "process.stdout.write('build/safe\\0'); process.stderr.write('x'.repeat(128 * 1024));",
      "missing-directory":
        "process.stdout.write('missing/file\\0'); setInterval(() => {}, 1000);",
    }[failure];
    await producer(script, async () => {
      await expect(
        ignoredContentBlocker(root, ["build", "missing"]),
      ).rejects.toThrow("ignored-file inspection failed:");
    });
  });

  it("rejects launch and stdout stream failures", async () => {
    const root = await inventoryRepo();
    await expect(
      ignoredContentBlocker(path.join(root, "absent")),
    ).rejects.toThrow("ignored-file inspection failed:");
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      kill: vi.fn(() => {
        stdout.destroy();
        stderr.end();
        setImmediate(() => child.emit("close", null, "SIGKILL"));
        return true;
      }),
    });
    vi.mocked(childProcess.spawn).mockReturnValueOnce(
      child as unknown as ReturnType<typeof childProcess.spawn>,
    );
    const promise = ignoredContentBlocker(root, ["build"]);
    stdout.destroy(new Error("broken inventory stream"));
    await expect(promise).rejects.toThrow("broken inventory stream");
    expect(child.kill).toHaveBeenCalled();
  });

  it("uses real Git ignores and preserves physical-directory and prefix safeguards", async () => {
    const root = await inventoryRepo();
    await initRepo(root);
    await writeFile(
      path.join(root, ".gitignore"),
      "build/\nbuild-other/\nlinked/\n",
    );
    await writeFile(path.join(root, "build", "generated"), "generated");
    expect(await ignoredContentBlocker(root, ["build"])).toBe("");
    await mkdir(path.join(root, "build-other"));
    await writeFile(path.join(root, "build-other", "keep"), "keep");
    expect(await ignoredContentBlocker(root, ["build"])).toBe(
      "ignored-content:build-other/keep",
    );
    await rm(path.join(root, "build-other"), { recursive: true });
    await symlink(
      path.join(root, "build"),
      path.join(root, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await producer("process.stdout.write('linked/generated\\0')", async () => {
      expect(await ignoredContentBlocker(root, ["linked"])).toBe(
        "unsafe-disposable-directory:linked",
      );
    });
    await expect(ignoredContentBlocker(root, ["../build"])).rejects.toThrow(
      "safe relative directory",
    );
  });
});
