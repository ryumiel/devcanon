import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { UserError } from "../utils/errors.js";
import { pathExists, readTextFile } from "../utils/fs.js";
import { getLogger } from "../utils/output.js";
import { resolveFromBase } from "../utils/paths.js";
import { CLI_COMMAND, CONFIG_ENV_VAR, CONFIG_FILE_NAME } from "./identity.js";
import {
  CODEX_CONFIG_TARGET_FIELDS,
  CONFIG_TARGET_FIELDS,
  CONFIG_TOP_LEVEL_KEYS,
  type Config,
  ConfigSchema,
  type InstallMode,
  type ResolvedConfig,
  TARGETS,
} from "./schema.js";

const KNOWN_CONFIG_KEYS = new Set<string>(CONFIG_TOP_LEVEL_KEYS);
const KNOWN_TARGETS = new Set<string>(TARGETS);
const KNOWN_TARGET_KEYS = new Set<string>(CONFIG_TARGET_FIELDS);
const KNOWN_CODEX_TARGET_KEYS = new Set<string>(CODEX_CONFIG_TARGET_FIELDS);

export async function findConfigPath(explicitPath?: string): Promise<string> {
  if (explicitPath !== undefined) {
    if (explicitPath.length === 0) {
      throw new UserError("Config path must not be empty.");
    }
    const resolved = path.resolve(explicitPath);
    if (await pathExists(resolved)) return resolved;
    throw new UserError(
      `Config file not found: ${explicitPath}`,
      explicitPath,
      "Check the path and try again.",
    );
  }

  const envPath = process.env[CONFIG_ENV_VAR];
  if (envPath) {
    const resolved = path.resolve(envPath);
    if (await pathExists(resolved)) return resolved;
    throw new UserError(
      `Config file from ${CONFIG_ENV_VAR} not found: ${envPath}`,
      envPath,
      "Check the environment variable value.",
    );
  }

  const cwdPath = path.resolve(CONFIG_FILE_NAME);
  if (await pathExists(cwdPath)) return cwdPath;

  throw new UserError(
    `No ${CONFIG_FILE_NAME} found in current directory.`,
    undefined,
    `Run "${CLI_COMMAND} init" to create one.`,
  );
}

export async function loadConfig(
  explicitPath?: string,
  strict = false,
): Promise<ResolvedConfig> {
  const configPath = await findConfigPath(explicitPath);
  return loadConfigAtPath(configPath, strict);
}

export async function loadConfigAtPath(
  configPath: string,
  strict = false,
): Promise<ResolvedConfig> {
  const raw = await readTextFile(configPath);
  let parsed: unknown;

  try {
    parsed = parseYaml(raw);
  } catch (error) {
    throw new UserError(
      `Invalid config YAML: ${(error as Error).message}`,
      configPath,
    );
  }

  preflightConfigVersion(parsed, configPath);

  if (strict) {
    const result = ConfigSchema.safeParse(parsed);
    const unknownFields = collectUnknownConfigFields(parsed);
    if (!result.success) {
      throw new UserError(
        `Invalid config: ${[
          ...result.error.issues.map((issue) => issue.message),
          ...unknownFields.map(
            (field) => `unknown config field ${JSON.stringify(field)}`,
          ),
        ].join(", ")}`,
        configPath,
      );
    }
    if (unknownFields.length > 0) {
      throw new UserError(
        `Invalid config: ${unknownFields
          .map((field) => `unknown config field ${JSON.stringify(field)}`)
          .join(", ")}`,
        configPath,
      );
    }
    return resolveConfig(result.data, configPath);
  }

  // In normal mode, validate and warn about unknown fields
  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new UserError(
      `Invalid config: ${result.error.issues.map((i) => i.message).join(", ")}`,
      configPath,
    );
  }

  for (const field of collectUnknownConfigFields(parsed)) {
    getLogger().warn(
      `Warning: unknown config field ${JSON.stringify(field)} in ${configPath}`,
    );
  }

  return resolveConfig(result.data, configPath);
}

function preflightConfigVersion(parsed: unknown, configPath: string): void {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return;
  }

  const parsedRecord = parsed as Record<string, unknown>;
  if (parsedRecord.version === 1 || parsedRecord.version === 2) {
    throw new UserError(
      `Config version ${parsedRecord.version} is no longer supported.`,
      configPath,
      "Migrate to version: 3 and define the required modelProfiles catalog.",
    );
  }

  for (const field of ["modelTiers", "capabilityProfiles"]) {
    if (Object.hasOwn(parsedRecord, field)) {
      throw new UserError(
        `Config field "${field}" is no longer supported.`,
        configPath,
        "Use modelProfiles with efficient, balanced, frontier, and implementation entries.",
      );
    }
  }
}

function collectUnknownConfigFields(parsed: unknown): string[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }

  const parsedRecord = parsed as Record<string, unknown>;
  const unknownFields = Object.keys(parsedRecord)
    .filter((key) => !KNOWN_CONFIG_KEYS.has(key))
    .map((key) => key);

  collectUnknownTargetFields(parsedRecord, unknownFields);

  return unknownFields;
}

function collectUnknownTargetFields(
  parsedRecord: Record<string, unknown>,
  unknownFields: string[],
): void {
  const targets = parsedRecord.targets;
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) {
    return;
  }

  const targetRecord = targets as Record<string, unknown>;
  for (const [targetName, targetValue] of Object.entries(targetRecord)) {
    if (!KNOWN_TARGETS.has(targetName)) {
      unknownFields.push(`targets.${targetName}`);
      continue;
    }
    if (
      !targetValue ||
      typeof targetValue !== "object" ||
      Array.isArray(targetValue)
    ) {
      continue;
    }

    const knownKeys =
      targetName === "codex" ? KNOWN_CODEX_TARGET_KEYS : KNOWN_TARGET_KEYS;
    for (const key of Object.keys(targetValue)) {
      if (!knownKeys.has(key)) {
        unknownFields.push(`targets.${targetName}.${key}`);
      }
    }
  }
}

function resolveConfig(config: Config, configPath: string): ResolvedConfig {
  const configDir = path.dirname(path.resolve(configPath));
  const defaultMode = config.defaults.installMode;
  const opencode = config.targets.opencode;
  const xdg = process.env.XDG_CONFIG_HOME;
  // A root-relative Windows path (e.g. \config) follows the current drive.
  const absoluteXdg =
    xdg &&
    path.isAbsolute(xdg) &&
    (process.platform !== "win32" || path.parse(xdg).root.length > 1);
  const openCodeHome = path.join(
    absoluteXdg ? xdg : path.join(os.homedir(), ".config"),
    "opencode",
  );

  function resolveTargetInstallMode(
    targetMode: InstallMode | undefined,
  ): InstallMode {
    return targetMode ?? defaultMode;
  }

  return {
    configDir,
    library: {
      skillsDir: resolveFromBase(config.library.skillsDir, configDir),
      agentsDir: resolveFromBase(config.library.agentsDir, configDir),
      generatedDir: resolveFromBase(config.library.generatedDir, configDir),
    },
    targets: {
      opencode: {
        enabled: opencode?.enabled ?? false,
        skillsHome: resolveFromBase(
          opencode?.skillsHome ?? path.join(openCodeHome, "skills"),
          configDir,
        ),
        agentsHome: resolveFromBase(
          opencode?.agentsHome ?? path.join(openCodeHome, "agents"),
          configDir,
        ),
        installMode: resolveTargetInstallMode(opencode?.installMode),
      },
      claude: {
        enabled: config.targets.claude.enabled,
        skillsHome: resolveFromBase(
          config.targets.claude.skillsHome,
          configDir,
        ),
        agentsHome: resolveFromBase(
          config.targets.claude.agentsHome,
          configDir,
        ),
        installMode: resolveTargetInstallMode(
          config.targets.claude.installMode,
        ),
      },
      codex: {
        enabled: config.targets.codex.enabled,
        skillsHome: resolveFromBase(config.targets.codex.skillsHome, configDir),
        agentsHome: resolveFromBase(config.targets.codex.agentsHome, configDir),
        installMode: resolveTargetInstallMode(config.targets.codex.installMode),
        ...(config.targets.codex.skillDisplayNameSuffix
          ? {
              skillDisplayNameSuffix:
                config.targets.codex.skillDisplayNameSuffix,
            }
          : {}),
      },
    },
    defaults: {
      installMode: config.defaults.installMode,
      overwritePolicy: config.defaults.overwritePolicy,
      cleanManagedOutputs: config.defaults.cleanManagedOutputs,
    },
    platform: {
      windowsSymlinkFallback: config.platform.windowsSymlinkFallback,
    },
    manifest: {
      path: resolveFromBase(config.manifest.path, configDir),
    },
    modelProfiles: config.modelProfiles,
    toolNames: config.toolNames,
    fileArtifacts: config.fileArtifacts,
  };
}
