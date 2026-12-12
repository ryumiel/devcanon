import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { optionalStat, physicalDirectory } from "./checkout-inventory.js";
import { planJunctions } from "./checkout-junctions.js";
import {
  type WorktreeRecord,
  branchHold,
  collectWorktrees,
  commonDirectory,
  git,
  observePath,
  protectBranchAliases,
  showRefExists,
  stripGitLineEnding,
  verifyRemoval,
  withCleanupLock,
  withoutLazyFetch,
} from "./cleanup-git.js";
import {
  anchorPath,
  isRetiring,
  readOwner,
  retireRemoval,
  saveOwner,
  withRetirement,
} from "./removal-owner.js";
import { checkStorage } from "./residual-storage.js";
import { runTargetedCleanup } from "./targeted-workspace-cleanup.js";

const digest = (data: string) =>
  createHash("sha256").update(data).digest("hex");
const identity = (s: { dev: bigint; ino: bigint; birthtimeNs: bigint }) =>
  [s.dev, s.ino, s.birthtimeNs].join(":");
async function directoryId(file: string) {
  const s = await lstat(file, { bigint: true });
  if (!s.isDirectory() || s.isSymbolicLink() || (await realpath(file)) !== file)
    throw Error(`not a physical directory: ${file}`);
  return identity(s);
}
type Entry = {
  key: string;
  id: string;
  kind: "file" | "directory" | "link";
  value: string;
};
async function describe(file: string, key: string): Promise<Entry> {
  const s = await lstat(file, { bigint: true });
  const id = identity(s);
  if (s.isDirectory())
    return { key, id, kind: "directory", value: String(s.mode) };
  if (s.isSymbolicLink())
    return { key, id, kind: "link", value: await readlink(file) };
  if (!s.isFile()) throw Error(`unsupported removal entry: ${key}`);
  const hash = createHash("sha256");
  for await (const data of createReadStream(file)) hash.update(data);
  return {
    key,
    id,
    kind: "file",
    value: [s.mode, s.mtimeNs, hash.digest("hex")].join(":"),
  };
}
// Derive paths exclusively from a fresh, no-follow walk. Never use proof entry
// names as filesystem instructions. Postorder lets us remove empty parents last.
async function snapshot(root: string, expected?: Entry[]) {
  const index = expected && new Map(expected.map((e) => [e.key, e]));
  const entries: Entry[] = [];
  async function visit(key: string) {
    const file = path.join(root, key);
    const old = index?.get(key);
    if (index && !old) throw Error(`unexpected entry: ${file}`);
    const entry = await describe(file, key);
    if (old && JSON.stringify(old) !== JSON.stringify(entry))
      throw Error(`changed entry: ${file}`);
    if (entry.kind === "directory") {
      for (const name of await readdir(file, { encoding: "buffer" })) {
        const part = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(name);
        await visit(path.join(key, part));
      }
    }
    entries.push(entry);
  }
  if (await optionalStat(root)) await visit("");
  return entries;
}

interface Proof {
  version: 1;
  primary: string;
  common: string;
  admin: string;
  target: string;
  commonId: string;
  parentId: string;
  adminParentId: string;
  lockId: string;
  holdId: string;
  pid: number;
  record: WorktreeRecord;
  siblings: WorktreeRecord[];
  tree: Entry[];
  metadata: Entry[];
  directories: readonly string[];
  branchIdentity: string;
  source: RemovalSource;
  binding?: string;
}
export type RemovalSource =
  | "workspace"
  | "targeted"
  | "pr-merge"
  | "rollback"
  | "review"
  | "checkout";
async function refIdentity(common: string, branch: string) {
  if (!branch) return "";
  const ids = [];
  for (const prefix of ["refs/heads", "logs/refs/heads"]) {
    const file = path.join(common, prefix, branch);
    if (await optionalStat(file)) ids.push(await describe(file, prefix));
  }
  return JSON.stringify(ids);
}
const proofFile = (common: string, id: string) =>
  path.join(common, `devcanon-removal-${id}.json`);
const lockPath = (common: string) => path.join(common, "devcanon-cleanup.lock");

export async function captureRemoval(
  primary: string,
  record: WorktreeRecord,
  records: WorktreeRecord[],
  hold: string,
  directories: readonly string[],
  source: RemovalSource = "checkout",
  validate?: () => Promise<void>,
  binding?: string,
) {
  const common = await commonDirectory(primary);
  const target = record.realPath;
  const admin = await realpath(
    stripGitLineEnding(
      (await git(["rev-parse", "--absolute-git-dir"], target)).stdout,
    ),
  );
  if (
    path.dirname(admin) !== path.join(common, "worktrees") ||
    target === primary ||
    !record.physicalIdentity ||
    !record.head
  )
    throw Error("cannot bind linked checkout");
  const proof: Proof = {
    version: 1,
    binding,
    source,
    branchIdentity: await refIdentity(common, record.branch),
    primary,
    common,
    admin,
    target,
    commonId: await directoryId(common),
    parentId: await directoryId(path.dirname(target)),
    adminParentId: await directoryId(path.dirname(admin)),
    lockId: await directoryId(lockPath(common)),
    holdId: hold ? await directoryId(hold) : "",
    pid: process.pid,
    record,
    siblings: records.filter((r) => r !== record),
    tree: await snapshot(target),
    metadata: await snapshot(admin),
    directories,
  };
  await validate?.();
  const bytes = JSON.stringify(proof);
  const id = digest(bytes);
  const file = proofFile(common, id);
  const writer = await open(file, "wx", 0o600);
  try {
    await writer.writeFile(bytes);
    await writer.sync();
  } finally {
    await writer.close();
  }
  const anchor = await anchorPath(common, target);
  try {
    await saveOwner(
      anchor,
      { id, pid: process.pid, lockId: proof.lockId },
      true,
    );
  } catch (error) {
    await unlink(file);
    throw error;
  }
  return { id, file, anchor, admin };
}

async function loadProof(common: string, id: string, target: string) {
  const file = proofFile(common, id);
  await readOwner(await anchorPath(common, target), id);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw Error("unsafe removal proof");
  const bytes = await readFile(file, "utf8");
  if (digest(bytes) !== id) throw Error("changed removal proof");
  const p: Proof = JSON.parse(bytes);
  if (
    p.version !== 1 ||
    p.common !== common ||
    p.target !== target ||
    p.record.realPath !== target ||
    path.dirname(p.admin) !== path.join(common, "worktrees") ||
    p.commonId !== (await directoryId(common)) ||
    p.parentId !==
      (await directoryId(await physicalDirectory(path.dirname(target)))) ||
    ((await optionalStat(path.dirname(p.admin))) &&
      p.adminParentId !== (await directoryId(path.dirname(p.admin))))
  )
    throw Error("removal binding mismatch");
  return p;
}

async function checkRemainder(p: Proof, branchGone: boolean) {
  if (
    !branchGone &&
    (await refIdentity(p.common, p.record.branch)) !== p.branchIdentity
  )
    throw Error("branch changed or replaced");
  const records = await collectWorktrees(p.primary, true, false, true);
  const matched = records.filter((r) => path.resolve(r.path) === p.target);
  const missingHead =
    matched.length === 1 &&
    !matched[0].branch &&
    /^0{40}(?:0{24})?$/u.test(matched[0].head ?? "") &&
    !(await optionalStat(path.join(p.admin, "HEAD"))) &&
    p.metadata.some((e) => e.key === "HEAD") &&
    !!(await optionalStat(path.join(p.admin, "gitdir")));
  if (
    matched.length > 1 ||
    matched[0]?.locked ||
    matched.some(
      (r) =>
        !missingHead &&
        (r.branch !== p.record.branch || r.head !== p.record.head),
    ) ||
    records[0]?.path !== p.siblings[0]?.path ||
    matched.includes(records[0])
  )
    throw Error("protected or replaced registration");
  if (
    !branchGone &&
    p.record.branch &&
    (
      await git(
        ["rev-parse", "--verify", `refs/heads/${p.record.branch}`],
        p.primary,
      )
    ).stdout.trim() !== p.record.head
  )
    throw Error("branch changed");
  const others = records.filter((r) => !matched.includes(r));
  if (
    others.length !== p.siblings.length ||
    p.siblings.some(
      (r) =>
        !others.some(
          (o) =>
            o.path === r.path &&
            o.head === r.head &&
            o.branch === r.branch &&
            o.locked === r.locked &&
            o.prunable === r.prunable,
        ),
    )
  )
    throw Error("sibling registration drift");
  const adminPresent = await optionalStat(p.admin);
  if (matched.length && !adminPresent) throw Error("registration moved");
  if (adminPresent && (await directoryId(p.admin)) !== p.metadata.at(-1)?.id)
    throw Error("replaced registration");
  if (await optionalStat(p.target)) {
    if ((await directoryId(p.target)) !== p.tree.at(-1)?.id)
      throw Error("replaced checkout");
    await planJunctions(p.target, p.directories, true);
  }
  const tree = await snapshot(p.target, p.tree);
  const metadata = await snapshot(p.admin, p.metadata);
  if (
    metadata.some(
      (e) =>
        e.kind === "link" ||
        !/^(?:|HEAD|commondir|gitdir|index|logs|logs\/HEAD|refs|refs\/worktree|ORIG_HEAD|FETCH_HEAD|COMMIT_EDITMSG|codex-archive\.config)$/u.test(
          e.key.split(path.sep).join("/"),
        ),
    )
  )
    throw Error("unknown admin metadata");
  if (
    tree.some(
      (e) =>
        e.key !== ".git" &&
        e.key.split(path.sep).some((piece) => piece.toLowerCase() === ".git"),
    )
  )
    throw Error("nested worktree remains");
  for (const [root, entries] of [
    [p.target, tree],
    [p.admin, metadata],
  ] as const) {
    if (entries.length)
      await checkStorage(
        path.dirname(root),
        root,
        entries
          .filter((e) => e.kind !== "link")
          .map((e) => path.join(root, e.key)),
      );
  }
  return { tree, metadata };
}
async function finishEntries(
  root: string,
  entries: Entry[],
  guard: () => Promise<void>,
) {
  const index = new Map(entries.map((e) => [e.key, e]));
  const checkChildren = async (key: string) => {
    const folder = path.join(root, key);
    for (const name of await readdir(folder)) {
      if (!index.has(path.join(key, name)))
        throw Error(`unexpected entry during removal: ${name}`);
    }
  };
  for (const entry of entries) {
    await guard();
    const file = path.join(root, entry.key);
    for (
      let parent = path.dirname(entry.key);
      entry.key;
      parent = path.dirname(parent)
    ) {
      const key = parent === "." ? "" : parent;
      if ((await directoryId(path.join(root, key))) !== index.get(key)?.id)
        throw Error("ancestor changed");
      await checkChildren(key);
      if (!key) break;
    }
    if (
      JSON.stringify(await describe(file, entry.key)) !== JSON.stringify(entry)
    )
      throw Error(`changed before removal: ${file}`);
    if (entry.kind === "directory") await rmdir(file);
    else await unlink(file);
    index.delete(entry.key);
  }
}

function confirmedStopped(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// The owner must independently verify exclusive custody, child process exit,
// and the original operation digest. A dead PID by itself is insufficient.
async function resume(
  repo: string,
  target: string,
  id: string,
  execute: boolean,
  quiescent: boolean,
  source: RemovalSource,
  binding?: string,
  finalize?: () => Promise<void>,
  reservation?: string,
  acquire?: () => Promise<void>,
) {
  const common = await commonDirectory(repo);
  const file = proofFile(common, id);
  const anchor = await anchorPath(common, target);
  const proof = await loadProof(common, id, target);
  const previousReservation = (await readOwner(anchor, id)).reservation;
  if (
    source === "review" &&
    (!binding ||
      (binding.includes(":")
        ? !quiescent ||
          !proof.binding ||
          binding !==
            (previousReservation
              ? `${proof.binding.split(":")[0]}:${previousReservation}`
              : proof.binding)
        : binding !== proof.binding?.split(":")[0]))
  )
    throw Error("review lease changed or missing");
  if ((await realpath(repo)) !== proof.primary)
    throw Error("resume from the original primary checkout");
  if (
    source === "workspace"
      ? !["workspace", "targeted", "checkout", "rollback"].includes(
          proof.source,
        )
      : source !== proof.source
  )
    throw Error("wrong removal workflow");
  if (
    source === "pr-merge" &&
    (process.env.PR_HEAD_SHA !== proof.record.head ||
      process.env.PR_HEAD_BRANCH !== proof.record.branch ||
      process.env.PR_STATE !== "MERGED")
  )
    throw Error("PR binding changed");
  const lock = lockPath(common);
  const apply = async () => {
    const p = await loadProof(common, id, target);
    const owner = await readOwner(anchor, id);
    // Admission may have observed the predecessor before it released the lock.
    if (
      isRetiring(id) ||
      (owner.pid !== process.pid && !confirmedStopped(owner.pid))
    )
      throw Error("previous owner still active");
    if (owner.reservation !== previousReservation)
      throw Error("reservation changed while waiting");
    const lockId = await directoryId(lock);
    const current = execute
      ? { ...owner, pid: process.pid, lockId, reservation }
      : owner;
    if (execute) {
      await saveOwner(anchor, current);
      await acquire?.();
    }
    const branchGone =
      !!owner.deletingBranch &&
      !(await showRefExists(repo, `refs/heads/${p.record.branch}`));
    const hold = p.record.branch
      ? await branchHold(repo, p.record.branch, !branchGone)
      : "";
    const held = hold && (await optionalStat(hold)) ? hold : "";
    if (hold && !held && !owner.verified) throw Error("unverified branch hold");
    const registrations = path.dirname(p.admin);
    const siblingNames = async () =>
      (await optionalStat(registrations))
        ? (await readdir(registrations))
            .filter((name) => name !== path.basename(p.admin))
            .sort()
        : [];
    const initialSiblings = JSON.stringify(await siblingNames());
    const guard = async () => {
      if (JSON.stringify(await siblingNames()) !== initialSiblings)
        throw Error("registration inventory changed");
      if (
        (await directoryId(lock)) !== lockId ||
        (await directoryId(common)) !== p.commonId ||
        (await directoryId(path.dirname(target))) !== p.parentId ||
        (held &&
          ((await directoryId(held)) !== p.holdId ||
            (await readdir(held)).length)) ||
        (branchGone
          ? await showRefExists(repo, `refs/heads/${p.record.branch}`)
          : (await refIdentity(common, p.record.branch)) !== p.branchIdentity)
      )
        throw Error("operation ownership or branch changed");
      const live = await readOwner(anchor, id);
      if (live.pid !== current.pid || live.lockId !== current.lockId)
        throw Error("custody changed");
      if (await optionalStat(p.admin)) {
        if (
          (await directoryId(p.admin)) !== p.metadata.at(-1)?.id ||
          (await optionalStat(path.join(p.admin, "locked")))
        )
          throw Error("protected registration");
        for (const key of ["HEAD", "gitdir", "commondir"]) {
          const name = path.join(p.admin, key);
          if (
            (await optionalStat(name)) &&
            JSON.stringify(await describe(name, key)) !==
              JSON.stringify(p.metadata.find((e) => e.key === key))
          )
            throw Error("changed registration");
        }
      }
    };
    await guard();
    const { tree, metadata } = await checkRemainder(p, branchGone);
    if (
      (owner.verified || owner.deletingBranch) &&
      (tree.length || metadata.length)
    )
      throw Error("resource reappeared after verification");
    const history = owner.failure
      ? `PREVIOUS_ERROR=${JSON.stringify(owner.failure)}\n`
      : "";
    const observed = `${history}DIRECTORY=${tree.length ? "present" : "absent"}\nREGISTRATION=${metadata.length ? "present" : "absent"}\n`;
    if (!execute) return `${observed}STATUS=eligible\n`;
    await finishEntries(target, tree, guard);
    // Remove the listing pointer first so an interrupted admin purge never
    // leaves a visible Git row whose HEAD has already been unlinked.
    const pointer = metadata.find((e) => e.key === "gitdir");
    await finishEntries(
      p.admin,
      pointer ? [pointer, ...metadata.filter((e) => e !== pointer)] : metadata,
      guard,
    );
    await verifyRemoval(repo, p.record, [...p.siblings, p.record], {
      exitCode: 0,
      stderr: "",
    });
    if (await optionalStat(p.admin)) throw Error("admin directory remains");
    await guard();
    let branch = branchGone ? "already-absent" : "not-selected";
    if (!branchGone && p.source === "targeted" && p.record.branch) {
      const check = await runTargetedCleanup(repo, "dry-run", {
        kind: "branch-only",
        branch: p.record.branch,
        worktree: "",
        expectedHead: p.record.head ?? "",
      });
      if (!check.stdout.split("\n").includes("BRANCH_STATUS=eligible"))
        throw Error("branch no longer eligible");
      await guard();
      await protectBranchAliases(repo, p.record.branch);
      await saveOwner(anchor, {
        ...current,
        deletingBranch: true,
        launching: true,
      });
      await git(
        [
          "update-ref",
          "--no-deref",
          "-d",
          `refs/heads/${p.record.branch}`,
          p.record.head ?? "",
        ],
        repo,
        [0],
        async (childPid) =>
          saveOwner(anchor, {
            ...current,
            deletingBranch: true,
            launching: false,
            childPid,
          }),
      );
      if (await showRefExists(repo, `refs/heads/${p.record.branch}`))
        throw Error("branch remains");
      branch = "removed";
    }
    await finalize?.();
    await retireRemoval({ id, file, anchor }, held);
    return `${history}DIRECTORY=absent\nREGISTRATION=absent\nBRANCH=${branch}\nSTATUS=${tree.length || metadata.length ? "removed" : "already-absent"}\n`;
  };
  const run = async () => {
    try {
      return await apply();
    } catch (error) {
      const directory = await observePath(target);
      const admin = await observePath(proof.admin);
      const registration = await collectWorktrees(repo, true, false, true).then(
        (rows) =>
          rows.some((row) => path.resolve(row.path) === target)
            ? "present"
            : "absent",
        () => "unknown",
      );
      const diagnostic = `incomplete directory=${directory} registration=${registration} admin=${admin} reason=${String(error).replace(/[\r\n]+/gu, " ")}; resolve the blocker and recheck --resume-removal ${id}`;
      if (execute) {
        const active = await readOwner(anchor, id);
        if (!isRetiring(id) && active.pid === process.pid)
          await saveOwner(anchor, {
            ...active,
            failure: [active.failure?.slice(0, 1024), diagnostic.slice(0, 1024)]
              .filter(Boolean)
              .join(" | "),
          });
      }
      throw Error(diagnostic);
    }
  };
  const prior = await readOwner(anchor, id);
  if (isRetiring(id)) throw Error("previous owner still active");
  if (prior.launching && !quiescent)
    throw Error("verify unknown Git launch before resuming");
  if (prior.childPid && !confirmedStopped(prior.childPid))
    throw Error("previous Git child may still be active");
  if (prior.pid !== process.pid && !confirmedStopped(prior.pid))
    throw Error("previous owner still active");
  if (!(await optionalStat(lock)))
    return withCleanupLock(repo, run, { waitMs: 0 });
  if (
    !quiescent ||
    !confirmedStopped(prior.pid) ||
    (await directoryId(lock)) !== prior.lockId ||
    (await readdir(lock)).length
  )
    throw Error("live or unverified cleanup lock");
  // Claim using an exclusive immutable predecessor slot. A subsequent crash
  // leaves the current owner identifiable without stealing any live lock.
  // Never delete a predecessor to claim its place. Every contender for the
  // same successor must atomically publish into the same unoccupied slot.
  const previous: string[] = [];
  const prefix = `${anchor}.${id}.${prior.lockId.replaceAll(":", "-")}`;
  let claim = `${prefix}.0`;
  while (await optionalStat(claim)) {
    const abandoned = await readOwner(claim, id, true);
    if (!confirmedStopped(abandoned.pid) || abandoned.lockId !== prior.lockId)
      throw Error("active continuation");
    previous.push(claim);
    claim = `${prefix}.${previous.length}`;
  }
  const candidate = `${claim}.${process.pid}`;
  await saveOwner(candidate, { ...prior, pid: process.pid }, true);
  try {
    await link(candidate, claim);
  } finally {
    await unlink(candidate);
  }
  return withRetirement(async () => {
    let claimed = false;
    try {
      if (
        (await directoryId(lock)) !== prior.lockId ||
        (await readOwner(anchor, id)).pid !== prior.pid
      )
        throw Error("lock replaced");
      if (!execute) return await run();
      await saveOwner(anchor, { ...prior, pid: process.pid });
      claimed = true;
      return await run();
    } finally {
      if (claimed && (await directoryId(lock)) === prior.lockId) {
        await rmdir(lock);
        for (const old of previous) await unlink(old);
      }
      if ((await readOwner(claim, id)).pid === process.pid) await unlink(claim);
    }
  });
}

export async function continueRemoval(
  args: readonly string[],
  source: RemovalSource = "workspace",
  binding?: string,
  finalize?: () => Promise<void>,
  reservation?: string,
  acquire?: () => Promise<void>,
) {
  const [
    repoFlag,
    repo,
    targetFlag,
    target,
    resumeFlag,
    id,
    release,
    mode,
    ...rest
  ] = args;
  if (
    repoFlag !== "--repo" ||
    !repo ||
    targetFlag !== "--worktree" ||
    !target ||
    !path.isAbsolute(target) ||
    resumeFlag !== "--resume-removal" ||
    !id ||
    !/^[a-f0-9]{64}$/u.test(id) ||
    release !== "--confirm-released" ||
    !["--execute", "--dry-run"].includes(mode) ||
    rest.length > 1 ||
    (rest.length && rest[0] !== "--confirm-quiescent")
  )
    throw Error(
      "expected --repo <primary> --worktree <absolute> --resume-removal <digest> --confirm-released --dry-run|--execute [--confirm-quiescent]",
    );
  const stdout = await withoutLazyFetch(() =>
    resume(
      repo,
      path.resolve(target),
      id,
      mode === "--execute",
      rest.length === 1,
      source,
      binding,
      finalize,
      reservation,
      acquire,
    ),
  );
  return { stdout, stderr: "", exitCode: 0 as const };
}
