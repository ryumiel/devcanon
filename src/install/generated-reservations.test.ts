import path from "node:path";
import { expect, it } from "vitest";
import { makeResolvedConfig } from "../__test-helpers__/fixtures.js";
import {
  assertBackingPathsReserved,
  assertGeneratedMutationReservations,
  assertInstallOutsidePeerPreviews,
  pathsOverlapByComponent,
} from "./generated-reservations.js";

it("reserves both containment directions but permits component-prefix siblings", () => {
  const root = path.resolve("generated/claude/skills/guide");
  const child = path.join(root, "SKILL.md");
  expect(pathsOverlapByComponent(root, child)).toBe(true);
  expect(pathsOverlapByComponent(child, root)).toBe(true);
  expect(pathsOverlapByComponent(root, `${root}-local`)).toBe(false);
});

it("releases an old preview after a copy install but preserves a live link", () => {
  const config = makeResolvedConfig(path.resolve("fixture"));
  const record = {
    target: "claude",
    type: "skill",
    name: "guide",
    sourcePath: "skills/guide",
    generatedPath: "old/claude/skills/guide",
    installedPath: "home/claude/guide",
    timestamp: "",
    contentHash: "",
  } as const;
  const destination = {
    ...record,
    target: "opencode" as const,
    installedPath: record.generatedPath,
  };
  const check = (installMode: "copy" | "symlink") =>
    assertBackingPathsReserved(
      [destination],
      [{ ...record, installMode }],
      config,
    );
  expect(() => check("copy")).not.toThrow();
  expect(() => check("symlink")).toThrow("overlaps claude generated output");
  expect(() =>
    assertInstallOutsidePeerPreviews([destination], config),
  ).not.toThrow();
  config.library.generatedDir = path.resolve("old");
  expect(() => assertInstallOutsidePeerPreviews([destination], config)).toThrow(
    "overlaps claude generated output",
  );
});

it("reserves manifest controls even when the installation has no records", () => {
  const config = makeResolvedConfig(path.resolve("fixture"));
  for (const suffix of ["", ".lock"]) {
    expect(() =>
      assertGeneratedMutationReservations(
        [],
        [
          {
            kind: "selected-output",
            target: "opencode",
            type: "agent",
            name: "helper",
            path: config.manifest.path + suffix,
          },
        ],
        config,
        "Managed installation",
      ),
    ).toThrow("Manifest control path");
  }
});

it("reserves a source only while an installed link depends on it", () => {
  const config = makeResolvedConfig(path.resolve("fixture"));
  const sourcePath = path.join(
    config.library.generatedDir,
    "opencode",
    "skills",
    "guide",
  );
  const check = (installMode: "copy" | "symlink") =>
    assertGeneratedMutationReservations(
      [
        {
          target: "claude",
          type: "skill",
          name: "guide",
          sourcePath,
          generatedPath: null,
          installedPath: path.join(config.targets.claude.skillsHome, "guide"),
          installMode,
        },
      ],
      [
        {
          kind: "stale-cleanup-root",
          target: "opencode",
          type: "skill",
          path: path.dirname(sourcePath),
        },
      ],
      config,
      "Managed installation",
    );
  expect(() => check("copy")).not.toThrow();
  expect(() => check("symlink")).toThrow("overlaps claude linked source");
});
