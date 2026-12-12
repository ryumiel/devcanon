import { createHash } from "node:crypto";
import {
  lstat,
  open,
  readdir,
  realpath,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import {
  checkoutIdentity,
  checkoutParentIdentity,
  physicalDirectory,
  samePath,
} from "./checkout-inventory.js";
import {
  CleanupUsageError,
  collectWorktrees,
  isInsideWorktree,
  lineOutput,
  observePath,
  validateDisposableFiles,
  withCleanupLock,
  withoutLazyFetch,
} from "./cleanup-git.js";
import type { RuntimeCommandOutcome } from "./command.js";
import { checkStorage } from "./residual-storage.js";

interface Selection {
  repo: string;
  root: string;
  target: string;
  former: string;
  files: string[];
  empty: string[];
  approval?: string;
}

function parse(args: readonly string[]): Selection {
  const values = new Map<string, string>();
  const files: string[] = [];
  const empty: string[] = [];
  let execute = false;
  let released = false;
  let hiddenAttributesExcluded = false;
  let preview = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--execute" && !execute) {
      execute = true;
      continue;
    }
    if (key === "--dry-run" && !preview) {
      preview = true;
      continue;
    }
    if (
      key === "--confirm-no-hidden-xattrs" &&
      process.platform === "linux" &&
      !hiddenAttributesExcluded
    ) {
      hiddenAttributesExcluded = true;
      continue;
    }
    if (key === "--confirm-released" && !released) {
      released = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith("--") || /[\r\n\0]/u.test(value))
      throw new CleanupUsageError("invalid residual arguments");
    if (key === "--empty-dir") {
      empty.push(value);
      continue;
    }
    if (key === "--disposable-file") {
      files.push(value);
      continue;
    }
    if (
      ![
        "--repo",
        "--residual-root",
        "--residual-target",
        "--former-checkout",
        "--approve-residual",
      ].includes(key) ||
      values.has(key)
    )
      throw new CleanupUsageError(
        "residual cleanup requires a separate exact selection",
      );
    values.set(key, value);
  }
  if (process.platform === "linux" && !hiddenAttributesExcluded)
    throw new CleanupUsageError(
      "Linux requires independently verified --confirm-no-hidden-xattrs",
    );
  const repo = values.get("--repo");
  const root = values.get("--residual-root");
  const target = values.get("--residual-target");
  const former = values.get("--former-checkout");
  const approval = values.get("--approve-residual");
  const digest = /^[a-f0-9]{64}$/u;
  if (
    !repo ||
    !root ||
    !target ||
    !former ||
    !digest.test(former) ||
    !path.isAbsolute(target) ||
    path.resolve(target) !== target ||
    path.dirname(target) !== path.resolve(root) ||
    !released ||
    (execute && preview) ||
    execute !== Boolean(approval) ||
    (approval && !/^[a-f0-9]{128}$/u.test(approval))
  )
    throw new CleanupUsageError(
      "require canonical direct child, former identity and confirmed release. Execute requires exact preview approval",
    );
  if (
    [...files, ...empty].some((name) =>
      name
        .split("/")
        .some(
          (part) =>
            /[:\\]|[. ]$/u.test(part) ||
            [".git", "head", "objects", "refs"].includes(part.toLowerCase()),
        ),
    )
  )
    throw new CleanupUsageError("unsafe residual file");
  return {
    repo,
    root,
    target,
    former,
    files: validateDisposableFiles(files).sort(),
    empty: validateDisposableFiles(empty).sort(),
    approval,
  };
}

// Resolve existing ancestors even for stale Git entries. A missing leaf
// below a junction can still denote a path inside the selected directory.
async function registrationPath(input: string) {
  let cursor = path.resolve(input);
  const suffix: string[] = [];
  while (true) {
    try {
      return path.join(await realpath(cursor), ...suffix);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        path.dirname(cursor) === cursor
      )
        throw error;
      if ((await observePath(cursor)) !== "absent")
        throw Error("unresolved registration alias");
      suffix.unshift(path.basename(cursor));
      cursor = path.dirname(cursor);
    }
  }
}

async function registration({ repo, target }: Selection) {
  const records = await collectWorktrees(repo, true, false, true);
  if (!records.length) throw Error("missing repository inventory");
  for (const record of records) {
    for (const other of [
      path.resolve(record.path),
      await registrationPath(record.path),
    ]) {
      if (samePath(target, other)) return "present";
      if (
        [path.relative(target, other), path.relative(other, target)].some(
          (rel) =>
            !path.isAbsolute(rel) &&
            rel !== ".." &&
            !rel.startsWith(`..${path.sep}`),
        )
      )
        return "overlapping";
    }
  }
  return "absent";
}

async function assertCustody(s: Selection) {
  if ((await registration(s)) !== "absent")
    throw Error("registered or overlapping checkout");
  if ((await checkoutIdentity(s.repo, s.root, s.target)) !== s.former)
    throw Error("former checkout identity changed");
}

async function fingerprint(file: string) {
  const stat = await lstat(file, { bigint: true });
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    !stat.ino ||
    (await realpath(file)) !== file
  )
    throw Error(`unsafe generated leaf: ${file}`);
  const handle = await open(file, "r");
  try {
    const binding = [
      stat.dev,
      stat.ino,
      stat.birthtimeNs,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
    ].join(":");
    const hash = createHash("sha256").update(binding);
    const verify = async () => {
      const now = await handle.stat({ bigint: true });
      if (
        now.nlink !== 1n ||
        binding !==
          [
            now.dev,
            now.ino,
            now.birthtimeNs,
            now.size,
            now.mtimeNs,
            now.ctimeNs,
          ].join(":")
      )
        throw Error("generated leaf changed");
    };
    await verify();
    for await (const bytes of handle.createReadStream({ autoClose: false }))
      hash.update(bytes);
    await verify();
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function inventory(s: Selection) {
  await assertCustody(s);
  const allowed = new Set(s.files);
  const empty = new Set(s.empty);
  const selected = [...s.files, ...s.empty];
  // Check declared paths from parent to child before enumerating or opening
  // any generated content. Never derive traversal authority from directory names.
  const entries = new Set([s.target]);
  for (const relative of selected) {
    let current = s.target;
    for (const part of relative.split("/")) {
      current = path.join(current, part);
      entries.add(current);
    }
  }
  await checkStorage(s.root, s.target, [...entries]);
  const rows: Array<{ file: string; hash: string; directory: boolean }> = [];
  const visit = async (directory: string, relative: string) => {
    await physicalDirectory(directory);
    const initial = await lstat(directory, { bigint: true });
    const names = (await readdir(directory, { encoding: "buffer" }))
      .map((name) =>
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(name),
      )
      .sort();
    if (empty.delete(relative) && names.length)
      throw Error("expected empty directory");
    for (const name of names) {
      const key = relative ? `${relative}/${name}` : name;
      const file = path.join(directory, name);
      if (allowed.delete(key))
        rows.push({ file, hash: await fingerprint(file), directory: false });
      else if (
        empty.has(key) ||
        selected.some((item) => item.startsWith(`${key}/`))
      )
        await visit(file, key);
      else throw Error(`unassessed content: ${file}`);
    }
    rows.push({
      file: directory,
      hash: [initial.dev, initial.ino, initial.birthtimeNs].join(":"),
      directory: true,
    });
  };
  await visit(s.target, "");
  if (allowed.size || empty.size)
    throw Error("designated generated entry missing");

  const digest = createHash("sha256")
    .update(JSON.stringify([s.former, rows]))
    .digest("hex");
  return { rows, digest };
}

// The checkout itself no longer exists on a successful replay. Keep the
// inventory digest and bind it to independently observable scope.
async function bindPreview(s: Selection, content: string) {
  const scope = await checkoutParentIdentity(s.repo, s.root);
  return (
    content +
    createHash("sha256")
      .update(
        JSON.stringify([scope, s.target, s.former, s.files, s.empty, content]),
      )
      .digest("hex")
  );
}

async function reconcile(s: Selection): Promise<RuntimeCommandOutcome> {
  const mode = s.approval ? "execute" : "dry-run";
  const fields: Array<[string, string]> = [
    ["MODE", mode],
    ["SCOPE", "residual"],
    ["TARGET", s.target],
  ];
  const removed: string[] = [];
  let issue = "";
  let pending: string[] = [];
  let status = "retained";
  try {
    if ((await registration(s)) !== "absent")
      throw Error("registered or overlapping checkout");
    if ((await observePath(s.target)) === "absent") {
      if (
        !s.approval ||
        (await bindPreview(s, s.approval.slice(0, 64))) !== s.approval
      )
        throw Error("absent target lacks matching preview scope");
      status = "already-absent";
    } else {
      const { rows, digest: content } = await inventory(s);
      const digest = await bindPreview(s, content);
      pending = rows.map((entry) => entry.file);
      if (!s.approval) {
        fields.push(["PREVIEW", digest]);
        status = "eligible";
      } else {
        if (digest !== s.approval) throw Error("preview changed");
        for (const row of rows) {
          await assertCustody(s);
          await physicalDirectory(
            row.directory ? row.file : path.dirname(row.file),
          );
          if (row.directory) {
            const now = await lstat(row.file, { bigint: true });
            if ([now.dev, now.ino, now.birthtimeNs].join(":") !== row.hash)
              throw Error("directory changed");
            await rmdir(row.file);
          } else {
            if ((await fingerprint(row.file)) !== row.hash)
              throw Error("leaf changed");
            await unlink(row.file);
          }
          removed.push(row.file);
        }
        status = "removed";
      }
    }
  } catch (error) {
    issue = String(error);
    status = removed.length ? "partial" : "retained";
  }
  const directory = await observePath(s.target);
  const registered = await registration(s).catch(() => "unknown");
  if (
    registered !== "absent" ||
    directory !== (status === "eligible" ? "present" : "absent")
  ) {
    if (!issue) issue = "outcome not verified";
    status = removed.length ? "partial" : "retained";
  }
  fields.push(
    ["STATUS", status],
    ["DIRECTORY", directory],
    ["REGISTRATION", registered],
    ["REMOVED_COUNT", String(removed.length)],
    ["REMOVED", JSON.stringify(removed)],
  );
  if (issue)
    fields.push(
      ["REASON", JSON.stringify(issue)],
      [
        "REMAINING",
        JSON.stringify(
          pending.length > removed.length
            ? pending.slice(removed.length)
            : directory === "absent"
              ? []
              : [s.target],
        ),
      ],
      [
        "RETRY",
        "Reconcile effects and verify remaining scope before a fresh preview",
      ],
    );
  return { exitCode: issue ? 1 : 0, stdout: lineOutput(fields), stderr: "" };
}

export async function runResidualCleanup(
  args: readonly string[],
): Promise<RuntimeCommandOutcome> {
  const s = parse(args);
  s.root = await physicalDirectory(s.root);
  if (!(await isInsideWorktree(s.repo)))
    throw new CleanupUsageError("expected a worktree repository");
  return withoutLazyFetch(async () => {
    if (!s.approval) return reconcile(s);
    let receipt: RuntimeCommandOutcome | undefined;
    try {
      return await withCleanupLock(s.repo, async () => {
        receipt = await reconcile(s);
        return receipt;
      });
    } catch (error) {
      if (!receipt) throw error;
      return {
        ...receipt,
        exitCode: 1 as const,
        stderr: `ERROR=${JSON.stringify(String(error))}\n`,
      };
    }
  });
}
