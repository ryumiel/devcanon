import path from "node:path";
import { expect, it } from "vitest";
import { readAgentSemanticRoleOwner } from "../__test-helpers__/agent-routing-policy.js";
import { loadConfig } from "../config/load.js";
import type { LoadedAgent } from "../models/types.js";
import { sha256 } from "../utils/hash.js";
import { loadAndValidateAgents } from "../validate/agents.js";
import { loadAndValidateSkills } from "../validate/skills.js";
import { renderClaudeAgent } from "./claude.js";
import { renderCodexAgent } from "./codex.js";
import { parseFrontmatter } from "./frontmatter.js";
import { renderOpenCodeAgent } from "./opencode.js";

it("renders the semantic role catalog as native subagents without changing peer output", async () => {
  const config = await loadConfig(path.resolve("devcanon.config.yaml"), true);
  config.targets.opencode.enabled = true;
  for (const [profile, entry] of Object.entries(config.modelProfiles)) {
    entry.opencode = `fixture/${profile}#test`;
  }
  const skills = await loadAndValidateSkills(config.library.skillsDir);
  const skillMap = new Map(skills.map((skill) => [skill.name, skill]));
  const agents = await loadAndValidateAgents(config.library.agentsDir, skills, {
    strict: true,
    opencodeEnabled: true,
  });
  const roles = await readAgentSemanticRoleOwner();
  expect(agents.map((agent) => agent.name).sort()).toEqual(
    roles.map((role) => role.name).sort(),
  );
  for (const agent of agents) {
    const { name, source } = agent;
    const out = renderOpenCodeAgent(agent, skillMap, config);
    expect(out).toEqual(renderOpenCodeAgent(agent, skillMap, config));
    expect(out.contentHash).toBe(sha256(out.content));
    expect(out.generatedPath).toBe(
      path.join(
        config.library.generatedDir,
        "opencode",
        "agents",
        `${name}.md`,
      ),
    );
    expect(out.installedPath).toBe(
      path.join(config.targets.opencode.agentsHome, `${name}.md`),
    );
    const { frontmatter, body } = parseFrontmatter(out.content);
    expect(body).toBe(`${source.instructions.trimEnd()}\n`);
    const permissions = source.opencode?.permissions;
    expect(frontmatter).toStrictEqual({
      description: source.description,
      mode: "subagent",
      model: `fixture/${source.opencode?.modelProfile}#test`,
      permissions,
    });
    expect(permissions?.[0]).toEqual({
      action: "*",
      resource: "*",
      effect: "deny",
    });
    const mutable = name === "implementer" || name === "executor";
    const network = name === "implementer" || name === "investigator";
    expect(permissions?.filter((rule) => rule.action === "edit")).toEqual(
      mutable
        ? [{ action: "edit", resource: "*", effect: "ask" }]
        : name === "architect"
          ? []
          : [
              { action: "edit", resource: ".ephemeral/*", effect: "ask" },
              { action: "edit", resource: ".ephemeral/*/*", effect: "deny" },
            ],
    );
    expect(
      permissions?.filter((rule) => rule.action.startsWith("web")),
    ).toEqual(
      network
        ? [
            { action: "webfetch", resource: "*", effect: "ask" },
            { action: "websearch", resource: "*", effect: "ask" },
          ]
        : [],
    );
    const inspection = ["git status --short", "git diff", "git diff --cached"];
    const approval =
      name === "implementer" ? ["git add *", "git commit *", "pnpm run *"] : [];
    expect(permissions?.filter((rule) => rule.action === "shell")).toEqual([
      ...inspection.map((resource) => ({
        action: "shell",
        resource,
        effect: "allow",
      })),
      ...approval.map((resource) => ({
        action: "shell",
        resource,
        effect: "ask",
      })),
    ]);
    const allowedActions = [
      "read",
      "glob",
      "grep",
      "edit",
      "skill",
      "webfetch",
      "websearch",
      "shell",
    ];
    expect(
      permissions?.filter(
        (rule) =>
          rule.effect !== "deny" && !allowedActions.includes(rule.action),
      ),
    ).toEqual([]);
    const peer = { ...agent, source: { ...source, opencode: undefined } };
    for (const render of [renderClaudeAgent, renderCodexAgent]) {
      expect(render(agent, skillMap, config)).toEqual(
        render(peer, skillMap, config),
      );
    }
  }
});

it("requires permissions and an exact binding for explicit profile selection", async () => {
  const config = await loadConfig(path.resolve("devcanon.config.yaml"), true);
  const agent: LoadedAgent = {
    name: "custom",
    filePath: "custom.yaml",
    source: {
      name: "custom",
      description: "Use: #custom",
      instructions: "One\r\nTwo\r\n",
      skills: [],
      capability: "efficient",
    },
  };
  const render = () => renderOpenCodeAgent(agent, new Map(), config);
  expect(render).toThrow("opencode.permissions");
  agent.source.opencode = {
    modelProfile: "implementation",
    permissions: [{ action: "*", resource: "*", effect: "deny" }],
  };
  config.modelProfiles.implementation.opencode = undefined;
  expect(render).toThrow("no opencode model");
  for (const model of ["provider/model", "provider/team/model#variant"]) {
    config.modelProfiles.implementation.opencode = model;
    expect(parseFrontmatter(render().content)).toStrictEqual({
      frontmatter: {
        description: agent.source.description,
        mode: "subagent",
        model,
        permissions: agent.source.opencode.permissions,
      },
      body: "One\nTwo\n",
    });
  }
});
