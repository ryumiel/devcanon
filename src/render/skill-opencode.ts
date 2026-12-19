import { stringify } from "yaml";
import { specializeOpenCodeWorkflow } from "./opencode-workflows.js";
import {
  type PlaceholderGlossary,
  resolvePlaceholders,
} from "./placeholders.js";
import type { SkillInput } from "./skill-shared.js";

export function renderOpenCodeSkill(
  { source, body }: SkillInput,
  glossary: PlaceholderGlossary,
): string {
  const { name, description } = source;
  const header = stringify({ name, description }, { lineWidth: 0 });
  const instructions = resolvePlaceholders(
    specializeOpenCodeWorkflow(name, body),
    "opencode",
    glossary,
    {
      skillName: name,
      target: "opencode",
    },
  );
  return `---\n${header}---\n${instructions}`;
}
