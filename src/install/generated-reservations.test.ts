import path from "node:path";
import { expect, it } from "vitest";
import { makeResolvedConfig } from "../__test-helpers__/fixtures.js";
import {
  assertGeneratedMutationReservations,
  pathsOverlapByComponent,
} from "./generated-reservations.js";

it("reserves both containment directions but permits component-prefix siblings", () => {
  const root = path.resolve("generated/claude/skills/guide");
  const child = path.join(root, "SKILL.md");
  expect(pathsOverlapByComponent(root, child)).toBe(true);
  expect(pathsOverlapByComponent(child, root)).toBe(true);
  expect(pathsOverlapByComponent(root, `${root}-local`)).toBe(false);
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
