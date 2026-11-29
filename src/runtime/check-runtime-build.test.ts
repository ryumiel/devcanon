import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { runPackageManager } from "../__test-helpers__/npm-pack.js";

const execFileAsync = promisify(execFile);
const checker = path.resolve("scripts/check-runtime-build.mjs");
const repositoryRoot = process.cwd();
const isolatedCheckTimeoutMs = 55_000;
const isolatedTestTimeoutMs = 60_000;

async function createIsolatedCheckout(): Promise<string> {
  const checkout = await mkdtemp(path.join(os.tmpdir(), "devcanon-runtime-#"));
  try {
    await populateIsolatedCheckout(checkout);
    return checkout;
  } catch (error) {
    await rm(checkout, { recursive: true, force: true });
    throw error;
  }
}

async function populateIsolatedCheckout(checkout: string): Promise<void> {
  const { stdout } = await execFileAsync("git", ["ls-files", "-z"], {
    cwd: repositoryRoot,
  });
  for (const sourcePath of stdout.split("\0")) {
    if (!sourcePath) continue;
    const destination = path.join(checkout, sourcePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(repositoryRoot, sourcePath), destination);
  }
  if (process.platform === "win32") {
    // A copied pnpm junction can still point to the original checkout.
    // Use the source store even if TEMP and the checkout are on different drives.
    const { storeDir } = parseYaml(
      await readFile(
        path.join(repositoryRoot, "node_modules", ".modules.yaml"),
        "utf8",
      ),
    ) as { storeDir?: string };
    if (typeof storeDir !== "string" || !path.isAbsolute(storeDir)) {
      throw new Error(
        "The installed pnpm modules do not identify an absolute store directory",
      );
    }
    // pnpm appends the store format version for whichever CLI is running.
    const storeRoot = path.dirname(storeDir);
    await runPackageManager(
      "pnpm",
      ["install", "--offline", "--frozen-lockfile", "--store-dir", storeRoot],
      {
        cwd: checkout,
        timeout: isolatedCheckTimeoutMs,
      },
    );
  } else {
    await cp(
      path.join(repositoryRoot, "node_modules"),
      path.join(checkout, "node_modules"),
      {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
      },
    );
  }
}

describe("runtime build checker", () => {
  it("prepares the runtime before each independently invoked project test", async () => {
    const packageJson = JSON.parse(
      await readFile(path.resolve("package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };

    expect(packageJson.scripts?.["test:prepare-runtime"]).toBe(
      "pnpm run build:runtime",
    );
    expect(packageJson.scripts?.test).toBe(
      "pnpm run test:prepare-runtime && node scripts/run-vitest.mjs run",
    );
    for (const [scriptName, project] of Object.entries({
      "test:unit": "unit",
      "test:integration:posix": "integration-posix",
      "test:integration:render-install": "integration-render-install",
      "test:integration:windows": "integration-windows-helper",
    })) {
      expect(packageJson.scripts?.[scriptName]).toBe(
        `pnpm run test:prepare-runtime && node scripts/run-vitest.mjs run --project ${project}`,
      );
    }
    expect(packageJson.scripts?.["test:watch"]).toBe(
      "pnpm run test:prepare-runtime && node scripts/run-vitest.mjs",
    );
    expect(packageJson.scripts?.["test:coverage"]).toBe(
      "pnpm run test:prepare-runtime && node scripts/run-vitest.mjs run --coverage",
    );
    expect(packageJson.scripts?.["test:unit:windows"]).toBe(
      "pnpm run test:prepare-runtime && node scripts/run-vitest.mjs run --project unit --no-file-parallelism",
    );
  });

  it("verifies the derived three-leaf source sibling without a node_modules closure", async () => {
    await expect(execFileAsync("node", [checker])).resolves.toMatchObject({
      stderr: "",
    });
    await expect(
      readdir(path.resolve("skills/devcanon-runtime/scripts/runtime")).then(
        (files) => files.sort(),
      ),
    ).resolves.toEqual([
      "THIRD_PARTY_LICENSES",
      "devcanon-runtime.mjs",
      "runtime-manifest.json",
    ]);
  });

  it("rejects the removed closure preparation interface", async () => {
    await expect(
      execFileAsync("node", [checker, "--prepare"]),
    ).rejects.toMatchObject({ stderr: expect.stringContaining("usage:") });
  });

  it(
    "materializes and checks source runtime from a clean URL-sensitive ignored-output state",
    async () => {
      const checkout = await createIsolatedCheckout();
      const sourceProvider = path.join(
        checkout,
        "dist/devcanon-runtime/source-build",
      );
      const derivedRuntime = path.join(
        checkout,
        "skills/devcanon-runtime/scripts/runtime",
      );
      try {
        await expect(
          runPackageManager("pnpm", ["run", "check:runtime"], {
            cwd: checkout,
            timeout: isolatedCheckTimeoutMs,
          }),
        ).resolves.toMatchObject({ stderr: "" });
        await expect(
          readdir(sourceProvider).then((files) => files.sort()),
        ).resolves.toEqual([
          "THIRD_PARTY_LICENSES",
          "devcanon-runtime.mjs",
          "runtime-manifest.json",
        ]);
        await expect(
          readdir(derivedRuntime).then((files) => files.sort()),
        ).resolves.toEqual([
          "THIRD_PARTY_LICENSES",
          "devcanon-runtime.mjs",
          "runtime-manifest.json",
        ]);
        const catalogDirectory = path.join(
          checkout,
          "skills",
          "devcanon-runtime",
          "config",
        );
        const catalog = path.join(catalogDirectory, "runtime-config.json");
        const sentinel = '{"protected":true}\n';
        await writeFile(catalog, sentinel);
        await expect(
          runPackageManager("pnpm", ["run", "dev", "validate"], {
            cwd: checkout,
            timeout: isolatedCheckTimeoutMs,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringMatching(/invalid.*catalog/i),
        });
        expect(await readFile(catalog, "utf8")).toBe(sentinel);

        const external = path.join(checkout, "other-library");
        await mkdir(external);
        await writeFile(path.join(external, "runtime-config.json"), sentinel);
        await rm(catalogDirectory, { recursive: true });
        await symlink(
          external,
          catalogDirectory,
          process.platform === "win32" ? "junction" : "dir",
        );
        await expect(
          execFileAsync(
            process.execPath,
            ["scripts/generate-model-catalog.mjs"],
            { cwd: checkout },
          ),
        ).rejects.toMatchObject({
          stderr: expect.stringContaining(
            "Model catalog requires a real directory",
          ),
        });
        expect(
          await readFile(path.join(external, "runtime-config.json"), "utf8"),
        ).toBe(sentinel);
      } finally {
        await rm(checkout, { recursive: true, force: true });
      }
    },
    isolatedTestTimeoutMs,
  );

  it(
    "rejects a package build whose produced runtime violates the existing contract",
    async () => {
      const checkout = await createIsolatedCheckout();
      const runtimeCommand = path.join(checkout, "src/runtime/command.ts");
      try {
        const source = await readFile(runtimeCommand, "utf8");
        const incompatible = source.replace(
          "major_version: 1,\n  helper_foundation: true,",
          "major_version: 2,\n  helper_foundation: true,",
        );
        expect(incompatible).not.toBe(source);
        await writeFile(runtimeCommand, incompatible, "utf8");

        await expect(
          runPackageManager("pnpm", ["run", "prepack"], {
            cwd: checkout,
            timeout: isolatedCheckTimeoutMs,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringContaining("contract check failed"),
        });
      } finally {
        await rm(checkout, { recursive: true, force: true });
      }
    },
    isolatedTestTimeoutMs,
  );
});
