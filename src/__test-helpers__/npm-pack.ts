import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const crossSpawn = createRequire(import.meta.url)("cross-spawn") as {
  sync: typeof import("node:child_process").spawnSync;
};

export function isOutsideDirectory(
  directory: string,
  candidate: string,
): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

/** Copy the Git-visible worktree inputs without Git metadata or build outputs. */
export async function copyPackageSource(
  repository: string,
  destination: string,
): Promise<void> {
  const [{ stdout: files }, { stdout: deleted }] = await Promise.all([
    execFileAsync(
      "git",
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "-z",
      ],
      { cwd: repository },
    ),
    execFileAsync("git", ["ls-files", "--deleted", "-z"], { cwd: repository }),
  ]);
  const absent = new Set(deleted.split("\0"));
  await mkdir(destination, { recursive: true });
  const physicalDestination = await realpath(destination);
  const links: Array<{ input: string; target: string; file: string }> = [];
  for (const file of files.split("\0")) {
    if (absent.has(file)) continue;
    const input = path.join(repository, file);
    const target = path.join(physicalDestination, file);
    await mkdir(path.dirname(target), { recursive: true });
    if ((await lstat(input)).isSymbolicLink()) {
      links.push({ input, target, file });
    } else {
      await copyFile(input, target, constants.COPYFILE_EXCL);
    }
  }
  // Create links after all fixture parents and files, then verify their final
  // targets before a caller can run a build or mutate the copy.
  for (const { input, target } of links) {
    await cp(input, target, {
      verbatimSymlinks: true,
      force: false,
      errorOnExist: true,
    });
  }
  for (const { target, file } of links) {
    const resolved = await realpath(target).catch((cause: unknown) => {
      throw new Error(`Unresolved package source symlink: ${file}`, { cause });
    });
    if (isOutsideDirectory(physicalDestination, resolved)) {
      throw new Error(
        `Package source symlink points outside the isolated copy: ${file}`,
      );
    }
  }
}

/** Package fixture setup must support Windows npm/pnpm .cmd shims. */
export async function runPackageManager(
  command: "npm" | "pnpm",
  args: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    timeout?: number;
  },
): Promise<{ stdout: string; stderr: string }> {
  if (process.platform !== "win32") {
    return execFileAsync(command, args, options);
  }
  const result = crossSpawn.sync(command, args, {
    ...options,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(
      new Error(
        `${command} ${args.join(" ")} failed:\n${result.stderr}\n${result.stdout}`,
      ),
      { stdout: result.stdout, stderr: result.stderr },
    );
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

export interface PackedFile {
  path: string;
}

export interface PackedTarball {
  filename: string;
  files: PackedFile[];
}

export function parseNpmPackInventory(
  stdout: string,
  packageName: string,
): PackedTarball {
  const document = parseFinalInventoryDocument(stdout);
  const tarball = Array.isArray(document)
    ? document[0]
    : isRecord(document)
      ? document[packageName]
      : undefined;
  if (
    !isRecord(tarball) ||
    typeof tarball.filename !== "string" ||
    tarball.filename.length === 0 ||
    !Array.isArray(tarball.files) ||
    !tarball.files.every(
      (file) =>
        isRecord(file) && typeof file.path === "string" && file.path.length > 0,
    )
  ) {
    throw new Error(
      `npm pack returned an invalid inventory for ${JSON.stringify(packageName)}. stdout:\n${stdout}`,
    );
  }
  return tarball as unknown as PackedTarball;
}

function parseFinalInventoryDocument(stdout: string): unknown {
  const documentStarts: number[] = [];
  for (let index = 0; index < stdout.length; index += 1) {
    if (
      (index === 0 || stdout[index - 1] === "\n") &&
      (stdout[index] === "[" || stdout[index] === "{")
    ) {
      documentStarts.push(index);
    }
  }
  for (const start of documentStarts.reverse()) {
    try {
      return JSON.parse(stdout.slice(start).trimEnd()) as unknown;
    } catch {
      // Lifecycle output can contain earlier JSON-looking lines; only the final
      // complete npm inventory document is accepted.
    }
  }
  throw new Error(
    `npm pack returned no final JSON inventory. stdout:\n${stdout}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
