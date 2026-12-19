import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { loadConfig } from "../config/load.js";
import { specializeOpenCodeWorkflow } from "./opencode-workflows.js";
import { buildGlossary, resolvePlaceholders } from "./placeholders.js";

function source(name: string) {
  return readFileSync(`skills/${name}/SKILL.md`, "utf8")
    .split(/^---\r?$/m)
    .slice(2)
    .join("---");
}

function render(name: string) {
  return specializeOpenCodeWorkflow(name, source(name));
}

describe("OpenCode workflow instructions", () => {
  it("uses three fresh, response-only review calls while preserving the shared guard steps", () => {
    const body = render("play-review");
    expect(body).toContain("frontier capability and uses the balanced model");
    expect(body).toContain("the controller runs git diff");
    expect(body).toContain("Stop on truncation");
    expect(body.match(/\{\{model-opencode:balanced\}\}/g)).toHaveLength(3);
    expect(body).not.toMatch(
      /Codex\.spawn_agent|model-codex:|fork_turns|reasoning_effort/,
    );
    expect(
      [
        ...body.matchAll(
          /subagent\(\{ agent: "([^"]+)", description: "[^"]+", prompt: (\w+) \}\)/g,
        ),
      ].map((match) => match.slice(1)),
    ).toEqual([
      ["assessor", "SEMANTIC_REVIEW_CONTEXT_PROMPT"],
      ["reviewer", "INDEPENDENT_REVIEW_PROMPT"],
      ["reviewer", "TARGETED_VERIFICATION_CRITIC_PROMPT"],
    ]);
    for (const text of [
      "effective child definition",
      "provider models and variants",
      "forbid ambient inheritance",
      "unless the user explicitly requested",
      "stale, incomplete",
      "PR posting separately gated",
    ]) {
      expect(body).toContain(text);
    }
    const guards = /```bash[\s\S]*?```/g;
    expect(body.match(guards)).toEqual(source("play-review").match(guards));
    expect(body).toContain("GUARD-001");
  });

  it("keeps specialist limits and the separate Codex design binding", () => {
    const body = render("play-agent-dispatch");
    expect(body).toContain("agent = SELECTED_ROLE_ID");
    expect(body).toContain("{{model-opencode:frontier}}");
    expect(body).toContain("efficient `{{model-opencode:efficient}}`");
    expect(body).toContain(
      "implementation `{{model-opencode:implementation}}`",
    );
    expect(body).toContain(
      'Use model `{{model-codex:balanced}}` with `reasoning_effort = "high"`',
    );
    expect(body).not.toMatch(
      /Codex\.spawn_agent|RESOLVED_CODEX_MODEL|codex_sandbox/,
    );
    expect(body).toContain("response-only leaf with zero");
    expect(body).toContain("Never substitute general, explore");
  });

  it("matches the shared declaration for a focused OpenCode deep-reviewer", async () => {
    const config = await loadConfig(path.resolve("devcanon.config.yaml"), true);
    for (const [profile, entry] of Object.entries(config.modelProfiles)) {
      entry.opencode = `fixture/${profile}#test`;
    }
    const policy = readFileSync(
      "docs/guidelines/agent-routing-and-mutation-policy.md",
      "utf8",
    ).split("### Focused Specialist Dispatch Declaration Obligation")[1];
    const procedure = resolvePlaceholders(
      render("play-agent-dispatch"),
      "opencode",
      buildGlossary(config),
      { skillName: "play-agent-dispatch", target: "opencode" },
    );
    const role = parse(readFileSync("agents/deep-reviewer.yaml", "utf8"));
    const declaration = {
      route_id: "focused-specialist-dispatch",
      target_id: "opencode",
      selected_role_id: "deep-reviewer",
      scope: "Review cancellation ordering in the worker shutdown diff",
      termination: "Return findings response-only with zero handoffs",
      context_ref: "worker-shutdown@7ac291e",
      approval_ref: "review-request-17",
      capability: "frontier",
      source_authority: "source-immutable",
      external_authority: "none",
      default_network: "none",
      permissions: role.opencode.permissions,
      model: "fixture/frontier#test",
    };
    expect(role.name).toBe(declaration.selected_role_id);
    expect(role.capability).toBe(declaration.capability);
    expect(declaration.permissions[0]).toEqual({
      action: "*",
      resource: "*",
      effect: "deny",
    });
    expect(procedure).toContain(
      `Architect and deep-reviewer require ${role.opencode.modelProfile} \`${declaration.model}\``,
    );
    for (const contract of [policy, procedure]) {
      const controller = contract.match(/`route_id`[^.]+?`approval_ref`/)?.[0];
      const derived = contract.match(
        /For `target_id` = `opencode`, the additional required fields are exactly\s+([^.]+)\./,
      )?.[1];
      const fields = [...`${controller} ${derived}`.matchAll(/`([^`]+)`/g)]
        .map((match) => match[1])
        .filter((field) => field !== declaration.route_id);
      expect(controller).toContain(`\`${declaration.route_id}\``);
      expect(fields.sort()).toEqual(Object.keys(declaration).sort());
    }
    expect(policy).toMatch(
      /Reject\s+extra fields, including `effort`, `claude_tools`, `codex_sandbox`/,
    );
    expect(procedure).toContain("Reject missing or extra fields");
  });

  it("binds the attestation continuation to the same OpenCode agent and session", () => {
    const name = "play-subagent-execution";
    const body = render(name);
    expect(body).not.toContain("followup_task");
    const continuation = (text: string, tool: string) =>
      text
        .split(/\r?\n\r?\n/)
        .filter(
          (paragraph) =>
            paragraph.includes(`\`${tool}\``) &&
            paragraph.includes("`Verified Auto-Route Attestation`") &&
            paragraph.includes("`unverified`"),
        );
    expect(continuation(source(name), "followup_task")).toHaveLength(1);
    const guards = continuation(body, "subagent");
    expect(guards).toHaveLength(1);
    expect(guards[0]).toMatch(/`subagent`\s+with the same agent and sessionID/);
  });

  it("preserves unrelated explicit execution and unrelated skills", () => {
    const example = "Codex.spawn_agent({ model: '{{model-codex:balanced}}' })";
    expect(specializeOpenCodeWorkflow("custom", example)).toBe(example);
    for (const name of [
      "play-review",
      "play-agent-dispatch",
      "play-planning",
      "issue-worktree-setup",
      "pr-merge",
      "issue-priming-workflow",
    ]) {
      const unrelated = `${source(name).trimStart().split("\n")[0]}\n\n${example}`;
      expect(specializeOpenCodeWorkflow(name, unrelated)).toBe(unrelated);
      const withExample = `${source(name)}\n\`EXAMPLE_MODEL = "{{model-codex:balanced}}"\`\n${example}`;
      expect(specializeOpenCodeWorkflow(name, withExample)).toContain(
        `\`EXAMPLE_MODEL = "{{model-codex:balanced}}"\`\n${example}`,
      );
    }
  });

  it.each([
    {
      name: "play-subagent-execution",
      agents: ["implementer", "executor", "reviewer", "reviewer", "reviewer"],
      profiles: [
        "implementation",
        "efficient",
        "balanced",
        "balanced",
        "balanced",
      ],
      guard: "only when all five exact guardrails pass",
    },
    {
      name: "play-planning",
      agents: ["reviewer"],
      profiles: ["balanced"],
      guard: "planning-review/combined-v1",
    },
    {
      name: "play-skill-authoring",
      agents: ["assessor"],
      profiles: ["balanced"],
      guard:
        "include the expected answer, pass/fail criteria, or equivalent hints",
    },
    {
      name: "pr-merge",
      agents: ["investigator", "executor", "implementer"],
      profiles: ["balanced", "efficient", "implementation"],
      guard: "baseline cleanup succeeds, and its anchored head remains current",
    },
    {
      name: "issue-priming-workflow",
      agents: ["assessor", "investigator", "investigator"],
      profiles: ["balanced", "balanced", "balanced"],
      guard: "Do not dispatch a research child",
    },
  ])(
    "keeps $name route selection, role profiles and mutation limits",
    ({ name, agents, profiles, guard }) => {
      const original = source(name);
      const body = render(name);
      expect(body).not.toMatch(
        /Codex\.spawn_agent|model-codex:|fork_turns|reasoning_effort|`agent_type`/,
      );
      const calls = [
        ...body.matchAll(
          /subagent\(\{ agent: "(\w+)", description: "\w+", prompt: (\w+) \}\)/g,
        ),
      ];
      expect(calls.map((match) => match[1])).toEqual(agents);
      expect(
        [...body.matchAll(/\{\{model-opencode:(\w+)\}\}/g)].map(
          (match) => match[1],
        ),
      ).toEqual(profiles);
      expect(body).toContain(guard);
      expect(body).toContain("without fallback");
      const authority = /`(?:source-(?:im)?mutable|external_authority: none)`/g;
      expect(body.match(authority)).toEqual(original.match(authority));
      const callSource =
        name === "issue-priming-workflow"
          ? ["phase-2-complexity-gate", "phase-3-research-controller"]
              .map((file) =>
                readFileSync(`skills/${name}/references/${file}.md`, "utf8"),
              )
              .join("\n")
          : original;
      expect(calls.map((match) => match[2])).toEqual(
        [...callSource.matchAll(/message: (\w+_PROMPT),/g)].map(
          (match) => match[1],
        ),
      );
      if (name === "issue-priming-workflow") {
        expect(body).toContain("Replace their Codex calls");
        expect(body).toContain("network authorization");
      }
    },
  );

  it("preserves native continuation identity and lifecycle status tokens", () => {
    const body = render("subagent-lifecycle");
    const section = body.split("## OpenCode V2 lifecycle")[1].split(/\n## /)[0];
    expect(section).toMatch(/subagent\s+with the same agent and sessionID/);
    expect(section).toContain("closed=yes");
    expect(section).toContain("close-unavailable: inventory-only");
    expect(body).not.toContain("continuation uses `followup_task`");
  });

  it("checks the effective checkout before writes and preserves both on mismatch", () => {
    const body = render("issue-worktree-setup");
    for (const check of [
      "session directory",
      "git worktree list",
      "--git-common-dir",
      "git symbolic-ref",
      "leave both checkouts intact",
    ]) {
      expect(body).toContain(check);
    }
  });

  it.each(["issue-batch-routing", "issue-batch-coordination"])(
    "distinguishes controller and owner identity in %s",
    (name) => {
      const body = render(name);
      for (const check of [
        "host=opencode",
        "service_id",
        "session_id",
        "OPENCODE_SESSION_ID",
        "live top-level session",
        "owner_session_id and owner_host_id",
        "opencode.session.create without requested ID and metadata cannot satisfy",
        "issue-batch-coordination/references/batch-ledger-usage.md",
        "observed message ID",
        "before retry",
        "manual step",
      ]) {
        expect(body).toContain(check);
      }
      expect(body.endsWith(source(name))).toBe(true);
    },
  );

  it.each([
    "github-issue-priming",
    "linear-issue-priming",
    "issue-priming-workflow",
  ])("requires the executing owner in %s", (name) => {
    expect(render(name)).toContain("owner's host-provided OPENCODE_SESSION_ID");
  });
});
