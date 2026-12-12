import * as childProcess from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canCreateSymlinks } from "../__test-helpers__/fixtures.js";
import {
  canonicalPath,
  commitIsMerged,
  git,
  ignoredContentBlocker,
  inspectNestedRepositories,
  nestedRepositoryBlocker,
  removeLinkedWorktree,
  withoutLazyFetch,
} from "./cleanup-git.js";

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

async function nestedPolicyFixture(recursive = false) {
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "devcanon-cleanup-policy-"),
  );
  roots.push(root);
  const primary = path.join(root, "primary");
  const linked = path.join(root, "linked");
  const module = path.join(linked, "module");
  const linkedAdmin = path.join(primary, ".git", "worktrees", "linked");
  const privateModule = path.join(linkedAdmin, "modules", "module");
  const sharedModule = path.join(primary, ".git", "modules", "module");
  const inner = path.join(module, "inner");
  const innerAdmin = path.join(privateModule, "modules", "inner");
  for (const directory of [module, privateModule, sharedModule]) {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(path.join(module, ".git"), "fixture admin pointer\n");
  for (const file of ["HEAD", "config"]) {
    await writeFile(path.join(privateModule, file), "fixture administration\n");
  }
  if (recursive) {
    await mkdir(inner, { recursive: true });
    await mkdir(innerAdmin, { recursive: true });
    await writeFile(path.join(inner, ".git"), "fixture admin pointer\n");
    for (const file of ["HEAD", "config"]) {
      await writeFile(path.join(innerAdmin, file), "fixture administration\n");
    }
  }
  const state = {
    moduleAdmin: privateModule,
    status: "",
    innerStatus: "",
    locked: false,
  };
  const record = (directory: string) =>
    `worktree ${directory}\0branch refs/heads/main\0\0`;
  const attempts: string[][] = [];
  controlledGit = (args, cwd) => {
    const [flag, selected, ...operands] = args;
    if (flag === "-C" && selected === cwd) {
      const request = operands.join(" ");
      if (
        cwd === primary &&
        request === "rev-parse --path-format=absolute --git-common-dir"
      )
        return path.join(primary, ".git");
      if (cwd === primary && request === "rev-parse --absolute-git-dir")
        return path.join(primary, ".git");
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
      if (cwd === module || (recursive && cwd === inner)) {
        if (
          request === "rev-parse --absolute-git-dir" ||
          request === "rev-parse --git-common-dir"
        ) {
          return `${cwd === inner ? innerAdmin : state.moduleAdmin}\n`;
        }
        if (request === "worktree list --porcelain -z") return record(cwd);
        if (request === "ls-files --stage -z") {
          return recursive && cwd === module
            ? `160000 ${"b".repeat(40)} 0\tinner\0`
            : "";
        }
        if (request === "rev-list --all --reflog HEAD --not --remotes")
          return "";
        if (
          request ===
          "--no-optional-locks status --porcelain=v1 --untracked-files=all --ignored --ignore-submodules=none"
        )
          return cwd === inner ? state.innerStatus : state.status;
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
    inner,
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
  it("classifies recursive submodules and blocks removal if a nested child contains local work", async () => {
    const { linked, primary, module, inner, state, attempts } =
      await nestedPolicyFixture(true);
    const facts = await inspectNestedRepositories(linked);
    expect(facts.map(({ path, reason }) => [path, reason])).toEqual([
      [module, "clean-initialized-submodule"],
      [inner, "clean-initialized-submodule"],
    ]);

    const artifact = path.join(inner, "local.txt");
    await writeFile(artifact, "preserve\n");
    state.innerStatus = "?? local.txt\n";
    await expect(removeLinkedWorktree(primary, linked)).rejects.toThrow(
      `dirty-or-untracked-submodule:${inner}`,
    );
    expect(attempts).toEqual([]);
    await expect(readFile(artifact, "utf8")).resolves.toBe("preserve\n");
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
});

describe("raw squash equivalence", () => {
  // CLEANUP-04 covers transfers above the old buffer limit and failures after a match.
  it.each(["large history", "producer failure", "consumer failure"] as const)(
    "handles %s during squash patch inspection",
    async (scenario) => {
      const root = path.resolve("patch-fixture");
      const patchId = "a".repeat(40);
      const ancestor = "b".repeat(40);
      const patch = "fixture patch bytes\n";
      const historyChunk = Buffer.alloc(64 * 1024, 0x61);
      const historyChunks = 192;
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
      let historyBytes = 0;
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
            const largeHistory = scenario === "large history" && second;
            let input = "";
            fixture.child.stdin.setEncoding("utf8");
            fixture.child.stdin.on("data", (chunk: string) => {
              if (largeHistory) historyBytes += Buffer.byteLength(chunk);
              else input += chunk;
            });
            fixture.child.stdin.once("end", () => {
              const inputMatches = largeHistory
                ? historyBytes === historyChunks * historyChunk.length
                : input === patch;
              if (!inputMatches) {
                observation.emit("error", new Error("Patch input differed"));
                producer.close(0);
                fixture.close(2);
                return;
              }
              // Deliver the match synchronously before either close event.
              fixture.child.stdout.write(`${patchId} ${ancestor}\n`);
              deliveredMatches++;
              if (!second || largeHistory) {
                producer.close(0);
                fixture.close(0);
                return;
              }
              const [failed, sibling] =
                scenario === "producer failure"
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
            if (scenario === "large history" && command?.[0] === "log") {
              const chunks = Array.from(
                { length: historyChunks },
                () => historyChunk,
              );
              Readable.from(chunks).pipe(fixture.child.stdout);
            } else {
              fixture.child.stdout.end(patch);
            }
          }
          return fixture.child as unknown as ReturnType<
            typeof childProcess.spawn
          >;
        });
      try {
        const outcome = commitIsMerged(root, "feature", "main");
        if (scenario === "large history") {
          await expect(outcome).resolves.toBe(true);
          expect(historyBytes).toBe(historyChunks * historyChunk.length);
          expect(children.map(({ child }) => child.exitCode)).toEqual([
            0, 0, 0, 0,
          ]);
          return;
        }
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
          scenario === "producer failure" ? [0, 0, 1, 0] : [0, 0, 0, 1],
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
