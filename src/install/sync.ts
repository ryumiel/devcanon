import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  InstallMode,
  ManagedRecord,
  Manifest,
  ResolvedConfig,
  Target,
} from "../config/schema.js";
import type { PlanAction, SyncOptions } from "../models/types.js";
import {
  reconcileDevcanonRuntimeSource,
  reconcileDevcanonRuntimeSubtree,
} from "../render/devcanon-runtime.js";
import {
  type RenderMutation,
  preflightGeneratedRender,
  renderAllWithValidatedRuntime,
} from "../render/pipeline.js";
import type { AcceptedProvider } from "../runtime-build/provider.js";
import { UserError } from "../utils/errors.js";
import { ensureDir } from "../utils/fs.js";
import { getLogger } from "../utils/output.js";
import {
  devcanonRuntimeDir,
  validateDevcanonRuntime,
} from "../validate/devcanon-runtime.js";
import { DEVCANON_RUNTIME_SKILL_NAME } from "../validate/skills.js";
import { cloneDirectory, copyDirectory, copyFile } from "./copy.js";
import {
  assertInstalledPathContained,
  verifyManagedOutputIdentity,
} from "./identity.js";
import {
  type ManagedPathIdentity,
  ManifestIdentityError,
  activeInstallTargets,
  assertNoManagedPathConflicts,
  managedPathTupleMatches,
  normalizeManifestBoundary,
  normalizeManifestIdentity,
} from "./manifest-identity.js";
import {
  invalidDryManifestError,
  loadInspectedManifest,
} from "./manifest-recovery.js";
import {
  type ManifestBackupAuthority,
  createManifestBackupAuthority,
  inspectManifest,
  releaseManifestBackupAuthority,
  saveManifest,
} from "./manifest.js";
import { resolveEffectiveInstallMode } from "./mode.js";
import { computePlan } from "./plan.js";
import { executeRemove, formatRemoveDryRunLine } from "./remove.js";
import { createSymlink } from "./symlink.js";

export interface SyncResult {
  installed: number;
  updated: number;
  removed: number;
  skipped: number;
  conflicts: number;
  errors: string[];
  reconciliation?: ReconciliationResult;
}

export interface ReconciliationIdentity {
  target: Target;
  type: "skill" | "agent";
  name: string;
  installedPath: string;
}

export interface ReconciliationResult {
  retained: ReconciliationIdentity[];
  removed: ReconciliationIdentity[];
}

export async function sync(
  config: ResolvedConfig,
  options: SyncOptions,
  provider: AcceptedProvider | (() => Promise<AcceptedProvider>),
): Promise<SyncResult> {
  const active = activeInstallTargets(config, options.target, "sync");
  const totalResult: SyncResult = {
    installed: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    conflicts: 0,
    errors: [],
  };

  // Inspect before any source validation so an invalid dry manifest retains
  // its established observationally-pure precedence. For every other run,
  // the fixed passive runtime must be complete before recovery or binding can
  // mutate manifest state.
  const inspection = await inspectManifest(config.manifest.path);
  if (inspection.status === "invalid" && options.dryRun) {
    throw invalidDryManifestError(inspection, config.manifest.path, "sync");
  }
  // The public launcher passes a lazy resolver. Accept it after the
  // observational manifest preflight but before recovery or source mutation.
  const acceptedProvider =
    typeof provider === "function" ? await provider() : provider;
  const runtimeDir = devcanonRuntimeDir(config.library.skillsDir);
  let validatedRuntime = await validateDevcanonRuntime(runtimeDir, {
    operation: "compose",
    provider: acceptedProvider,
  });
  // A manifest must be accepted before rendering can create generated output
  // or an install action can touch a configured home.
  const loaded = await loadInspectedManifest(
    config.manifest.path,
    inspection,
    "sync",
    options.dryRun,
  );
  let normalized: ReturnType<typeof normalizeManifestIdentity>;
  try {
    normalized = normalizeManifestIdentity(loaded.manifest, config);
  } catch (error) {
    if (!(error instanceof ManifestIdentityError)) throw error;
    const message = (error as Error).message;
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
  const legacy = !loaded.manifest.boundary;
  const foreignIndexes = normalized.records.flatMap((record, index) =>
    record.ownership === "foreign" ? [index] : [],
  );
  if (loaded.manifest.boundary && foreignIndexes.length > 0) {
    throw new UserError(
      "Bound manifest contains foreign records; automatic reconciliation is forbidden.",
      config.manifest.path,
      "Restore matching configured homes or repair the manifest from a verified backup.",
    );
  }
  if (legacy && foreignIndexes.length > 0 && !options.reconcileManifest) {
    throw new UserError(
      "Legacy manifest contains foreign records; rerun sync with --reconcile-manifest.",
      config.manifest.path,
    );
  }
  if (legacy && foreignIndexes.length > 0 && options.reconcileManifest) {
    totalResult.reconciliation = {
      retained: normalized.manifest.records
        .filter((_record, index) => !foreignIndexes.includes(index))
        .map(reconciliationIdentity),
      removed: foreignIndexes.map((index) =>
        reconciliationIdentity(normalized.manifest.records[index]),
      ),
    };
  }
  const protectedInstalledPathKeys = new Set(
    foreignIndexes.map((index) =>
      path.resolve(normalized.manifest.records[index].installedPath),
    ),
  );
  const reconciledForeignRecords = foreignIndexes.map(
    (index) => normalized.manifest.records[index],
  );
  assertReconciledForeignControlReservations(reconciledForeignRecords, config);
  const operationId = `sync-${randomUUID()}`;
  let authority: ManifestBackupAuthority | undefined;
  const ensureAuthority = async (): Promise<ManifestBackupAuthority> => {
    if (authority) return authority;
    if (!loaded.snapshot) {
      throw new Error(
        "Manifest cleanup requires a schema-valid loaded snapshot.",
      );
    }
    authority = await createManifestBackupAuthority(
      config.manifest.path,
      loaded.snapshot,
      operationId,
    );
    return authority;
  };
  const save = async (nextManifest: typeof normalized.manifest) => {
    await saveManifest(
      config.manifest.path,
      nextManifest,
      authority ? { authority, operationId } : {},
    );
  };

  let manifest = normalized.manifest;
  const extend =
    active.has("opencode") && !manifest.boundary?.opencodeSkillsHome;
  if (extend)
    manifest = { ...manifest, boundary: normalizeManifestBoundary(config) };
  if (foreignIndexes.length > 0) {
    manifest = {
      ...manifest,
      records: manifest.records.filter(
        (_record, index) => !foreignIndexes.includes(index),
      ),
    };
  }
  // Render the selected target without materializing generated output, then
  // validate active selected outputs alongside retained active/passive records
  // before any migration or generated-tree write.
  const projection = await renderAllWithValidatedRuntime(
    config,
    validatedRuntime,
    false,
    options.strict,
    options.target,
  );
  const { outputs: prospectiveOutputs, mutationInventory } = projection;
  assertGeneratedMutationReservations(
    reconciledForeignRecords,
    mutationInventory,
    config,
    "Reconciled foreign",
  );
  assertGeneratedMutationReservations(
    [...manifest.records, ...prospectiveOutputs],
    mutationInventory,
    config,
    "Managed installation",
  );
  assertManagedPathConflicts(
    [
      ...manifest.records.map(
        (record): ManagedPathIdentity => ({
          target: record.target,
          type: record.type,
          name: recordName(record),
          installedPath: record.installedPath,
          activity: active.has(record.target) ? "active" : "passive",
        }),
      ),
      ...prospectiveOutputs.map(
        (output): ManagedPathIdentity => ({
          target: output.target,
          type: output.type,
          name: output.name,
          installedPath: output.installedPath,
          activity: "active",
        }),
      ),
    ],
    config,
  );

  const plannedActions = await computePlan(
    prospectiveOutputs,
    {
      ...manifest,
      records: manifest.records.filter((r) => active.has(r.target)),
    },
    config.defaults.overwritePolicy,
    options.force,
    config.defaults.cleanManagedOutputs,
    {
      claude: options.mode ?? config.targets.claude.installMode,
      codex: options.mode ?? config.targets.codex.installMode,
      opencode: options.mode ?? config.targets.opencode.installMode,
    },
    options.target,
  );
  const plan = protectReconciledForeignPaths(
    plannedActions,
    protectedInstalledPathKeys,
  );
  await preflightGeneratedRender(config, projection);

  if (options.dryRun) {
    printSourceRuntimePreview(validatedRuntime.sourceDisposition);
    printReconciliationPreview(totalResult.reconciliation);
    printPlan(plan);
    return totalResult;
  }

  try {
    // Bind a legacy or missing manifest before source migration. Every pure
    // validation and planning gate has passed, so a binding failure must still
    // leave the source runtime untouched.
    if (legacy || extend) {
      if (loaded.snapshot) {
        await ensureAuthority();
      }
      await save(manifest);
    }

    if (validatedRuntime.sourceDisposition !== "current") {
      if (validatedRuntime.sourceDisposition === "repair-runtime") {
        await reconcileDevcanonRuntimeSubtree(runtimeDir, acceptedProvider);
      } else {
        await reconcileDevcanonRuntimeSource(
          runtimeDir,
          acceptedProvider,
          validatedRuntime,
        );
      }
      validatedRuntime = await validateDevcanonRuntime(runtimeDir, {
        provider: acceptedProvider,
      });
    }

    // Render outputs (filter by target, propagate strict mode)
    await renderAllWithValidatedRuntime(
      config,
      validatedRuntime,
      true,
      options.strict,
      options.target,
    );

    if (
      plan.some(
        (action) =>
          action.kind === "remove" || action.kind === "remove-missing",
      )
    ) {
      await ensureAuthority();
    }

    // Execute plan
    const newRecords: ManagedRecord[] = [];
    const removedActions: PlanAction[] = [];
    for (const action of plan) {
      try {
        const record = manifest.records.find((candidate) =>
          managedPathTupleMatches(candidate, action),
        );
        if (
          action.kind === "update" ||
          action.kind === "remove" ||
          action.kind === "remove-missing" ||
          action.kind === "skip-up-to-date" ||
          (action.kind === "install" && record)
        ) {
          if (!record) {
            throw new Error("manifest record missing for managed action");
          }
          await verifyManagedOutputIdentity({
            config,
            record,
            output: action.kind === "remove" ? undefined : action,
            allowMissing:
              action.kind === "install" || action.kind === "remove-missing",
          });
        } else if (
          action.kind === "install" ||
          action.kind === "force-overwrite"
        ) {
          await assertInstalledPathContained(config, action);
        }

        const actualInstallMode = await executeAction(action, config, options);

        switch (action.kind) {
          case "install":
          case "update":
          case "force-overwrite":
            newRecords.push({
              name: action.name,
              target: action.target,
              type: action.type,
              sourcePath: action.sourcePath,
              generatedPath: action.generatedPath,
              installedPath: action.installedPath,
              installMode: actualInstallMode,
              contentHash: action.contentHash,
              timestamp: new Date().toISOString(),
            });
            if (action.kind === "install") totalResult.installed++;
            else if (action.kind === "update") totalResult.updated++;
            else totalResult.installed++;
            break;
          case "remove":
          case "remove-missing":
            removedActions.push(action);
            totalResult.removed++;
            break;
          case "skip-up-to-date":
            totalResult.skipped++;
            break;
          case "skip-conflict":
            totalResult.conflicts++;
            break;
        }
      } catch (err) {
        totalResult.errors.push(
          `Failed to ${action.kind} ${action.installedPath}: ${(err as Error).message}`,
        );
      }
    }

    // Update manifest
    if (newRecords.length > 0 || removedActions.length > 0) {
      try {
        const updatedManifest = updateManifestByIdentity(
          manifest,
          newRecords,
          removedActions,
        );
        await save(updatedManifest);
      } catch (err) {
        totalResult.errors.push(
          `Failed to save manifest: ${(err as Error).message}`,
        );
      }
    }

    return totalResult;
  } finally {
    if (authority) await releaseManifestBackupAuthority(authority);
  }
}

function protectReconciledForeignPaths(
  plan: PlanAction[],
  protectedInstalledPathKeys: ReadonlySet<string>,
): PlanAction[] {
  return plan.map((action) => {
    if (
      !["install", "update", "force-overwrite", "remove"].includes(
        action.kind,
      ) ||
      ![...protectedInstalledPathKeys].some((protectedPath) =>
        pathsOverlapByComponent(action.installedPath, protectedPath),
      )
    ) {
      return action;
    }
    return {
      ...action,
      kind: "skip-conflict",
      reason:
        "A foreign legacy manifest record was reconciled at this path; same-sync mutation is blocked.",
    };
  });
}

function pathsOverlapByComponent(
  firstPath: string,
  secondPath: string,
): boolean {
  const first = path.resolve(firstPath);
  const second = path.resolve(secondPath);
  return (
    isComponentAncestor(first, second) || isComponentAncestor(second, first)
  );
}

function isComponentAncestor(ancestor: string, descendant: string): boolean {
  const relative = path.relative(ancestor, descendant);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && !relative.split(path.sep).includes(".."))
  );
}

function assertManagedPathConflicts(
  entries: readonly ManagedPathIdentity[],
  config: ResolvedConfig,
): void {
  const manifestPath = path.resolve(config.manifest.path);
  try {
    assertNoManagedPathConflicts(entries, [
      { kind: "manifest", path: manifestPath },
      { kind: "manifest-lock", path: `${manifestPath}.lock` },
    ]);
  } catch (error) {
    if (!(error instanceof ManifestIdentityError)) throw error;
    throw new UserError(
      error.message,
      config.manifest.path,
      "Configure distinct target homes or remove the conflicting manifest record before retrying.",
    );
  }
}

function assertReconciledForeignControlReservations(
  records: readonly ManagedRecord[],
  config: ResolvedConfig,
): void {
  const manifestPath = path.resolve(config.manifest.path);
  const controls = [
    { kind: "manifest" as const, path: manifestPath },
    { kind: "manifest-lock" as const, path: `${manifestPath}.lock` },
  ];
  try {
    for (const record of records) {
      assertNoManagedPathConflicts(
        [
          {
            target: record.target,
            type: record.type,
            name: recordName(record),
            installedPath: record.installedPath,
            activity: "active",
          },
        ],
        controls,
      );
    }
  } catch (error) {
    if (!(error instanceof ManifestIdentityError)) throw error;
    throw new UserError(
      error.message,
      config.manifest.path,
      "Move the foreign manifest record away from the manifest control paths before retrying reconciliation.",
    );
  }
}

function assertGeneratedMutationReservations(
  records: readonly Pick<
    ManagedRecord,
    "installedPath" | "target" | "type" | "name"
  >[],
  mutationInventory: readonly RenderMutation[],
  config: ResolvedConfig,
  kind: "Reconciled foreign" | "Managed installation",
): void {
  for (const record of records) {
    const installed = path.resolve(record.installedPath);
    for (const mutation of mutationInventory) {
      if (!pathsOverlapByComponent(installed, mutation.path)) continue;
      const mutationIdentity =
        mutation.kind === "selected-output"
          ? `${mutation.target}/${mutation.type}/${mutation.name}`
          : `${mutation.target}/${mutation.type} stale-cleanup`;
      throw new UserError(
        `${kind} path overlaps renderer mutation inventory: ${installed} (${record.target}/${record.type}/${recordName(record)}) and ${mutation.kind} ${mutation.path} (${mutationIdentity})`,
        config.manifest.path,
        kind === "Reconciled foreign"
          ? "Move the foreign manifest record away from selected generated outputs and cleanup roots before retrying reconciliation."
          : "Keep generated outputs and cleanup roots separate from installed paths.",
      );
    }
  }
}

function updateManifestByIdentity(
  manifest: Manifest,
  newRecords: ManagedRecord[],
  removedActions: PlanAction[],
): Manifest {
  const withoutRemoved = manifest.records.filter(
    (record) =>
      !removedActions.some((action) => managedPathTupleMatches(record, action)),
  );
  const records = [...withoutRemoved];
  for (const newRecord of newRecords) {
    const index = records.findIndex((record) =>
      managedPathTupleMatches(record, newRecord),
    );
    if (index >= 0) records[index] = newRecord;
    else records.push(newRecord);
  }
  return { ...manifest, lastSync: new Date().toISOString(), records };
}

function reconciliationIdentity(record: ManagedRecord): ReconciliationIdentity {
  return {
    target: record.target,
    type: record.type,
    name: recordName(record),
    installedPath: record.installedPath,
  };
}

function recordName(record: Pick<ManagedRecord, "name">): string {
  if (record.name === undefined) {
    throw new Error("Managed manifest record is missing its normalized name");
  }
  return record.name;
}

async function executeAction(
  action: PlanAction,
  config: ResolvedConfig,
  options: SyncOptions,
): Promise<InstallMode> {
  const logger = getLogger();

  switch (action.kind) {
    case "install":
    case "update":
    case "force-overwrite": {
      const requestedInstallMode: InstallMode =
        options.mode ?? config.targets[action.target].installMode;
      const installMode = resolveEffectiveInstallMode(
        action.target,
        action.type,
        requestedInstallMode,
      );
      let actualInstallMode = installMode;

      await ensureDir(path.dirname(action.installedPath));

      if (action.type === "agent" && action.generatedPath) {
        if (installMode === "symlink") {
          try {
            await createSymlink(
              action.generatedPath,
              action.installedPath,
              false,
            );
          } catch (err) {
            if (
              (err as NodeJS.ErrnoException).code === "EPERM" &&
              config.platform.windowsSymlinkFallback === "copy"
            ) {
              await copyFile(action.generatedPath, action.installedPath);
              actualInstallMode = "copy";
            } else {
              throw err;
            }
          }
        } else {
          await copyFile(action.generatedPath, action.installedPath);
        }
      } else if (action.type === "skill") {
        const sourceDir = action.generatedPath ?? action.sourcePath;
        if (installMode === "symlink") {
          try {
            await createSymlink(sourceDir, action.installedPath, true);
          } catch (err) {
            if (
              (err as NodeJS.ErrnoException).code === "EPERM" &&
              config.platform.windowsSymlinkFallback === "copy"
            ) {
              if (action.name === DEVCANON_RUNTIME_SKILL_NAME) {
                await cloneDirectory(sourceDir, action.installedPath);
              } else {
                await copyDirectory(sourceDir, action.installedPath);
              }
              actualInstallMode = "copy";
            } else {
              throw err;
            }
          }
        } else {
          if (action.name === DEVCANON_RUNTIME_SKILL_NAME) {
            await cloneDirectory(sourceDir, action.installedPath);
          } else {
            await copyDirectory(sourceDir, action.installedPath);
          }
        }
      }

      logger.info(
        `  ${action.kind === "install" ? "+" : "~"} ${action.target}/${action.type}/${action.name}`,
      );
      return actualInstallMode;
    }
    case "remove": {
      await executeRemove(action);
      return config.targets[action.target].installMode;
    }
    case "remove-missing":
      return config.targets[action.target].installMode;
    case "skip-up-to-date":
      logger.verbose(
        `  = ${action.target}/${action.type}/${action.name} (up to date)`,
      );
      return config.targets[action.target].installMode;
    case "skip-conflict":
      logger.warn(
        `  ! ${action.target}/${action.type}/${action.name}: ${action.reason}`,
      );
      return config.targets[action.target].installMode;
  }
}

function printPlan(plan: PlanAction[]): void {
  const logger = getLogger();
  logger.info("Dry run — no changes will be made:\n");
  for (const action of plan) {
    if (action.kind === "remove" || action.kind === "remove-missing") {
      logger.info(formatRemoveDryRunLine(action));
    } else {
      const prefix =
        action.kind === "install"
          ? "+"
          : action.kind === "update"
            ? "~"
            : action.kind === "skip-up-to-date"
              ? "="
              : "!";
      logger.info(
        `  ${prefix} [${action.kind}] ${action.target}/${action.type}/${action.name}`,
      );
    }
    logger.verbose(`    ${action.reason}`);
  }
}

function printSourceRuntimePreview(
  disposition: "current" | "repair-runtime" | "migrate-adapters-and-runtime",
): void {
  if (disposition === "current") return;
  const logger = getLogger();
  logger.info(
    disposition === "repair-runtime"
      ? "Source runtime: reconcile derived subtree"
      : "Source runtime: migrate adapter pair and reconcile derived subtree",
  );
}

function printReconciliationPreview(
  reconciliation: ReconciliationResult | undefined,
): void {
  if (!reconciliation) return;
  const logger = getLogger();
  logger.info(
    `Manifest reconciliation: ${reconciliation.retained.length} retained, ${reconciliation.removed.length} removed.`,
  );
  for (const record of reconciliation.retained) {
    logger.info(
      `  = [retain] ${record.target}/${record.type}/${record.name} ${record.installedPath}`,
    );
  }
  for (const record of reconciliation.removed) {
    logger.info(
      `  - [remove-record] ${record.target}/${record.type}/${record.name} ${record.installedPath}`,
    );
  }
}
