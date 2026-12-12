import { execFile } from "node:child_process";
import { chmod, cp, mkdir, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canCreateSymlinks,
  cleanupTempDir,
  createSkillFixture,
  createTempDir,
  makeResolvedConfig,
  providerFromRuntimeFixture,
} from "../__test-helpers__/fixtures.js";
import { installTestLogger } from "../__test-helpers__/logger.js";
import {
  copyRuntimeFixture,
  expectSameBashPath,
  resolveRuntimeEntrypoint,
  toBashPath,
} from "../__test-helpers__/runtime-conformance.js";
import { diagnoseInstalledRuntime } from "../cli/commands/runtime-diagnostics.js";
import type { ResolvedConfig } from "../config/schema.js";
import { loadManifest } from "../install/manifest.js";
import { sync as syncWithProvider } from "../install/sync.js";
import { renderAll as renderAllWithProvider } from "../render/pipeline.js";

const execFileAsync = promisify(execFile);
const symlinkAvailable = await canCreateSymlinks();

async function renderAll(
  config: ResolvedConfig,
  writeToGenerated = true,
  strict = false,
  targetFilter?: "claude" | "codex",
) {
  return renderAllWithProvider(
    config,
    await providerFromRuntimeFixture(
      path.join(config.library.skillsDir, "devcanon-runtime"),
    ),
    writeToGenerated,
    strict,
    targetFilter,
  );
}

async function sync(
  config: ResolvedConfig,
  options: Parameters<typeof syncWithProvider>[1],
) {
  return syncWithProvider(
    config,
    options,
    await providerFromRuntimeFixture(
      path.join(config.library.skillsDir, "devcanon-runtime"),
    ),
  );
}

async function prepareRuntimeResolutionFixture(
  config: ResolvedConfig,
): Promise<void> {
  await mkdir(config.library.skillsDir, { recursive: true });
  await mkdir(config.library.agentsDir, { recursive: true });
  await copyRuntimeFixture(config.library.skillsDir);
  await createSkillFixture(
    config.library.skillsDir,
    "pr-review",
    "---\nname: pr-review\ndescription: A trusted-bootstrap fixture.\n---\n\n# Review\n",
    ["scripts"],
  );
  const wrapper = path.join(
    config.library.skillsDir,
    "pr-review",
    "scripts",
    "review-leases.sh",
  );
  await cp(path.resolve("skills/pr-review/scripts/review-leases.sh"), wrapper);
  await chmod(wrapper, 0o755);
  await createSkillFixture(
    config.library.skillsDir,
    "consumer-skill",
    "---\nname: consumer-skill\ndescription: A runtime-backed consumer fixture.\n---\n\n# Consumer\n",
    ["scripts"],
  );
}

async function writeRuntimeOverride(root: string): Promise<string> {
  const runtime = path.join(root, "override-runtime");
  const scripts = path.join(runtime, "scripts");
  const typedRuntime = path.join(scripts, "runtime");
  await mkdir(typedRuntime, { recursive: true });
  const entrypoint = path.join(scripts, "devcanon-runtime.sh");
  await writeFile(
    entrypoint,
    [
      "#!/usr/bin/env bash",
      'printf \'%s|%s|%s|%s\\n\' "$1" "$2" "$3" "$DEVCANON_RUNTIME_DIR"',
      "",
    ].join("\n"),
  );
  await chmod(entrypoint, 0o755);
  const bundle = path.join(typedRuntime, "devcanon-runtime.mjs");
  await writeFile(
    bundle,
    [
      'process.stdout.write(`${process.argv.slice(2).join("|")}|${process.env.DEVCANON_RUNTIME_DIR}\\n`);',
      "",
    ].join("\n"),
  );
  await chmod(bundle, 0o755);
  return runtime;
}

function expectedOverrideInvocation(runtimeOverride: string): string {
  return `runtime|pr-review-leases|derive-path|${runtimeOverride}\n`;
}

async function runTrustedWrapper(
  wrapper: string,
  runtimeOverride: string,
): Promise<string> {
  const { stdout, stderr } = await execFileAsync(
    "bash",
    [await toBashPath(wrapper), "derive-path"],
    {
      env: { ...process.env, DEVCANON_RUNTIME_DIR: runtimeOverride },
    },
  );
  expect(stderr).toBe("");
  return stdout;
}

describe("devcanon-runtime resolver", () => {
  let tempDir: string;
  let config: ResolvedConfig;
  let restoreLogger: () => void;

  beforeEach(async () => {
    tempDir = await createTempDir();
    config = makeResolvedConfig(tempDir);
    const installed = installTestLogger();
    restoreLogger = installed.restore;
  });

  afterEach(async () => {
    restoreLogger();
    await cleanupTempDir(tempDir);
  });

  it.skipIf(!symlinkAvailable)(
    "resolves linked homes even when pwd -P leaves descendants logical",
    async () => {
      const generated = path.join(tempDir, "physical skills");
      await copyRuntimeFixture(generated);
      for (const name of ["claude", "codex"]) {
        const home = path.join(tempDir, `${name} home`);
        const linked = path.join(home, "devcanon-runtime");
        await mkdir(path.join(home, "consumer", "scripts"), {
          recursive: true,
        });
        await symlink(path.join(generated, "devcanon-runtime"), linked, "dir");
        const resolver = await toBashPath(
          path.join(linked, "scripts", "devcanon-runtime.sh"),
        );
        const from = await toBashPath(
          path.join(home, "consumer", "scripts", "adapter.sh"),
        );
        const { stdout } = await execFileAsync("bash", [
          "-c",
          [
            "unset DEVCANON_RUNTIME_DIR",
            // Model Git Bash only when the host also supplies its realpath utility.
            "if command -v realpath >/dev/null 2>&1; then",
            'pwd() { if [[ "${1:-}" == -P && "$PWD" == */devcanon-runtime/scripts ]]; then builtin pwd -L; else builtin pwd "$@"; fi; }',
            "fi",
            'resolver=$1; shift; source "$resolver" "$@"',
          ].join("\n"),
          "bash",
          resolver,
          "resolve-entrypoint",
          "--from",
          from,
        ]);
        await expectSameBashPath(stdout.trim(), resolver);
      }
    },
  );
  for (const mode of ["copy", "symlink"] as const) {
    it.skipIf(mode === "symlink" && !symlinkAvailable)(
      `checks both logical ${mode} homes and detects a missing managed runtime`,
      async () => {
        config = makeResolvedConfig(path.join(tempDir, "with spaces"), {
          claude: { installMode: mode },
          codex: { installMode: mode },
          defaults: { installMode: mode },
        });
        await prepareRuntimeResolutionFixture(config);
        const result = await sync(config, {
          dryRun: false,
          force: false,
          strict: false,
          mode,
        });
        expect(result.errors).toEqual([]);
        const manifest = await loadManifest(config.manifest.path);
        vi.stubEnv(
          "DEVCANON_RUNTIME_DIR",
          path.join(tempDir, "nonexistent override"),
        );
        try {
          const checks = await diagnoseInstalledRuntime(config, manifest);
          expect(checks).toMatchObject([
            { name: "claude-runtime", status: "ok" },
            { name: "codex-runtime", status: "ok" },
          ]);
          const runtime = path.join(
            config.targets.codex.skillsHome,
            "devcanon-runtime",
          );
          await rename(
            runtime,
            path.join(config.targets.codex.skillsHome, "away"),
          );
          expect(
            await diagnoseInstalledRuntime(config, manifest),
          ).toMatchObject([{ status: "ok" }, { status: "error" }]);
          config.targets.codex.enabled = false;
          expect(
            await diagnoseInstalledRuntime(config, manifest),
          ).toMatchObject([{ name: "claude-runtime", status: "ok" }]);
        } finally {
          vi.unstubAllEnvs();
        }
      },
    );
  }

  it("reports the runtime command contract", async () => {
    const { stdout } = await execFileAsync("bash", [
      await toBashPath(
        path.resolve("skills/devcanon-runtime/scripts/devcanon-runtime.sh"),
      ),
      "contract",
    ]);

    expect(stdout).toBe(
      '{"command_group":"devcanon-runtime","major_version":1}\n',
    );
  });

  it("resolves runtime entrypoints from source, generated preview, and copy-installed sibling layouts", async () => {
    await prepareRuntimeResolutionFixture(config);

    const sourceResolved = await resolveRuntimeEntrypoint(
      path.join(
        config.library.skillsDir,
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
      path.join(
        config.library.skillsDir,
        "consumer-skill",
        "scripts",
        "adapter.sh",
      ),
    );
    await expectSameBashPath(
      sourceResolved,
      path.join(
        config.library.skillsDir,
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
    );

    await renderAll(config, true);
    const generatedResolved = await resolveRuntimeEntrypoint(
      path.join(
        config.library.generatedDir,
        "codex",
        "skills",
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
      path.join(
        config.library.generatedDir,
        "codex",
        "skills",
        "consumer-skill",
        "scripts",
        "adapter.sh",
      ),
    );
    await expectSameBashPath(
      generatedResolved,
      path.join(
        config.library.generatedDir,
        "codex",
        "skills",
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
    );

    const result = await sync(config, {
      dryRun: false,
      force: false,
      strict: false,
      mode: "copy",
    });
    expect(result.errors).toEqual([]);

    const installedResolved = await resolveRuntimeEntrypoint(
      path.join(
        config.targets.codex.skillsHome,
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
      path.join(
        config.targets.codex.skillsHome,
        "consumer-skill",
        "scripts",
        "adapter.sh",
      ),
    );
    await expectSameBashPath(
      installedResolved,
      path.join(
        config.targets.codex.skillsHome,
        "devcanon-runtime",
        "scripts",
        "devcanon-runtime.sh",
      ),
    );
  });

  it("uses the fixed sibling bootstrap before an override in source, rendered, and copy-installed layouts", async () => {
    await prepareRuntimeResolutionFixture(config);
    const runtimeOverride = await writeRuntimeOverride(tempDir);
    const expected = expectedOverrideInvocation(runtimeOverride);

    expect(
      await runTrustedWrapper(
        path.join(
          config.library.skillsDir,
          "pr-review",
          "scripts",
          "review-leases.sh",
        ),
        runtimeOverride,
      ),
    ).toBe(expected);

    await renderAll(config, true);
    expect(
      await runTrustedWrapper(
        path.join(
          config.library.generatedDir,
          "codex",
          "skills",
          "pr-review",
          "scripts",
          "review-leases.sh",
        ),
        runtimeOverride,
      ),
    ).toBe(expected);

    const result = await sync(config, {
      dryRun: false,
      force: false,
      strict: false,
      mode: "copy",
    });
    expect(result.errors).toEqual([]);
    expect(
      await runTrustedWrapper(
        path.join(
          config.targets.codex.skillsHome,
          "pr-review",
          "scripts",
          "review-leases.sh",
        ),
        runtimeOverride,
      ),
    ).toBe(expected);
  });

  it.skipIf(!symlinkAvailable)(
    "resolves runtime entrypoints from symlink-installed sibling layouts",
    async () => {
      config = makeResolvedConfig(tempDir, {
        claude: { installMode: "symlink" },
        codex: { installMode: "symlink" },
        defaults: { installMode: "symlink" },
      });
      await prepareRuntimeResolutionFixture(config);

      const result = await sync(config, {
        dryRun: false,
        force: false,
        strict: false,
        mode: "symlink",
      });
      expect(result.errors).toEqual([]);

      const installedResolved = await resolveRuntimeEntrypoint(
        path.join(
          config.targets.codex.skillsHome,
          "devcanon-runtime",
          "scripts",
          "devcanon-runtime.sh",
        ),
        path.join(
          config.targets.codex.skillsHome,
          "consumer-skill",
          "scripts",
          "adapter.sh",
        ),
      );
      await expectSameBashPath(
        installedResolved,
        path.join(
          config.targets.codex.skillsHome,
          "devcanon-runtime",
          "scripts",
          "devcanon-runtime.sh",
        ),
      );
    },
  );

  it.skipIf(!symlinkAvailable)(
    "uses the physical sibling bootstrap from a symlink-installed layout",
    async () => {
      config = makeResolvedConfig(tempDir, {
        claude: { installMode: "symlink" },
        codex: { installMode: "symlink" },
        defaults: { installMode: "symlink" },
      });
      await prepareRuntimeResolutionFixture(config);
      const runtimeOverride = await writeRuntimeOverride(tempDir);
      const result = await sync(config, {
        dryRun: false,
        force: false,
        strict: false,
        mode: "symlink",
      });
      expect(result.errors).toEqual([]);

      expect(
        await runTrustedWrapper(
          path.join(
            config.targets.codex.skillsHome,
            "pr-review",
            "scripts",
            "review-leases.sh",
          ),
          runtimeOverride,
        ),
      ).toBe(expectedOverrideInvocation(runtimeOverride));
    },
  );

  it.skipIf(!symlinkAvailable)(
    "rejects symlinked runtime entrypoints",
    async () => {
      await prepareRuntimeResolutionFixture(config);

      const externalScript = path.join(tempDir, "external-runtime.sh");
      await cp(
        path.resolve("skills/devcanon-runtime/scripts/devcanon-runtime.sh"),
        externalScript,
      );
      await chmod(externalScript, 0o755);
      await symlink(
        externalScript,
        path.join(
          config.library.skillsDir,
          "devcanon-runtime",
          "scripts",
          "linked-runtime.sh",
        ),
      );

      await expect(
        execFileAsync("bash", [
          await toBashPath(
            path.join(
              config.library.skillsDir,
              "devcanon-runtime",
              "scripts",
              "devcanon-runtime.sh",
            ),
          ),
          "resolve-entrypoint",
          "--from",
          await toBashPath(
            path.join(
              config.library.skillsDir,
              "consumer-skill",
              "scripts",
              "adapter.sh",
            ),
          ),
          "--entrypoint",
          "scripts/linked-runtime.sh",
        ]),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("devcanon-runtime entrypoint missing"),
      });

      const externalScriptsDir = path.join(tempDir, "external-scripts");
      await mkdir(externalScriptsDir);
      await cp(
        path.resolve("skills/devcanon-runtime/scripts/devcanon-runtime.sh"),
        path.join(externalScriptsDir, "devcanon-runtime.sh"),
      );
      await chmod(path.join(externalScriptsDir, "devcanon-runtime.sh"), 0o755);
      await symlink(
        externalScriptsDir,
        path.join(
          config.library.skillsDir,
          "devcanon-runtime",
          "scripts",
          "linked-dir",
        ),
      );

      await expect(
        execFileAsync("bash", [
          await toBashPath(
            path.join(
              config.library.skillsDir,
              "devcanon-runtime",
              "scripts",
              "devcanon-runtime.sh",
            ),
          ),
          "resolve-entrypoint",
          "--from",
          await toBashPath(
            path.join(
              config.library.skillsDir,
              "consumer-skill",
              "scripts",
              "adapter.sh",
            ),
          ),
          "--entrypoint",
          "scripts/linked-dir/devcanon-runtime.sh",
        ]),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("devcanon-runtime entrypoint missing"),
      });
    },
  );

  it("reports actionable diagnostics when the runtime is missing", async () => {
    await mkdir(config.library.skillsDir, { recursive: true });
    await createSkillFixture(
      config.library.skillsDir,
      "consumer-skill",
      "---\nname: consumer-skill\ndescription: A runtime-backed consumer fixture.\n---\n\n# Consumer\n",
      ["scripts"],
    );

    const resolverPath = path.resolve(
      "skills/devcanon-runtime/scripts/devcanon-runtime.sh",
    );
    await expect(
      execFileAsync("bash", [
        await toBashPath(resolverPath),
        "resolve-entrypoint",
        "--from",
        await toBashPath(
          path.join(
            config.library.skillsDir,
            "consumer-skill",
            "scripts",
            "adapter.sh",
          ),
        ),
        "--entrypoint",
        "scripts/devcanon-runtime.sh",
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "Ensure generated previews or installed skill homes include the sibling devcanon-runtime passive runtime bundle",
      ),
    });
  });
});
