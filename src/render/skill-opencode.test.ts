import { describe, expect, it } from "vitest";
import { CANONICAL_CAPABILITY_PROFILES } from "../__test-helpers__/fixtures.js";
import { parseFrontmatter } from "./frontmatter.js";
import { renderOpenCodeSkill } from "./skill-opencode.js";

const glossary = {
  model: {
    ...CANONICAL_CAPABILITY_PROFILES,
    balanced: {
      ...CANONICAL_CAPABILITY_PROFILES.balanced,
      opencode: "local/model#high",
    },
  },
  tool: { git: { claude: "c", codex: "x", opencode: "git" } },
  file: { guide: { claude: "c", codex: "x", opencode: "GUIDE.md" } },
};

const source = {
  name: "portable",
  description: "A guide: use #1",
  "allowed-tools": ["Read"],
  requires: ["other"],
};

describe("OpenCode native skills", () => {
  it("emits only native discovery fields and keeps sibling paths and code", () => {
    const body =
      "See ../other/SKILL.md and {{file:guide}}. Run {{tool:git}}.\n\n```text\n{{model:demo}}\n```\n";
    const result = renderOpenCodeSkill({ source, body }, glossary);
    const parsed = parseFrontmatter(result);
    expect(parsed.frontmatter).toEqual({
      name: source.name,
      description: source.description,
    });
    expect(parsed.body).toBe(
      "See ../other/SKILL.md and GUIDE.md. Run git.\n\n```text\n{{model:demo}}\n```\n",
    );
  });

  it("keeps explicit execution bindings distinct from artifact bindings", () => {
    const body =
      "{{model:balanced}} {{model-opencode:balanced}} {{model-codex:balanced}}";
    expect(renderOpenCodeSkill({ source, body }, glossary)).toContain(
      `local/model#high local/model#high ${glossary.model.balanced.codex}`,
    );
  });

  it.each([
    "{{model:efficient}}",
    "{{model-opencode: }}",
    "{{file:guide}}",
    "{{tool:git}}",
  ])("refuses unavailable or malformed binding %s", (body) => {
    const pair = { claude: "same", codex: "same" };
    expect(() =>
      renderOpenCodeSkill(
        { source, body },
        {
          ...glossary,
          file: { guide: pair },
          tool: { git: pair },
        },
      ),
    ).toThrow(/opencode|unsupported model profile/iu);
  });
});
