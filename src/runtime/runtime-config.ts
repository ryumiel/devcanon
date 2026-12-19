import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isModelId } from "../config/model-id.js";

export const RUNTIME_CONFIG_SCHEMA = "devcanon/runtime-config/v2";

const PROFILE_NAMES = [
  "efficient",
  "balanced",
  "frontier",
  "implementation",
] as const;
const REQUIRED_TARGETS = ["claude", "codex"] as const;

export interface RuntimeModelProfiles {
  efficient: RuntimeModelProfile;
  balanced: RuntimeModelProfile;
  frontier: RuntimeModelProfile;
  implementation: Omit<RuntimeModelProfile, "claude">;
}

export interface RuntimeModelProfile {
  claude: string;
  codex: string;
  opencode?: string;
}

export interface RuntimeConfigCatalog {
  schema: typeof RUNTIME_CONFIG_SCHEMA;
  modelProfiles: RuntimeModelProfiles;
}

export function runtimeConfigPath(): string {
  return fileURLToPath(
    new URL("../../config/runtime-config.json", import.meta.url),
  );
}

export async function loadRuntimeConfigCatalog(): Promise<RuntimeConfigCatalog> {
  const catalogPath = runtimeConfigPath();
  try {
    const bundleRoot = fileURLToPath(new URL("../..", import.meta.url));
    const configDirectory = path.dirname(catalogPath);
    const configStat = await lstat(configDirectory);
    if (!configStat.isDirectory() || configStat.isSymbolicLink()) {
      throw new Error("config directory is not a real directory");
    }
    if (!(await lstat(catalogPath)).isFile()) {
      throw new Error("not a regular file");
    }
    const physicalBundleRoot = await realpath(bundleRoot);
    const physicalConfigDirectory = await realpath(configDirectory);
    const physicalCatalogPath = await realpath(catalogPath);
    if (
      !isPathInside(physicalBundleRoot, physicalConfigDirectory) ||
      !isPathInside(physicalConfigDirectory, physicalCatalogPath)
    ) {
      throw new Error("catalog path escapes the runtime bundle");
    }
    const raw = await readFile(catalogPath, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    assertNoDuplicateJsonObjectKeys(raw);
    return parseRuntimeConfigCatalog(parsed);
  } catch (error) {
    throw new Error(
      `invalid runtime configuration catalog: ${(error as Error).message}`,
    );
  }
}

function isPathInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

export function getRuntimeConfigValue(
  catalog: RuntimeConfigCatalog,
  key: string,
): string {
  if (!isSafeKey(key)) throw new Error(`invalid configuration key: ${key}`);

  let value: unknown = catalog;
  for (const segment of key.split(".")) {
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !Object.hasOwn(value, segment)
    ) {
      throw new Error(`configuration key not found: ${key}`);
    }
    value = (value as Record<string, unknown>)[segment];
  }
  if (typeof value !== "string") {
    throw new Error(`configuration key is not a scalar value: ${key}`);
  }
  return value;
}

export function parseRuntimeConfigCatalog(
  value: unknown,
): RuntimeConfigCatalog {
  if (!isExactObject(value, ["schema", "modelProfiles"])) {
    throw new Error(
      "catalog envelope must contain only schema and modelProfiles",
    );
  }
  if (value.schema !== RUNTIME_CONFIG_SCHEMA) {
    throw new Error(
      `unsupported runtime configuration schema: ${String(value.schema)}`,
    );
  }
  if (!isExactObject(value.modelProfiles, PROFILE_NAMES)) {
    throw new Error(
      "modelProfiles must contain efficient, balanced, frontier, and implementation",
    );
  }

  for (const profileName of PROFILE_NAMES) {
    const profile = value.modelProfiles[profileName];
    const targets =
      profileName === "implementation" ? ["codex"] : REQUIRED_TARGETS;
    if (
      !isExactObject(profile, targets) &&
      !isExactObject(profile, [...targets, "opencode"])
    ) {
      throw new Error(
        `${profileName} must contain ${targets.join(" and ")} and optionally opencode`,
      );
    }
    if (
      Object.hasOwn(profile, "opencode") &&
      !isOpenCodeModel(profile.opencode)
    ) {
      throw new Error(
        `${profileName}.opencode must use provider/model or provider/model#variant`,
      );
    }
    for (const targetName of targets) {
      if (!isModelId(profile[targetName])) {
        throw new Error(
          `${profileName}.${targetName} must be a nonblank render-safe model identifier`,
        );
      }
    }
  }
  return value as unknown as RuntimeConfigCatalog;
}

// Mirror OpenCodeModelSchema without bringing Zod into the passive bundle.
function isOpenCodeModel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]*\/[A-Za-z0-9._:@+-]+(?:\/[A-Za-z0-9._:@+-]+)*(?:#[A-Za-z0-9._+-]+)?$/u.test(
      value,
    )
  );
}

function isExactObject(
  value: unknown,
  expectedKeys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => Object.hasOwn(value, key))
  );
}

function isSafeKey(key: string): boolean {
  const segments = key.split(".");
  return (
    key.length > 0 &&
    segments.every(
      (segment) =>
        /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(segment) &&
        !["__proto__", "constructor", "prototype"].includes(segment),
    )
  );
}

function assertNoDuplicateJsonObjectKeys(raw: string): void {
  let offset = 0;
  const skipWhitespace = () => {
    while (/\s/u.test(raw[offset] ?? "")) offset += 1;
  };
  const parseString = (): string => {
    const start = offset;
    offset += 1;
    while (offset < raw.length) {
      if (raw[offset] === "\\") offset += 2;
      else if (raw[offset] === '"') {
        offset += 1;
        return JSON.parse(raw.slice(start, offset)) as string;
      } else offset += 1;
    }
    throw new Error("unterminated JSON string");
  };
  const parseValue = (): void => {
    skipWhitespace();
    if (raw[offset] === "{") {
      parseObject();
      return;
    }
    if (raw[offset] === "[") {
      parseArray();
      return;
    }
    if (raw[offset] === '"') {
      parseString();
      return;
    }
    while (offset < raw.length && !/[\s,\]}]/u.test(raw[offset] ?? ""))
      offset += 1;
  };
  const parseObject = (): void => {
    const keys = new Set<string>();
    offset += 1;
    skipWhitespace();
    if (raw[offset] === "}") {
      offset += 1;
      return;
    }
    while (true) {
      skipWhitespace();
      const key = parseString();
      if (keys.has(key)) throw new Error(`duplicate JSON key "${key}"`);
      keys.add(key);
      skipWhitespace();
      offset += 1;
      parseValue();
      skipWhitespace();
      if (raw[offset] === "}") {
        offset += 1;
        return;
      }
      offset += 1;
    }
  };
  const parseArray = (): void => {
    offset += 1;
    skipWhitespace();
    if (raw[offset] === "]") {
      offset += 1;
      return;
    }
    while (true) {
      parseValue();
      skipWhitespace();
      if (raw[offset] === "]") {
        offset += 1;
        return;
      }
      offset += 1;
    }
  };
  parseValue();
}
