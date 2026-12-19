import path from "node:path";
import type { ManagedRecord, ResolvedConfig } from "../config/schema.js";
import type { RenderMutation } from "../render/pipeline.js";
import { UserError } from "../utils/errors.js";

type Destination = Pick<
  ManagedRecord,
  "installedPath" | "target" | "type" | "name" | "sourcePath" | "generatedPath"
> &
  Partial<Pick<ManagedRecord, "installMode">>;

// Legacy symlinks may still point directly at the source skill directory.
function backingPath(record: Destination) {
  return (
    record.generatedPath ??
    (record.installMode === "symlink" ? record.sourcePath : null)
  );
}

/** Invocation-only reservations, never records to persist or adopt. */
export function foreignReservations(record: ManagedRecord) {
  const backing = backingPath(record);
  return record.installMode === "symlink" && backing !== null
    ? [record, { ...record, installedPath: backing }]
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
    for (const mutation of mutationInventory) {
      // A previous generatedDir can be nested under a different host's current root.
      if (
        kind === "Managed installation" &&
        (record.target !== mutation.target || record.generatedPath === null) &&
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
      if (destination.target === record.target && record.generatedPath !== null)
        continue;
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
