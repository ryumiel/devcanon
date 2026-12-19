import { afterEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => {
  process.exitCode = originalExitCode;
  setLogger(originalLogger);
  vi.restoreAllMocks();
});

function item(status: DiffStatus): DiffResult {
  return {
    status,
    name: "example",
    type: "agent",
    target: "claude",
    installedPath: "/installed/example",
    diff: "example patch",
  };
}

async function report(results: DiffResult[], ...args: string[]) {
  vi.mocked(loadConfig).mockResolvedValue(makeResolvedConfig(process.cwd()));
  vi.mocked(diffAll).mockResolvedValue(results);
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const program = createCliProgram(vi.fn());
  await program.parseAsync(["diff", ...args], { from: "user" });
  expect(stderr).not.toHaveBeenCalled();
  return stdout.mock.calls.map(([line]) => line).join("\n");
}

describe("diff --summary", () => {
  it.each([0, 2])("includes zero counts with %i clean items", async (clean) => {
    const results = Array.from({ length: clean }, () => item("up-to-date"));
    expect(JSON.parse(await report(results, "--summary", "--json"))).toEqual({
      total: clean,
      counts: {
        added: 0,
        removed: 0,
        changed: 0,
        "up-to-date": clean,
        "unmanaged-conflict": 0,
      },
    });
  });

  it("prints only named counts for the selected target in verbose mode", async () => {
    const results = [
      item("removed"),
      item("added"),
      item("changed"),
      item("changed"),
      item("up-to-date"),
      item("unmanaged-conflict"),
    ];
    const text = await report(
      results,
      "--target",
      "claude",
      "--summary",
      "--log-level",
      "verbose",
    );
    expect(text.split("\n")).toEqual([
      "total: 6",
      "added: 1",
      "removed: 1",
      "changed: 2",
      "up-to-date: 1",
      "unmanaged-conflict: 1",
    ]);
    expect(vi.mocked(diffAll).mock.lastCall?.[1]).toBe("claude");
  });

  it.each([
    { status: "up-to-date", exitCode: 0 },
    { status: "changed", exitCode: 4 },
  ] as const)(
    "reports a $status item and exits $exitCode with --check",
    async ({ status, exitCode }) => {
      process.exitCode = undefined;
      const summary = JSON.parse(
        await report([item(status)], "--check", "--summary", "--json"),
      );
      expect(summary.total).toBe(1);
      expect(summary.counts[status]).toBe(1);
      expect(process.exitCode).toBe(exitCode);
    },
  );

  it("preserves the detailed JSON array by default", async () => {
    const results = [item("changed")];
    expect(JSON.parse(await report(results, "--json"))).toEqual(results);
  });
});
