import { lstat, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  modelBindingAssignments,
  modelProfileBindings,
  parseAgentRoutingPolicyOwner,
  readAgentRoutingPolicyOwner,
  readAgentSemanticRoleOwner,
} from "../__test-helpers__/agent-routing-policy.js";
import {
  markdownLinkTargets,
  readRepoFile,
} from "../__test-helpers__/skill-contracts.js";
import { loadConfig } from "../config/load.js";
import { parseMarkdownStructure } from "../utils/markdown-structure.js";

const OWNER_PATH = "docs/guidelines/agent-routing-and-mutation-policy.md";
const AGENT_SPEC_PATH = "docs/specs/agents.md";

const ISSUE_PRIMING_GATE = "phase-2-complexity-gate.md";
const ISSUE_PRIMING_RESEARCH = "phase-3-research-controller.md";
const ISSUE_PRIMING_SPAWN_PROCEDURES = new Map([
  ["issue-gate-assessment", ISSUE_PRIMING_GATE],
  ["internal-research", ISSUE_PRIMING_RESEARCH],
  ["external-research", ISSUE_PRIMING_RESEARCH],
]);

function documentedDispatches(
  markdown: string,
  action: "spawn_agent" | "followup_task",
): Record<string, string>[] {
  const calls = [];
  for (const { start, end } of parseMarkdownStructure(
    markdown,
  ).blockCodeRanges()) {
    const block = markdown.slice(start, end);
    const dispatches =
      action === "spawn_agent"
        ? block.matchAll(/Codex\.spawn_agent\s*\(\s*\{([^}]+)\}\s*\)/gu)
        : block.matchAll(/Codex\.followup_task\s*\(\s*\{([^}]+)\}\s*\)/gu);
    for (const [, fields] of dispatches) {
      calls.push(
        Object.fromEntries(
          Array.from(
            fields.matchAll(/\b(\w+)\s*:\s*([^,\r\n]+)/gu),
            ([, key, value]) => [
              key,
              value.trim().replace(/^(["'])(.*)\1$/u, "$2"),
            ],
          ),
        ),
      );
    }
  }
  return calls;
}

function routePrompts(markdown: string, routeId: string): Map<string, string> {
  const rows = markdown.split("\n");
  const cells = (row: string) =>
    row
      .trim()
      .split("|")
      .slice(1, -1)
      .map((value) => value.trim());
  const header = rows.findIndex((row) => {
    const columns = cells(row);
    return columns.includes("Route") && columns.includes("Prompt");
  });
  const columns = cells(rows[header] ?? "");
  const routeColumn = columns.indexOf("Route");
  const promptColumn = columns.indexOf("Prompt");
  const prompts = new Map<string, string>();
  if (header < 0) return prompts;
  for (const row of rows.slice(header + 2)) {
    if (!row.trimStart().startsWith("|")) break;
    const fields = cells(row);
    const [route, branch] = Array.from(
      fields[routeColumn].matchAll(/`([^`]+)`/gu),
      ([, value]) => value,
    );
    const prompt = fields[promptColumn]?.match(/^`([^`]+)`$/u)?.[1];
    if (route === routeId && branch && prompt) prompts.set(branch, prompt);
  }
  return prompts;
}

describe("agent routing and mutation policy owner", () => {
  it("parses the complete skill and active route set route inventories", async () => {
    const [owner, sourceSkills] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      readdir("skills", { withFileTypes: true }).then((entries) =>
        Promise.all(
          entries
            .filter((entry) => entry.isDirectory())
            .map(async (entry) => {
              try {
                return (await lstat(`skills/${entry.name}/SKILL.md`)).isFile()
                  ? entry.name
                  : null;
              } catch {
                return null;
              }
            }),
        ).then((names) =>
          names.filter((name): name is string => name !== null).sort(),
        ),
      ),
    ]);

    expect(owner.inventory.map((row) => row.skill).sort()).toEqual(
      sourceSkills,
    );
    expect(owner.escalationAdoptionInventory).toEqual(
      owner.directChildRoutes.map(({ id, displayName }) => ({
        id,
        displayName,
        state: "opt-out",
        transition: "none",
      })),
    );
  });

  it("rejects missing and extra routes in either inventory", async () => {
    const [owner, markdown] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      readRepoFile(OWNER_PATH),
    ]);
    const sourceSkills = owner.inventory.map(({ skill }) => skill);
    const directRow = markdown
      .split("\n")
      .find((line) => line.includes('<a id="task-spec-review"></a>'));
    const adoptionRow = markdown
      .split("\n")
      .find((line) => line.includes("[`task-spec-review`](#task-spec-review)"));
    expect(directRow).toBeDefined();
    expect(adoptionRow).toBeDefined();
    for (const row of [directRow, adoptionRow]) {
      if (!row) throw new Error("Expected inventory row");
      expect(() =>
        parseAgentRoutingPolicyOwner(
          markdown.replace(`${row}\n`, ""),
          sourceSkills,
        ),
      ).toThrow();
      for (const extra of [
        row,
        row.replaceAll("task-spec-review", "unknown-review"),
      ]) {
        expect(() =>
          parseAgentRoutingPolicyOwner(
            markdown.replace(row, `${row}\n${extra}`),
            sourceSkills,
          ),
        ).toThrow();
      }
    }
  });

  it("keeps the ID, owner and dispatch contract when a display name changes", async () => {
    const [owner, markdown] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      readRepoFile(OWNER_PATH),
    ]);
    const sourceSkills = owner.inventory.map(({ skill }) => skill);
    const original = owner.directChildRoutes.find(
      ({ id }) => id === "task-spec-review",
    );
    const renamed = parseAgentRoutingPolicyOwner(
      markdown.replace(
        "Task specification review —",
        "Per-task specification review —",
      ),
      sourceSkills,
    );
    expect(
      renamed.directChildRoutes.find(({ id }) => id === "task-spec-review"),
    ).toEqual({
      ...original,
      displayName: "Per-task specification review",
      surfaceAndOwner: original?.surfaceAndOwner.replace(
        "Task specification review",
        "Per-task specification review",
      ),
    });
    expect(
      renamed.escalationAdoptionInventory.find(
        ({ id }) => id === "task-spec-review",
      )?.displayName,
    ).toBe("Per-task specification review");
    expect(() =>
      parseAgentRoutingPolicyOwner(
        markdown.replace("Task specification review —", " —"),
        sourceSkills,
      ),
    ).toThrow(/display name/);
  });

  it("reconciles every policy route to its semantic role capability, effort, and authority", async () => {
    const [owner, roles, config] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      readAgentSemanticRoleOwner(AGENT_SPEC_PATH),
      loadConfig("devcanon.config.yaml", true),
    ]);
    const rolesByName = new Map(roles.map((role) => [role.name, role]));

    for (const route of owner.directChildRoutes) {
      for (const clause of route.clauses) {
        const role = rolesByName.get(clause.role);
        expect(role, `${route.id} has a known semantic role`).toBeDefined();
        expect(clause.capability).toBe(role?.capability);
        const expectedEffort = role?.routeEffort;
        expect(clause.effort).toBe(expectedEffort);
        expect(clause.sourceAuthority).toBe(role?.sourceAuthority);
        expect(config.modelProfiles[clause.capability].codex).toMatch(/\S/);
      }
    }
  });

  it("checks dispatch examples against the owning route clauses", async () => {
    const [owner, config] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      loadConfig("devcanon.config.yaml", true),
    ]);
    const routes = owner.directChildRoutes.filter(
      ({ clauses }) => clauses.length > 0,
    );
    const skills = new Map(
      await Promise.all(
        [...new Set(routes.map(({ ownerSkill }) => ownerSkill))].map(
          async (skill) =>
            [skill, await readRepoFile(`skills/${skill}/SKILL.md`)] as const,
        ),
      ),
    );
    for (const { id, ownerSkill, clauses } of routes) {
      const source = skills.get(ownerSkill);
      if (!source) throw new Error(`Missing dispatch source for ${id}`);
      const procedureFile = ISSUE_PRIMING_SPAWN_PROCEDURES.get(id);
      let procedure = source;
      if (procedureFile) {
        const reference = `references/${procedureFile}`;
        expect(markdownLinkTargets(source), id).toContain(reference);
        procedure = await readRepoFile(`skills/${ownerSkill}/${reference}`);
      }
      const prefix = `${id.replaceAll("-", "_")}_`;
      const dispatches = documentedDispatches(procedure, "spawn_agent").filter(
        ({ task_name }) => task_name?.startsWith(prefix),
      );
      expect(dispatches, id).toHaveLength(clauses.length);
      const models = new Map(modelBindingAssignments(source));
      const prompts = clauses.some(({ branchId }) => branchId)
        ? routePrompts(source, id)
        : new Map<string, string>();
      for (const { role, capability, effort, branchId } of clauses) {
        const matches = dispatches.filter(
          ({ agent_type, reasoning_effort }) =>
            agent_type === role && reasoning_effort === effort,
        );
        expect(matches, `${id} ${role}`).toHaveLength(1);
        const [dispatch] = matches;
        let profile: keyof typeof config.modelProfiles = capability;
        if (role === "reviewer") profile = "balanced";
        if (role === "implementer") profile = "implementation";
        expect(models.get(dispatch.model), `${id} model`).toBe(
          `{{model-codex:${profile}}}`,
        );
        expect(config.modelProfiles[profile].codex).toMatch(/\S/u);
        expect(dispatch.fork_turns, id).toBe("none");
        expect(dispatch.message, id).toMatch(/\S/u);
        if (branchId)
          expect(dispatch.message, branchId).toBe(prompts.get(branchId));
      }
    }
  });

  it("keeps focused specialist dispatch as the existing dynamic exact-configured-role contract", async () => {
    const [owner, source, roles] = await Promise.all([
      readAgentRoutingPolicyOwner(OWNER_PATH),
      readRepoFile("skills/play-agent-dispatch/SKILL.md"),
      readAgentSemanticRoleOwner(AGENT_SPEC_PATH),
    ]);
    const specialist = owner.directChildRoutes.find(
      (route) => route.id === "focused-specialist-dispatch",
    );

    expect(specialist?.ownerSkill).toBe("play-agent-dispatch");
    expect(specialist?.clauses).toEqual([]);
    expect(specialist?.specialistContract).toMatchObject({
      roleCardinality: 7,
      selectionTiming: "before spawn",
      configuration: "exact configured capability/effort",
      sourceDefault: "matching source default",
      scopeAndTermination: "scope/termination",
      externalAuthority: "none",
    });
    expect(roles).toHaveLength(7);
    const profiles = modelProfileBindings(source);
    for (const { capability } of roles) {
      expect(profiles).toContainEqual([
        capability,
        `{{model-codex:${capability}}}`,
      ]);
    }
    expect(documentedDispatches(source, "spawn_agent")).toContainEqual(
      expect.objectContaining({
        agent_type: "SELECTED_ROLE_ID",
        model: "RESOLVED_CODEX_MODEL",
        reasoning_effort: "SELECTED_CODEX_EFFORT",
        fork_turns: "none",
        message: expect.stringMatching(/\S/u),
      }),
    );
  });

  it("keeps the default implementation continuity call configuration-free", async () => {
    const continuity = await readRepoFile(
      "skills/play-subagent-execution/references/lifecycle-status-policy.md",
    );

    expect(documentedDispatches(continuity, "followup_task")).toContainEqual({
      target: "DEFAULT_IMPLEMENTATION_STABLE_SESSION_ID",
      message: expect.stringMatching(/\S/u),
    });
  });

  it("links every consuming route owner to the shared dispatch-ritual reference", async () => {
    const REFERENCE_PATH =
      "skills/play-agent-dispatch/references/dispatch-ritual-usage.md";
    const ownerLink = "references/dispatch-ritual-usage.md";
    const consumerLink =
      "../play-agent-dispatch/references/dispatch-ritual-usage.md";
    const consumingSkills = [
      "play-planning",
      "play-review",
      "play-skill-authoring",
      "play-subagent-execution",
      "pr-merge",
    ] as const;
    const reference = await lstat(REFERENCE_PATH);
    const sources = await Promise.all(
      ["play-agent-dispatch", ...consumingSkills].map(
        async (skill) =>
          [skill, await readRepoFile(`skills/${skill}/SKILL.md`)] as const,
      ),
    );

    expect(reference.isFile(), "dispatch ritual reference is a file").toBe(
      true,
    );
    for (const [skill, source] of sources) {
      const link = skill === "play-agent-dispatch" ? ownerLink : consumerLink;
      expect(
        markdownLinkTargets(source),
        `${skill} links the shared dispatch ritual`,
      ).toContain(link);
    }
    const primingConsumerLink =
      "../../play-agent-dispatch/references/dispatch-ritual-usage.md";
    for (const file of [ISSUE_PRIMING_GATE, ISSUE_PRIMING_RESEARCH]) {
      const source = await readRepoFile(
        `skills/issue-priming-workflow/references/${file}`,
      );
      expect(
        markdownLinkTargets(source),
        `${file} links the shared dispatch ritual`,
      ).toContain(primingConsumerLink);
    }
  });
});
