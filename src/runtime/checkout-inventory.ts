import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  CleanupUsageError,
  collectWorktrees,
  git,
  isInsideWorktree,
  lineOutput,
  stripGitLineEnding,
  withoutLazyFetch,
} from "./cleanup-git.js";
import type { RuntimeCommandOutcome } from "./command.js";

export async function physicalDirectory(input: string) {
  if (
    !path.isAbsolute(input) ||
    input.split(path.sep).includes("..") ||
    /[\r\n\0]/u.test(input)
  )
    throw new CleanupUsageError("expected an absolute physical directory");
  const absolute = path.resolve(input);
  const root = path.parse(absolute).root;
  if (
    absolute === root ||
    (process.platform === "win32" &&
      (!/^[a-z]:[\\/]/iu.test(input) || input.split(/[\\/]/u).includes("..")))
  )
    throw new CleanupUsageError("unsafe checkout root");
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep)) {
    current = path.join(current, part);
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new CleanupUsageError("linked or non-directory checkout component");
  }
  if ((await realpath(absolute)) !== absolute)
    throw new CleanupUsageError("use the canonical physical directory");
  return absolute;
}

export async function optionalStat(file: string) {
  try {
    return await lstat(file, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function classify(
  directory: string,
  registration: string | undefined,
  namespace: string,
) {
  const stat = await optionalStat(directory);
  if (!stat) return registration ? "missing-registered" : "disappeared";
  if (stat.isSymbolicLink()) return "linked-path";
  if (!stat.isDirectory()) return "non-directory";
  await physicalDirectory(directory);
  if (registration) return registration;
  const pointer = path.join(directory, ".git");
  const metadata = await optionalStat(pointer);
  if (!metadata) {
    if (
      (await optionalStat(path.join(directory, "HEAD"))) ||
      (await optionalStat(path.join(directory, "objects")))
    )
      return "possible-bare-repository";
    return "residual-candidate";
  }
  if (metadata.isDirectory()) return "other-repository";
  if (!metadata.isFile() || metadata.nlink !== 1n || metadata.size > 8192n)
    return "unsafe-metadata";
  const match = /^gitdir: ([^\r\n\0]+)\r?\n?$/u.exec(
    await readFile(pointer, "utf8"),
  );
  if (!match) return "ambiguous-pointer";
  // Compare lexically only. Never open a candidate-supplied Git directory.
  return path.dirname(path.resolve(directory, match[1])) === namespace
    ? "stale-pointer"
    : "foreign-pointer";
}

async function estimate(directory: string) {
  const pending = [directory];
  let bytes = 0n;
  let budget = 10000;
  while (pending.length) {
    const current = pending.pop();
    if (!current) break;
    await physicalDirectory(current);
    const names = await readdir(current);
    if (
      names.some((name) =>
        [".git", "head", "objects"].includes(name.toLowerCase()),
      )
    )
      return null;
    for (const name of names) {
      if (--budget < 0) return null;
      const child = path.join(current, name);
      const stat = await lstat(child, { bigint: true });
      if (stat.isDirectory() && !stat.isSymbolicLink()) pending.push(child);
      else if (stat.isFile() && stat.nlink === 1n) bytes += stat.size;
      else return null;
    }
  }
  return bytes.toString();
}

export function discoverCheckouts(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  return withoutLazyFetch(async () => {
    let repo = "";
    let input = "";
    let sizes = false;
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (flag === "--dry-run") continue;
      if (flag === "--estimate-size" && !sizes) {
        sizes = true;
        continue;
      }
      const value = args[++i];
      if (!value || value.startsWith("--") || /[\r\n\0]/u.test(value))
        throw new CleanupUsageError(
          "discovery is read-only and requires --repo and --discover-root",
        );
      if (flag === "--repo" && !repo) repo = value;
      else if (flag === "--discover-root" && !input) input = value;
      else
        throw new CleanupUsageError(
          "discovery cannot be combined with other cleanup modes",
        );
    }
    if (!repo || !input || !(await isInsideWorktree(repo)))
      throw new CleanupUsageError(
        "discovery requires a worktree repository and approved root",
      );
    const root = await physicalDirectory(input);
    const records = await collectWorktrees(repo, true, false, true);
    const namespace = path.join(
      stripGitLineEnding(
        (
          await git(
            ["rev-parse", "--path-format=absolute", "--git-common-dir"],
            repo,
          )
        ).stdout,
      ),
      "worktrees",
    );
    const names = new Set(await readdir(root));
    for (const record of records)
      if (path.dirname(path.resolve(record.path)) === root)
        names.add(path.basename(record.path));
    const fields: Array<[string, string]> = [
      ["MODE", "dry-run"],
      ["SCOPE", "discovery"],
      ["ROOT", root],
    ];
    for (const name of [...names].sort()) {
      const directory = path.join(root, name);
      const index = records.findIndex(
        (entry) => path.relative(directory, path.resolve(entry.path)) === "",
      );
      const registered =
        index < 0
          ? undefined
          : index === 0
            ? "primary"
            : records[index].prunable
              ? "registration-mismatch"
              : records[index].locked
                ? "locked"
                : "registered";
      let reason: string;
      try {
        reason = await classify(directory, registered, namespace);
      } catch (error) {
        reason = "unavailable";
        fields.push([
          "OBSERVATION_ERROR",
          JSON.stringify({ path: directory, error: String(error) }),
        ]);
      }
      const bytes =
        sizes && reason === "residual-candidate"
          ? await estimate(directory).catch(() => null)
          : null;
      fields.push([
        "ENTRY",
        JSON.stringify({
          path: directory,
          registered: index >= 0,
          reason,
          uncertain: ![
            "primary",
            "registered",
            "locked",
            "other-repository",
          ].includes(reason),
          disposition: "retain",
          ...(sizes ? { estimatedBytes: bytes } : {}),
        }),
      ]);
    }
    return { exitCode: 0, stdout: lineOutput(fields), stderr: "" };
  });
}
