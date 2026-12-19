import { describe, expect, it } from "vitest";
import { ModelProfilesSchema } from "../config/schema.js";
import {
  RUNTIME_CONFIG_SCHEMA,
  parseRuntimeConfigCatalog,
} from "./runtime-config.js";

const profiles = {
  efficient: { claude: "a", codex: "b" },
  balanced: { claude: "c", codex: "d" },
  frontier: { claude: "e", codex: "f" },
  implementation: { codex: "g" },
};

describe("passive runtime configuration catalog", () => {
  it.each([
    ["provider/model", true],
    ["my-provider/org/model:v1@main#high", true],
    [`p/${"a".repeat(254)}`, true],
    [`p/${"a".repeat(255)}`, false],
    ["model", false],
    ["provider//model", false],
    ["provider/model#", false],
    ["provider/model#high#extra", false],
    ["provider/model#bad variant", false],
    [null, false],
    [42, false],
  ] as const)(
    "matches source validation for OpenCode binding %j",
    (opencode, valid) => {
      const modelProfiles = {
        ...profiles,
        balanced: { ...profiles.balanced, opencode },
        implementation: { ...profiles.implementation, opencode },
      };
      expect(ModelProfilesSchema.safeParse(modelProfiles).success).toBe(valid);
      const parse = () =>
        parseRuntimeConfigCatalog({
          schema: RUNTIME_CONFIG_SCHEMA,
          modelProfiles,
        });
      if (valid) {
        const parsed = parse();
        expect(parsed.modelProfiles.balanced.opencode).toBe(opencode);
        expect(parsed.modelProfiles.implementation.opencode).toBe(opencode);
      } else {
        expect(parse).toThrow(/balanced\.opencode/);
      }
    },
  );

  it.each([
    { efficient: { ...profiles.efficient, unknown: "p/m" } },
    { frontier: { codex: "f", opencode: "p/m" } },
    { implementation: { codex: "g", claude: "a", opencode: "p/m" } },
    { implementation: { opencode: "p/m" } },
    { implementation: { codex: "g", opencode: "bad" } },
    { balanced: { claude: "c", codex: "p/m#variant", opencode: "p/m" } },
  ])("rejects invalid profile members %j", (override) => {
    expect(() =>
      parseRuntimeConfigCatalog({
        schema: RUNTIME_CONFIG_SCHEMA,
        modelProfiles: { ...profiles, ...override },
      }),
    ).toThrow();
  });

  it("rejects an extra catalog envelope field", () => {
    expect(() =>
      parseRuntimeConfigCatalog({
        schema: RUNTIME_CONFIG_SCHEMA,
        modelProfiles: profiles,
        extra: true,
      }),
    ).toThrow(/catalog envelope/i);
  });
});
