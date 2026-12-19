import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canCreateSymlinks,
  createAgentFixture,
  createConfigFile,
  createDevcanonRuntimeProviderFixture,
  createSkillFixture,
  makeAgentYaml,
  makeConfigYaml,
  makeManifestJson,
  makeResolvedConfig,
} from "../__test-helpers__/fixtures.js";
import { useSyncFixture } from "../__test-helpers__/sync-fixture.js";
import { renderAction } from "../cli/commands/render.js";
import type { ResolvedConfig, Target } from "../config/schema.js";
import type { RenderedAgent, RenderedOutput } from "../models/types.js";
import * as pipeline from "../render/pipeline.js";
import { sha256 } from "../utils/hash.js";
import { normalizeManifestBoundary } from "./manifest-identity.js";
import {
  loadManifest,
  saveManifest,
  withManifestPersistenceFaultsForTesting,
} from "./manifest.js";
import * as links from "./symlink.js";
import { uninstall } from "./uninstall.js";

const symlinks = await canCreateSymlinks();
const run = { dryRun: false, force: false, strict: false };
const selected = { ...run, target: "opencode" } as const;

describe("OpenCode manifest lifecycle", () => {
  const suite = useSyncFixture();
  afterEach(() => vi.restoreAllMocks());

  async function addHelper(config: ResolvedConfig) {
    await createAgentFixture(
      config.library.agentsDir,
      "helper",
      makeAgentYaml("helper", {
        capability: "balanced",
        opencode: {
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
        },
      }),
    );
  }

  async function preview(config: ResolvedConfig) {
    const file = await createConfigFile(
      suite.tempDir,
      makeConfigYaml({
        targets: config.targets,
        library: config.library,
        manifest: config.manifest,
      }),
    );
    const provider = await createDevcanonRuntimeProviderFixture(suite.tempDir);
    return renderAction(
      { target: "opencode" },
      { parent: { opts: () => ({ config: file }) } },
      provider,
    );
  }

  it("reserves a retained Codex install against OpenCode stale cleanup before binding", async () => {
    const home = path.join(suite.tempDir, "generated", "opencode", "agents");
    const config = makeResolvedConfig(suite.tempDir, {
      opencode: { enabled: true },
      codex: { agentsHome: home },
    });
    await addHelper(config);
    const root = config.library.generatedDir;
    config.library.generatedDir = path.join(suite.tempDir, "previous");
    await suite.sync(config, { ...run, target: "codex" });
    config.library.generatedDir = root;
    const installed = path.join(home, "helper.toml");
    const before = await readFile(installed);
    const manifest = await readFile(config.manifest.path);
    await expect(preview(config)).rejects.toThrow(
      /overlaps renderer mutation inventory/,
    );
    const entries = await readdir(suite.tempDir);
    for (const dryRun of [false, true]) {
      await expect(
        suite.sync(config, { ...selected, dryRun, force: true }),
      ).rejects.toThrow(/overlaps renderer mutation inventory/);
      expect(await readFile(installed)).toEqual(before);
      expect(await readFile(config.manifest.path)).toEqual(manifest);
      expect(await readdir(suite.tempDir)).toEqual(entries);
      expect(await readdir(home)).toEqual(["helper.toml"]);
    }
  });

  it.runIf(symlinks)(
    "protects the generated backing file of a retained Claude link from forced installation",
    async () => {
      const home = path.join(suite.tempDir, "generated", "claude", "agents");
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true, agentsHome: home },
      });
      await addHelper(config);
      await suite.sync(config, { ...run, target: "claude", mode: "symlink" });
      const installed = path.join(
        config.targets.claude.agentsHome,
        "helper.md",
      );
      const backing = path.join(home, "helper.md");
      const before = await readFile(backing);
      const manifest = await readFile(config.manifest.path);
      await expect(
        suite.sync(config, { ...selected, mode: "copy", force: true }),
      ).rejects.toThrow(/overlaps claude generated output/);
      expect(path.resolve(await readlink(installed))).toBe(backing);
      expect(await readFile(installed)).toEqual(before);
      expect(await readFile(config.manifest.path)).toEqual(manifest);
    },
  );

  it("preserves a preview even before the peer is installed", async () => {
    const home = path.join(suite.tempDir, "generated", "claude", "agents");
    const config = makeResolvedConfig(suite.tempDir, {
      opencode: { enabled: true, agentsHome: home },
    });
    await addHelper(config);
    await suite.renderAll(config, true, false, "claude");
    const file = path.join(home, "helper.md");
    const before = await readFile(file);
    await expect(
      suite.sync(config, { ...selected, force: true, mode: "copy" }),
    ).rejects.toThrow("overlaps claude generated output root");
    expect(await readFile(file)).toEqual(before);
  });

  it.runIf(symlinks).each(["claude", "opencode"] as const)(
    "preserves a %s link when a new cleanup root contains its old generated tree",
    async (target) => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const root = config.library.generatedDir;
      config.library.generatedDir = path.join(
        root,
        "opencode",
        "skills",
        "old",
      );
      await addHelper(config);
      await suite.sync(config, { ...run, target, mode: "symlink" });
      const installed = path.join(
        config.targets[target].agentsHome,
        "helper.md",
      );
      const backing = await readlink(installed);
      const bytes = await readFile(installed);
      const manifest = await readFile(config.manifest.path);
      config.library.generatedDir = root;
      await expect(preview(config)).rejects.toThrow(
        `overlaps ${target} generated output`,
      );
      for (const dryRun of [true, false]) {
        await expect(
          suite.sync(config, { ...selected, dryRun, force: true }),
        ).rejects.toThrow(`overlaps ${target} generated output`);
      }
      expect(await readlink(installed)).toBe(backing);
      expect(await readFile(installed)).toEqual(bytes);
      expect(await readFile(config.manifest.path)).toEqual(manifest);
    },
  );

  it.runIf(symlinks)(
    "rejects a changed OpenCode home before preview can update a bound link",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      await addHelper(config);
      await suite.sync(config, { ...selected, mode: "symlink" });
      const installed = path.join(
        config.targets.opencode.agentsHome,
        "helper.md",
      );
      const backing = await readlink(installed);
      const bytes = await readFile(installed);
      const manifest = await readFile(config.manifest.path);
      config.targets.opencode.agentsHome = path.join(suite.tempDir, "changed");
      await createAgentFixture(
        config.library.agentsDir,
        "helper",
        makeAgentYaml("helper", {
          instructions: "Changed instructions",
          capability: "balanced",
          opencode: {
            permissions: [{ action: "*", resource: "*", effect: "deny" }],
          },
        }),
      );
      await expect(preview(config)).rejects.toThrow(
        "Manifest boundary does not match",
      );
      expect(await readlink(installed)).toBe(backing);
      expect(await readFile(installed)).toEqual(bytes);
      expect(await readFile(config.manifest.path)).toEqual(manifest);
    },
  );

  async function seedSourceLink(
    config: ResolvedConfig,
    sourcePath: string,
    foreign = false,
  ) {
    const installedPath = path.join(
      foreign
        ? path.join(suite.tempDir, "external")
        : config.targets.claude.skillsHome,
      "guide",
    );
    await mkdir(path.dirname(installedPath), { recursive: true });
    await symlink(sourcePath, installedPath, "dir");
    const contents = await readFile(
      path.join(installedPath, "SKILL.md"),
      "utf8",
    );
    const record = {
      name: foreign ? undefined : "guide",
      target: "claude",
      type: "skill",
      installMode: "symlink",
      sourcePath,
      generatedPath: null,
      installedPath,
      timestamp: new Date().toISOString(),
      contentHash: sha256(contents),
    };
    const existing = await loadManifest(config.manifest.path);
    const manifest = makeManifestJson(
      [...existing.records, record],
      foreign
        ? { legacy: true }
        : {
            boundary: normalizeManifestBoundary(config),
          },
    );
    await writeFile(config.manifest.path, manifest);
    return async (expectedManifest: string | null = manifest) => {
      expect(path.resolve(await readlink(installedPath))).toBe(sourcePath);
      expect(await readFile(path.join(installedPath, "SKILL.md"), "utf8")).toBe(
        contents,
      );
      if (expectedManifest !== null)
        expect(await readFile(config.manifest.path, "utf8")).toBe(
          expectedManifest,
        );
    };
  }

  it.runIf(symlinks)(
    "keeps a source-linked legacy skill out of preview and sync cleanup",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const source = await createSkillFixture(
        path.join(config.library.generatedDir, "opencode", "skills"),
        "guide",
      );
      const preserved = await seedSourceLink(config, source);
      await expect(preview(config)).rejects.toThrow(
        "overlaps claude linked source",
      );
      for (const dryRun of [true, false]) {
        await expect(
          suite.sync(config, { ...selected, dryRun, force: true }),
        ).rejects.toThrow("overlaps claude linked source");
      }
      await preserved();
    },
  );

  it.runIf(symlinks)(
    "protects a legacy link against forced replacement and selected removal",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      await createSkillFixture(config.library.skillsDir, "guide");
      await suite.sync(config, selected);
      const preserved = await seedSourceLink(
        config,
        path.join(config.targets.opencode.skillsHome, "guide"),
      );
      await expect(uninstall(config, selected)).rejects.toThrow(
        "overlaps claude linked source",
      );
      await preserved();
      const manifest = await loadManifest(config.manifest.path);
      manifest.records = manifest.records.filter(
        (record) => record.target === "claude",
      );
      const before = JSON.stringify(manifest);
      await writeFile(config.manifest.path, before);
      await expect(
        suite.sync(config, { ...selected, force: true, mode: "copy" }),
      ).rejects.toThrow("overlaps claude linked source");
      await preserved(before);
    },
  );

  it.runIf(symlinks)(
    "refuses cleanup of a foreign link source before legacy reconciliation",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const source = await createSkillFixture(
        path.join(config.library.generatedDir, "opencode", "skills"),
        "guide",
      );
      const preserved = await seedSourceLink(config, source, true);
      await expect(preview(config)).rejects.toThrow(
        "overlaps claude linked source",
      );
      for (const dryRun of [true, false]) {
        await expect(
          suite.sync(config, { ...selected, dryRun, reconcileManifest: true }),
        ).rejects.toThrow(
          "Reconciled foreign path overlaps renderer mutation inventory",
        );
        await preserved();
      }
    },
  );

  it.runIf(symlinks)(
    "skips installation over a foreign link source without adopting it",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const source = await createSkillFixture(
        config.targets.opencode.skillsHome,
        "guide",
      );
      const preserved = await seedSourceLink(config, source, true);
      await createSkillFixture(
        config.library.skillsDir,
        "guide",
        "---\nname: guide\ndescription: Replacement.\n---\nNew content.",
      );
      const options = { ...selected, force: true, reconcileManifest: true };
      for (const mode of ["symlink", "copy"] as const) {
        suite.testLogger.infos.length = 0;
        await suite.sync(config, { ...options, mode, dryRun: true });
        expect(suite.testLogger.infos.join("\n")).toContain(
          "[skip-conflict] opencode/skill/guide",
        );
        await preserved();
      }
      const result = await suite.sync(config, { ...options, mode: "copy" });
      expect(result.conflicts).toBe(1);
      expect(
        (await loadManifest(config.manifest.path)).records.some(
          (record) => record.name === "guide",
        ),
      ).toBe(false);
      await preserved(null);
    },
  );

  it.runIf(symlinks)(
    "reserves a foreign link inside a runtime subtree before repair or binding",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const source = await createSkillFixture(
        path.join(
          config.library.skillsDir,
          "devcanon-runtime",
          "scripts",
          "runtime",
        ),
        "guide",
      );
      const preserved = await seedSourceLink(config, source, true);
      await expect(preview(config)).rejects.toThrow("Runtime source repair");
      for (const dryRun of [true, false]) {
        await expect(
          suite.sync(config, { ...selected, dryRun, reconcileManifest: true }),
        ).rejects.toThrow("Runtime source repair");
        await preserved();
      }
    },
  );

  it.runIf(symlinks)(
    "keeps omitted generated skills until the installed link is retired",
    async () => {
      const config = makeResolvedConfig(suite.tempDir, {
        opencode: { enabled: true },
      });
      const source = await createSkillFixture(
        config.library.skillsDir,
        "guide",
      );
      await suite.sync(config, { ...selected, mode: "symlink" });
      const installed = path.join(config.targets.opencode.skillsHome, "guide");
      const backing = await readlink(installed);
      const content = await readFile(path.join(installed, "SKILL.md"));
      const before = await readFile(config.manifest.path);
      await rm(source, { recursive: true });
      await preview(config);
      expect(await readFile(path.join(installed, "SKILL.md"))).toEqual(content);
      config.defaults.cleanManagedOutputs = false;
      expect((await suite.sync(config, selected)).errors).toEqual([]);
      expect(await readFile(path.join(installed, "SKILL.md"))).toEqual(content);
      expect(await readFile(config.manifest.path)).toEqual(before);
      config.defaults.cleanManagedOutputs = true;
      expect(await suite.sync(config, selected)).toMatchObject({
        removed: 1,
        errors: [],
      });
      await expect(lstat(installed)).rejects.toMatchObject({ code: "ENOENT" });
      await preview(config);
      await expect(lstat(backing)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("protects disabled peers from cleanup on an empty projection", async () => {
    const { config, agent, outputs, load } = setup();
    const peer = agent("codex");
    await suite.sync(config, run);
    const before = await load();
    config.targets.codex.enabled = false;
    outputs.length = 0;
    await expect(
      suite.sync(config, { ...run, target: "codex" }),
    ).rejects.toThrow("disabled");
    await expect(
      uninstall(config, { target: "codex", dryRun: false }),
    ).rejects.toThrow("disabled");
    expect(await load()).toEqual(before);
    await uninstall(config, { dryRun: false });
    expect(await readFile(peer.installedPath, "utf8")).toBe("codex");
    expect((await load()).records).toEqual(before.records);
  });

  function setup() {
    const config = makeResolvedConfig(suite.tempDir, {
      opencode: { enabled: true },
    });
    // Supply the renderer's projected files independently of agent validation.
    const outputs: RenderedOutput[] = [];
    vi.spyOn(pipeline, "renderAllWithValidatedRuntime").mockImplementation(
      async (_config, _runtime, write) => {
        if (write) {
          for (const output of outputs) {
            if (output.type === "skill") continue;
            await mkdir(path.dirname(output.generatedPath), {
              recursive: true,
            });
            await writeFile(output.generatedPath, output.content);
          }
        }
        return { outputs, skills: [], agents: [], mutationInventory: [] };
      },
    );
    function agent(target: Target, name = "helper") {
      const file = `${name}.${target === "codex" ? "toml" : "md"}`;
      const output: RenderedAgent = {
        target,
        name,
        type: "agent",
        sourcePath: path.join(config.library.agentsDir, `${name}.yaml`),
        generatedPath: path.join(
          config.library.generatedDir,
          target,
          "agents",
          file,
        ),
        installedPath: path.join(config.targets[target].agentsHome, file),
        content: target,
        contentHash: sha256(target),
      };
      outputs.push(output);
      return output;
    }
    return {
      config,
      agent,
      outputs,
      load: () => loadManifest(config.manifest.path),
    };
  }

  async function expectBound(config: ResolvedConfig) {
    const moved = structuredClone(config);
    moved.targets.opencode.skillsHome += "-moved";
    await expect(suite.sync(moved, selected)).rejects.toThrow(/boundary/);
    await expect(uninstall(moved, selected)).rejects.toThrow(/boundary/);
    await expect(suite.diffAll(moved)).rejects.toThrow(/boundary/);
  }

  it("extends once with verified backup, preserves peers, and allows new homes after retirement", async () => {
    const { config, agent, outputs, load } = setup();
    const peer = agent("claude");
    await suite.sync(config, { ...run, target: "claude" });
    const before = await load();
    expect(before.boundary).toEqual(normalizeManifestBoundary(config, false));
    const original = await readFile(config.manifest.path);
    const backups = async () =>
      (await readdir(suite.tempDir)).filter((f) => f.includes(".backup-"));
    outputs.length = 0;
    const output = agent("opencode");
    await suite.sync(config, { ...selected, dryRun: true });
    expect(await readFile(config.manifest.path)).toEqual(original);
    expect(await backups()).toEqual([]);
    await expect(
      saveManifest(config.manifest.path, {
        ...before,
        boundary: normalizeManifestBoundary(config),
      }),
    ).rejects.toThrow(/authority/);
    expect(await suite.sync(config, selected)).toMatchObject({
      installed: 1,
      errors: [],
    });
    expect(await suite.sync(config, selected)).toMatchObject({
      skipped: 1,
      errors: [],
    });
    const names = await backups();
    expect(names).toHaveLength(1);
    expect(await readFile(path.join(suite.tempDir, names[0]))).toEqual(
      original,
    );
    expect((await load()).boundary).toEqual(normalizeManifestBoundary(config));
    expect(await readFile(output.installedPath, "utf8")).toBe("opencode");
    await uninstall(config, { ...selected, dryRun: true });
    await expectBound(config);
    expect(await uninstall(config, selected)).toEqual({
      removed: 1,
      errors: [],
    });
    expect(await load()).toMatchObject({ records: before.records });
    expect((await load()).boundary).toEqual(before.boundary);
    expect(await readFile(peer.installedPath, "utf8")).toBe("claude");
    config.targets.opencode.agentsHome += "-new";
    outputs.length = 0;
    agent("opencode");
    expect(await suite.sync(config, selected)).toMatchObject({
      installed: 1,
      errors: [],
    });
  });

  it("keeps disabled records passive under inferred home changes, including peer cleanup", async () => {
    const { config, agent, outputs, load } = setup();
    const oc = agent("opencode");
    agent("claude");
    await suite.sync(config, run);
    const before = await load();
    config.targets.opencode.enabled = false;
    config.targets.opencode.agentsHome += "-changed";
    outputs.length = 0;
    expect((await suite.diffAll(config)).map((d) => d.target)).toEqual([
      "claude",
    ]);
    expect((await suite.sync(config, run)).removed).toBe(1);
    expect((await uninstall(config, run)).removed).toBe(0);
    expect((await load()).boundary).toEqual(before.boundary);
    expect((await load()).records).toEqual([before.records[0]]);
    expect(await readFile(oc.installedPath, "utf8")).toBe("opencode");
    await expect(uninstall(config, selected)).rejects.toThrow(/Enable/);
    config.targets.opencode.enabled = true;
    await expect(uninstall(config, selected)).rejects.toThrow(/boundary/);
  });

  it("leaves disabled peers untouched during unfiltered OpenCode-only operations", async () => {
    const { config, agent, outputs, load } = setup();
    agent("opencode");
    const peer = agent("codex");
    await suite.sync(config, run);
    config.targets.claude.enabled = false;
    config.targets.codex.enabled = false;
    outputs.pop();
    expect((await suite.sync(config, run)).removed).toBe(0);
    expect((await suite.diffAll(config)).map((d) => d.target)).toEqual([
      "opencode",
    ]);
    expect(await uninstall(config, run)).toEqual({ removed: 1, errors: [] });
    expect((await load()).records.map((r) => r.target)).toEqual(["codex"]);
    expect(await readFile(peer.installedPath, "utf8")).toBe("codex");
    config.targets.opencode.enabled = false;
    expect(await uninstall(config, run)).toEqual({ removed: 1, errors: [] });
  });

  it("rejects disabled explicit selection before invalid manifest recovery", async () => {
    const { config } = setup();
    config.targets.opencode.enabled = false;
    await writeFile(config.manifest.path, "invalid");
    await expect(
      suite.sync(config, { ...selected, force: true }),
    ).rejects.toThrow(/Enable/);
    await expect(uninstall(config, selected)).rejects.toThrow(/Enable/);
    expect(await readFile(config.manifest.path, "utf8")).toBe("invalid");
  });

  it("blocks a forced collision with a disabled OpenCode record", async () => {
    const { config, agent, outputs } = setup();
    config.targets.claude.agentsHome = config.targets.opencode.agentsHome;
    const oc = agent("opencode");
    await suite.sync(config, selected);
    config.targets.opencode.enabled = false;
    outputs.length = 0;
    agent("claude");
    await expect(suite.sync(config, { ...run, force: true })).rejects.toThrow(
      /physical path conflict/,
    );
    expect(await readFile(oc.installedPath, "utf8")).toBe("opencode");
  });

  it("refuses OpenCode removal without stored authority even at the configured destination", async () => {
    const { config, agent, load } = setup();
    const oc = agent("opencode");
    await suite.sync(config, selected);
    const manifest = await load();
    manifest.boundary = normalizeManifestBoundary(config, false);
    await writeFile(config.manifest.path, JSON.stringify(manifest));
    await expect(uninstall(config, selected)).rejects.toThrow(
      /bound OpenCode homes/,
    );
    await expect(suite.sync(config, selected)).rejects.toThrow(
      /bound OpenCode homes/,
    );
    expect(await readFile(oc.installedPath, "utf8")).toBe("opencode");
  });

  it("retains homes after partial removal, peer uninstall and failed retirement save", async () => {
    const { config, agent, load } = setup();
    agent("claude");
    agent("opencode");
    const modified = agent("opencode", "modified");
    await suite.sync(config, run);
    await writeFile(modified.installedPath, "user changes");
    expect(await uninstall(config, selected)).toMatchObject({
      removed: 1,
      errors: [expect.any(String)],
    });
    expect(await readFile(modified.installedPath, "utf8")).toBe("user changes");
    await expectBound(config);
    await uninstall(config, { target: "claude", dryRun: false });
    await expectBound(config);
    await writeFile(modified.installedPath, modified.content);
    const result = await withManifestPersistenceFaultsForTesting(
      (stage) => {
        if (stage === "replacement-rename") throw new Error("blocked rename");
      },
      () => uninstall(config, selected),
    );
    expect(result.errors).toEqual([expect.stringContaining("blocked rename")]);
    expect((await load()).records).toHaveLength(1);
    await expectBound(config);
    expect(await uninstall(config, selected)).toEqual({
      removed: 1,
      errors: [],
    });
    expect((await load()).boundary).toEqual(
      normalizeManifestBoundary(config, false),
    );
  });

  it("retires an empty binding only on selected uninstall", async () => {
    const { config, agent, outputs, load } = setup();
    agent("opencode");
    await suite.sync(config, selected);
    outputs.length = 0;
    expect((await suite.sync(config, selected)).removed).toBe(1);
    await uninstall(config, { target: "claude", dryRun: false });
    await expectBound(config);
    expect(await uninstall(config, selected)).toEqual({
      removed: 0,
      errors: [],
    });
    expect((await load()).boundary).toEqual(
      normalizeManifestBoundary(config, false),
    );
  });

  it.runIf(symlinks)(
    "links OpenCode agents independently of the Codex copy rule",
    async () => {
      const { config, agent, load } = setup();
      const oc = agent("opencode");
      const codex = agent("codex");
      expect(
        (await suite.sync(config, { ...run, mode: "symlink" })).errors,
      ).toEqual([]);
      expect(path.resolve(await readlink(oc.installedPath))).toBe(
        oc.generatedPath,
      );
      expect((await lstat(codex.installedPath)).isFile()).toBe(true);
      expect((await load()).records.map((r) => r.installMode)).toEqual([
        "symlink",
        "copy",
      ]);
      expect((await suite.diffAll(config)).map((r) => r.status)).toEqual([
        "up-to-date",
        "up-to-date",
      ]);
    },
  );

  it("records the actual copy after Windows symlink permission fallback", async () => {
    const { config, agent, load } = setup();
    config.targets.opencode.installMode = "symlink";
    const oc = agent("opencode");
    const link = vi
      .spyOn(links, "createSymlink")
      .mockRejectedValue(Object.assign(new Error(), { code: "EPERM" }));
    expect((await suite.sync(config, selected)).errors).toEqual([]);
    expect(link).toHaveBeenCalledOnce();
    expect((await lstat(oc.installedPath)).isFile()).toBe(true);
    expect((await load()).records[0].installMode).toBe("copy");
  });

  it.runIf(symlinks)(
    "preserves unmanaged files and dangling links during first install",
    async () => {
      const { config, agent, outputs, load } = setup();
      const file = agent("opencode");
      const link = agent("opencode", "linked");
      const sourcePath = await createSkillFixture(
        config.library.skillsDir,
        "linked",
      );
      const skillPath = path.join(config.targets.opencode.skillsHome, "linked");
      const content = await readFile(path.join(sourcePath, "SKILL.md"), "utf8");
      outputs.push({
        type: "skill",
        target: "opencode",
        name: "linked",
        sourcePath,
        generatedPath: sourcePath,
        installedPath: skillPath,
        content,
        contentHash: sha256(content),
      });
      await mkdir(config.targets.opencode.skillsHome, { recursive: true });
      await symlink(path.join(suite.tempDir, "missing-dir"), skillPath, "dir");
      await mkdir(config.targets.opencode.agentsHome, { recursive: true });
      await writeFile(file.installedPath, "mine");
      await symlink(
        path.join(suite.tempDir, "missing"),
        link.installedPath,
        "file",
      );
      expect(await suite.diffAll(config)).toMatchObject(
        outputs.map(({ installedPath }) => ({
          installedPath,
          status: "unmanaged-conflict",
        })),
      );
      expect(await suite.sync(config, selected)).toMatchObject({
        conflicts: 3,
        errors: [],
      });
      expect(await readFile(file.installedPath, "utf8")).toBe("mine");
      expect((await lstat(link.installedPath)).isSymbolicLink()).toBe(true);
      expect((await lstat(skillPath)).isSymbolicLink()).toBe(true);
      expect((await load()).records).toEqual([]);
    },
  );

  it.runIf(symlinks)(
    "refuses an initial install through a symlinked home",
    async () => {
      const { config, agent } = setup();
      const output = agent("opencode");
      const home = config.targets.opencode.agentsHome;
      await mkdir(path.dirname(home), { recursive: true });
      await symlink(suite.tempDir, home, "dir");
      expect((await suite.sync(config, selected)).errors).toEqual([
        expect.stringContaining("home is a symlink"),
      ]);
      await expect(lstat(output.installedPath)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );
});
