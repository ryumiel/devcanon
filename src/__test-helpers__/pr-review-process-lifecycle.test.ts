import type { ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { realpath as realpathCallback } from "node:fs";
import * as fsPromises from "node:fs/promises";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const lifecyclePreflight = vi.hoisted(() => ({
  controllerCwd: "",
  elapsed: false,
}));

type ClosedChild = (
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) => readonly string[];
let closedChild: ClosedChild | undefined;
let createChild: (() => ReturnType<typeof makeChild>) | undefined;
let observeRealChild: ((child: ChildProcess) => void) | undefined;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...invocation: Parameters<typeof actual.spawn>) => {
      if (createChild) {
        const fixture = createChild();
        fixture.start();
        return fixture.child;
      }
      if (!closedChild) {
        const child = actual.spawn(...invocation);
        observeRealChild?.(child);
        return child;
      }
      const [, args, options] = invocation;
      if (!Array.isArray(args))
        throw new Error("expected explicit child arguments");
      const fixture = makeChild(closedChild(args, options?.env));
      fixture.start();
      return fixture.child;
    },
  };
});

function makeChild(chunks: readonly string[] = [], closeOnStart = true) {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const control = Object.assign(new EventEmitter(), {
    writable: true,
    write: vi.fn(() => true),
  });
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdio: [null, stdout, stderr, control],
    kill: vi.fn<() => boolean>(),
  });
  function close() {
    child.emit("exit", 0, null);
    stdout.emit("end");
    stderr.emit("end");
    control.emit("end");
    child.emit("close", 0, null);
  }
  function start() {
    queueMicrotask(() => {
      child.emit("spawn");
      for (const chunk of chunks) stdout.emit("data", Buffer.from(chunk));
      if (closeOnStart) close();
    });
  }
  return { child, close, control, start };
}

const realpathNative = promisify(realpathCallback.native);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    realpath: vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
      if (String(args[0]) === lifecyclePreflight.controllerCwd)
        lifecyclePreflight.elapsed = true;
      return actual.realpath(...args);
    }),
    rm: vi.fn(actual.rm),
    stat: vi.fn(actual.stat),
  };
});

import {
  PR_REVIEW_PROCESS_LIFECYCLE_LIMITS,
  PrReviewProcessFailureEvidence,
  type PrReviewProcessGeneratedRoot,
  PrReviewProcessObservationGate,
  assertPrReviewProcessFinalReceiptBytes,
  createPrReviewProcessGeneratedRoot,
  launchPrReviewProcessLifecycle,
} from "./pr-review-process-lifecycle.js";

const roots: string[] = [];

async function generatedRoot(): Promise<PrReviewProcessGeneratedRoot> {
  const root = await createPrReviewProcessGeneratedRoot();
  roots.push(root.path);
  return root;
}

async function lifecycle(
  root: PrReviewProcessGeneratedRoot,
  source: string,
  options: Partial<Parameters<typeof launchPrReviewProcessLifecycle>[0]> = {},
) {
  return launchPrReviewProcessLifecycle({
    executable: process.execPath,
    args: ["-e", source],
    cwd: root.path,
    generatedRoot: root,
    deadlineMs: 250,
    outputLimitBytes: 128,
    environment: {},
    ...options,
  });
}

async function withClosedChild<T>(
  child: ClosedChild,
  operation: () => Promise<T>,
) {
  closedChild = child;
  try {
    return await operation();
  } finally {
    closedChild = undefined;
  }
}

function completedLifecycle(
  root: PrReviewProcessGeneratedRoot,
  chunks: readonly string[] = [],
  options?: Parameters<typeof lifecycle>[2],
) {
  return withClosedChild(
    () => chunks,
    () => lifecycle(root, "process.exit(0);", options),
  );
}

async function withRunningChild<T>(
  operation: (
    root: PrReviewProcessGeneratedRoot,
    fixture: ReturnType<typeof makeChild>,
    setTime: (time: number) => void,
  ) => Promise<T>,
) {
  const root = await generatedRoot();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const fixture = makeChild([], false);
  createChild = () => fixture;
  try {
    return await operation(root, fixture, (time) => now.mockReturnValue(time));
  } finally {
    createChild = undefined;
    now.mockRestore();
  }
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("pr-review process lifecycle", () => {
  it("observes a normal root-process exit", async () => {
    const root = await generatedRoot();
    lifecyclePreflight.controllerCwd = process.cwd();
    lifecyclePreflight.elapsed = false;
    const now = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (lifecyclePreflight.elapsed ? 250 : 0));
    try {
      const processLifecycle = await lifecycle(
        root,
        'process.stdout.write("normal");',
      );
      const result = await processLifecycle.finish();

      expect(lifecyclePreflight.elapsed).toBe(true);
      expect(result.rootProcess).toMatchObject({
        exitObserved: true,
        closeObserved: true,
      });
      expect(result.output.stdout.text).toBe("normal");
      expect(result.generatedRoot).toBe("removed");
    } finally {
      now.mockRestore();
      lifecyclePreflight.controllerCwd = "";
      lifecyclePreflight.elapsed = false;
    }
  });

  it("records cooperative cancellation acknowledgement", async () => {
    const root = await generatedRoot();
    const source = [
      'const fs = require("node:fs");',
      "const read = fs.createReadStream(null, { fd: 3 });",
      'read.once("data", () => {',
      '  const body = Buffer.from(JSON.stringify({ type: "descendants_stopped", version: 1 }));',
      "  const frame = Buffer.alloc(body.length + 4); frame.writeUInt32BE(body.length); body.copy(frame, 4);",
      "  fs.writeSync(3, frame); process.exit(0);",
      "});",
      'process.stdout.write("ready");',
      "setInterval(() => {}, 1000);",
    ].join("\n");
    let ready: Promise<unknown[]> | undefined;
    let closed: Promise<unknown[]> | undefined;
    let actualChild: ChildProcess | undefined;
    observeRealChild = (child) => {
      actualChild = child;
      if (child.stdout) {
        ready = once(child.stdout, "data", {
          signal: AbortSignal.timeout(2000),
        });
        void ready.catch(() => {});
      }
      closed = once(child, "close");
      void closed.catch(() => {});
    };

    try {
      const processLifecycle = await lifecycle(root, source, {
        deadlineMs: 4000,
      });
      const [readyMessage] = (await ready) ?? [];
      expect(String(readyMessage)).toBe("ready");
      const result = await processLifecycle.finish({
        cancel: true,
        cooperativeGraceMs: 1000,
      });
      expect(result.cooperative.descendantsAcknowledged).toBe(true);
      expect(result.cleanup.forceTermination).toBe("not-needed");
    } finally {
      observeRealChild = undefined;
      if (actualChild?.exitCode === null && actualChild.signalCode === null) {
        actualChild.kill();
      }
      await closed;
    }
  });

  it("attempts root termination after the shared deadline phase", async () => {
    await withRunningChild(async (root, fixture) => {
      fixture.child.kill.mockImplementation(() => {
        fixture.close();
        return true;
      });
      const processLifecycle = await lifecycle(root, "fixture", {
        deadlineMs: 100,
      });
      const pending = processLifecycle.finish({
        cancel: true,
        cooperativeGraceMs: 0,
      });
      expect(fixture.control.write).toHaveBeenCalledOnce();
      expect(fixture.child.kill).not.toHaveBeenCalled();
      const result = await pending;
      expect(fixture.child.kill).toHaveBeenCalledOnce();
      expect(result.cleanup.forceTermination).toBe("attempted");
      expect(result.rootProcess.closeObserved).toBe(true);
    });
  });

  it("reports an incomplete root observation without claiming descendant absence", async () => {
    await withRunningChild(async (root, fixture, setTime) => {
      const processLifecycle = await lifecycle(root, "fixture", {
        deadlineMs: 40,
      });
      setTime(41);
      const result = await processLifecycle.finish({
        cancel: true,
        cooperativeGraceMs: 1,
      });
      const frozenReceipt = JSON.stringify(result);

      expect(fixture.control.write).not.toHaveBeenCalled();
      expect(fixture.child.kill).not.toHaveBeenCalled();
      expect(result.rootProcess.closeObserved).toBe(false);
      expect(result.cooperative.descendantsAcknowledged).toBe("unknown");
      expect(result).not.toHaveProperty("descendantsAbsent");
      fixture.close();
      expect(JSON.stringify(result)).toBe(frozenReceipt);
    });
    const observationGate = new PrReviewProcessObservationGate();
    let observation = "deadline-phase";
    observationGate.observe(() => {
      observation = "observed";
    });
    observationGate.freeze();
    observationGate.observe(() => {
      observation = "late-upgrade";
    });
    expect(observation).toBe("observed");
    expect(observationGate.frozen).toBe(true);
  });

  it("caps and redacts incremental output overflow evidence", async () => {
    const exactRoot = await generatedRoot();
    const exactLifecycle = await completedLifecycle(
      exactRoot,
      ["x".repeat(32)],
      {
        outputLimitBytes: 32,
      },
    );
    const root = await generatedRoot();
    const processLifecycle = await completedLifecycle(
      root,
      ["TOP_SECRET", "x".repeat(300)],
      { outputLimitBytes: 32, redact: ["TOP_SECRET"] },
    );
    const exact = await exactLifecycle.finish();
    const result = await processLifecycle.finish();

    expect(result.output.stdout).toMatchObject({
      overflowed: true,
      bytes: 310,
    });
    expect(exact.output.stdout).toMatchObject({
      overflowed: false,
      bytes: 32,
    });
    expect(result.output.stdout.text).not.toContain("TOP_SECRET");
    expect(result.output.stdout.digest).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("redacts across chunks before the retained-byte boundary", async () => {
    const root = await generatedRoot();
    const processLifecycle = await completedLifecycle(
      root,
      ["TOP_", "SECRET"],
      {
        outputLimitBytes: 4,
        redact: ["TOP_SECRET"],
      },
    );

    const result = await processLifecycle.finish();

    expect(result.output.stdout.text).not.toContain("TOP_SECRET");
    expect(result.output.stdout.text).not.toContain("TOP_");
    expect(
      Buffer.byteLength(result.output.stdout.text, "utf8"),
    ).toBeLessThanOrEqual(4);
    const completeRoot = await generatedRoot();
    const completeLifecycle = await completedLifecycle(
      completeRoot,
      ["TOKEN", "-LONG"],
      {
        redact: ["TOKEN", "TOKEN-LONG"],
      },
    );
    const incompleteRoot = await generatedRoot();
    const incompleteLifecycle = await completedLifecycle(
      incompleteRoot,
      ["TOKEN-"],
      {
        redact: ["TOKEN-LONG"],
      },
    );

    const complete = await completeLifecycle.finish();
    const incomplete = await incompleteLifecycle.finish();

    expect(complete.output.stdout.text).toBe("[REDACTED]");
    expect(incomplete.output.stdout.text).toBe("[REDACTED]");
  });

  it("uses a synchronous request snapshot after launch begins", async () => {
    const root = await generatedRoot();
    const args = ["inspect", "original"];
    const redact = ["original"];
    const environment = { SNAPSHOT_VALUE: "original" };
    const result = await withClosedChild(
      (actualArgs, actualEnv) => {
        expect(actualArgs).toEqual(["inspect", "original"]);
        expect(actualEnv?.SNAPSHOT_VALUE).toBe("original");
        return ["original"];
      },
      async () => {
        const launched = launchPrReviewProcessLifecycle({
          executable: process.execPath,
          args,
          cwd: root.path,
          generatedRoot: root,
          deadlineMs: 250,
          outputLimitBytes: 128,
          environment,
          redact,
        });
        args[1] = "mutated";
        redact[0] = "mutated";
        environment.SNAPSHOT_VALUE = "mutated";
        return (await launched).finish();
      },
    );

    expect(result.output.stdout.text).toBe("[REDACTED]");
  });

  it("rejects a forged generated-root object even when its path is helper-created", async () => {
    const root = await generatedRoot();

    await expect(
      launchPrReviewProcessLifecycle({
        executable: process.execPath,
        args: ["-e", "process.exit(0);"],
        cwd: root.path,
        generatedRoot: { path: root.path },
        deadlineMs: 250,
        outputLimitBytes: 128,
        environment: {},
      }),
    ).rejects.toThrow("helper-created enrollment");
    await expect(access(root.path)).resolves.toBeUndefined();
  });

  it("records a real spawn failure without claiming the root process spawned", async () => {
    const root = await generatedRoot();
    const executableDirectory = await mkdtemp(
      path.join(os.tmpdir(), "dc-process-lifecycle-executable-"),
    );
    roots.push(executableDirectory);
    const executable = path.join(
      executableDirectory,
      "missing-interpreter.exe",
    );
    await writeFile(executable, "#!/not/a/real/interpreter\n");
    await chmod(executable, 0o700);
    const processLifecycle = await launchPrReviewProcessLifecycle({
      executable,
      args: [],
      cwd: root.path,
      generatedRoot: root,
      deadlineMs: 250,
      outputLimitBytes: 128,
      environment: {},
    });

    const firstFinish = processLifecycle.finish();
    expect(processLifecycle.finish({ cooperativeGraceMs: -1 })).toBe(
      firstFinish,
    );
    const result = await firstFinish;

    expect(result.rootProcess.spawned).toBe(false);
    expect(result.rootProcess.exitObserved).toBe(false);
    expect(result.evidence.some((entry) => entry.startsWith("spawn:"))).toBe(
      true,
    );
    expect(result.generatedRoot).toBe("preserved_unsafe");
  });

  it("records protocol failure and a false root kill without overstating cleanup", async () => {
    await withRunningChild(async (root, fixture) => {
      fixture.child.kill.mockImplementation(() => {
        fixture.control.emit("data", Buffer.from([0, 0, 0, 1, 0xff]));
        fixture.close();
        return false;
      });
      const processLifecycle = await lifecycle(root, "fixture", {
        deadlineMs: 200,
      });
      const result = await processLifecycle.finish({
        cancel: true,
        cooperativeGraceMs: 0,
      });
      expect(fixture.child.kill).toHaveBeenCalledOnce();
      expect(result.cleanup.forceTermination).toBe("failed");
      expect(result.evidence).toContain("kill:false");
      expect(
        result.evidence.some((entry) => entry.startsWith("protocol:")),
      ).toBe(true);
    });

    const secret = "PRIVATE_FAILURE";
    const errorName = `${secret}${"é".repeat(100)}`;
    await withRunningChild(async (root, fixture) => {
      fixture.child.kill.mockImplementation(() => {
        const error = new Error("bounded failure");
        error.name = errorName;
        fixture.close();
        throw error;
      });
      const processLifecycle = await lifecycle(root, "fixture", {
        deadlineMs: 100,
        redact: [secret],
      });
      const result = await processLifecycle.finish({
        cancel: true,
        cooperativeGraceMs: 0,
      });
      const failure = result.evidence.find((entry) =>
        entry.startsWith("kill:"),
      );

      expect(result.cleanup.forceTermination).toBe("failed");
      expect(failure).toBeDefined();
      expect(failure).not.toContain(secret);
      expect(Buffer.byteLength(failure ?? "", "utf8")).toBeLessThanOrEqual(
        PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidenceBytes,
      );
      expect(Buffer.from(failure ?? "", "utf8").toString("utf8")).toBe(failure);
    });
  });

  it("restores controller cwd before generated-root disposition", async () => {
    const root = await generatedRoot();
    const beforeCwd = process.cwd();
    const processLifecycle = await withClosedChild(
      () => [],
      () => lifecycle(root, "fixture"),
    );
    process.chdir(root.path);

    const result = await processLifecycle.finish();

    expect(process.cwd()).toBe(beforeCwd);
    expect(result.restoration).toBe("restored");
    expect(result.generatedRoot, JSON.stringify(result)).toBe("removed");
    const failedRoot = await generatedRoot();
    const originalCwd = process.cwd();
    const failedLifecycle = await withClosedChild(
      () => [],
      () => lifecycle(failedRoot, "fixture"),
    );
    process.chdir(failedRoot.path);
    const chdir = vi.spyOn(process, "chdir").mockImplementation(() => {
      throw new Error("injected restoration failure");
    });
    try {
      const failed = await failedLifecycle.finish();

      expect(failed.restoration).toBe("failed");
      expect(failed.generatedRoot).toBe("preserved_unsafe");
      await expect(access(failedRoot.path)).resolves.toBeUndefined();
    } finally {
      chdir.mockRestore();
      process.chdir(originalCwd);
    }
  });

  it("enforces every finite request boundary with exact and plus-one cases", async () => {
    const launch = (
      request: Parameters<typeof launchPrReviewProcessLifecycle>[0],
    ) =>
      withClosedChild(
        () => [],
        () => launchPrReviewProcessLifecycle(request),
      );
    const boundaryCases = [
      {
        name: "deadline",
        exact: 60_000,
        plusOne: 60_001,
        assign: (request: Record<string, unknown>, value: number) => {
          request.deadlineMs = value;
        },
      },
      {
        name: "output",
        exact: 65_536,
        plusOne: 65_537,
        assign: (request: Record<string, unknown>, value: number) => {
          request.outputLimitBytes = value;
        },
      },
      {
        name: "arguments",
        exact: 128,
        plusOne: 129,
        assign: (request: Record<string, unknown>, value: number) => {
          request.args = Array.from({ length: value }, () => "x");
        },
      },
      {
        name: "argument bytes",
        exact: 8_192,
        plusOne: 8_193,
        assign: (request: Record<string, unknown>, value: number) => {
          request.args = ["-e", "process.exit(0);", "x".repeat(value)];
        },
      },
      {
        name: "environment entries",
        exact: 64,
        plusOne: 65,
        assign: (request: Record<string, unknown>, value: number) => {
          request.environment = Object.fromEntries(
            Array.from({ length: value }, (_, index) => [`K${index}`, "v"]),
          );
        },
      },
      {
        name: "environment key bytes",
        exact: 256,
        plusOne: 257,
        assign: (request: Record<string, unknown>, value: number) => {
          request.environment = { ["K".repeat(value)]: "v" };
        },
      },
      {
        name: "environment value bytes",
        exact: 8_192,
        plusOne: 8_193,
        assign: (request: Record<string, unknown>, value: number) => {
          request.environment = { K: "v".repeat(value) };
        },
      },
      {
        name: "redactions",
        exact: 16,
        plusOne: 17,
        assign: (request: Record<string, unknown>, value: number) => {
          request.redact = Array.from(
            { length: value },
            (_, index) => `secret-${index}`,
          );
        },
      },
      {
        name: "redaction bytes",
        exact: 4_096,
        plusOne: 4_097,
        assign: (request: Record<string, unknown>, value: number) => {
          request.redact = ["s".repeat(value)];
        },
      },
    ] as const;
    for (const boundaryCase of boundaryCases) {
      const exactRoot = await generatedRoot();
      const exact: Record<string, unknown> = {
        executable: process.execPath,
        args: ["fixture"],
        cwd: exactRoot.path,
        generatedRoot: exactRoot,
        deadlineMs: 250,
        outputLimitBytes: 128,
        environment: {},
      };
      boundaryCase.assign(exact, boundaryCase.exact);
      await expect(
        launch(
          exact as unknown as Parameters<
            typeof launchPrReviewProcessLifecycle
          >[0],
        ),
        `accepts exact ${boundaryCase.name}`,
      ).resolves.toBeDefined();

      const plusOneRoot = await generatedRoot();
      const plusOne: Record<string, unknown> = {
        ...exact,
        cwd: plusOneRoot.path,
        generatedRoot: plusOneRoot,
      };
      boundaryCase.assign(plusOne, boundaryCase.plusOne);
      await expect(
        launch(
          plusOne as unknown as Parameters<
            typeof launchPrReviewProcessLifecycle
          >[0],
        ),
        `rejects ${boundaryCase.name} plus one`,
      ).rejects.toThrow();
    }
    for (const [name, key] of [
      ["deadline", "deadlineMs"],
      ["output", "outputLimitBytes"],
    ] as const) {
      const exactRoot = await generatedRoot();
      const now =
        key === "deadlineMs"
          ? vi.spyOn(performance, "now").mockReturnValue(0)
          : undefined;
      let exactLifecycle:
        | Awaited<ReturnType<typeof launchPrReviewProcessLifecycle>>
        | undefined;
      try {
        exactLifecycle = await launch({
          executable: process.execPath,
          args: ["-e", "process.exit(0);"],
          cwd: exactRoot.path,
          generatedRoot: exactRoot,
          deadlineMs: key === "deadlineMs" ? 1 : 250,
          outputLimitBytes: key === "outputLimitBytes" ? 1 : 128,
          environment: {},
        });
      } finally {
        now?.mockRestore();
      }
      expect(exactLifecycle, `accepts minimum ${name}`).toBeDefined();
      const belowRoot = await generatedRoot();
      await expect(
        launch({
          executable: process.execPath,
          args: ["-e", "process.exit(0);"],
          cwd: belowRoot.path,
          generatedRoot: belowRoot,
          deadlineMs: key === "deadlineMs" ? 0 : 250,
          outputLimitBytes: key === "outputLimitBytes" ? 0 : 128,
          environment: {},
        }),
        `rejects below-minimum ${name}`,
      ).rejects.toThrow();
    }
    const expiredBeforeSpawnRoot = await generatedRoot();
    const beforeSpawnClock = vi
      .spyOn(performance, "now")
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(251);
    try {
      await expect(
        withClosedChild(
          () => [],
          () => lifecycle(expiredBeforeSpawnRoot, "fixture"),
        ),
      ).rejects.toThrow("deadline expired before spawn");
    } finally {
      beforeSpawnClock.mockRestore();
    }

    const zeroRoot = await generatedRoot();
    const zero = await withClosedChild(
      () => [],
      () => lifecycle(zeroRoot, "fixture"),
    );
    await expect(
      zero.finish({ cancel: true, cooperativeGraceMs: 0 }),
    ).resolves.toBeDefined();
    const upperRoot = await generatedRoot();
    const upper = await withClosedChild(
      () => [],
      () => lifecycle(upperRoot, "fixture"),
    );
    await expect(
      upper.finish({
        cancel: true,
        cooperativeGraceMs: PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxDeadlineMs,
      }),
    ).resolves.toBeDefined();
    const plusOneRoot = await generatedRoot();
    const plusOne = await withClosedChild(
      () => [],
      () => lifecycle(plusOneRoot, "fixture"),
    );
    expect(() =>
      plusOne.finish({
        cooperativeGraceMs:
          PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxDeadlineMs + 1,
      }),
    ).toThrow("cooperative grace");
    const retainedExactRoot = await generatedRoot();
    const retainedExactLifecycle = await completedLifecycle(
      retainedExactRoot,
      ["x".repeat(32)],
      { outputLimitBytes: 32 },
    );
    const retainedPlusOneRoot = await generatedRoot();
    const retainedPlusOneLifecycle = await completedLifecycle(
      retainedPlusOneRoot,
      ["x".repeat(33)],
      { outputLimitBytes: 32 },
    );
    const retainedExact = await retainedExactLifecycle.finish();
    const retainedPlusOne = await retainedPlusOneLifecycle.finish();

    expect(retainedExact.output.stdout).toMatchObject({
      bytes: 32,
      overflowed: false,
      text: "x".repeat(32),
    });
    expect(retainedPlusOne.output.stdout).toMatchObject({
      bytes: 33,
      overflowed: true,
      text: "x".repeat(32),
    });
    const exactEvidence = new PrReviewProcessFailureEvidence([]);
    for (
      let index = 0;
      index < PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidence;
      index += 1
    )
      exactEvidence.record(`failure-${index}`);
    expect(exactEvidence.snapshot()).toHaveLength(
      PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidence,
    );
    exactEvidence.record("failure-plus-one");
    expect(exactEvidence.snapshot()).toHaveLength(
      PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidence,
    );
    const exactEvidenceBytes = new PrReviewProcessFailureEvidence([]);
    exactEvidenceBytes.record(
      "x".repeat(PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidenceBytes),
    );
    expect(
      Buffer.byteLength(exactEvidenceBytes.snapshot()[0] ?? "", "utf8"),
    ).toBe(PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidenceBytes);
    const plusOneEvidenceBytes = new PrReviewProcessFailureEvidence([]);
    plusOneEvidenceBytes.record(
      "x".repeat(
        PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidenceBytes + 1,
      ),
    );
    expect(
      Buffer.byteLength(plusOneEvidenceBytes.snapshot()[0] ?? "", "utf8"),
    ).toBe(PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFailureEvidenceBytes);
    expect(() =>
      assertPrReviewProcessFinalReceiptBytes(
        "x".repeat(PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFinalReceiptBytes),
      ),
    ).not.toThrow();
    expect(() =>
      assertPrReviewProcessFinalReceiptBytes(
        "x".repeat(PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFinalReceiptBytes + 1),
      ),
    ).toThrow("final receipt exceeded");
    const receipt = await withRunningChild(async (root, fixture) => {
      const receiptLifecycle = await lifecycle(root, "fixture", {
        deadlineMs: 1_000,
        outputLimitBytes:
          PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxOutputLimitBytes,
      });
      const output = Buffer.alloc(
        PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxOutputLimitBytes + 1,
      );
      fixture.child.stdout.emit("data", output);
      fixture.child.stderr.emit("data", output);
      fixture.close();
      return receiptLifecycle.finish();
    });

    expect(receipt.output.stdout).toMatchObject({
      bytes: PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxOutputLimitBytes + 1,
      overflowed: true,
    });
    expect(receipt.output.stderr).toMatchObject({
      bytes: PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxOutputLimitBytes + 1,
      overflowed: true,
    });
    expect(receipt.rootProcess).toMatchObject({
      exitCode: 0,
      exitObserved: true,
      closeObserved: true,
    });
    expect(
      Buffer.byteLength(JSON.stringify(receipt), "utf8"),
    ).toBeLessThanOrEqual(
      PR_REVIEW_PROCESS_LIFECYCLE_LIMITS.maxFinalReceiptBytes,
    );
  });

  it("restores harness-owned global state", async () => {
    const root = await generatedRoot();
    const beforeCwd = process.cwd();
    const beforeEnvironment = process.env.PR_REVIEW_PROCESS_LIFECYCLE_TEST;
    const processLifecycle = await completedLifecycle(root);
    const result = await processLifecycle.finish();

    expect(result.restoration).toBe("restored");
    expect(process.cwd()).toBe(beforeCwd);
    expect(process.env.PR_REVIEW_PROCESS_LIFECYCLE_TEST).toBe(
      beforeEnvironment,
    );
  });

  it("removes a safe helper-created generated root after root close", async () => {
    // The policy starts with a successfully closed root. Real process exit
    // and pipe behavior have their own tests above.
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => now.mockRestore());
    const root = await generatedRoot();
    const processLifecycle = await completedLifecycle(root);
    const remove = vi.mocked(fsPromises.rm);
    remove.mockClear();

    const result = await processLifecycle.finish();

    expect(result.rootProcess.closeObserved).toBe(true);
    expect(result.generatedRoot).toBe("removed");
    expect(remove).toHaveBeenCalledWith(root.path, {
      force: false,
      recursive: true,
    });
    await expect(access(root.path)).rejects.toThrow();

    {
      const lstat = vi.mocked(fsPromises.lstat);
      const stat = vi.mocked(fsPromises.stat);
      const originalLstat = lstat.getMockImplementation();
      const originalStat = stat.getMockImplementation();
      if (!originalLstat || !originalStat)
        throw new Error("stat mock implementation missing");
      const generatedRootPrefixes = [
        `${os.tmpdir()}${path.sep}dc-process-lifecycle-`,
        `${await realpathNative(os.tmpdir())}${path.sep}dc-process-lifecycle-`,
      ];
      const device = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
      const file = device + 1n;
      lstat.mockImplementation(async (...args) => {
        const observed = await originalLstat(...args);
        if (
          !generatedRootPrefixes.some((prefix) =>
            String(args[0]).startsWith(prefix),
          )
        )
          return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          {
            dev:
              args[1]?.bigint === true ? device : Number.MAX_SAFE_INTEGER + 1,
            ino: args[1]?.bigint === true ? file : Number.MAX_SAFE_INTEGER + 2,
          },
        );
      });
      stat.mockImplementation(async (...args) => {
        const observed = await originalStat(...args);
        if (
          !generatedRootPrefixes.some((prefix) =>
            String(args[0]).startsWith(prefix),
          ) ||
          args[1]?.bigint !== true
        )
          return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          { dev: device, ino: file },
        );
      });

      try {
        const bigintRoot = await generatedRoot();
        const bigintResult = await (
          await completedLifecycle(bigintRoot)
        ).finish();

        expect(bigintResult.generatedRoot).toBe("removed");
        await expect(access(bigintRoot.path)).rejects.toThrow();
      } finally {
        lstat.mockImplementation(originalLstat);
        stat.mockImplementation(originalStat);
      }
    }

    {
      const ctimeRoot = await generatedRoot();
      const ctimeLifecycle = await completedLifecycle(ctimeRoot);
      const lstat = vi.mocked(fsPromises.lstat);
      const stat = vi.mocked(fsPromises.stat);
      const originalLstat = lstat.getMockImplementation();
      const originalStat = stat.getMockImplementation();
      if (!originalLstat || !originalStat)
        throw new Error("stat mock implementation missing");
      const enrolled = (await originalLstat(ctimeRoot.path, {
        bigint: true,
      })) as import("node:fs").BigIntStats;
      lstat.mockImplementation(async (...args) => {
        const observed = await originalLstat(...args);
        if (String(args[0]) !== ctimeRoot.path) return observed;
        if (args[1]?.bigint !== true) return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          { birthtimeNs: enrolled.birthtimeNs + 1n },
        );
      });
      stat.mockImplementation(async (...args) => {
        const observed = await originalStat(...args);
        if (String(args[0]) !== ctimeRoot.path) return observed;
        if (args[1]?.bigint !== true) return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          { birthtimeNs: enrolled.birthtimeNs + 1n },
        );
      });
      remove.mockClear();

      try {
        const ctimeChanged = await ctimeLifecycle.finish();

        expect(ctimeChanged.generatedRoot).toBe("removed");
        expect(remove).toHaveBeenCalledTimes(1);
        await expect(access(ctimeRoot.path)).rejects.toThrow();
      } finally {
        lstat.mockImplementation(originalLstat);
        stat.mockImplementation(originalStat);
      }
    }

    const retryRoot = await generatedRoot();
    const retryLifecycle = await completedLifecycle(retryRoot);
    remove.mockClear();
    remove.mockRejectedValueOnce(
      Object.assign(new Error("transient removal failure"), { code: "EBUSY" }),
    );

    const retried = await retryLifecycle.finish();

    expect(retried.generatedRoot).toBe("removed");
    expect(remove).toHaveBeenCalledTimes(2);
    await expect(access(retryRoot.path)).rejects.toThrow();

    {
      const unavailableRetryRoot = await generatedRoot();
      const unavailableRetryLifecycle =
        await completedLifecycle(unavailableRetryRoot);
      const lstat = vi.mocked(fsPromises.lstat);
      const stat = vi.mocked(fsPromises.stat);
      const originalLstat = lstat.getMockImplementation();
      const originalStat = stat.getMockImplementation();
      if (!originalLstat || !originalStat)
        throw new Error("stat mock implementation missing");
      let retryRevalidation = false;
      lstat.mockImplementation(async (...args) => {
        const observed = await originalLstat(...args);
        if (
          !retryRevalidation ||
          String(args[0]) !== unavailableRetryRoot.path ||
          args[1]?.bigint !== true
        )
          return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          { birthtimeNs: 0n },
        );
      });
      stat.mockImplementation(async (...args) => {
        const observed = await originalStat(...args);
        if (
          !retryRevalidation ||
          String(args[0]) !== unavailableRetryRoot.path ||
          args[1]?.bigint !== true
        )
          return observed;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          { birthtimeNs: 0n },
        );
      });
      remove.mockClear();
      remove.mockImplementationOnce(async () => {
        retryRevalidation = true;
        throw Object.assign(new Error("transient removal failure"), {
          code: "EBUSY",
        });
      });

      try {
        const unavailableRetry = await unavailableRetryLifecycle.finish();

        expect(unavailableRetry.generatedRoot).toBe("removed");
        expect(remove).toHaveBeenCalledTimes(2);
        await expect(access(unavailableRetryRoot.path)).rejects.toThrow();
      } finally {
        lstat.mockImplementation(originalLstat);
        stat.mockImplementation(originalStat);
      }
    }

    const partiallyRemovedRoot = await generatedRoot();
    const partiallyRemovedLifecycle =
      await completedLifecycle(partiallyRemovedRoot);
    remove.mockClear();
    remove.mockImplementationOnce(async () => {
      await unlink(
        path.join(
          partiallyRemovedRoot.path,
          ".devcanon-pr-review-generated-root",
        ),
      );
      throw Object.assign(new Error("partially removed root is busy"), {
        code: "EBUSY",
      });
    });

    const partiallyRemoved = await partiallyRemovedLifecycle.finish();

    expect(partiallyRemoved.generatedRoot).toBe("removed");
    expect(remove).toHaveBeenCalledTimes(2);
    await expect(access(partiallyRemovedRoot.path)).rejects.toThrow();

    const identityLostRoot = await generatedRoot();
    const identityLostLifecycle = await completedLifecycle(identityLostRoot);
    remove.mockClear();
    remove.mockImplementationOnce(async () => {
      await unlink(
        path.join(identityLostRoot.path, ".devcanon-pr-review-generated-root"),
      );
      await rmdir(identityLostRoot.path);
      await mkdir(identityLostRoot.path);
      throw Object.assign(new Error("replaced root is busy"), {
        code: "EBUSY",
      });
    });

    const identityLost = await identityLostLifecycle.finish();

    expect(identityLost.generatedRoot).toBe("preserved_unsafe");
    expect(identityLost.evidence).toContain("rm:identity-mismatch");
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(access(identityLostRoot.path)).resolves.toBeUndefined();

    const failedRoot = await generatedRoot();
    const failedLifecycle = await completedLifecycle(failedRoot);
    remove.mockClear();
    remove.mockRejectedValueOnce(new Error("injected removal failure"));

    const failed = await failedLifecycle.finish();

    expect(failed.generatedRoot).toBe("preserved_unsafe");
    expect(failed.evidence).toContain("rm:Error");
    await expect(access(failedRoot.path)).resolves.toBeUndefined();

    const replacedRoot = await generatedRoot();
    const replacedLifecycle = await completedLifecycle(replacedRoot);
    remove.mockClear();
    remove.mockImplementationOnce(async () => {
      await writeFile(
        path.join(replacedRoot.path, ".devcanon-pr-review-generated-root"),
        "replaced\n",
      );
      throw Object.assign(new Error("transient removal failure"), {
        code: "EBUSY",
      });
    });

    const replaced = await replacedLifecycle.finish();

    expect(replaced.generatedRoot).toBe("preserved_unsafe");
    expect(replaced.evidence).toContain("rm:LifecycleError");
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(access(replacedRoot.path)).resolves.toBeUndefined();

    const revalidationRoot = await generatedRoot();
    const revalidationLifecycle = await completedLifecycle(revalidationRoot);
    const realpath = vi.mocked(fsPromises.realpath);
    const originalRealpath = realpath.getMockImplementation();
    if (!originalRealpath)
      throw new Error("realpath mock implementation missing");
    let rejectRevalidation = false;
    realpath.mockImplementation(async (...args) => {
      if (rejectRevalidation && String(args[0]) === revalidationRoot.path)
        throw Object.assign(new Error("unsafe revalidation failure"), {
          code: "EPERM",
        });
      return originalRealpath(...args);
    });
    remove.mockClear();
    remove.mockImplementationOnce(async () => {
      rejectRevalidation = true;
      throw Object.assign(new Error("transient removal failure"), {
        code: "EBUSY",
      });
    });

    try {
      const revalidation = await revalidationLifecycle.finish();

      expect(revalidation.generatedRoot).toBe("preserved_unsafe");
      expect(revalidation.evidence).toContain("rm:Error");
      expect(remove).toHaveBeenCalledTimes(1);
      await expect(access(revalidationRoot.path)).resolves.toBeUndefined();
    } finally {
      realpath.mockImplementation(originalRealpath);
    }
    {
      const root = await generatedRoot();
      const processLifecycle = await completedLifecycle(root);
      const remove = vi.mocked(fsPromises.rm);
      const lstat = vi.mocked(fsPromises.lstat);
      const stat = vi.mocked(fsPromises.stat);
      const originalLstat = lstat.getMockImplementation();
      const originalStat = stat.getMockImplementation();
      if (!originalLstat || !originalStat)
        throw new Error("stat mock implementation missing");
      const enrolled = (await originalLstat(root.path, {
        bigint: true,
      })) as import("node:fs").BigIntStats;
      let retryRevalidation = false;
      lstat.mockImplementation(async (...args) => {
        const observed = await originalLstat(...args);
        if (!retryRevalidation || String(args[0]) !== root.path)
          return observed;
        const bigint = args[1]?.bigint === true;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          {
            dev: bigint ? enrolled.dev : Number(enrolled.dev),
            ino: bigint ? enrolled.ino : Number(enrolled.ino),
            ...(bigint ? { birthtimeNs: enrolled.birthtimeNs + 1n } : {}),
          },
        );
      });
      stat.mockImplementation(async (...args) => {
        const observed = await originalStat(...args);
        if (!retryRevalidation || String(args[0]) !== root.path)
          return observed;
        const bigint = args[1]?.bigint === true;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          {
            dev: bigint ? enrolled.dev : Number(enrolled.dev),
            ino: bigint ? enrolled.ino : Number(enrolled.ino),
            ...(bigint ? { birthtimeNs: enrolled.birthtimeNs + 1n } : {}),
          },
        );
      });
      remove.mockClear();
      remove.mockImplementationOnce(async () => {
        await unlink(
          path.join(root.path, ".devcanon-pr-review-generated-root"),
        );
        await rmdir(root.path);
        await mkdir(root.path);
        retryRevalidation = true;
        throw Object.assign(new Error("replaced root is busy"), {
          code: "EBUSY",
        });
      });

      try {
        const result = await processLifecycle.finish();

        expect(result.generatedRoot).toBe("preserved_unsafe");
        expect(result.evidence).toContain("rm:identity-mismatch");
        expect(remove).toHaveBeenCalledTimes(1);
        await expect(access(root.path)).resolves.toBeUndefined();
      } finally {
        lstat.mockImplementation(originalLstat);
        stat.mockImplementation(originalStat);
      }
    }
    {
      const root = await generatedRoot();
      const lstat = vi.mocked(fsPromises.lstat);
      const stat = vi.mocked(fsPromises.stat);
      const originalLstat = lstat.getMockImplementation();
      const originalStat = stat.getMockImplementation();
      if (!originalLstat || !originalStat)
        throw new Error("stat mock implementation missing");
      const enrolled = (await originalLstat(root.path, {
        bigint: true,
      })) as import("node:fs").BigIntStats;
      lstat.mockImplementation(async (...args) => {
        const observed = await originalLstat(...args);
        if (String(args[0]) !== root.path) return observed;
        const bigint = args[1]?.bigint === true;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          {
            dev: bigint ? enrolled.dev : Number(enrolled.dev),
            ino: bigint ? enrolled.ino : Number(enrolled.ino),
            ...(bigint ? { birthtimeNs: 0n } : {}),
          },
        );
      });
      stat.mockImplementation(async (...args) => {
        const observed = await originalStat(...args);
        if (String(args[0]) !== root.path) return observed;
        const bigint = args[1]?.bigint === true;
        return Object.assign(
          Object.create(Object.getPrototypeOf(observed)),
          observed,
          {
            dev: bigint ? enrolled.dev : Number(enrolled.dev),
            ino: bigint ? enrolled.ino : Number(enrolled.ino),
            ...(bigint ? { birthtimeNs: 0n } : {}),
          },
        );
      });
      const processLifecycle = await completedLifecycle(root);
      const remove = vi.mocked(fsPromises.rm);
      remove.mockClear();
      remove.mockImplementationOnce(async () => {
        await unlink(
          path.join(root.path, ".devcanon-pr-review-generated-root"),
        );
        await rmdir(root.path);
        await mkdir(root.path);
        throw Object.assign(new Error("replaced root is busy"), {
          code: "EBUSY",
        });
      });

      try {
        const result = await processLifecycle.finish();

        expect(result.generatedRoot).toBe("preserved_unsafe");
        expect(result.evidence).toContain("rm:identity-mismatch");
        expect(remove).toHaveBeenCalledTimes(1);
        await expect(access(root.path)).resolves.toBeUndefined();
      } finally {
        lstat.mockImplementation(originalLstat);
        stat.mockImplementation(originalStat);
      }
    }
  });

  it("preserves a changed, aliased, or unsafe generated root", async () => {
    const root = await generatedRoot();
    const processLifecycle = await withClosedChild(
      () => [],
      () => lifecycle(root, "fixture"),
    );
    await writeFile(
      path.join(root.path, ".devcanon-pr-review-generated-root"),
      "changed\n",
    );
    const result = await processLifecycle.finish();

    expect(result.rootProcess).toMatchObject({
      exitCode: 0,
      closeObserved: true,
    });
    expect(result.generatedRoot).toBe("preserved_unsafe");
    await expect(access(root.path)).resolves.toBeUndefined();
  });
});
