import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, realpath, rmdir } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { TextDecoder, promisify } from "node:util";
import { planJunctions, prepareJunctions } from "./checkout-junctions.js";
import { type RemovalSource, captureRemoval } from "./removal-continuation.js";
import {
  protectPendingRemoval,
  readOwner,
  retireRemoval,
  saveOwner,
  withRetirement,
} from "./removal-owner.js";

const execFileAsync = promisify(execFile);
const localInspection = new AsyncLocalStorage<boolean>();

/** Scope implicit-fetch suppression to one cleanup invocation and its shared helpers. */
export function withoutLazyFetch<T>(operation: () => Promise<T>): Promise<T> {
  return localInspection.run(true, operation);
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface WorktreeRecord {
  path: string;
  realPath: string;
  branch: string;
  locked: boolean;
  lockedReason: string;
  prunable: boolean;
  head?: string;
  physicalIdentity?: string;
}

export async function git(
  args: readonly string[],
  cwd: string,
  allowExitCodes: readonly number[] = [0],
  onChild?: (pid: number) => Promise<void>,
): Promise<ExecResult> {
  try {
    const launched = execFileAsync(
      "git",
      [
        ...(localInspection.getStore() ? ["--no-lazy-fetch"] : []),
        "-C",
        cwd,
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    if (onChild && launched.child?.pid) {
      void launched.catch(() => {});
      try {
        await onChild(launched.child.pid);
      } catch (error) {
        await launched.catch(() => {});
        throw error;
      }
    }
    const { stdout, stderr } = await launched;
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const error = err as NodeJS.ErrnoException & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    const exitCode =
      typeof error.code === "number" ? error.code : Number(error.code ?? 1);
    const result = {
      exitCode: Number.isFinite(exitCode) ? exitCode : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? error.message,
    };
    if (allowExitCodes.includes(result.exitCode)) {
      return result;
    }
    throw new Error(result.stderr.trim() || error.message);
  }
}

export async function canonicalPath(
  targetPath: string,
): Promise<string | null> {
  if (targetPath.length === 0) {
    return null;
  }
  try {
    const stat = await lstat(targetPath);
    if (!stat.isDirectory()) {
      return null;
    }
    return await realpath(targetPath);
  } catch {
    return null;
  }
}

export async function requireCanonicalDirectory(
  targetPath: string,
  label: string,
): Promise<string> {
  const resolved = await canonicalPath(targetPath);
  if (resolved === null) {
    throw new CleanupUsageError(
      `${label} does not resolve to a directory: ${targetPath}`,
    );
  }
  return resolved;
}

export async function isInsideWorktree(cwd: string): Promise<boolean> {
  const result = await git(
    ["rev-parse", "--is-inside-work-tree"],
    cwd,
    [0, 128],
  );
  return result.exitCode === 0 && result.stdout.trim() === "true";
}

export async function isBareRepository(cwd: string): Promise<boolean> {
  const result = await git(
    ["rev-parse", "--is-bare-repository"],
    cwd,
    [0, 128],
  );
  return result.exitCode !== 0 || result.stdout.trim() === "true";
}

export async function showTopLevel(cwd: string): Promise<string> {
  return stripGitLineEnding(
    (await git(["rev-parse", "--show-toplevel"], cwd)).stdout,
  );
}

export async function currentBranch(cwd: string): Promise<string> {
  const result = await git(
    ["symbolic-ref", "--quiet", "--short", "HEAD"],
    cwd,
    [0, 1],
  );
  return result.exitCode === 0 ? result.stdout.trim() : "";
}

export async function collectWorktrees(
  cwd: string,
  includeUnavailable = false,
  snapshot: boolean | string = false,
  registrationsOnly = false,
): Promise<WorktreeRecord[]> {
  const result = await git(["worktree", "list", "--porcelain", "-z"], cwd);
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | null = null;

  async function append(): Promise<void> {
    if (current === null) {
      return;
    }
    if (current.prunable || registrationsOnly) {
      records.push(current);
    } else {
      const real = await canonicalPath(current.path);
      if (real !== null) {
        records.push({
          ...current,
          realPath: real,
          ...(snapshot === true || snapshot === real
            ? { physicalIdentity: await checkoutRegistration(real) }
            : {}),
        });
      } else if (includeUnavailable) {
        records.push(current);
      }
    }
    current = null;
  }

  for (const field of result.stdout.split("\0")) {
    if (field.length === 0) {
      continue;
    }
    if (field.startsWith("worktree ")) {
      await append();
      const worktreePath = field.slice("worktree ".length);
      current = {
        path: worktreePath,
        realPath: worktreePath,
        branch: "",
        locked: false,
        lockedReason: "",
        prunable: false,
      };
    } else if (current !== null && field.startsWith("HEAD ")) {
      current.head = field.slice(5);
    } else if (current !== null && field.startsWith("branch refs/heads/")) {
      current.branch = field.slice("branch refs/heads/".length);
    } else if (current !== null && field.startsWith("locked")) {
      current.locked = true;
      current.lockedReason = field.slice("locked".length).trimStart();
    } else if (current !== null && field.startsWith("prunable")) {
      current.prunable = true;
    }
  }
  await append();
  return records;
}

export async function worktreeStatus(worktreePath: string): Promise<string> {
  return (
    await git(
      [
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "--untracked-files=normal",
        "--ignore-submodules=none",
      ],
      worktreePath,
    )
  ).stdout.trim();
}

export async function resolveDefaultBranch(
  cwd: string,
): Promise<string | null> {
  const symbolicRef = await git(
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    cwd,
    [0, 1],
  );
  const symbolicBranch = symbolicRef.stdout.trim();
  if (symbolicBranch.length > 0) {
    return symbolicBranch.replace(/^origin\//u, "");
  }
  for (const fallback of ["main", "master"]) {
    const result = await git(
      ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${fallback}`],
      cwd,
      [0, 1],
    );
    if (result.exitCode === 0) {
      return fallback;
    }
  }
  return null;
}

export async function localBranches(cwd: string): Promise<string[]> {
  const result = await git(
    ["for-each-ref", "--format=%(refname)", "refs/heads"],
    cwd,
  );
  return result.stdout.split(/\r?\n/u).filter(Boolean);
}

export async function showRefExists(
  cwd: string,
  ref: string,
): Promise<boolean> {
  return (
    (await git(["show-ref", "--verify", "--quiet", ref], cwd, [0, 1]))
      .exitCode === 0
  );
}

export async function revParse(cwd: string, rev: string): Promise<string> {
  return (await git(["rev-parse", rev], cwd)).stdout.trim();
}

export async function validateBranchName(value: string): Promise<boolean> {
  if (
    value.length === 0 ||
    value.startsWith("-") ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return false;
  }
  return (
    execFileSyncStatus("git", ["check-ref-format", "--branch", value]) === 0
  );
}

export function validateSha(value: string): boolean {
  return /^[0-9a-f]{40}$/u.test(value);
}

export async function normalizeRemoteUrl(value: string): Promise<string> {
  let remoteUrl = value;
  if (remoteUrl.startsWith("git@github.com:")) {
    remoteUrl = `https://github.com/${remoteUrl.slice("git@github.com:".length)}`;
  } else if (remoteUrl.startsWith("ssh://git@github.com/")) {
    remoteUrl = `https://github.com/${remoteUrl.slice("ssh://git@github.com/".length)}`;
  } else if (remoteUrl.startsWith("file://")) {
    remoteUrl = remoteUrl.slice("file://".length);
  }

  if (path.isAbsolute(remoteUrl)) {
    const resolved = await canonicalPath(remoteUrl);
    if (resolved !== null) {
      return resolved;
    }
  }

  return remoteUrl.replace(/\/$/u, "").replace(/\.git$/u, "");
}

export function countStatusLines(status: string): number {
  return status.length === 0 ? 0 : status.split(/\r?\n/u).length;
}

export function stripGitLineEnding(value: string): string {
  return value.replace(/\r?\n$/u, "");
}

export function lineOutput(
  fields: Array<[string, string | number | boolean]>,
): string {
  return `${fields.map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

export class CleanupUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CleanupUsageError";
  }
}

function execFileSyncStatus(command: string, args: readonly string[]): number {
  const child = spawnSync(command, [...args], {
    shell: false,
    windowsHide: true,
  });
  return child.status ?? 1;
}

/** Nested repositories need their own custody checks; superproject status can ignore them. */
export interface NestedRepositoryFact {
  path: string;
  kind: "submodule" | "embedded" | "junction";
  gitDir: string;
  commonDir: string;
  reason: string;
}

export async function inspectNestedRepositories(
  worktree: string,
  disposable?: readonly string[],
): Promise<NestedRepositoryFact[]> {
  if (disposable) {
    try {
      const links = await planJunctions(
        worktree,
        validateDisposableDirectories(disposable),
      );
      if (links.length)
        requireJunctionCustody(await checkoutRegistration(worktree));
    } catch (error) {
      return [
        {
          path: worktree,
          kind: "junction",
          gitDir: "",
          commonDir: "",
          reason: String(error).replace(/[\r\n]+/gu, " "),
        },
      ];
    }
  }
  const facts: NestedRepositoryFact[] = [];
  const worktreeGitDir = await realpath(
    (await git(["rev-parse", "--absolute-git-dir"], worktree)).stdout.trim(),
  );
  const privateModules = path.join(worktreeGitDir, "modules");

  async function gitlinks(repo: string): Promise<Set<string>> {
    const entries = (await git(["ls-files", "--stage", "-z"], repo)).stdout;
    return new Set(
      entries
        .split("\0")
        .filter((entry) => entry.startsWith("160000 "))
        .map((entry) =>
          path.resolve(repo, entry.slice(entry.indexOf("\t") + 1)),
        ),
    );
  }

  async function visit(directory: string, links: Set<string>): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git" || !entry.isDirectory()) continue;
      const child = path.join(directory, entry.name);
      let markerExists = false;
      try {
        await lstat(path.join(child, ".git"));
        markerExists = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      if (!markerExists) {
        // Bare embedded repositories have no .git marker but still carry local Git custody.
        try {
          await lstat(path.join(child, "HEAD"));
          markerExists =
            (await canonicalPath(path.join(child, "objects"))) !== null;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
      if (!markerExists) {
        await visit(child, links);
        continue;
      }
      const kind = links.has(child) ? "submodule" : "embedded";
      let gitDir = "";
      let commonDir = "";
      let reason = "embedded-repository";
      try {
        gitDir = await realpath(
          (await git(["rev-parse", "--absolute-git-dir"], child)).stdout.trim(),
        );
        commonDir = await realpath(
          path.resolve(
            child,
            (await git(["rev-parse", "--git-common-dir"], child)).stdout.trim(),
          ),
        );
        if (kind === "submodule") {
          const relative = path.relative(privateModules, gitDir);
          // Only checkout-private administration may be removed. Never deinit: config is shared.
          if (
            relative.startsWith(`..${path.sep}`) ||
            relative === ".." ||
            path.isAbsolute(relative) ||
            commonDir !== gitDir
          ) {
            reason = "shared-or-external-submodule-git-dir";
          } else if ((await collectWorktrees(child)).length !== 1) {
            reason = "shared-submodule-worktrees";
          } else if (
            (
              await git(
                [
                  "--no-optional-locks",
                  "status",
                  "--porcelain=v1",
                  "--untracked-files=all",
                  "--ignored",
                  "--ignore-submodules=none",
                ],
                child,
              )
            ).stdout.trim()
          ) {
            reason = "dirty-or-untracked-submodule";
          } else {
            // Include refs, detached HEAD and reflogs, so a clean checkout cannot hide unpublished work.
            const localOnly = (
              await git(
                ["rev-list", "--all", "--reflog", "HEAD", "--not", "--remotes"],
                child,
              )
            ).stdout.trim();
            reason = localOnly
              ? "submodule-local-only-work"
              : "clean-initialized-submodule";
          }
        }
      } catch {
        reason = "nested-repository-inspection-failed";
      }
      facts.push({ path: child, kind, gitDir, commonDir, reason });
      // Do not follow an embedded repository's policy; it remains an unconditional blocker.
      if (kind === "submodule" && gitDir)
        await visit(child, await gitlinks(child));
    }
  }
  await visit(worktree, await gitlinks(worktree));
  // Deinitialized checkouts can still own cached refs/reflogs beneath their administration.
  // No working-tree marker means their custody cannot be established by the checks above.
  async function inspectCached(directory: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    const names = new Set(entries.map((entry) => entry.name));
    if (names.has("HEAD") && names.has("config")) {
      const actual = await realpath(directory);
      if (!facts.some((fact) => fact.gitDir === actual)) {
        facts.push({
          path: actual,
          kind: "submodule",
          gitDir: actual,
          commonDir: actual,
          reason: "uninitialized-submodule-administration",
        });
      }
      await inspectCached(path.join(directory, "modules"));
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory())
        await inspectCached(path.join(directory, entry.name));
    }
  }
  await inspectCached(privateModules);
  return facts;
}

export function nestedRepositoryBlocker(facts: NestedRepositoryFact[]): string {
  const blocked = facts.find(
    (fact) => fact.reason !== "clean-initialized-submodule",
  );
  return blocked ? `${blocked.reason}:${blocked.path}` : "";
}

/** Designation is explicit; ignoring a file does not make it disposable. */
export function validateDisposableDirectories(
  values: readonly string[],
): string[] {
  for (const value of values) {
    if (
      !value ||
      value.includes("\\") ||
      /[\r\n\0]/u.test(value) ||
      path.posix.isAbsolute(value) ||
      value
        .split("/")
        .some(
          (part) => !part || part === "." || part === ".." || part === ".git",
        )
    ) {
      throw new CleanupUsageError(
        "disposable directory must be a safe relative directory",
      );
    }
  }
  return [...new Set([".ephemeral", ...values])];
}

/** Exact ignored leaves may be designated without authorizing their siblings. */
export function validateDisposableFiles(values: readonly string[]): string[] {
  validateDisposableDirectories(values);
  return [...new Set(values)];
}

function requireJunctionCustody(identity: string) {
  if (process.env.DEVCANON_CLEANUP_CUSTODY !== identity)
    throw Error(
      `junctions require exclusive custody: confirm DEVCANON_CLEANUP_CUSTODY=${identity}`,
    );
}

export async function ignoredContentBlocker(
  worktree: string,
  disposableDirectories: readonly string[] = [],
  disposableFiles: readonly string[] = [],
): Promise<string> {
  const directories = validateDisposableDirectories(disposableDirectories);
  const files = new Set(validateDisposableFiles(disposableFiles));
  let blocker = "";
  const checkedDirectories = new Set<string>();
  const inspect = async (file: string): Promise<void> => {
    if (blocker || !file) return;
    const directory = directories.find((candidate) =>
      file.startsWith(`${candidate}/`),
    );
    if (!directory && files.has(file)) {
      let current = worktree;
      const parts = file.split("/");
      for (const [index, part] of parts.entries()) {
        current = path.join(current, part);
        const stat = await lstat(current);
        if (
          stat.isSymbolicLink() ||
          (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())
        ) {
          blocker = `unsafe-disposable-file:${file}`;
          return;
        }
      }
      return;
    }
    if (!directory) {
      blocker = `ignored-content:${file}`;
      return;
    }
    if (checkedDirectories.has(directory)) return;
    // A designated directory must be a physical directory within this checkout.
    let current = worktree;
    for (const part of directory.split("/")) {
      current = path.join(current, part);
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        blocker = `unsafe-disposable-directory:${directory}`;
        return;
      }
    }
    checkedDirectories.add(directory);
  };

  // Enumerate leaves without buffering the complete inventory. Keep draining
  // after finding a blocker so a later subprocess failure cannot look successful.
  const child = spawn(
    "git",
    [
      ...(localInspection.getStore() ? ["--no-lazy-fetch"] : []),
      "-C",
      worktree,
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
    ],
    {
      cwd: worktree,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let failure: Error | undefined;
  let diagnostic = "";
  let diagnosticBytes = 0;
  const fail = (error: Error) => {
    failure ??= error;
    child.kill("SIGKILL");
  };
  const completion = new Promise<void>((resolve) => {
    child.on("error", fail);
    child.on("close", (code, signal) => {
      if (code !== 0)
        failure ??= new Error(`git exited with ${signal ?? code}`);
      resolve();
    });
  });
  child.stderr.on("error", fail);
  child.stderr.on("data", (chunk: Buffer) => {
    diagnosticBytes += chunk.length;
    if (diagnosticBytes > 64 * 1024) {
      fail(new Error("ignored-file inspection diagnostics exceeded limit"));
    } else diagnostic += chunk.toString("utf8");
  });
  // Reject malformed bytes instead of aliasing distinct POSIX filenames to U+FFFD.
  // Preserve a leading BOM: it is part of a pathname, not a text-file marker.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let pending = "";
  try {
    for await (const chunk of child.stdout) {
      const data = pending + decoder.decode(chunk, { stream: true });
      let start = 0;
      let end = data.indexOf("\0");
      while (end !== -1) {
        await inspect(data.slice(start, end));
        start = end + 1;
        end = data.indexOf("\0", start);
      }
      pending = data.slice(start);
      // Bound malformed unterminated records as well as aggregate memory.
      if (pending.length > 1024 * 1024)
        throw new Error("ignored-file inspection path exceeded limit");
    }
    pending += decoder.decode();
    if (pending) throw new Error("unterminated ignored-file inspection path");
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)));
  }
  await completion;
  if (failure)
    throw new Error(
      `ignored-file inspection failed: ${diagnostic.trim() || failure.message}`,
    );
  return blocker;
}

/** Read-only ancestry or squash-patch equivalence; never writes synthetic objects. */
export async function commitIsMerged(
  repo: string,
  commit: string,
  base: string,
): Promise<boolean> {
  if (
    (await git(["merge-base", "--is-ancestor", commit, base], repo, [0, 1]))
      .exitCode === 0
  )
    return true;
  const mergeBase = (
    await git(["merge-base", base, commit], repo, [0, 1])
  ).stdout.trim();
  if (!mergeBase) return false;
  const rawPatchOptions = [
    "--binary",
    "--no-textconv",
    "--no-ext-diff",
    "--ignore-submodules=none",
    "--submodule=short",
  ];
  const expected = await streamedPatchId(repo, [
    "diff",
    ...rawPatchOptions,
    mergeBase,
    commit,
  ]);
  if (!expected) return false;
  return Boolean(
    await streamedPatchId(
      repo,
      [
        "log",
        "--no-merges",
        "--format=%H",
        ...rawPatchOptions,
        "-p",
        `${mergeBase}..${base}`,
      ],
      expected,
    ),
  );
}

/** Drain complete raw patches with backpressure; accept only successful inspections. */
async function streamedPatchId(
  repo: string,
  args: readonly string[],
  expected?: string,
): Promise<string> {
  const children: ReturnType<typeof spawn>[] = [];
  const completions: Promise<void>[] = [];
  let failure: Error | undefined;
  let diagnostic = "";
  let pending = "";
  let found = "";
  const fail = (error: Error) => {
    failure ??= error;
    for (const child of children) child.kill("SIGKILL");
  };
  const start = (command: readonly string[]) => {
    const child = spawn(
      "git",
      [
        ...(localInspection.getStore() ? ["--no-lazy-fetch"] : []),
        "-C",
        repo,
        ...command,
      ],
      { cwd: repo, shell: false, windowsHide: true, stdio: "pipe" },
    );
    children.push(child);
    completions.push(
      new Promise<void>((resolve) => {
        child.on("error", fail);
        child.on("close", (code) => {
          if (code !== 0)
            fail(new Error("patch equivalence inspection failed"));
          resolve();
        });
      }),
    );
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on("error", fail);
    }
    child.stderr.on("data", (chunk: Buffer) => {
      if (diagnostic.length + chunk.length > 64 * 1024) {
        fail(new Error("patch equivalence diagnostics exceeded limit"));
      } else diagnostic += chunk.toString("utf8");
    });
    return child;
  };
  const consumeLine = (line: string) => {
    const id = line.split(/\s/u)[0];
    if (/^[a-f0-9]{40,64}$/u.test(id) && (!expected || id === expected)) {
      found ||= id;
    }
  };
  let transfer: Promise<void> | undefined;
  try {
    const producer = start(args);
    producer.stdin.end();
    const consumer = start(["patch-id", "--stable"]);
    consumer.stdout.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        consumeLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf("\n");
      }
      if (pending.length > 256) fail(new Error("invalid patch-id output"));
    });
    transfer = pipeline(producer.stdout, consumer.stdin).catch(fail);
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)));
  }
  await Promise.all(completions);
  await transfer;
  if (failure)
    throw new Error(
      `patch equivalence inspection failed: ${diagnostic.trim() || failure.message}`,
    );
  if (pending) consumeLine(pending);
  return found;
}

export async function checkoutRegistration(target: string): Promise<string> {
  const admin = stripGitLineEnding(
    (await git(["rev-parse", "--absolute-git-dir"], target)).stdout,
  );
  return physicalRegistration(target, admin);
}

export async function physicalRegistration(
  target: string,
  admin: string,
): Promise<string> {
  const [tree, registration] = await Promise.all([
    lstat(target, { bigint: true }),
    lstat(admin, { bigint: true }),
  ]);
  return [tree.dev, tree.ino, registration.dev, registration.ino].join(":");
}

/** Called only for an authorized ordinary linked checkout, never a host lifecycle bypass. */
export async function removeLinkedWorktree(
  primary: string,
  target: string,
  allowDirty = false,
  disposableDirectories: readonly string[] = [],
  expected?: {
    head: string;
    branch: string;
    registration?: string;
  },
  disposableFiles: readonly string[] = [],
  source: RemovalSource = "checkout",
  review?: { binding: string; finalize: () => Promise<void> },
): Promise<void> {
  const registration =
    expected?.registration ?? (await checkoutRegistration(target));
  return withCleanupLock(
    primary,
    async () => {
      const records = await collectWorktrees(primary, true, true);
      const canonicalTarget = await requireCanonicalDirectory(
        target,
        "cleanup target",
      );
      const record = records.find(
        (entry) => entry.realPath === canonicalTarget,
      );
      if (
        !record ||
        record === records[0] ||
        record.locked ||
        record.prunable ||
        !record.physicalIdentity
      ) {
        throw new Error(`protected or unregistered worktree: ${target}`);
      }
      if (
        expected &&
        (record.branch !== expected.branch ||
          (await revParse(canonicalTarget, "HEAD")) !== expected.head)
      ) {
        throw new Error("worktree identity changed before removal");
      }
      const nested = await inspectNestedRepositories(
        canonicalTarget,
        disposableDirectories,
      );
      const blocker = nestedRepositoryBlocker(nested);
      if (blocker) throw new Error(blocker);
      const ignoredBlocker = await ignoredContentBlocker(
        canonicalTarget,
        disposableDirectories,
        disposableFiles,
      );
      if (ignoredBlocker) throw new Error(ignoredBlocker);
      // Force is needed by Git for initialized submodules even when all nested work is clean.
      // It must not bypass the ordinary dirty-worktree authorization.
      if ((await worktreeStatus(canonicalTarget)) && !allowDirty) {
        throw new Error(
          `linked worktree became dirty before removal: ${target}`,
        );
      }
      if ((await checkoutRegistration(canonicalTarget)) !== registration)
        throw Error("worktree registration changed before removal");
      await removeVerifiedCheckout(
        primary,
        record,
        records,
        allowDirty || nested.length > 0,
        validateDisposableDirectories(disposableDirectories),
        source,
        disposableFiles,
        allowDirty,
        review?.binding,
        review?.finalize,
      );
    },
    { preservePending: source === "workspace" || source === "pr-merge" },
  );
}

/** Caller holds the common cleanup lock and has verified authority and content. */
export async function removeVerifiedCheckout(
  primary: string,
  record: WorktreeRecord,
  records: WorktreeRecord[],
  force: boolean,
  directories: readonly string[] = [],
  source: RemovalSource = "review",
  files: readonly string[] = [],
  dirtyApproved = force,
  binding?: string,
  finalize?: () => Promise<void>,
) {
  const canonicalTarget = record.realPath;
  if (
    record === records[0] ||
    !records.includes(record) ||
    record.locked ||
    record.prunable ||
    !record.physicalIdentity ||
    (await checkoutRegistration(canonicalTarget)) !== record.physicalIdentity
  )
    throw Error("protected or changed worktree");
  const links = await planJunctions(canonicalTarget, directories);
  if (links.length) requireJunctionCustody(record.physicalIdentity);
  // A second process can observe a detached ref before verification finishes.
  // Keep a branch-local hold across failed verification and process death.
  const hold = record.branch
    ? await branchHold(primary, record.branch, true)
    : "";
  if (hold) await mkdir(hold);
  let proof: Awaited<ReturnType<typeof captureRemoval>>;
  try {
    proof = await captureRemoval(
      primary,
      record,
      records,
      hold,
      directories,
      source,
      async () => {
        if (
          (await checkoutRegistration(canonicalTarget)) !==
          record.physicalIdentity
        )
          throw Error("worktree registration changed before capture");
        if (source !== "review" && source !== "rollback") {
          const refusal = await ignoredContentBlocker(
            canonicalTarget,
            directories,
            files,
          );
          if (refusal) throw Error(refusal);
        }
        if (!dirtyApproved && (await worktreeStatus(canonicalTarget)))
          throw Error("dirty worktree before first mutation");
      },
      binding,
    );
  } catch (error) {
    if (hold) await rmdir(hold);
    throw error;
  }
  try {
    if (
      (await checkoutRegistration(canonicalTarget)) !== record.physicalIdentity
    )
      throw Error("worktree registration changed");

    if (process.platform === "win32") {
      let prepared = false;
      try {
        await prepareJunctions(canonicalTarget, links);
        prepared = true;
        if (
          (await planJunctions(canonicalTarget, directories)).length ||
          (await checkoutRegistration(canonicalTarget)) !==
            record.physicalIdentity
        )
          throw Error(
            "unexpected links or changed checkout after junction preparation",
          );
      } catch (e) {
        throw Error(
          `${prepared ? `removed=${links.length} pending=unknown ` : ""}${String(e)}; checkout retained, branch hold=${hold || "none"}`,
        );
      }
    }
    await saveOwner(proof.anchor, {
      ...(await readOwner(proof.anchor, proof.id)),
      launching: true,
    });
    const removal = await git(
      ["worktree", "remove", ...(force ? ["--force"] : []), canonicalTarget],
      primary,
      [0, 1, 2, 128, 255],
      async (childPid) =>
        saveOwner(proof.anchor, {
          ...(await readOwner(proof.anchor, proof.id)),
          childPid,
          launching: false,
        }),
    ).catch((error: Error) => ({ exitCode: -1, stderr: error.message }));
    await verifyRemoval(primary, record, records, removal);
    if ((await observePath(proof.admin)) !== "absent")
      throw Error(
        "original administrative directory remains or is inaccessible",
      );
    await finalize?.();
    await retireRemoval(proof, hold);
  } catch (error) {
    const owner = await readOwner(proof.anchor, proof.id);
    const directory = await observePath(canonicalTarget);
    const registration = await collectWorktrees(
      primary,
      true,
      false,
      true,
    ).then(
      (rows) =>
        rows.some((r) => path.resolve(r.path) === canonicalTarget)
          ? "present"
          : "absent",
      () => "unknown",
    );
    await saveOwner(proof.anchor, {
      ...owner,
      failure: String(error).slice(0, 2048),
    });
    throw Error(
      `${String(error)}; directory=${directory} registration=${registration}; unfinished checkout=${canonicalTarget} --resume-removal ${proof.id} ${hold ? `Reconcile branch hold ${hold} before retry` : ""}`,
    );
  }
}

export async function commonDirectory(repo: string) {
  const common = stripGitLineEnding(
    (
      await git(
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        repo,
      )
    ).stdout,
  );
  if (!path.isAbsolute(common))
    throw Error("missing absolute Git common directory");
  return realpath(common);
}
export async function branchHold(
  repo: string,
  branch: string,
  requireExact = false,
) {
  const ref = `refs/heads/${branch}`;
  if (
    (requireExact || (await showRefExists(repo, ref))) &&
    !(await localBranches(repo)).includes(ref)
  )
    throw Error(`noncanonical branch spelling: ${ref}`);

  return path.join(
    await commonDirectory(repo),
    `devcanon-pending-${createHash("sha256").update(branch).digest("hex")}`,
  );
}
export async function protectBranchAliases(repo: string, branch: string) {
  const refs = await localBranches(repo);
  for (const entry of await collectWorktrees(repo, true)) {
    if (!entry.branch || entry.branch === branch) continue;
    const candidate = `refs/heads/${entry.branch}`;
    if (
      !refs.includes(candidate) &&
      entry.branch.normalize("NFC").toUpperCase() ===
        branch.normalize("NFC").toUpperCase() &&
      (await showRefExists(repo, candidate))
    )
      throw Error("branch in use through noncanonical spelling");
  }
}
/** All linked checkouts share this directory. Never steal a lock by age. */
export async function withCleanupLock<T>(
  repo: string,
  run: () => Promise<T>,
  options: { waitMs?: number; branch?: string; preservePending?: boolean } = {},
): Promise<T> {
  return withRetirement(async () => {
    const lock = path.join(
      await commonDirectory(repo),
      "devcanon-cleanup.lock",
    );
    const waitMs = options.waitMs ?? 15000;
    const deadline = performance.now() + waitMs;
    for (;;) {
      try {
        await mkdir(lock);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (performance.now() >= deadline)
          throw Error(
            `cleanup busy: ${lock}. Reconcile outstanding effects and verify inactivity before retry`,
          );
        await delay(50);
      }
    }
    const result = await Promise.resolve()
      .then(async () => {
        if (options.preservePending)
          await protectPendingRemoval(path.dirname(lock));
        if (options.branch) {
          const hold = await branchHold(repo, options.branch);
          await protectBranchAliases(repo, options.branch);
          if ((await observePath(hold)) !== "absent")
            throw Error(`Reconcile branch hold ${hold} before retry`);
        }
        return run();
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
    try {
      await rmdir(lock);
    } catch (error) {
      throw Error(
        `${result.ok ? "" : String(result.error)} cannot release ${lock}: ${error}. Reconcile before retry`,
      );
    }
    if (!result.ok) throw result.error;
    return result.value;
  });
}

export async function observePath(target: string): Promise<string> {
  try {
    await lstat(target);
    return "present";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "absent" : `unknown(${code ?? "unreadable"})`;
  }
}

export async function verifyRemoval(
  primary: string,
  record: WorktreeRecord,
  records: WorktreeRecord[],
  removal: Pick<ExecResult, "exitCode" | "stderr">,
): Promise<void> {
  const directory = await observePath(record.path);
  const errors: string[] = [];
  if (removal.exitCode !== 0)
    errors.push(`(exit code ${removal.exitCode}) ${removal.stderr.trimEnd()}`);
  let registration = "unknown";
  try {
    const remaining = await collectWorktrees(primary, true);
    registration = remaining.some(
      (entry) =>
        entry.path === record.path || entry.realPath === record.realPath,
    )
      ? "present"
      : "absent";
    for (const addition of remaining.filter(
      (entry) => !records.some((old) => old.path === entry.path),
    )) {
      errors.push(`unexpected registration during removal: ${addition.path}`);
    }
    for (const unrelated of records.filter(
      (entry) => entry !== record && !entry.prunable,
    )) {
      if (
        !remaining.some(
          (entry) =>
            entry.path === unrelated.path &&
            entry.head === unrelated.head &&
            entry.lockedReason === unrelated.lockedReason &&
            entry.realPath === unrelated.realPath &&
            entry.branch === unrelated.branch &&
            entry.locked === unrelated.locked &&
            !entry.prunable,
        ) ||
        (unrelated.physicalIdentity &&
          (await checkoutRegistration(unrelated.realPath)) !==
            unrelated.physicalIdentity)
      ) {
        errors.push(
          `unrelated worktree changed during removal: ${unrelated.path}`,
        );
      }
    }
  } catch (error) {
    errors.push(String(error));
  }
  if (
    removal.exitCode !== 0 &&
    errors.length === 1 &&
    directory === "absent" &&
    registration === "absent"
  ) {
    process.emitWarning(
      `checkout and registration verified absent despite Git failure: ${errors[0]}`,
    );
    return;
  }
  if (errors.length || directory !== "absent" || registration !== "absent") {
    throw Error(
      `worktree removal not verified: ${record.path} directory=${directory} registration=${registration} ${errors.join(" ")} Reconcile effects before retry`,
    );
  }
}
