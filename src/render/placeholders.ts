import { CONFIG_FILE_NAME } from "../config/identity.js";
import {
  type FileArtifacts,
  ModelProfileSchema,
  type ModelProfiles,
  PLACEHOLDER_KEY,
  type ResolvedConfig,
  type Target,
  type ToolNames,
} from "../config/schema.js";
import { UserError } from "../utils/errors.js";
import { parseMarkdownStructure } from "../utils/markdown-structure.js";
import { resolveProfileModel } from "./capability-profiles.js";

/**
 * Matches an optional escape (`\`) followed by `{{namespace:value}}`.
 * Namespace uses letters, digits, underscores, and hyphens.
 * Value uses `[\w-]+` to support kebab-case keys (e.g. `task-tracker`).
 * The captured key is then re-validated per-namespace against the stricter
 * config-time format in `substituteActiveSource`, so e.g.
 * `{{tool:taskTracker}}`
 * yields a clear "invalid key" error instead of "unknown key".
 */
const ACTIVE_PLACEHOLDER =
  /(?:(\\)?\{\{([\w-]+):([\w-]+)\}\}|(?<!\\)\{\{(model|model-codex|model-opencode):([^{}\r\n]*)\}\})/g;

export interface PlaceholderGlossary {
  sourcePath?: string;
  model: ModelProfiles;
  tool?: ToolNames;
  file?: FileArtifacts;
}

export interface PlaceholderRenderContext {
  skillName: string;
  target: Target;
}

const SUPPORTED_NAMESPACES = [
  "model",
  "model-codex",
  "tool",
  "file",
  "model-opencode",
] as const;
type SupportedNamespace = (typeof SUPPORTED_NAMESPACES)[number];

const NAMESPACE_CONFIG_KEY: Record<SupportedNamespace, string> = {
  model: "modelProfiles",
  "model-codex": "modelProfiles",
  "model-opencode": "modelProfiles",
  tool: "toolNames",
  file: "fileArtifacts",
};

const NAMESPACE_KEY_FORMAT: Record<"tool" | "file", RegExp> = {
  tool: PLACEHOLDER_KEY,
  file: PLACEHOLDER_KEY,
};

function isSupportedNamespace(value: string): value is SupportedNamespace {
  return (SUPPORTED_NAMESPACES as readonly string[]).includes(value);
}

export function buildGlossary(config: ResolvedConfig): PlaceholderGlossary {
  return {
    model: config.modelProfiles,
    tool: config.toolNames,
    file: config.fileArtifacts,
  };
}

export function resolvePlaceholders(
  input: string,
  target: Target,
  glossary: PlaceholderGlossary,
  context?: PlaceholderRenderContext,
): string {
  if (!input.includes("{{")) return input;

  const out: string[] = [];
  let cursor = 0;

  for (const range of parseMarkdownStructure(input).blockCodeRanges()) {
    out.push(
      substituteActiveSource(
        input.slice(cursor, range.start),
        target,
        glossary,
        context,
      ),
      input.slice(range.start, range.end),
    );
    cursor = range.end;
  }
  out.push(
    substituteActiveSource(input.slice(cursor), target, glossary, context),
  );

  return out.join("");
}

function substituteActiveSource(
  source: string,
  target: Target,
  glossary: PlaceholderGlossary,
  context: PlaceholderRenderContext | undefined,
): string {
  return source.replace(
    ACTIVE_PLACEHOLDER,
    (_match, esc, namespace, value, malformedNamespace, malformedValue) => {
      if (malformedNamespace !== undefined) {
        throw unsupportedModelPlaceholderError(
          malformedValue,
          context,
          malformedNamespace,
        );
      }
      if (esc) {
        return `{{${namespace}:${value}}}`;
      }
      if (!isSupportedNamespace(namespace)) {
        throw renderError(
          `unknown placeholder namespace "${namespace}" — supported: ${SUPPORTED_NAMESPACES.join(", ")}`,
          context,
        );
      }
      if (namespace !== "tool" && namespace !== "file") {
        return resolveModelPlaceholder(
          value,
          namespace === "model-codex"
            ? "codex"
            : namespace === "model-opencode"
              ? "opencode"
              : target,
          glossary,
          context,
          namespace,
        );
      }
      if (!NAMESPACE_KEY_FORMAT[namespace].test(value)) {
        throw renderError(
          `invalid ${namespace} placeholder key "${value}" — ${formatKeyHint(namespace)}`,
          context,
        );
      }
      const configKey = NAMESPACE_CONFIG_KEY[namespace];
      const dict = glossary[namespace];
      // Never resolve prototype-chain keys such as "constructor".
      const entry =
        dict && Object.hasOwn(dict, value) ? dict[value] : undefined;
      const binding = entry?.[target];
      if (binding) return binding;
      const missing = `Missing ${configKey}.${value}.${target} binding`;
      if (target === "opencode") {
        throw new UserError(missing, glossary.sourcePath);
      }
      if (!dict) {
        throw renderError(
          `${configKey} not configured — define ${configKey} in ${CONFIG_FILE_NAME}`,
          context,
        );
      }
      if (!entry) {
        throw renderError(
          `unknown ${namespace} key "${value}" — define it under ${configKey} in config`,
          context,
        );
      }
      throw renderError(missing, context);
    },
  );
}

function resolveModelPlaceholder(
  value: string,
  target: Target,
  glossary: PlaceholderGlossary,
  context: PlaceholderRenderContext | undefined,
  namespace = "model",
): string {
  const profile = ModelProfileSchema.safeParse(value);
  if (!profile.success || !Object.hasOwn(glossary.model, profile.data)) {
    throw unsupportedModelPlaceholderError(value, context, namespace);
  }

  return resolveProfileModel(
    profile.data,
    target,
    glossary.model,
    glossary.sourcePath,
  );
}

function unsupportedModelPlaceholderError(
  value: string,
  context: PlaceholderRenderContext | undefined,
  namespace = "model",
): Error {
  const token = `{{${namespace}:${value}}}`;
  const supported = ModelProfileSchema.options
    .map((capability) => `{{${namespace}:${capability}}}`)
    .join(", ");
  return renderError(
    `unsupported model profile "${value}" in token "${token}" — use ${supported}; the ${NAMESPACE_CONFIG_KEY.model} catalog in ${CONFIG_FILE_NAME} defines the target model strings`,
    context,
  );
}

function renderError(
  message: string,
  context: PlaceholderRenderContext | undefined,
): Error {
  if (!context) return new Error(message);
  return new Error(
    `Skill "${context.skillName}" (${context.target}): ${message}`,
  );
}

function formatKeyHint(namespace: SupportedNamespace): string {
  return `${namespace} keys must match /^[a-z0-9][a-z0-9-]*$/ (lowercase, digits, hyphens)`;
}
