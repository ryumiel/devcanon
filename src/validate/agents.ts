import { readdir } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { ZodIssue } from "zod";
import {
  AGENT_SOURCE_FIELDS,
  AgentSourceSchema,
  CLAUDE_TARGET_FIELDS,
  CODEX_APPROVAL_POLICY_FIELDS,
  CODEX_APPROVAL_POLICY_GRANULAR_FIELDS,
  CODEX_TARGET_FIELDS,
  OPENCODE_TARGET_FIELDS,
} from "../config/schema.js";
import type { LoadedAgent, LoadedSkill } from "../models/types.js";
import { UserError } from "../utils/errors.js";
import { pathExists, readTextFile } from "../utils/fs.js";
import { getLogger } from "../utils/output.js";

const CODEX_BUILT_IN_AGENT_NAMES = ["default", "worker", "explorer"];

interface LoadAndValidateAgentsOptions {
  strict?: boolean;
  codexEnabled?: boolean;
  opencodeEnabled?: boolean;
}

function collectUnknownFields(
  value: Record<string, unknown>,
  knownKeys: readonly string[],
  pathPrefix = "",
): string[] {
  const known = new Set(knownKeys);
  return Object.keys(value)
    .filter((key) => !known.has(key))
    .map((key) => `${pathPrefix}${key}`);
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function formatZodIssue(issue: ZodIssue): string {
  if (issue.code === "invalid_union") {
    return issue.unionErrors
      .flatMap((unionError) => unionError.issues.map(formatZodIssue))
      .join("; ");
  }

  if (issue.path.length === 0) {
    return issue.message;
  }

  return `${issue.path.join(".")}: ${issue.message}`;
}

export async function loadAndValidateAgents(
  agentsDir: string,
  skills: LoadedSkill[],
  options: boolean | LoadAndValidateAgentsOptions = false,
): Promise<LoadedAgent[]> {
  const strict =
    typeof options === "boolean" ? options : (options.strict ?? false);
  const codexEnabled =
    typeof options === "boolean" ? true : (options.codexEnabled ?? true);
  if (!(await pathExists(agentsDir))) {
    return [];
  }

  const entries = await readdir(agentsDir, { withFileTypes: true });
  const agents: LoadedAgent[] = [];
  const names = new Set<string>();
  const errors: string[] = [];
  const skillNames = new Set(skills.map((s) => s.name));

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".yaml")) continue;

    const filePath = path.join(agentsDir, entry.name);
    const raw = await readTextFile(filePath);
    let parsed: unknown;

    try {
      parsed = parseYaml(raw);
    } catch (e) {
      errors.push(
        `Agent "${entry.name}": invalid YAML - ${(e as Error).message}`,
      );
      continue;
    }

    // Check for unknown fields
    const parsedRecord = asPlainObject(parsed);
    if (parsedRecord) {
      const unknownFields = collectUnknownFields(
        parsedRecord,
        AGENT_SOURCE_FIELDS,
      );

      const claude = asPlainObject(parsedRecord.claude);
      if (claude) {
        unknownFields.push(
          ...collectUnknownFields(claude, CLAUDE_TARGET_FIELDS, "claude."),
        );
      }

      const opencode = asPlainObject(parsedRecord.opencode);
      if (opencode) {
        unknownFields.push(
          ...collectUnknownFields(
            opencode,
            OPENCODE_TARGET_FIELDS,
            "opencode.",
          ),
        );
      }

      const codex = asPlainObject(parsedRecord.codex);
      if (codex) {
        unknownFields.push(
          ...collectUnknownFields(codex, CODEX_TARGET_FIELDS, "codex."),
        );

        const approvalPolicy = asPlainObject(codex.approval_policy);
        if (approvalPolicy) {
          unknownFields.push(
            ...collectUnknownFields(
              approvalPolicy,
              CODEX_APPROVAL_POLICY_FIELDS,
              "codex.approval_policy.",
            ),
          );
          const granular = asPlainObject(approvalPolicy.granular);
          if (granular) {
            unknownFields.push(
              ...collectUnknownFields(
                granular,
                CODEX_APPROVAL_POLICY_GRANULAR_FIELDS,
                "codex.approval_policy.granular.",
              ),
            );
          }
        }
      }

      for (const field of unknownFields) {
        // The schema reports these removed keys as errors in both modes.
        if (["claude.model", "codex.model", "opencode.model"].includes(field))
          continue;
        if (strict) {
          errors.push(`Agent "${entry.name}": unknown field "${field}".`);
        } else {
          getLogger().warn(`Warning: unknown field "${field}" in ${filePath}`);
        }
      }
    }

    const result = AgentSourceSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues.map(formatZodIssue).join("; ");
      errors.push(`Agent "${entry.name}": ${issues}`);
      continue;
    }

    const source = result.data;
    if (
      typeof options !== "boolean" &&
      options.opencodeEnabled &&
      !source.opencode
    ) {
      errors.push(
        `Agent "${source.name}": opencode.permissions is required for OpenCode.`,
      );
    }

    if (names.has(source.name)) {
      errors.push(`Agent "${source.name}": duplicate name.`);
      continue;
    }
    names.add(source.name);

    // Validate skill references
    for (const skillRef of source.skills) {
      if (!skillNames.has(skillRef)) {
        errors.push(
          `Agent "${source.name}": references unknown skill "${skillRef}".`,
        );
      }
    }

    agents.push({ name: source.name, filePath, source });
  }

  // Warn about .yml files
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".yml")) {
      getLogger().warn(
        `Warning: ${entry.name} uses .yml extension. Rename to .yaml to be recognized.`,
      );
    }
  }

  if (errors.length > 0) {
    throw new UserError(
      `Agent validation failed:\n  ${errors.join("\n  ")}`,
      agentsDir,
    );
  }

  if (codexEnabled) {
    for (const builtInName of CODEX_BUILT_IN_AGENT_NAMES) {
      if (!names.has(builtInName)) continue;
      getLogger().warn(
        `Warning: custom agent "${builtInName}" shadows the Codex built-in agent "${builtInName}"; the custom agent takes precedence. Deliberate overrides are valid.`,
      );
    }
  }

  return agents;
}
