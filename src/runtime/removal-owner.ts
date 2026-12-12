import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Outside both the checkout and Git administrative files. A copied or
// re-hashed repository-local manifest cannot authorize a new operation.
export async function anchorPath(common: string, target: string) {
  const temp = await realpath(os.tmpdir());
  const uid = process.getuid?.();
  const owner = path.join(temp, `devcanon-removals-${uid ?? "user"}`);
  try {
    await mkdir(owner, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const s = await lstat(owner);
  if (
    !s.isDirectory() ||
    s.isSymbolicLink() ||
    (await realpath(owner)) !== owner ||
    (uid !== undefined && (s.uid !== uid || s.mode & 0o077)) ||
    owner === target ||
    owner.startsWith(target + path.sep) ||
    owner.startsWith(common + path.sep)
  )
    throw Error("private custody directory unavailable");
  return path.join(
    owner,
    createHash("sha256")
      .update(JSON.stringify([common, target]))
      .digest("hex"),
  );
}
interface Owner {
  id: string;
  pid: number;
  lockId: string;
  verified?: boolean;
  reservation?: string;
  deletingBranch?: boolean;
  childPid?: number;
  launching?: boolean;
  failure?: string;
}
export async function readOwner(
  file: string,
  id: string,
  claim = false,
): Promise<Owner> {
  const stat = await lstat(file);
  if (!stat.isFile() || (stat.nlink !== 1 && !(claim && stat.nlink === 2)))
    throw Error("unsafe operation anchor");
  const value = JSON.parse(await readFile(file, "utf8"));
  if (value.id !== id) throw Error("operation digest mismatch");
  return value;
}
export async function saveOwner(file: string, owner: Owner, create = false) {
  const destination = create ? file : `${file}.${process.pid}.tmp`;
  const handle = await open(destination, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(owner));
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!create) await rename(destination, file);
}
export async function retireRemoval(
  proof: { id: string; file: string; anchor: string },
  hold: string,
) {
  const owner = await readOwner(proof.anchor, proof.id);
  await saveOwner(proof.anchor, { ...owner, verified: true });
  if (hold) await rmdir(hold);
  // Drop the exclusive path binding first. A leftover manifest alone has no authority.
  await unlink(proof.anchor);
  await unlink(proof.file);
}
