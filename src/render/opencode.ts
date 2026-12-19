import path from "node:path";
import { stringify } from "yaml";
import { OpenCodeAgentSchema, type ResolvedConfig } from "../config/schema.js";
import type {
  LoadedAgent,
  LoadedSkill,
  RenderedAgent,
} from "../models/types.js";
import { UserError } from "../utils/errors.js";
import { sha256 } from "../utils/hash.js";
import { resolveProfileModel } from "./capability-profiles.js";

export function renderOpenCodeAgent(
  agent: LoadedAgent,
  _skillMap: Map<string, LoadedSkill>,
  config: ResolvedConfig,
): RenderedAgent {
  const result = OpenCodeAgentSchema.safeParse(agent.source.opencode);
  if (!result.success) {
    throw new UserError(
      `Agent "${agent.name}" requires valid opencode.permissions: ${result.error.message}`,
      agent.filePath,
    );
  }
  const { modelProfile, permissions } = result.data;
  const model =
    modelProfile === undefined
      ? undefined
      : resolveProfileModel(
          modelProfile,
          "opencode",
          config.modelProfiles,
          agent.filePath,
        );
  const header = stringify(
    {
      description: agent.source.description,
      mode: "subagent",
      model,
      permissions,
    },
    { lineWidth: 0 },
  );
  const body = agent.source.instructions.replace(/\r\n?/g, "\n").trimEnd();
  const content = `---\n${header}---\n\n${body}\n`;
  const filename = `${agent.name}.md`;
  return {
    target: "opencode",
    type: "agent",
    name: agent.name,
    sourcePath: agent.filePath,
    generatedPath: path.join(
      config.library.generatedDir,
      "opencode",
      "agents",
      filename,
    ),
    installedPath: path.join(config.targets.opencode.agentsHome, filename),
    content,
    contentHash: sha256(content),
  };
}
