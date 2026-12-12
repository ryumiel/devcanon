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
  for (const line of table.trimEnd().split("\n")) {
    const field = line.split(" ")[4];
    if (!field?.startsWith("/")) throw Error("invalid mount inventory");
    const mount = field.replace(/\\([0-7]{3})/gu, (_, digits) =>
      String.fromCharCode(Number.parseInt(digits, 8)),
    );
    if (mount === target || mount.startsWith(`${target}/`))
      throw Error("mounted residual content");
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
  } else if (process.platform === "darwin") {
    const device = (await lstat(root, { bigint: true })).dev;
    for (const entry of entries)
      if ((await lstat(entry, { bigint: true })).dev !== device)
        throw Error("mounted residual content");
  } else throw Error("unsupported residual storage");
}
