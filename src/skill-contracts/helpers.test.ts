import { describe, expect, it } from "vitest";
import {
  getMarkdownSection,
  markdownAnchorIds,
  markdownLinkTargets,
} from "../__test-helpers__/skill-contracts.js";

describe("skill contract markdown helpers", () => {
  it("resolves links before a heading using the first definition in the full document", () => {
    const source = [
      "[Early procedure][gate]",
      "",
      "## Complexity Gate",
      "",
      "[Later procedure](references/later.md)",
      "",
      "[gate]: references/first.md",
      "[gate]: references/duplicate.md",
    ].join("\n");
    expect(markdownLinkTargets(source, "complexity-gate")).toEqual([
      "references/first.md",
    ]);
    expect(markdownLinkTargets(source)).toEqual([
      "references/first.md",
      "references/later.md",
    ]);
  });

  it("reads explicit anchors from HTML attributes without treating comments or data attributes as destinations", () => {
    const source = [
      "## Real Heading",
      "",
      '<a id="phase-4"></a>',
      '<a name="legacy"></a>',
      '<div data-id="data-anchor" title="embedded id"></div>',
      '<!-- <a id="comment-anchor"></a> -->',
      '<script>const tag = "<a id=raw-text-anchor></a>";</script>',
    ].join("\n");
    expect([...markdownAnchorIds(source)]).toEqual([
      "real-heading",
      "phase-4",
      "legacy",
    ]);
  });

  it("ignores headings inside fenced markdown examples when extracting sections", () => {
    const source = [
      "## Draft Shape",
      "",
      "The section explains the issue body template.",
      "",
      "```markdown",
      "## Problem",
      "",
      "Example problem text.",
      "```",
      "",
      "The section continues after the fenced example.",
      "",
      "## Next Section",
      "",
      "This content belongs elsewhere.",
    ].join("\n");

    const section = getMarkdownSection(source, "Draft Shape");

    expect(section).toContain("## Problem");
    expect(section).toContain(
      "The section continues after the fenced example.",
    );
    expect(section).not.toContain("## Next Section");
  });

  it("ignores matching start headings inside fenced examples", () => {
    const source = [
      "## Template Container",
      "",
      "```markdown",
      "## Target",
      "",
      "Template-only content.",
      "```",
      "",
      "## Target",
      "",
      "Real section content.",
      "",
      "## Next Section",
      "",
      "This content belongs elsewhere.",
    ].join("\n");

    const section = getMarkdownSection(source, "Target");

    expect(section).toContain("Real section content.");
    expect(section).not.toContain("Template-only content.");
    expect(section).not.toContain("## Next Section");
  });

  it("tracks opening fence length before treating shorter inner fences as boundaries", () => {
    const source = [
      "## Outer Section",
      "",
      "````markdown",
      "```markdown",
      "## Inner Template Heading",
      "```",
      "````",
      "",
      "The real section continues after the nested example.",
      "",
      "## Next Section",
      "",
      "This content belongs elsewhere.",
    ].join("\n");

    const section = getMarkdownSection(source, "Outer Section");

    expect(section).toContain("## Inner Template Heading");
    expect(section).toContain(
      "The real section continues after the nested example.",
    );
    expect(section).not.toContain("## Next Section");
  });
});
