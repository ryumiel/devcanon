import path from "node:path";
import type {
  ManagedRecord,
  Manifest,
  ManifestBoundary,
  ResolvedConfig,
  Target,
} from "../config/schema.js";
import { TARGETS } from "../config/schema.js";
import { UserError } from "../utils/errors.js";

export function activeInstallTargets(
  config: ResolvedConfig,
  filter: Target | undefined,
  operation: "sync" | "diff" | "uninstall",
): ReadonlySet<Target> {
  if (filter === "opencode" && !config.targets.opencode.enabled) {
    throw new UserError(
      "Enable targets.opencode.enabled before selecting OpenCode.",
    );
  }
  if (filter) {
    if (config.targets.opencode.enabled && !config.targets[filter].enabled) {
      throw new UserError(
        `Target "${filter}" is disabled in this OpenCode configuration.`,
      );
    }
    return new Set([filter]);
  }
  // Legacy unfiltered uninstall also removes disabled Claude/Codex outputs.
  if (operation === "uninstall" && !config.targets.opencode.enabled) {
    return new Set(["claude", "codex"]);
  }
  return new Set(TARGETS.filter((target) => config.targets[target].enabled));
}

export class ManifestIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestIdentityError";
  }
}

export type ManagedRecordOwnership = "owned" | "foreign";

export interface ManagedRecordClassification {
  ownership: ManagedRecordOwnership;
  name: string;
  home: string;
  expectedDestination: string;
}

export interface NormalizedManifestIdentity {
  manifest: Manifest;
  boundary: ManifestBoundary;
  records: ManagedRecordClassification[];
}

export type ManagedPathActivity = "active" | "passive";

type ManagedPathTuple = Pick<
  ManagedRecord,
  "target" | "type" | "name" | "installedPath"
>;

export interface ManagedPathIdentity extends ManagedPathTuple {
  name: string;
  activity: ManagedPathActivity;
}

export interface ManagedControlPath {
  kind: "manifest" | "manifest-lock";
  path: string;
}

/**
 * Reject component-overlapping managed destinations for distinct canonical
 * tuples when either entry participates in the current invocation. This is a
 * lexical install-domain check: it deliberately does not observe filesystem
 * state, resolve symlinks, or impose a global rule on passive records.
 */
export function assertNoManagedPathConflicts(
  entries: readonly ManagedPathIdentity[],
  controls: readonly ManagedControlPath[] = [],
): void {
  const canonicalEntries = entries.map((entry) => ({
    ...entry,
    installedPath: path.resolve(entry.installedPath),
  }));
  const canonicalControls = controls.map((control) => ({
    ...control,
    path: path.resolve(control.path),
  }));

  for (let firstIndex = 0; firstIndex < canonicalEntries.length; firstIndex++) {
    const first = canonicalEntries[firstIndex];
    for (
      let secondIndex = firstIndex + 1;
      secondIndex < canonicalEntries.length;
      secondIndex++
    ) {
      const second = canonicalEntries[secondIndex];
      if (managedPathTupleMatches(first, second)) continue;
      if (!managedPathsOverlap(first.installedPath, second.installedPath)) {
        continue;
      }
      if (first.activity === "passive" && second.activity === "passive") {
        continue;
      }
      throw new ManifestIdentityError(
        `Managed output physical path conflict between ${first.installedPath} (${formatManagedPathTuple(first)}) and ${second.installedPath} (${formatManagedPathTuple(second)})`,
      );
    }
  }

  for (const entry of canonicalEntries) {
    if (entry.activity === "passive") continue;
    for (const control of canonicalControls) {
      if (!managedPathsOverlap(entry.installedPath, control.path)) continue;
      throw new ManifestIdentityError(
        `Managed output physical path conflict between ${entry.installedPath} (${formatManagedPathTuple(entry)}) and ${control.kind} control path ${control.path}`,
      );
    }
  }
}

/** Compare the supplied tuple fields directly, including the path spelling. */
export function managedPathTupleMatches(
  first: ManagedPathTuple,
  second: ManagedPathTuple,
): boolean {
  return (
    first.target === second.target &&
    first.type === second.type &&
    first.name === second.name &&
    first.installedPath === second.installedPath
  );
}

export function managedPathTupleKey(tuple: ManagedPathTuple): string {
  return JSON.stringify([
    tuple.target,
    tuple.type,
    tuple.name,
    tuple.installedPath,
  ]);
}

function managedPathsOverlap(first: string, second: string): boolean {
  return (
    isSameOrComponentDescendant(first, second) ||
    isSameOrComponentDescendant(second, first)
  );
}

function isSameOrComponentDescendant(
  ancestor: string,
  descendant: string,
): boolean {
  const relative = path.relative(ancestor, descendant);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`))
  );
}

function formatManagedPathTuple(
  entry: Pick<ManagedPathIdentity, "target" | "type" | "name">,
): string {
  return `${entry.target}/${entry.type}/${entry.name}`;
}

/**
 * Return the canonical, lexical installation boundary. This deliberately does
 * not resolve symlinks: configured homes may not exist yet and identity is
 * defined by the configured path tuple, not by a filesystem observation.
 */
export function normalizeManifestBoundary(
  config: ResolvedConfig,
  includeOpenCode = config.targets.opencode.enabled,
): ManifestBoundary {
  return {
    claudeSkillsHome: path.resolve(config.targets.claude.skillsHome),
    claudeAgentsHome: path.resolve(config.targets.claude.agentsHome),
    codexSkillsHome: path.resolve(config.targets.codex.skillsHome),
    codexAgentsHome: path.resolve(config.targets.codex.agentsHome),
    ...(includeOpenCode && {
      opencodeSkillsHome: path.resolve(config.targets.opencode.skillsHome),
      opencodeAgentsHome: path.resolve(config.targets.opencode.agentsHome),
    }),
  };
}

export function assertManifestBoundaryMatches(
  boundary: ManifestBoundary,
  expectedBoundary: ManifestBoundary,
): void {
  for (const key of Object.keys(expectedBoundary) as Array<
    keyof ManifestBoundary
  >) {
    if (boundary[key] !== expectedBoundary[key]) {
      throw new ManifestIdentityError(
        `Manifest boundary mismatch for ${key}: expected ${expectedBoundary[key]}, found ${boundary[key]}`,
      );
    }
  }
}

/**
 * Classify a record using the entire target/type/name/home/destination tuple.
 * A record is owned only when its installed path is the exact direct child
 * generated by the target renderer convention. Filesystem presence is
 * intentionally not part of this decision.
 */
export function classifyManagedRecord(
  record: ManagedRecord,
  boundary: ManifestBoundary,
): ManagedRecordClassification {
  const home = targetHome(record, boundary);
  assertNoTraversalSegments(record.installedPath);
  const name = record.name ?? deriveLegacyRecordName(record, home);
  assertRecordName(name, record);

  const expectedDestination = path.join(home, renderedFileName(record, name));
  const ownership =
    record.installedPath === expectedDestination ? "owned" : "foreign";

  return { ownership, name, home, expectedDestination };
}

/**
 * Bind a legacy or current manifest to the supplied config without changing
 * any installed output. Legacy record names are materialized so a caller can
 * persist the returned manifest only after its own migration decision.
 */
export function normalizeManifestIdentity(
  manifest: Manifest,
  config: ResolvedConfig,
): NormalizedManifestIdentity {
  // Classify against existing authority only. A selected sync may extend
  // this boundary after classification; diff and uninstall never extend it.
  const expected = normalizeManifestBoundary(
    config,
    config.targets.opencode.enabled && !!manifest.boundary?.opencodeSkillsHome,
  );
  const boundary = manifest.boundary ?? expected;
  if (manifest.boundary) {
    assertManifestBoundaryMatches(manifest.boundary, expected);
    if (manifest.records.some((record) => record.name === undefined)) {
      throw new ManifestIdentityError(
        "Bound manifests require every record to have a name",
      );
    }
  }

  const classifications = manifest.records.map((record) =>
    classifyManagedRecord(record, boundary),
  );
  const records = manifest.records.map((record, index) => ({
    ...record,
    name: classifications[index].name,
  }));

  return {
    boundary,
    records: classifications,
    manifest: { ...manifest, boundary, records },
  };
}

/** Shared authority check before standalone render or sync can write previews. */
export function validateRenderManifest(
  manifest: Manifest,
  config: ResolvedConfig,
) {
  let normalized: NormalizedManifestIdentity;
  try {
    normalized = normalizeManifestIdentity(manifest, config);
  } catch (error) {
    if (!(error instanceof ManifestIdentityError)) throw error;
    const message = error.message;
    if (!message.startsWith("Manifest boundary mismatch")) {
      throw new UserError(
        `Manifest identity is invalid: ${message}`,
        config.manifest.path,
      );
    }
    throw new UserError(
      `Manifest boundary does not match the configured homes: ${message}`,
      config.manifest.path,
      "Use the manifest with its original configured homes; boundary mismatches cannot be reconciled.",
    );
  }
  if (
    manifest.boundary &&
    normalized.records.some((record) => record.ownership === "foreign")
  ) {
    throw new UserError(
      "Bound manifest contains foreign records; automatic reconciliation is forbidden.",
      config.manifest.path,
      "Restore matching configured homes or repair the manifest from a verified backup.",
    );
  }
  return normalized;
}

function targetHome(
  record: Pick<ManagedRecord, "target" | "type">,
  boundary: ManifestBoundary,
): string {
  if (record.target === "opencode") {
    if (!boundary.opencodeSkillsHome || !boundary.opencodeAgentsHome) {
      throw new ManifestIdentityError(
        "OpenCode record lacks bound OpenCode homes",
      );
    }
    return record.type === "skill"
      ? boundary.opencodeSkillsHome
      : boundary.opencodeAgentsHome;
  }
  if (record.target === "claude") {
    return record.type === "skill"
      ? boundary.claudeSkillsHome
      : boundary.claudeAgentsHome;
  }
  return record.type === "skill"
    ? boundary.codexSkillsHome
    : boundary.codexAgentsHome;
}

function deriveLegacyRecordName(record: ManagedRecord, home: string): string {
  const relativePath = path.relative(home, record.installedPath);
  if (
    relativePath !== "" &&
    !relativePath.startsWith(`..${path.sep}`) &&
    relativePath !== ".." &&
    !path.isAbsolute(relativePath) &&
    relativePath.includes(path.sep)
  ) {
    throw new ManifestIdentityError(
      "Cannot derive a record name from a nested installed path",
    );
  }
  const installedBaseName = path.basename(record.installedPath);
  if (installedBaseName === "" || installedBaseName === ".") {
    throw new ManifestIdentityError(
      "Cannot derive a record name from an empty path",
    );
  }

  if (record.type === "skill") return installedBaseName;

  const suffix = agentSuffix(record.target);
  if (!installedBaseName.endsWith(suffix)) {
    throw new ManifestIdentityError(
      `Cannot derive ${record.target} agent name: installed path must end in ${suffix}`,
    );
  }

  const name = installedBaseName.slice(0, -suffix.length);
  if (name.length === 0) {
    throw new ManifestIdentityError("Cannot derive an empty record name");
  }
  return name;
}

function assertNoTraversalSegments(installedPath: string): void {
  if (installedPath.split(/[\\/]+/).includes("..")) {
    throw new ManifestIdentityError(
      "Manifest installed path must not contain traversal segments",
    );
  }
}

function assertRecordName(name: string, record: ManagedRecord): void {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    path.basename(name) !== name
  ) {
    throw new ManifestIdentityError(
      `Manifest record name must be one direct-child name: ${JSON.stringify(name)}`,
    );
  }
}

function renderedFileName(
  record: Pick<ManagedRecord, "target" | "type">,
  name: string,
): string {
  return record.type === "skill"
    ? name
    : `${name}${agentSuffix(record.target)}`;
}

function agentSuffix(target: ManagedRecord["target"]): ".md" | ".toml" {
  return target === "codex" ? ".toml" : ".md";
}
