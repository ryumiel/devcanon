import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanupTempDir,
  createConfigFile,
  createTempDir,
  makeConfigYaml,
} from "../../__test-helpers__/fixtures.js";
import { diffAll } from "../../diff/diff.js";
import { sync } from "../../install/sync.js";
import { uninstall } from "../../install/uninstall.js";
import { renderAll } from "../../render/pipeline.js";
import { getLogger, setLogger } from "../../utils/output.js";
import { createCliProgram } from "../run.js";

vi.mock("../../diff/diff.js", () => ({ diffAll: vi.fn() }));
vi.mock("../../install/sync.js", () => ({ sync: vi.fn() }));
vi.mock("../../install/uninstall.js", () => ({ uninstall: vi.fn() }));
vi.mock("../../render/pipeline.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../render/pipeline.js")>()),
  renderAll: vi.fn(),
}));

const originalLogger = getLogger();
const originalExitCode = process.exitCode;
const provider = vi.fn();
let dir: string;

beforeEach(async () => {
  dir = await createTempDir();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  process.exitCode = originalExitCode;
  setLogger(originalLogger);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await cleanupTempDir(dir);
});

function configure(enabled?: boolean) {
  return createConfigFile(
    dir,
    makeConfigYaml({
      targets:
        enabled === undefined
          ? {}
          : {
              opencode: {
                enabled,
                skillsHome: "./global skills",
                agentsHome: "./global agents",
              },
            },
      manifest: { path: "./manifest.json" },
    }),
  );
}

function run(config: string, ...args: string[]) {
  return createCliProgram(provider).parseAsync(
    ["--config", config, "--json", ...args],
    { from: "user" },
  );
}

const commands = ["render", "sync", "diff", "uninstall", "list"];

it.each(commands)(
  "refuses disabled peers in an OpenCode-only %s",
  async (command) => {
    const file = await configure(true);
    for (const peer of ["claude", "codex"]) {
      await expect(run(file, command, "--target", peer)).rejects.toThrow(
        "disabled",
      );
    }
    expect(provider).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    expect(uninstall).not.toHaveBeenCalled();
  },
);

it.each(commands)(
  "%s advertises OpenCode and rejects invalid filters",
  async (name) => {
    const program = createCliProgram(provider);
    expect(program.helpInformation()).toContain("OpenCode");
    expect(
      program.commands.find((c) => c.name() === name)?.helpInformation(),
    ).toContain("claude | codex | opencode");
    for (const value of ["", "unknown"]) {
      await expect(run("missing", name, "--target", value)).rejects.toThrow(
        "Invalid target",
      );
    }
    await expect(
      run("missing", name, "--target", "opencode", "--target", "codex"),
    ).rejects.toThrow("only once");
  },
);

it.each([undefined, false])(
  "refuses OpenCode before recovery when enabled is %s",
  async (enabled) => {
    const config = await configure(enabled);
    const manifest = path.join(dir, "manifest.json");
    await writeFile(manifest, "{invalid");
    const before = await readdir(dir);
    for (const name of commands) {
      const flags = name === "sync" ? ["--force", "--reconcile-manifest"] : [];
      await expect(
        run(config, name, "--target", "opencode", ...flags),
      ).rejects.toThrow("targets.opencode.enabled");
    }
    for (const operation of [provider, renderAll, sync, diffAll, uninstall]) {
      expect(operation).not.toHaveBeenCalled();
    }
    expect(await readdir(dir)).toEqual(before);
    expect(await readFile(manifest, "utf8")).toBe("{invalid");
  },
);

it("forwards OpenCode filters and dry runs and preserves drift JSON", async () => {
  const config = await configure(true);
  const filter = ["--target", "opencode"];
  const stop = new Error("operation reached");
  for (const operation of [renderAll, sync, uninstall]) {
    vi.mocked(operation).mockRejectedValueOnce(stop);
  }
  await expect(run(config, "render", ...filter)).rejects.toBe(stop);
  expect(vi.mocked(renderAll).mock.calls[0][4]).toBe("opencode");
  await expect(run(config, "sync", ...filter, "--dry-run")).rejects.toBe(stop);
  await expect(run(config, "uninstall", ...filter, "--dry-run")).rejects.toBe(
    stop,
  );
  for (const operation of [sync, uninstall]) {
    expect(vi.mocked(operation).mock.calls[0][1]).toMatchObject({
      target: "opencode",
      dryRun: true,
    });
  }
  const drift = [
    {
      target: "opencode",
      type: "skill",
      name: "example",
      status: "changed",
      installedPath: dir,
      diff: null,
    },
  ] as const;
  vi.mocked(diffAll).mockResolvedValueOnce([...drift]);
  await run(config, "diff", ...filter, "--check");
  expect(vi.mocked(diffAll).mock.calls[0][1]).toBe("opencode");
  expect(process.exitCode).toBe(4);
  expect(console.log).toHaveBeenCalledWith(JSON.stringify(drift, null, 2));
});
