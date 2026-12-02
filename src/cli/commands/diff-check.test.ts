import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeResolvedConfig } from "../../__test-helpers__/fixtures.js";
import { loadConfig } from "../../config/load.js";
import { diffAll } from "../../diff/diff.js";
import type { DiffResult, DiffStatus } from "../../models/types.js";
import { getLogger, setLogger } from "../../utils/output.js";
import { createCliProgram } from "../run.js";

vi.mock("../../config/load.js", () => ({ loadConfig: vi.fn() }));
vi.mock("../../diff/diff.js", () => ({ diffAll: vi.fn() }));

const originalLogger = getLogger();
const originalExitCode = process.exitCode;
const resolveProvider = vi.fn();

beforeEach(() => {
  process.exitCode = undefined;
  vi.mocked(loadConfig).mockResolvedValue(makeResolvedConfig("/fixture"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = originalExitCode;
  setLogger(originalLogger);
  vi.restoreAllMocks();
});

function result(status: DiffStatus): DiffResult {
  return {
    status,
    target: "codex",
    type: "skill",
    name: "sample",
    installedPath: "/fixture/sample",
    diff: null,
  };
}

function runDiff(...args: string[]) {
  return createCliProgram(resolveProvider).parseAsync(["diff", ...args], {
    from: "user",
  });
}

it.each(["added", "removed", "changed", "unmanaged-conflict"] as const)(
  "returns 4 for %s while preserving the ordinary text report",
  async (status) => {
    vi.mocked(diffAll).mockResolvedValue([
      result("up-to-date"),
      result(status),
    ]);
    await runDiff();
    expect(process.exitCode).toBeUndefined();
    const report = [...vi.mocked(console.log).mock.calls];
    vi.mocked(console.log).mockClear();
    await runDiff("--check");
    expect(process.exitCode).toBe(4);
    expect(vi.mocked(console.log).mock.calls).toEqual(report);
  },
);

it.each([{ selected: [] }, { selected: [result("up-to-date")] }])(
  "returns 0 for a clean selection and emits the selected JSON array",
  async ({ selected }) => {
    vi.mocked(diffAll).mockResolvedValue(selected);
    await runDiff("--check", "--target", "codex", "--json");
    expect(diffAll).toHaveBeenLastCalledWith(
      expect.anything(),
      "codex",
      false,
      resolveProvider,
    );
    expect(process.exitCode).toBe(0);
    expect(console.log).toHaveBeenCalledWith(JSON.stringify(selected, null, 2));
  },
);

it("propagates comparison failures before assigning a drift status", async () => {
  vi.mocked(diffAll).mockRejectedValue(new Error("comparison failed"));
  await expect(runDiff("--check")).rejects.toThrow("comparison failed");
  expect(process.exitCode).toBeUndefined();
});
