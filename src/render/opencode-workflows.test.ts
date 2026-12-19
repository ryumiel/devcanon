import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { specializeOpenCodeWorkflow } from "./opencode-workflows.js";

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
    expect(body).toContain(
      'Use model `{{model-codex:balanced}}` with `reasoning_effort = "high"`',
    );
    expect(body).not.toMatch(
      /Codex\.spawn_agent|RESOLVED_CODEX_MODEL|codex_sandbox/,
    );
    expect(body).toContain("response-only leaf with zero");
    expect(body).toContain("Never substitute general, explore");
  });

  it("preserves unrelated explicit execution and unrelated skills", () => {
    const example = "Codex.spawn_agent({ model: '{{model-codex:balanced}}' })";
    expect(specializeOpenCodeWorkflow("custom", example)).toBe(example);
    expect(specializeOpenCodeWorkflow("play-review", example)).toContain(
      example,
    );
  });

  it("uses the child session for continuation and requires observed closure", () => {
    const body = render("subagent-lifecycle");
    expect(body).toContain("same agent and sessionID");
    expect(body).toContain(
      "Idle, interruption and archival never establish closure",
    );
    expect(body).toContain("successful close for this child");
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
        "opencode.session.create",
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
