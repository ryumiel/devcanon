import path from "node:path";
import type { ManagedRecord, ResolvedConfig } from "../config/schema.js";
import { TARGETS } from "../config/schema.js";
import type { RenderMutation } from "../render/pipeline.js";
import { UserError } from "../utils/errors.js";
import {
  RUNTIME_BASH_RESOLVER,
  RUNTIME_ENTRYPOINT,
  RUNTIME_JS_DIR,
  type ValidatedDevcanonRuntime,
} from "../validate/devcanon-runtime.js";

type Destination = Pick<
  ManagedRecord,
  "installedPath" | "target" | "type" | "name" | "sourcePath" | "generatedPath"
> &
  Partial<Pick<ManagedRecord, "installMode">>;

function backingPath(record: Destination) {
  return record.installMode === "symlink"
    ? (record.generatedPath ?? record.sourcePath)
    : null;
}

export function linkedOutputs(records: readonly ManagedRecord[]) {
  return records.flatMap((record) =>
    record.installMode === "symlink" && record.generatedPath !== null
      ? [record.generatedPath]
      : [],
  );
}

function currentOutput(record: Destination, config: ResolvedConfig) {
  if (!record.generatedPath) return false;
  const expected = path.resolve(
    config.library.generatedDir,
    record.target,
    `${record.type}s`,
    path.basename(record.installedPath),
  );
  return path.relative(expected, record.generatedPath) === "";
}

/** Invocation-only reservations, never records to persist or adopt. */
export function foreignReservations(record: ManagedRecord) {
  return record.installMode === "symlink"
    ? [
        record,
        { ...record, installedPath: record.generatedPath ?? record.sourcePath },
      ]
    : [record];
}

function contains(ancestor: string, descendant: string): boolean {
  const relative = path.relative(ancestor, descendant);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
}

export function pathsOverlapByComponent(
  first: string,
  second: string,
): boolean {
  return contains(first, second) || contains(second, first);
}

/** Source repair precedes generated writes and has its own mutation paths. */
export function assertRuntimeRepairReservations(
  runtime: Pick<ValidatedDevcanonRuntime, "runtimeDir" | "sourceDisposition">,
  records: readonly Destination[],
  config: ResolvedConfig,
) {
  if (runtime.sourceDisposition === "current") return;
  const leaves =
    runtime.sourceDisposition === "repair-runtime"
      ? [RUNTIME_JS_DIR]
      : [RUNTIME_JS_DIR, RUNTIME_ENTRYPOINT, RUNTIME_BASH_RESOLVER];
  const protectedPaths = new Set([
    config.manifest.path,
    `${config.manifest.path}.lock`,
  ]);
  for (const record of records) {
    protectedPaths.add(record.installedPath);
    const backing = backingPath(record);
    if (backing !== null) protectedPaths.add(backing);
  }
  for (const leaf of leaves) {
    const destination = path.resolve(runtime.runtimeDir, leaf);
    for (const reserved of protectedPaths) {
      if (pathsOverlapByComponent(reserved, destination)) {
        throw new UserError(
          `Runtime source repair at ${destination} overlaps reserved path ${reserved}`,
          config.manifest.path,
          "Keep runtime source files separate from installed files, link targets and the manifest.",
        );
      }
    }
  }
}

export function assertGeneratedMutationReservations(
  records: readonly Destination[],
  mutationInventory: readonly RenderMutation[],
  config: ResolvedConfig,
  kind: "Reconciled foreign" | "Managed installation",
): void {
  if (kind === "Managed installation") {
    const manifest = path.resolve(config.manifest.path);
    for (const mutation of mutationInventory) {
      for (const control of [manifest, `${manifest}.lock`]) {
        if (pathsOverlapByComponent(control, mutation.path)) {
          throw new UserError(
            `Manifest control path ${control} overlaps ${mutation.kind} ${mutation.path}`,
            manifest,
            "Keep the manifest outside generated output and cleanup roots.",
          );
        }
      }
    }
  }
  for (const record of records) {
    const installed = path.resolve(record.installedPath);
    const backing = backingPath(record);
    const current = backing !== null && currentOutput(record, config);
    for (const mutation of mutationInventory) {
      // A previous generatedDir can be nested under a different host's current root.
      if (
        kind === "Managed installation" &&
        !(
          current &&
          record.target === mutation.target &&
          record.type === mutation.type
        ) &&
        backing !== null &&
        pathsOverlapByComponent(backing, mutation.path)
      ) {
        throw new UserError(
          `${mutation.target} ${mutation.kind} ${mutation.path} overlaps ${record.target} ${record.generatedPath === null ? "linked source" : "generated output"} ${backing}`,
          config.manifest.path,
          "Keep generated trees separate when changing the generated directory.",
        );
      }
      if (!pathsOverlapByComponent(installed, mutation.path)) continue;
      const mutationIdentity =
        mutation.kind === "selected-output"
          ? `${mutation.target}/${mutation.type}/${mutation.name}`
          : `${mutation.target}/${mutation.type} stale-cleanup`;
      throw new UserError(
        `${kind} path overlaps renderer mutation inventory: ${installed} (${record.target}/${record.type}/${record.name ?? path.basename(installed)}) and ${mutation.kind} ${mutation.path} (${mutationIdentity})`,
        config.manifest.path,
        kind === "Reconciled foreign"
          ? "Move the foreign manifest record away from selected generated outputs and cleanup roots before retrying reconciliation."
          : "Keep generated outputs and cleanup roots separate from installed paths.",
      );
    }
  }
}

/** An install or removal can change a peer's output through its backing file. */
export function assertBackingPathsReserved(
  destinations: readonly Destination[],
  records: readonly ManagedRecord[],
  config: ResolvedConfig,
): void {
  for (const record of records) {
    const backing = backingPath(record);
    if (backing === null) continue;
    for (const destination of destinations) {
      if (pathsOverlapByComponent(destination.installedPath, backing)) {
        throw new UserError(
          `${destination.target} installation path ${destination.installedPath} overlaps ${record.target} ${record.generatedPath === null ? "linked source" : "generated output"} ${backing}`,
          config.manifest.path,
          "Keep installation paths separate from linked sources and peer generated outputs.",
        );
      }
    }
  }
}

/** A preview can exist before the first installation creates a record. */
export function assertInstallOutsidePeerPreviews(
  destinations: readonly Destination[],
  config: ResolvedConfig,
) {
  for (const target of TARGETS) {
    for (const type of ["skills", "agents"]) {
      const root = path.resolve(config.library.generatedDir, target, type);
      for (const output of destinations) {
        if (
          output.target !== target &&
          pathsOverlapByComponent(output.installedPath, root)
        ) {
          throw new UserError(
            `${output.target} installation path ${output.installedPath} overlaps ${target} generated output root ${root}`,
            config.manifest.path,
            "Keep installation homes outside current preview trees.",
          );
        }
      }
    }
  }
}
