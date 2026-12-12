import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fs, { lstat, open, realpath } from "node:fs/promises";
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

async function guardDirectory(directory: string, stableContents = false) {
  const expected = await lstat(directory, { bigint: true });
  const check = async () => {
    await physicalDirectory(directory);
    const actual = await lstat(directory, { bigint: true });
    if (
      !actual.isDirectory() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      (stableContents && actual.ctimeNs !== expected.ctimeNs)
    )
      throw Error("directory changed during discovery");
  };
  await check();
  return check;
}

// Open first, then confirm the original directory before consuming any names.
async function* checkedNames(directory: string) {
  const check = await guardDirectory(directory, true);
  const parent = path.dirname(directory);
  const before = await lstat(parent, { bigint: true });
  const handle = await fs.opendir(directory);
  try {
    const after = await lstat(parent, { bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.mtimeNs !== after.mtimeNs
    )
      throw Error("parent changed while opening directory");
    while (true) {
      await check();
      const entry = await handle.read();
      await check();
      if (!entry) break;
      yield entry.name;
    }
  } finally {
    await handle.close();
  }
}

async function readMarker(file: string, expected: BigIntStats) {
  const check = await guardDirectory(path.dirname(file));
  const handle = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    await check();
    const actual = await handle.stat({ bigint: true });
    if (
      !actual.isFile() ||
      actual.ino !== expected.ino ||
      actual.dev !== expected.dev ||
      actual.size !== expected.size ||
      actual.nlink !== 1n ||
      (await realpath(file)) !== file
    )
      throw Error("metadata changed during discovery");
    const buffer = Buffer.alloc(8193);
    const { bytesRead } = await handle.read(buffer);
    if (BigInt(bytesRead) !== expected.size)
      throw Error("metadata changed during read");
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function sameDirectory(a: string, b: string) {
  try {
    const [first, second] = await Promise.all([
      lstat(a, { bigint: true }),
      lstat(b, { bigint: true }),
    ]);
    return (
      first.isDirectory() &&
      second.isDirectory() &&
      first.dev === second.dev &&
      first.ino === second.ino
    );
  } catch {
    return false;
  }
}

async function matchesParent(parent: string, root: string) {
  return (
    parent === root ||
    (parent.normalize("NFC").toUpperCase() ===
      root.normalize("NFC").toUpperCase() &&
      (await sameDirectory(parent, root)))
  );
}

export async function checkoutIdentity(
  repo: string,
  root: string,
  target: string,
) {
  return identity(repo, [root, target]);
}
export async function checkoutParentIdentity(repo: string, root: string) {
  return identity(repo, [root]);
}
async function identity(repo: string, paths: string[]) {
  const common = await realpath(
    stripGitLineEnding(
      (
        await git(
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          repo,
        )
      ).stdout,
    ),
  );
  const hash = createHash("sha256");
  for (const directory of [common, ...paths]) {
    await physicalDirectory(directory);
    const stat = await lstat(directory, { bigint: true });
    if (!stat.ino || stat.birthtimeNs <= 0n)
      throw Error("physical identity unavailable");
    hash.update(
      JSON.stringify([
        directory,
        String(stat.dev),
        String(stat.ino),
        String(stat.birthtimeNs),
      ]),
    );
  }
  return hash.digest("hex");
}

export const samePath = (a: string, b: string) => path.relative(a, b) === "";

// Start from the repository's own administrative namespace. Do not follow
// Git paths supplied by candidates, even when they appear to be local.
async function readBindings(namespace: string, root: string) {
  const bindings = new Map<string, string>();
  if (!(await optionalStat(namespace))) return bindings;
  await physicalDirectory(namespace);
  for await (const id of checkedNames(namespace)) {
    const admin = path.join(namespace, id);
    await physicalDirectory(admin);
    for (const file of ["gitdir", "HEAD", "locked", "commondir"])
      if ((await optionalStat(path.join(admin, file)))?.isSymbolicLink())
        throw new CleanupUsageError("linked registration metadata");
    try {
      const file = path.join(admin, "gitdir");
      const stat = await optionalStat(file);
      if (!stat?.isFile() || stat.nlink !== 1n || stat.size > 8192n) continue;
      const pointer = path.resolve(
        admin,
        stripGitLineEnding(await readMarker(file, stat)),
      );
      const parent = path.dirname(path.dirname(pointer));
      if (await matchesParent(parent, root))
        bindings.set(
          admin,
          path.join(
            root,
            path.basename(path.dirname(pointer)),
            path.basename(pointer),
          ),
        );
    } catch {
      /* An unreadable binding cannot establish a match. */
    }
  }
  return bindings;
}

async function classify(
  directory: string,
  registration: string | undefined,
  namespace: string,
  bindings: Map<string, string>,
) {
  const stat = await optionalStat(directory);
  if (!stat) return registration ? "missing-registered" : "disappeared";
  if (stat.isSymbolicLink()) return "linked-path";
  if (!stat.isDirectory()) return "non-directory";
  await physicalDirectory(directory);
  if (registration === "primary" || registration === "registration-mismatch")
    return registration;
  const pointer = path.join(directory, ".git");
  const metadata = await optionalStat(pointer);
  if (!metadata) {
    if (registration) return "registration-mismatch";
    if (
      (await optionalStat(path.join(directory, "HEAD"))) ||
      (await optionalStat(path.join(directory, "objects")))
    )
      return "possible-bare-repository";
    return "residual-candidate";
  }
  if (metadata.isDirectory())
    return registration ? "registration-mismatch" : "other-repository";
  if (!metadata.isFile() || metadata.nlink !== 1n || metadata.size > 8192n)
    return "unsafe-metadata";
  const match = /^gitdir: ([^\r\n\0]+)\r?\n?$/u.exec(
    await readMarker(pointer, metadata),
  );
  if (!match) return "ambiguous-pointer";
  // Compare lexically only. Never open a candidate-supplied Git directory.
  const admin = path.resolve(directory, match[1]);
  if (registration)
    return [...bindings].some(
      ([known, back]) => known === admin && pointer === back,
    )
      ? registration
      : "registration-mismatch";
  return samePath(path.dirname(admin), namespace)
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
    for (const marker of [".git", "HEAD", "objects"])
      if (await optionalStat(path.join(current, marker))) return null;
    for await (const name of checkedNames(current)) {
      if ([".git", "head", "objects"].includes(name.toLowerCase())) return null;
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
    const checkRoot = await guardDirectory(root);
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
    const bindings = await readBindings(namespace, root);
    const records = await collectWorktrees(repo, true, false, true);
    await checkRoot();
    const names = new Set<string>();
    for await (const name of checkedNames(root)) names.add(name);
    const registrations = new Map<string, number>();
    for (const [index, record] of records.entries()) {
      const registeredPath = path.resolve(record.path);
      const parent = path.dirname(registeredPath);
      if (!(await matchesParent(parent, root))) continue;
      const name = path.basename(registeredPath);
      let matched = name;
      if (!names.has(name)) {
        for (const entry of names)
          if (
            entry.normalize("NFC").toUpperCase() ===
              name.normalize("NFC").toUpperCase() &&
            (await sameDirectory(path.join(root, entry), registeredPath))
          ) {
            matched = entry;
            break;
          }
      }
      names.add(matched);
      registrations.set(matched, index);
    }
    const fields: Array<[string, string]> = [
      ["MODE", "dry-run"],
      ["SCOPE", "discovery"],
      ["ROOT", root],
    ];
    for (const name of [...names].sort()) {
      const directory = path.join(root, name);
      await checkRoot();
      const index = registrations.get(name) ?? -1;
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
        reason = await classify(directory, registered, namespace, bindings);
      } catch (error) {
        reason = "unavailable";
        fields.push([
          "OBSERVATION_ERROR",
          JSON.stringify({ path: directory, error: String(error) }),
        ]);
      }
      const identity =
        reason === "registered"
          ? await checkoutIdentity(repo, root, directory).catch(() => undefined)
          : undefined;
      const bytes =
        sizes && reason === "residual-candidate"
          ? await estimate(directory).catch(() => null)
          : null;
      fields.push([
        "ENTRY",
        JSON.stringify({
          path: directory,
          identity,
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
    await checkRoot();
    return { exitCode: 0, stdout: lineOutput(fields), stderr: "" };
  });
}
