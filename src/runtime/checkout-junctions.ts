import { execFile } from "node:child_process";
import { lstat, readlink, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
// Never recurse into a reparse point. Node's Dirent alone cannot distinguish
// junctions from directory symlinks or reject every other reparse tag.
const inventory = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$dirs=[Collections.Generic.Stack[IO.DirectoryInfo]]::new()
$dirs.Push([IO.DirectoryInfo]::new($env:DEVCANON_CHECKOUT))
while ($dirs.Count) {
  $dir=$dirs.Pop()
  if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'redirected directory'}
  foreach ($item in $dir.EnumerateFileSystemInfos()) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      $link=Get-Item -LiteralPath $item.FullName -Force
      if ($link.LinkType -eq 'SymbolicLink') {continue}
      if ($link.LinkType -ne 'Junction' -or !$link.PSIsContainer) {throw 'unsupported reparse point'}
      [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $item.FullName))
    } elseif ($item -is [IO.DirectoryInfo]) {$dirs.Push($item)}
  }
}
[Console]::WriteLine('done')
`;

interface Junction {
  file: string;
  target: string;
  identity: string;
}

export function validateDestination(root: string, target: string) {
  const relative = path.win32.relative(root, target);
  if (
    !/^[a-z]:[\\/]/iu.test(target) ||
    !target
      .replaceAll("/", "\\")
      .startsWith(`${root.replaceAll("/", "\\")}\\`) ||
    target.split(/[\\/]/u).some((p) => p === "." || p === "..") ||
    !relative ||
    relative.startsWith("..\\") ||
    relative === ".." ||
    path.win32.isAbsolute(relative) ||
    relative
      .split("\\")
      .some(
        (p) =>
          p.toLowerCase() === ".git" || /[.: ]$/u.test(p) || p.includes(":"),
      )
  )
    throw Error(`unsafe junction destination: ${target}`);
}

async function physicalChain(
  root: string,
  file: string,
  allowMissing: boolean,
) {
  let current = root;
  const ids = [];
  for (const part of ["", ...path.relative(root, file).split(path.sep)]) {
    current = path.join(current, part);
    const s = await lstat(current, { bigint: true }).catch((e) => {
      if (allowMissing && e.code === "ENOENT") return null;
      throw e;
    });
    if (!s) break;
    if (!s.isDirectory() || s.isSymbolicLink())
      throw Error(`redirected junction ancestor: ${current}`);
    ids.push([s.dev, s.ino, s.birthtimeNs].join(":"));
  }
  return ids.join("/");
}

async function inspect(root: string, file: string): Promise<Junction> {
  const parents = await physicalChain(root, path.dirname(file), false);
  const stat = await lstat(file, { bigint: true });
  if (!stat.isSymbolicLink()) throw Error(`junction changed: ${file}`);
  const target = await readlink(file);
  validateDestination(root, target);
  const destination = await physicalChain(root, target, true);
  return {
    file,
    target,
    identity: [parents, stat.dev, stat.ino, stat.birthtimeNs, destination].join(
      "|",
    ),
  };
}

export async function planJunctions(
  root: string,
  dirs: readonly string[],
  continuation = false,
) {
  if (process.platform !== "win32") return [];
  const { stdout } = await run(
    path.join(
      process.env.SystemRoot ?? "C:/Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    ["-NonInteractive", "-NoProfile", "-Command", inventory],
    {
      env: { ...process.env, DEVCANON_CHECKOUT: root },
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  const rows = stdout.trimEnd().split(/\r?\n/u);
  if (rows.pop() !== "done") throw Error("incomplete junction scan");
  if (!rows.length) return [];
  // Continuations compare each remaining link against the pre-removal snapshot.
  const { stdout: tracked } = continuation
    ? { stdout: "" }
    : await run(
        "git",
        ["--no-lazy-fetch", "-C", root, "ls-files", "--cached", "-z"],
        { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      );
  const paths = tracked.toLowerCase().split("\0");
  const plan: Junction[] = [];
  for (const row of rows) {
    const file: string = JSON.parse(row);
    const relative = path.relative(root, file).split(path.sep).join("/");
    const key = relative.toLowerCase();
    if (
      !dirs.some((dir) => relative.startsWith(`${dir}/`)) ||
      relative.split("/").some((p) => p.toLowerCase() === ".git") ||
      paths.some(
        (p) =>
          p === key ||
          p.startsWith(`${key}/`) ||
          (p && key.startsWith(`${p}/`)),
      )
    )
      throw Error(`unapproved junction: ${relative}`);
    plan.push(await inspect(root, file));
  }
  return plan;
}

export async function prepareJunctions(
  root: string,
  plan: readonly Junction[],
) {
  let removed = 0;
  for (const item of plan) {
    try {
      const current = await inspect(root, item.file);
      if (current.identity !== item.identity || current.target !== item.target)
        throw Error("junction changed");
      await unlink(item.file);
      removed++;
    } catch (e) {
      throw Error(
        `junction preparation incomplete: removed=${removed} pending=${plan.length - removed} at ${item.file}: ${String(e)}`,
      );
    }
  }
}
