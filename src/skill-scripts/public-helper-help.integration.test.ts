import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { cleanupTempDir, createTempDir } from "../__test-helpers__/fixtures.js";

import { parsePublicHelperCatalog } from "../__test-helpers__/public-helper-catalog.js";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const bashResolver = path.join(
  repositoryRoot,
  "skills/devcanon-runtime/scripts/resolve-bash.mjs",
);
const { stdout: resolvedBash } = await execFileAsync(process.execPath, [
  bashResolver,
]);
const bashExecutable = resolvedBash.trim();

async function runHelper(
  executable: string,
  args: string[],
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  const command = executable.endsWith(".mjs")
    ? process.execPath
    : bashExecutable;
  const result = await execFileAsync(command, [executable, ...args], {
    cwd,
    env: { PATH: process.env.PATH },
  });
  return result;
}

const rows = parsePublicHelperCatalog(
  await readFile(
    path.join(repositoryRoot, "contracts/public-helpers.md"),
    "utf8",
  ),
);

describe("cataloged public helper help", () => {
  it.concurrent.each(rows)(
    "$helperId prints only its adjacent usage document",
    async (row) => {
      const fixtureRoot = await createTempDir();
      try {
        const unrelatedCwd = path.join(fixtureRoot, "unrelated-cwd");
        const executable = path.join(fixtureRoot, row.executable);
        const usageDocument = path.join(fixtureRoot, row.usageDocument);
        await Promise.all([
          mkdir(unrelatedCwd),
          mkdir(path.dirname(executable), { recursive: true }),
          mkdir(path.dirname(usageDocument), { recursive: true }),
        ]);
        await Promise.all([
          cp(path.join(repositoryRoot, row.executable), executable),
          cp(path.join(repositoryRoot, row.usageDocument), usageDocument),
        ]);
        const expectedUsage = await readFile(usageDocument, "utf8");
        await expect(
          runHelper(executable, ["--help"], unrelatedCwd),
        ).resolves.toEqual({
          stdout: expectedUsage,
          stderr: "",
        });
        await expect(
          runHelper(executable, ["--help", "extra"], unrelatedCwd),
        ).rejects.toMatchObject({ stdout: "" });
        expect(await readFile(usageDocument, "utf8")).toBe(expectedUsage);

        await rename(usageDocument, path.join(fixtureRoot, "usage.md"));
        await expect(
          runHelper(executable, ["--help"], unrelatedCwd),
        ).rejects.toMatchObject({ stdout: "" });

        await mkdir(usageDocument);
        await expect(
          runHelper(executable, ["--help"], unrelatedCwd),
        ).rejects.toMatchObject({ stdout: "" });
        expect(await readdir(unrelatedCwd)).toEqual([]);
      } finally {
        await cleanupTempDir(fixtureRoot);
      }
    },
  );
});
