import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";
import {
  cleanupTempDir,
  copyDevcanonRuntimeFixture,
  createAgentFixture,
  createConfigFile,
  createSkillFixture,
  createTempDir,
  makeAgentYaml,
  makeConfigYaml,
} from "../__test-helpers__/fixtures.js";

it.each([
  ["agent", "modelProfiles.balanced.opencode"],
  ["{{model:balanced}}", "modelProfiles.balanced.opencode"],
  ["{{model-opencode:balanced}}", "modelProfiles.balanced.opencode"],
  ["{{model-opencode:balanced}}", "modelProfiles.balanced.opencode", "claude"],
  ["{{tool:git}}", "toolNames.git.opencode"],
  ["{{file:guide}}", "fileArtifacts.guide.opencode"],
])(
  "reports the source and missing OpenCode binding for %s (case %#)",
  async (source, key, target = "opencode") => {
    const root = await createTempDir();
    try {
      const peers = { claude: "peer", codex: "peer" };
      const config = await createConfigFile(
        root,
        makeConfigYaml({
          targets: { opencode: { enabled: target === "opencode" } },
          toolNames: { git: peers },
          fileArtifacts: { guide: peers },
        }),
      );
      await copyDevcanonRuntimeFixture(path.join(root, "skills"));
      const skill = await createSkillFixture(
        path.join(root, "skills"),
        "portable",
        `---\nname: portable\ndescription: Test skill\n---\n\n${source}\n`,
      );
      const agent = await createAgentFixture(
        path.join(root, "agents"),
        "helper",
        makeAgentYaml("helper", {
          opencode: {
            modelProfile: source === "agent" ? "balanced" : undefined,
            permissions: [{ action: "*", resource: "*", effect: "deny" }],
          },
        }),
      );
      const file = source === "agent" ? agent : path.join(skill, "SKILL.md");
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
          target,
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(key);
      expect(result.stderr.split(/\r?\n/)).toContain(`  File: ${file}`);
      expect(result.stderr).not.toContain("Unexpected error");
    } finally {
      await cleanupTempDir(root);
    }
  },
);
