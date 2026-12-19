import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";
import {
  cleanupTempDir,
  copyDevcanonRuntimeFixture,
  createAgentFixture,
  createConfigFile,
  createTempDir,
  makeAgentYaml,
  makeConfigYaml,
} from "../__test-helpers__/fixtures.js";

it("reports the agent source and missing OpenCode model binding", async () => {
  const root = await createTempDir();
  try {
    const config = await createConfigFile(
      root,
      makeConfigYaml({
        targets: { opencode: { enabled: true } },
        manifest: { path: path.join(root, "manifest.json") },
      }),
    );
    await copyDevcanonRuntimeFixture(path.join(root, "skills"));
    const agent = await createAgentFixture(
      path.join(root, "agents"),
      "helper",
      makeAgentYaml("helper", {
        opencode: {
          modelProfile: "balanced",
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
        },
      }),
    );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/cli/source.ts",
        "--config",
        config,
        "render",
        "--target",
        "opencode",
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr.split(/\s+/)).toContain(
      "modelProfiles.balanced.opencode",
    );
    expect(result.stderr.split(/\r?\n/)).toContain(`  File: ${agent}`);
    expect(result.stderr).not.toContain("Unexpected error");
  } finally {
    await cleanupTempDir(root);
  }
});
