import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// PowerShell 7.2 added directory stream support. Pass paths as data only.
// Refuse all reparse points, including volume mount points and non-link tags.
const inspectStreams = String.raw`
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.2') { throw 'PowerShell 7.2 required' }
foreach ($file in (ConvertFrom-Json -InputObject $env:DEVCANON_INSPECT_ENTRIES)) {
  $item = Get-Item -Force -LiteralPath $file
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse point' }
  $streams = @(Get-Item -Force -LiteralPath $file -Stream *)
  if (!$item.PSIsContainer -and $streams.Count -ne 1) { throw 'unverified file streams' }
  foreach ($stream in $streams) {
    if ($stream.Stream -cne ':$DATA') { throw 'named data stream' }
  }
}
[Console]::WriteLine('verified')
`;

export function checkMounts(target: string, table: string) {
  if (!table.trim()) throw Error("mount inventory unavailable");
  const decode = (field: string) =>
    field.replace(/\\([0-7]{3})/gu, (_, digits) =>
      String.fromCharCode(Number.parseInt(digits, 8)),
    );
  const mounts = table
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [, , device, source, at] = line.split(" ");
      if (!device || !source?.startsWith("/") || !at?.startsWith("/"))
        throw Error("invalid mount inventory");
      return { device, source: decode(source), at: decode(at) };
    });
  const contains = (parent: string, child: string) =>
    parent === "/" || parent === child || child.startsWith(`${parent}/`);
  for (const item of mounts) {
    if (contains(target, item.at)) throw Error("mounted residual content");
    if (!contains(item.at, target)) continue;
    // A bind can be above the target or expose its backing tree elsewhere.
    if (item.at !== "/" && item.source !== "/")
      throw Error("redirected mount ancestor");
    const backing = path.posix.join(
      item.source,
      path.posix.relative(item.at, target),
    );
    if (
      mounts.some(
        (other) =>
          other !== item &&
          other.device === item.device &&
          (contains(other.source, backing) || contains(backing, other.source)),
      )
    )
      throw Error("aliased mount inventory");
  }
}

export async function checkStorage(
  root: string,
  target: string,
  entries: string[],
) {
  if (process.platform === "win32") {
    const system = process.env.SystemRoot;
    if (!system || !path.isAbsolute(system))
      throw Error("Windows system root unavailable");
    for (let start = 0; start < entries.length; start += 64) {
      const { stdout } = await run(
        "pwsh.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          inspectStreams,
        ],
        {
          cwd: path.join(system, "System32"),
          windowsHide: true,
          timeout: 15000,
          env: {
            ...process.env,
            DEVCANON_INSPECT_ENTRIES: JSON.stringify(
              entries.slice(start, start + 64),
            ),
          },
        },
      );
      if (stdout.trim() !== "verified")
        throw Error("unverified Windows streams");
    }
  } else if (process.platform === "linux") {
    checkMounts(target, await readFile("/proc/self/mountinfo", "utf8"));
    // Linux file servers can store additional data streams in user xattrs.
    const inspect = `import os, sys, stat
for name in sys.argv[1:]:
    if stat.S_ISLNK(os.lstat(name).st_mode) or os.listxattr(name, follow_symlinks=False):
        sys.exit("redirected entry or unassessed extended attributes")
print("verified")`;
    for (let start = 0; start < entries.length; start += 64) {
      const { stdout, stderr } = await run(
        "/usr/bin/python3",
        ["-I", "-S", "-c", inspect, ...entries.slice(start, start + 64)],
        { timeout: 15000 },
      );
      if (stdout.trim() !== "verified" || stderr)
        throw Error("unverified Linux extended attributes");
    }
  } else if (process.platform === "darwin") {
    const device = (await lstat(root, { bigint: true })).dev;
    for (const entry of entries) {
      const stat = await lstat(entry, { bigint: true });
      if (stat.isSymbolicLink() || stat.dev !== device)
        throw Error("redirected or mounted residual content");
      // The data fork does not account for resource forks or extended attributes.
      const { stdout, stderr } = await run("/usr/bin/xattr", ["-s", entry], {
        timeout: 15000,
      });
      if (stdout || stderr) throw Error("unassessed macOS extended attributes");
    }
  } else throw Error("unsupported residual storage");
}
