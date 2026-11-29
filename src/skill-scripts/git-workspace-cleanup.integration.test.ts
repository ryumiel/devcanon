import { execFile } from "node:child_process";
import { access, copyFile, mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDir, createTempDir } from "../__test-helpers__/fixtures.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = process.platform === "win32" ? 30_000 : 10_000;
const TEST_OPTIONS = { timeout: TEST_TIMEOUT };

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function runCommand(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(command, args, {
    cwd,
    env: {
      ...process.env,
      ...env,
    },
  });
}

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await runCommand("git", args, cwd);
  return stdout.trim();
}

async function runScript(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const scriptPath = path.join(
    process.cwd(),
    "skills",
    "git-workspace-cleanup",
    "scripts",
    "git-workspace-cleanup.sh",
  );

  try {
    const { stdout, stderr } = await runCommand(
      "bash",
      [scriptPath, ...args],
      cwd,
      env,
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof execError.code === "number" ? execError.code : 1,
      stdout: execError.stdout ?? "",
      stderr: execError.stderr ?? "",
    };
  }
}

function parseKeyValueOutput(stdout: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const line of stdout.trim().split(/\r?\n/u)) {
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator === -1) continue;
    result[line.slice(0, separator)] = line.slice(separator + 1);
  }

  return result;
}

function normalizeGitPath(value: string): string {
  return value.replace(/\\/gu, "/");
}

function expectNormalizedOutputToContain(
  stdout: string,
  expected: string,
): void {
  expect(normalizeGitPath(stdout)).toContain(normalizeGitPath(expected));
}

async function createOriginRepo(rootDir: string): Promise<string> {
  const originDir = path.join(rootDir, "origin.git");
  const primaryDir = path.join(rootDir, "Primary Repo With Spaces");

  await mkdir(rootDir, { recursive: true });
  await runGit(["init", "--bare", "--initial-branch=main", originDir], rootDir);
  await runGit(["clone", originDir, primaryDir], rootDir);
  await runGit(["config", "user.name", "Test User"], primaryDir);
  await runGit(["config", "user.email", "test@example.com"], primaryDir);
  await writeFile(path.join(primaryDir, "README.md"), "# temp repo\n", "utf-8");
  await runGit(["add", "README.md"], primaryDir);
  await runGit(["commit", "-m", "chore: initial commit"], primaryDir);
  await runGit(["push", "-u", "origin", "main"], primaryDir);
  await runGit(["remote", "set-head", "origin", "--auto"], primaryDir);

  return primaryDir;
}

async function listBranches(cwd: string): Promise<string[]> {
  const branches = await runGit(["branch", "--format=%(refname:short)"], cwd);
  return branches.split(/\r?\n/u).filter(Boolean);
}

describe("git-workspace-cleanup skill helper", TEST_OPTIONS, () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => cleanupTempDir(dir)));
    tempDirs.length = 0;
  });

  it("forwards targeted cleanup arguments and the runtime error through the adapter", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const result = await runScript(
      [
        "--repo",
        path.join(rootDir, "not a repo"),
        "--branch-only",
        "--branch",
        "feature/selected",
      ],
      rootDir,
    );

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(
      "ERROR=targeted cleanup requires --repo and complete explicit target inputs, without force or retention overrides",
    );
  });

  it("fails before dispatch when the sibling passive runtime is missing", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const adapterPath = path.join(
      rootDir,
      "skills",
      "git-workspace-cleanup",
      "scripts",
      "git-workspace-cleanup.sh",
    );
    await mkdir(path.dirname(adapterPath), { recursive: true });
    await copyFile(
      path.join(
        process.cwd(),
        "skills",
        "git-workspace-cleanup",
        "scripts",
        "git-workspace-cleanup.sh",
      ),
      adapterPath,
    );

    const result = await runCommand(
      "bash",
      [adapterPath, "--dry-run"],
      rootDir,
    ).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (
        error: NodeJS.ErrnoException & {
          code?: number;
          stdout?: string;
          stderr?: string;
        },
      ) => ({
        code: typeof error.code === "number" ? error.code : 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
      }),
    );

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("devcanon-runtime");
    expect(result.stderr).toContain("sibling");
    expect(result.stderr).toContain("devcanon render");
    expect(result.stderr).toContain("devcanon sync");
    expect(result.stderr).toContain("DEVCANON_RUNTIME_DIR");
  });

  it("reports the active passive runtime override when it cannot dispatch", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const missingRuntimeDir = path.join(rootDir, "missing runtime");

    const result = await runScript(["--dry-run"], rootDir, {
      DEVCANON_RUNTIME_DIR: missingRuntimeDir,
    });

    expect(result.code).not.toBe(0);
    expectNormalizedOutputToContain(result.stderr, missingRuntimeDir);
    expect(result.stderr).toContain("missing or not executable");
    expect(result.stderr).toContain("Correct or unset DEVCANON_RUNTIME_DIR");
    expect(result.stderr).not.toContain("expected sibling");
  });

  it("uses the explicit repo target instead of the current working directory", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);

    const result = await runScript(
      ["--repo", primaryDir, "--dry-run"],
      rootDir,
    );
    const output = parseKeyValueOutput(result.stdout);

    expect(result.code).toBe(0);
    expect(normalizeGitPath(output.PRIMARY_WORKTREE)).toBe(
      normalizeGitPath(await realpath(primaryDir)),
    );
  });

  it("removes a linked default-branch worktree before checking out the primary default branch", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);
    const linkedMainDir = path.join(rootDir, "linked main");

    await runGit(["checkout", "-b", "feature/local-only"], primaryDir);
    await writeFile(path.join(primaryDir, "local.txt"), "local\n", "utf-8");
    await runGit(["add", "local.txt"], primaryDir);
    await runGit(["commit", "-m", "feat: local only"], primaryDir);
    await runGit(["worktree", "add", linkedMainDir, "main"], primaryDir);

    const result = await runScript(
      ["--repo", primaryDir, "--execute", "--force-branches"],
      rootDir,
    );
    const output = parseKeyValueOutput(result.stdout);

    expect(result.code).toBe(0);
    expect(output.STATUS).toBe("ok");
    expect(await pathExists(linkedMainDir)).toBe(false);
    expect(await runGit(["branch", "--show-current"], primaryDir)).toBe("main");
    expect(await listBranches(primaryDir)).toEqual(["main"]);
  });

  it("recreates a missing local default branch from origin during execute", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);

    await runGit(["checkout", "-b", "feature/already-merged"], primaryDir);
    await runGit(["branch", "-D", "main"], primaryDir);

    const result = await runScript(
      ["--repo", primaryDir, "--execute"],
      rootDir,
    );
    const output = parseKeyValueOutput(result.stdout);

    expect(result.code).toBe(0);
    expect(output.STATUS).toBe("ok");
    expect(output.DEFAULT_BRANCH_AHEAD_COMMITS).toBe("0");
    expect(await runGit(["branch", "--show-current"], primaryDir)).toBe("main");
    expect(await listBranches(primaryDir)).toEqual(["main"]);
  });

  it("removes dirty linked worktrees only with the dirty-worktree force flag", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);
    const linkedDir = path.join(rootDir, "dirty linked");

    await runGit(
      ["worktree", "add", "-b", "feature/dirty", linkedDir],
      primaryDir,
    );
    await writeFile(path.join(linkedDir, "dirty.txt"), "dirty\n", "utf-8");

    const blocked = await runScript(
      ["--repo", primaryDir, "--execute"],
      rootDir,
    );
    expect(blocked.code).toBe(1);
    expect(parseKeyValueOutput(blocked.stdout).STATUS).toBe("blocked");
    expect(await pathExists(linkedDir)).toBe(true);

    const forced = await runScript(
      ["--repo", primaryDir, "--execute", "--force-dirty-worktrees"],
      rootDir,
    );
    const output = parseKeyValueOutput(forced.stdout);

    expect(forced.code).toBe(0);
    expect(output.STATUS).toBe("ok");
    expect(await pathExists(linkedDir)).toBe(false);
  });

  it("retains arbitrary ignored files despite a clean Git status", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);
    const linkedDir = path.join(rootDir, "ignored linked");

    await writeFile(path.join(primaryDir, ".gitignore"), "*.cache\n", "utf-8");
    await runGit(["add", ".gitignore"], primaryDir);
    await runGit(["commit", "-m", "chore: ignore cache files"], primaryDir);
    await runGit(["push", "origin", "main"], primaryDir);
    await runGit(
      ["worktree", "add", "-b", "feature/ignored", linkedDir],
      primaryDir,
    );
    await writeFile(path.join(linkedDir, "local.cache"), "cache\n", "utf-8");

    const dryRun = await runScript(
      ["--repo", primaryDir, "--dry-run"],
      rootDir,
    );
    const dryRunOutput = parseKeyValueOutput(dryRun.stdout);

    expect(dryRun.code).toBe(0);
    expect(dryRunOutput.STATUS).toBe("blocked");
    expect(dryRunOutput.DIRTY_WORKTREES).toBe("0");
    expect(await pathExists(linkedDir)).toBe(true);

    const result = await runScript(
      ["--repo", primaryDir, "--execute"],
      rootDir,
    );

    expect(result.code).toBe(1);
    expect(parseKeyValueOutput(result.stdout).STATUS).toBe("blocked");
    expect(await pathExists(linkedDir)).toBe(true);
    expect(result.stdout).toContain("ignored-content:local.cache");
  });

  it("does not block cleanup when the primary worktree has only ignored files", async () => {
    const rootDir = await createTempDir();
    tempDirs.push(rootDir);
    const primaryDir = await createOriginRepo(rootDir);

    await writeFile(path.join(primaryDir, ".gitignore"), "*.cache\n", "utf-8");
    await runGit(["add", ".gitignore"], primaryDir);
    await runGit(["commit", "-m", "chore: ignore cache files"], primaryDir);
    await runGit(["push", "origin", "main"], primaryDir);
    await writeFile(path.join(primaryDir, "local.cache"), "cache\n", "utf-8");

    const result = await runScript(
      ["--repo", primaryDir, "--dry-run"],
      rootDir,
    );
    const output = parseKeyValueOutput(result.stdout);

    expect(result.code).toBe(0);
    expect(output.STATUS).toBe("ok");
    expect(output.DIRTY_WORKTREES).toBe("0");
    expect(result.stdout).not.toContain("DIRTY_WORKTREE=");
  });
});
