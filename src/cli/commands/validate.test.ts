import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CANONICAL_CAPABILITY_PROFILES,
  cleanupTempDir,
  copyDevcanonRuntimeFixture,
  createAgentFixture,
  createConfigFile,
  createDevcanonRuntimeProviderFixture,
  createSkillFixture,
  createTempDir,
  makeAgentYaml,
  makeConfigYaml,
} from "../../__test-helpers__/fixtures.js";
import { loadConfig } from "../../config/load.js";
import { renderAll } from "../../render/pipeline.js";
import type { AcceptedProvider } from "../../runtime-build/provider.js";
import { UserError } from "../../utils/errors.js";
import { type Logger, getLogger, setLogger } from "../../utils/output.js";
import { validateAction as validateWithProvider } from "./validate.js";

describe("validateAction", () => {
  let tempDir: string;
  let configPath: string;
  let skillsDir: string;
  let agentsDir: string;
  let provider: AcceptedProvider;

  const validateAction = (
    options: Parameters<typeof validateWithProvider>[0],
    command: Parameters<typeof validateWithProvider>[1],
  ) => validateWithProvider(options, command, provider);

  beforeEach(async () => {
    tempDir = await createTempDir();
    skillsDir = path.join(tempDir, "skills");
    agentsDir = path.join(tempDir, "agents");
    await mkdir(skillsDir, { recursive: true });
    await mkdir(agentsDir, { recursive: true });
    await copyDevcanonRuntimeFixture(skillsDir);
    provider = await createDevcanonRuntimeProviderFixture(tempDir);
    configPath = await createConfigFile(
      tempDir,
      makeConfigYaml({
        library: {
          skillsDir: "./skills",
          agentsDir: "./agents",
          generatedDir: "./generated",
        },
      }),
    );
  });

  afterEach(async () => {
    await cleanupTempDir(tempDir);
  });

  it("validates OpenCode sources without writing previews or changing JSON", async () => {
    await writeFile(
      configPath,
      makeConfigYaml({
        targets: {
          opencode: {
            enabled: true,
            skillsHome: "./global skills",
            agentsHome: "./global agents",
          },
        },
      }),
    );
    await createSkillFixture(
      skillsDir,
      "example",
      "---\nname: example\ndescription: Use for examples.\n---\n\n# Example\n",
    );
    const before = await readdir(tempDir);
    await withRecordingLogger(async ({ jsonPayloads }) => {
      await validateAction({}, makeCommand(true));
      expect(jsonPayloads).toEqual([
        { config: "valid", skills: ["example"], agents: [] },
      ]);
    });
    expect(await readdir(tempDir)).toEqual(before);
  });

  it("checks generic implementation placeholders against the selected hosts", async () => {
    await writeFile(
      configPath,
      makeConfigYaml({
        targets: { opencode: { enabled: true } },
        modelProfiles: {
          ...CANONICAL_CAPABILITY_PROFILES,
          implementation: {
            codex: "test-codex",
            opencode: "fixture/implementer#fast",
          },
        },
      }),
    );
    await createSkillFixture(
      skillsDir,
      "example",
      "---\nname: example\ndescription: Test execution.\n---\nUse {{model:implementation}}.\n",
    );
    await validateAction({}, makeCommand());
    const config = await loadConfig(configPath);
    config.targets.claude.enabled = true;
    const { outputs } = await renderAll(
      config,
      provider,
      false,
      false,
      "opencode",
    );
    expect(outputs.find((item) => item.name === "example")?.content).toContain(
      "fixture/implementer#fast",
    );
    await expect(renderAll(config, provider, false)).rejects.toThrow(
      "{{model:implementation}}",
    );
  });

  it("requires explicit OpenCode bindings in active peer prose only", async () => {
    const token = "{{model-opencode:balanced}}";
    const header =
      "---\nname: example\ndescription: Test explicit model.\n---\n";
    const dir = await createSkillFixture(
      skillsDir,
      "example",
      `${header}\\${token}\n\n\`\`\`\n${token}\n\`\`\`\n`,
    );
    await validateAction({}, makeCommand());
    await writeFile(path.join(dir, "SKILL.md"), `${header}${token}\n`);
    await expect(validateAction({}, makeCommand())).rejects.toThrow(
      "modelProfiles.balanced.opencode",
    );
  });

  it("fails validation when the fixed runtime is missing", async () => {
    await rm(path.join(skillsDir, "devcanon-runtime"), {
      recursive: true,
      force: true,
    });

    await expect(validateAction({}, makeCommand())).rejects.toThrow(
      /passive runtime support bundle devcanon-runtime is missing/i,
    );
  });

  function createRecordingLogger(): {
    logger: Logger;
    warnings: string[];
    infos: string[];
    jsonPayloads: unknown[];
  } {
    const warnings: string[] = [];
    const infos: string[] = [];
    const jsonPayloads: unknown[] = [];
    return {
      logger: {
        error: () => {},
        warn: (msg, ...args) => {
          warnings.push(
            [msg, ...args]
              .map((value) =>
                typeof value === "string" ? value : JSON.stringify(value),
              )
              .join(" "),
          );
        },
        info: (msg, ...args) => {
          infos.push(
            [msg, ...args]
              .map((value) =>
                typeof value === "string" ? value : JSON.stringify(value),
              )
              .join(" "),
          );
        },
        verbose: () => {},
        debug: () => {},
        json: (data) => {
          jsonPayloads.push(data);
        },
      },
      warnings,
      infos,
      jsonPayloads,
    };
  }

  async function withRecordingLogger<T>(
    callback: (capture: {
      warnings: string[];
      infos: string[];
      jsonPayloads: unknown[];
    }) => Promise<T>,
  ): Promise<T> {
    const { logger, warnings, infos, jsonPayloads } = createRecordingLogger();
    const priorLogger = getLogger();
    setLogger(logger);

    try {
      return await callback({ warnings, infos, jsonPayloads });
    } finally {
      setLogger(priorLogger);
    }
  }

  function makeCommand(
    json = false,
    strict = false,
  ): {
    parent: { opts(): Record<string, unknown> };
  } {
    return {
      parent: {
        opts: () => ({
          config: configPath,
          json,
          strict,
        }),
      },
    };
  }

  function makeOversizedSkillContent(name: string): string {
    return [
      "---",
      `name: ${name}`,
      "description: A large skill prompt.",
      "---",
      "",
      "# Large prompt",
      "",
      ...Array.from({ length: 9000 }, (_, index) => `instruction-${index}`),
      "",
    ].join("\n");
  }

  it("groups skill warnings in normal validate mode without failing", async () => {
    await createSkillFixture(
      skillsDir,
      "warn-skill",
      [
        "---",
        "name: warn-skill",
        "description: Use when drafting shared instructions with sonnet.",
        "---",
        "",
        "# Skill",
        "",
        "Use neutral prose in the body.",
        "",
      ].join("\n"),
    );

    await withRecordingLogger(async ({ warnings, infos }) => {
      await expect(
        validateAction({}, makeCommand(false, false)),
      ).resolves.toBeUndefined();

      expect(warnings).toEqual([]);
      expect(infos).toContain("Config: valid");
      expect(infos).toContain("Skills: 1 valid, 1 warning");
      expect(infos).toContain("Warnings (1)");
      expect(infos).toContain("[skill.drift-token] warn-skill (strictable)");
      expect(infos.join("\n")).toMatch(/sonnet|claude-sonnet-4-6/i);
      expect(infos).toContain("\nAll validations passed with warnings.");
    });
  });

  it("reports grouped mixed advisory and strictable warning counts", async () => {
    await createSkillFixture(
      skillsDir,
      "large-skill",
      makeOversizedSkillContent("large-skill"),
    );
    const straySkillDir = await createSkillFixture(skillsDir, "stray-skill");
    await mkdir(path.join(straySkillDir, "references"), { recursive: true });
    await writeFile(path.join(straySkillDir, "notes.md"), "# notes\n", "utf-8");
    const unknownDirSkillDir = await createSkillFixture(
      skillsDir,
      "unknown-dir-skill",
    );
    await mkdir(path.join(unknownDirSkillDir, "referneces"), {
      recursive: true,
    });

    await withRecordingLogger(async ({ warnings, infos }) => {
      await expect(
        validateAction({}, makeCommand(false, false)),
      ).resolves.toBeUndefined();

      expect(warnings).toEqual([]);
      expect(infos).toContain("Skills: 3 valid, 3 warnings");
      expect(infos).toContain("Warnings (3)");

      const output = infos.join("\n");
      expect(output).toContain("[skill.prompt-size] large-skill (advisory)");
      expect(output).toContain("[skill.stray-file] stray-skill (strictable)");
      expect(output).toContain('stray top-level file "notes.md"');
      expect(output).toContain(
        "[skill.unknown-subdir] unknown-dir-skill (strictable)",
      );
      expect(output).toContain(
        'unknown top-level support directory "referneces"',
      );
      expect(output).toContain("not rendered or mirrored");
      expect(output).toContain(
        "allowed subdirs: assets/, examples/, references/, scripts/",
      );
      expect(infos).toContain("\nAll validations passed with warnings.");
    });
  });

  it("fails in strict validate mode when drift diagnostics are present", async () => {
    await createSkillFixture(
      skillsDir,
      "strict-skill",
      [
        "---",
        "name: strict-skill",
        "description: Use when drafting shared instructions with sonnet.",
        "---",
        "",
        "# Skill",
        "",
        "Use neutral prose in the body.",
        "",
      ].join("\n"),
    );

    await withRecordingLogger(async ({ warnings }) => {
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).rejects.toThrow(UserError);
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).rejects.toThrow(/strict-skill/i);

      expect(warnings).toEqual([]);
    });
  });

  it("fails in strict validate mode when unknown skill subdirectories are present", async () => {
    const skillDir = await createSkillFixture(skillsDir, "strict-unknown-dir");
    await mkdir(path.join(skillDir, "referneces"), { recursive: true });

    await withRecordingLogger(async ({ warnings }) => {
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).rejects.toThrow(UserError);
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).rejects.toThrow(/strict-unknown-dir/i);
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).rejects.toThrow(/referneces/i);

      expect(warnings).toEqual([]);
    });
  });

  it("renders prompt-size warning metrics and guidance without failing strict validate mode", async () => {
    await createSkillFixture(
      skillsDir,
      "cli-large-skill",
      makeOversizedSkillContent("cli-large-skill"),
    );

    await withRecordingLogger(async ({ warnings, infos }) => {
      await expect(
        validateAction({ strict: true }, makeCommand(false, false)),
      ).resolves.toBeUndefined();

      expect(warnings).toEqual([]);
      expect(infos).toContain("Skills: 1 valid, 1 warning");

      const output = infos.join("\n");
      expect(output).toContain("Warnings (1)");
      expect(output).toContain(
        "[skill.prompt-size] cli-large-skill (advisory)",
      );
      expect(output).toMatch(/Estimated tokens: [0-9,]+/);
      expect(output).toContain("Encoding: o200k_base");
      expect(output).toMatch(/UTF-8 bytes: [0-9,]+/);
      expect(output).toContain("Lines: 9,007");
      expect(output).toContain("Target range: 1,500-3,500 tokens");
      expect(output).toContain("Soft limit: 5,000 tokens or 500 lines");
      expect(output).toContain("Hint: Keep critical instructions");
      expect(infos).toContain("\nAll validations passed with warnings.");
    });
  });

  it("emits skill warnings in json mode while keeping payload shape", async () => {
    await createSkillFixture(
      skillsDir,
      "json-large-skill",
      makeOversizedSkillContent("json-large-skill"),
    );

    await withRecordingLogger(async ({ infos, warnings, jsonPayloads }) => {
      await expect(
        validateAction({}, makeCommand(true, false)),
      ).resolves.toBeUndefined();

      expect(infos).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('Skill "json-large-skill": SKILL.md');
      expect(warnings[0]).toContain("Keep critical instructions");
      expect(jsonPayloads).toEqual([
        {
          config: "valid",
          skills: ["json-large-skill"],
          agents: [],
        },
      ]);
    });
  });

  it("prints collected skill warnings before later agent validation failures", async () => {
    const configWithAgentFailurePath = await createConfigFile(
      tempDir,
      makeConfigYaml({
        library: {
          skillsDir: "./skills",
          agentsDir: "./agents",
          generatedDir: "./generated",
        },
      }),
    );
    await createSkillFixture(
      skillsDir,
      "agent-failure-large-skill",
      makeOversizedSkillContent("agent-failure-large-skill"),
    );
    await createAgentFixture(
      agentsDir,
      "tier-agent",
      makeAgentYaml("tier-agent", {
        claude: {
          model: "{{model:standard}}",
          tools: ["Read"],
        },
        codex: {
          model: "{{model:standard}}",
          sandbox_mode: "read-only",
        },
      }),
    );

    const command = {
      parent: {
        opts: () => ({
          config: configWithAgentFailurePath,
          json: false,
          strict: false,
        }),
      },
    };

    await withRecordingLogger(async ({ infos, warnings }) => {
      await expect(validateAction({}, command)).rejects.toThrow(
        /Legacy agent model fields.*modelProfile/i,
      );

      expect(warnings).toEqual([]);
      expect(infos).toContain("Skills: 1 valid, 1 warning");
      expect(infos).toContain("Warnings (1)");
      expect(infos).toContain(
        "[skill.prompt-size] agent-failure-large-skill (advisory)",
      );
      expect(infos).not.toContain("Agents: 1 valid");
      expect(infos).not.toContain("\nAll validations passed with warnings.");
    });
  });

  it("emits json-mode skill warnings before later agent validation failures", async () => {
    const configWithAgentFailurePath = await createConfigFile(
      tempDir,
      makeConfigYaml({
        library: {
          skillsDir: "./skills",
          agentsDir: "./agents",
          generatedDir: "./generated",
        },
      }),
    );
    await createSkillFixture(
      skillsDir,
      "json-agent-failure-large-skill",
      makeOversizedSkillContent("json-agent-failure-large-skill"),
    );
    await createAgentFixture(
      agentsDir,
      "tier-agent",
      makeAgentYaml("tier-agent", {
        claude: {
          model: "{{model:standard}}",
          tools: ["Read"],
        },
        codex: {
          model: "{{model:standard}}",
          sandbox_mode: "read-only",
        },
      }),
    );

    const command = {
      parent: {
        opts: () => ({
          config: configWithAgentFailurePath,
          json: true,
          strict: false,
        }),
      },
    };

    await withRecordingLogger(async ({ infos, warnings, jsonPayloads }) => {
      await expect(validateAction({}, command)).rejects.toThrow(
        /Legacy agent model fields.*modelProfile/i,
      );

      expect(infos).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(
        'Skill "json-agent-failure-large-skill": SKILL.md',
      );
      expect(jsonPayloads).toEqual([]);
    });
  });

  it("prints collected skill warnings before skill validation failures", async () => {
    await createSkillFixture(
      skillsDir,
      "advisory-large-skill",
      makeOversizedSkillContent("advisory-large-skill"),
    );
    await createSkillFixture(
      skillsDir,
      "invalid-skill",
      [
        "---",
        "name: mismatched-skill",
        "description: Invalid fixture.",
        "---",
        "",
        "# Skill",
        "",
      ].join("\n"),
    );

    await withRecordingLogger(async ({ infos, warnings }) => {
      await expect(
        validateAction({}, makeCommand(false, false)),
      ).rejects.toThrow(/Skill validation failed/i);

      expect(warnings).toEqual([]);
      expect(infos).toContain("Config: valid");
      expect(infos).toContain("Warnings (1)");
      expect(infos).toContain(
        "[skill.prompt-size] advisory-large-skill (advisory)",
      );
      expect(infos).not.toContain("Skills: 1 valid, 1 warning");
      expect(infos).not.toContain("\nAll validations passed with warnings.");
    });
  });

  it("fails validate when an agent uses a removed model placeholder", async () => {
    await createAgentFixture(
      agentsDir,
      "tier-agent",
      makeAgentYaml("tier-agent", {
        claude: {
          model: "{{model:standard}}",
          tools: ["Read"],
        },
        codex: {
          model: "{{model:standard}}",
          sandbox_mode: "read-only",
        },
      }),
    );

    await expect(
      validateAction(
        {},
        {
          parent: {
            opts: () => ({
              config: configPath,
              json: false,
              strict: false,
            }),
          },
        },
      ),
    ).rejects.toThrow(/Legacy agent model fields.*modelProfile/i);
  });
});
