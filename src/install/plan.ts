import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type { InstallMode, OverwritePolicy } from "../config/schema.js";
import type { Manifest } from "../config/schema.js";
import type { PlanAction, RenderedOutput } from "../models/types.js";
import { pathExists, pathOrSymlinkExists } from "../utils/fs.js";
import { KNOWN_SUBDIRS } from "../validate/skills.js";
import {
  managedPathTupleKey,
  managedPathTupleMatches,
} from "./manifest-identity.js";
import { resolveEffectiveInstallMode } from "./mode.js";

export type RequestedInstallModes = Record<
  RenderedOutput["target"],
  InstallMode
>;

export async function computePlan(
  outputs: RenderedOutput[],
  manifest: Manifest,
  overwritePolicy: OverwritePolicy,
  force: boolean,
  cleanManagedOutputs: boolean,
  requestedInstallModes: RequestedInstallModes,
  targetFilter?: RenderedOutput["target"],
): Promise<PlanAction[]> {
  const actions: PlanAction[] = [];
  const currentOutputKeys = new Set(outputs.map(managedPathTupleKey));

  const effectivePolicy: OverwritePolicy = force
    ? "overwrite-all"
    : overwritePolicy;

  for (const output of outputs) {
    const record = manifest.records.find((candidate) =>
      managedPathTupleMatches(candidate, output),
    );
    // A dangling user symlink still occupies the destination.
    const exists = await pathOrSymlinkExists(output.installedPath);

    if (!exists) {
      actions.push({
        kind: "install",
        target: output.target,
        type: output.type,
        name: output.name,
        sourcePath: output.sourcePath,
        generatedPath: output.generatedPath,
        installedPath: output.installedPath,
        contentHash: output.contentHash,
        reason: "Not yet installed.",
      });
      continue;
    }

    // Path exists
    if (record) {
      // Managed file
      if (record.contentHash === output.contentHash) {
        const effectiveInstallMode = resolveEffectiveInstallMode(
          output.target,
          output.type,
          requestedInstallModes[output.target],
        );
        if (
          output.target === "codex" &&
          output.type === "agent" &&
          record.installMode !== effectiveInstallMode
        ) {
          actions.push({
            kind: "update",
            target: output.target,
            type: output.type,
            name: output.name,
            sourcePath: output.sourcePath,
            generatedPath: output.generatedPath,
            installedPath: output.installedPath,
            contentHash: output.contentHash,
            reason: "Install mode changed since last sync.",
          });
        } else if (
          await hasCopyModeExecutableDrift(output, record.installMode)
        ) {
          actions.push({
            kind: "update",
            target: output.target,
            type: output.type,
            name: output.name,
            sourcePath: output.sourcePath,
            generatedPath: output.generatedPath,
            installedPath: output.installedPath,
            contentHash: output.contentHash,
            reason: "Executable file metadata changed since last sync.",
          });
        } else {
          actions.push({
            kind: "skip-up-to-date",
            target: output.target,
            type: output.type,
            name: output.name,
            sourcePath: output.sourcePath,
            generatedPath: output.generatedPath,
            installedPath: output.installedPath,
            contentHash: output.contentHash,
            reason: "Already up to date.",
          });
        }
      } else {
        actions.push({
          kind: "update",
          target: output.target,
          type: output.type,
          name: output.name,
          sourcePath: output.sourcePath,
          generatedPath: output.generatedPath,
          installedPath: output.installedPath,
          contentHash: output.contentHash,
          reason: "Content changed since last sync.",
        });
      }
    } else {
      // Unmanaged file at this path
      if (effectivePolicy === "overwrite-all") {
        actions.push({
          kind: "force-overwrite",
          target: output.target,
          type: output.type,
          name: output.name,
          sourcePath: output.sourcePath,
          generatedPath: output.generatedPath,
          installedPath: output.installedPath,
          contentHash: output.contentHash,
          reason: "Force overwriting unmanaged file.",
        });
      } else if (effectivePolicy === "skip-existing") {
        actions.push({
          kind: "skip-conflict",
          target: output.target,
          type: output.type,
          name: output.name,
          sourcePath: output.sourcePath,
          generatedPath: output.generatedPath,
          installedPath: output.installedPath,
          contentHash: output.contentHash,
          reason: "Unmanaged file exists (skip-existing policy).",
        });
      } else {
        // overwrite-managed — skip unmanaged
        actions.push({
          kind: "skip-conflict",
          target: output.target,
          type: output.type,
          name: output.name,
          sourcePath: output.sourcePath,
          generatedPath: output.generatedPath,
          installedPath: output.installedPath,
          contentHash: output.contentHash,
          reason: "Unmanaged file exists (overwrite-managed policy).",
        });
      }
    }
  }

  // Check for stale managed outputs to remove
  if (cleanManagedOutputs) {
    for (const record of manifest.records) {
      if (targetFilter && record.target !== targetFilter) continue;
      if (!currentOutputKeys.has(managedPathTupleKey(record))) {
        const exists = await pathOrSymlinkExists(record.installedPath);
        if (exists) {
          actions.push({
            kind: "remove",
            target: record.target,
            type: record.type,
            name: recordName(record),
            sourcePath: record.sourcePath,
            generatedPath: record.generatedPath,
            installedPath: record.installedPath,
            contentHash: "",
            reason: "Source removed; cleaning up managed output.",
          });
        } else {
          actions.push({
            kind: "remove-missing",
            target: record.target,
            type: record.type,
            name: recordName(record),
            sourcePath: record.sourcePath,
            generatedPath: record.generatedPath,
            installedPath: record.installedPath,
            contentHash: "",
            reason:
              "Source removed; pruning an already-missing managed output.",
          });
        }
      }
    }
  }

  return actions;
}

function recordName(record: Manifest["records"][number]): string {
  if (record.name === undefined) {
    throw new Error("Managed manifest record is missing its normalized name");
  }
  return record.name;
}

async function hasCopyModeExecutableDrift(
  output: RenderedOutput,
  installMode: string,
): Promise<boolean> {
  if (
    output.type !== "skill" ||
    installMode !== "copy" ||
    !output.generatedPath
  ) {
    return false;
  }

  if (!(await pathExists(output.sourcePath))) {
    return false;
  }

  const executableModes = await collectMirroredFileExecutableModes(
    output.sourcePath,
  );
  for (const [relPath, desiredExecutable] of executableModes) {
    const installedPath = path.join(
      output.installedPath,
      ...relPath.split("/"),
    );
    try {
      const installedStat = await lstat(installedPath);
      if (!installedStat.isFile()) {
        return true;
      }
      const installedExecutable = (installedStat.mode & 0o111) !== 0;
      if (installedExecutable !== desiredExecutable) {
        return true;
      }
    } catch {
      return true;
    }
  }

  return false;
}

async function collectMirroredFileExecutableModes(
  root: string,
): Promise<Map<string, boolean>> {
  const executableModes = new Map<string, boolean>();
  for (const subdir of KNOWN_SUBDIRS) {
    const subdirPath = path.join(root, subdir);
    if (!(await isRealDirectory(subdirPath))) continue;

    for (const [relPath, executable] of await collectFileExecutableModes(
      root,
      subdir,
    )) {
      executableModes.set(relPath, executable);
    }
  }
  return executableModes;
}

async function isRealDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await lstat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

async function collectFileExecutableModes(
  root: string,
  base: string,
): Promise<Map<string, boolean>> {
  const currentDir = base
    ? path.join(root, ...base.split("/").filter(Boolean))
    : root;
  const executableModes = new Map<string, boolean>();
  const entries = await readdir(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    const relPath = base ? `${base}/${entry.name}` : entry.name;
    const absolutePath = path.join(root, ...relPath.split("/"));

    if (entry.isDirectory()) {
      for (const [childPath, executable] of await collectFileExecutableModes(
        root,
        relPath,
      )) {
        executableModes.set(childPath, executable);
      }
      continue;
    }

    if (!entry.isFile()) continue;

    const stat = await lstat(absolutePath);
    executableModes.set(relPath, (stat.mode & 0o111) !== 0);
  }

  return executableModes;
}
