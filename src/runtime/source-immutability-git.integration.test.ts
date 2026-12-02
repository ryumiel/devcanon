import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PrReviewCommandHarness } from "../__test-helpers__/pr-review-command-harness.js";
import { runSourceImmutabilityCommand } from "./source-immutability.js";

function withSourceRepository(
  check: (repository: {
    cwd: string;
    harness: PrReviewCommandHarness;
    git: (...args: string[]) => Promise<string>;
  }) => Promise<void>,
) {
  return async () => {
    const harness = new PrReviewCommandHarness({ envKeys: [], seed: "source" });
    try {
      await harness.setup();
      const cwd = await harness.createSourceWorkspace();
      await check({
        cwd,
        harness,
        git: async (...args) =>
          (await harness.run("git", args, { cwd })).stdout,
      });
    } finally {
      // The owner releases the repository after its complete command chain settles.
      await harness.dispose();
    }
  };
}

async function capture(cwd: string): Promise<string> {
  const result = await runSourceImmutabilityCommand(["capture"], cwd);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toMatch(
    /^\.ephemeral\/\.devcanon-source-immutability-[0-9a-f]{32}\.json\n$/u,
  );
  return result.stdout.trim();
}

async function expectChanged(cwd: string, baseline: string) {
  await expect(
    runSourceImmutabilityCommand(["verify", "--baseline", baseline], cwd),
  ).resolves.toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "source changed since the retained baseline was captured\n",
  });
}

describe("source-immutability runtime", () => {
  it(
    "detects subsequent tracked submodule worktree mutations when capture is already dirty",
    withSourceRepository(async ({ cwd, harness, git }) => {
      const submoduleSource = await harness.createSourceWorkspace();
      await git(
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        submoduleSource,
        "deps/sub",
      );
      await git("commit", "-am", "test: add submodule");
      await writeFile(path.join(cwd, "deps/sub/tracked.txt"), "changed\n");
      const baseline = await capture(cwd);

      await writeFile(
        path.join(cwd, "deps/sub/tracked.txt"),
        "changed again\n",
      );

      await expectChanged(cwd, baseline);
    }),
  );

  it(
    "detects intent-to-add becoming fully added without HEAD or worktree-byte changes",
    withSourceRepository(async ({ cwd, git }) => {
      const emptyPath = path.join(cwd, "empty.txt");
      await writeFile(emptyPath, "");
      await git("add", "--intent-to-add", "--", "empty.txt");
      const beforeContent = await readFile(emptyPath);
      const beforeHead = (await git("rev-parse", "HEAD")).trim();
      const baseline = await capture(cwd);
      const retained = JSON.parse(
        await readFile(path.join(cwd, baseline), "utf8"),
      ) as { fingerprint: { indexSha256: string } };

      await git("add", "--", "empty.txt");
      const fullyAddedBaseline = await capture(cwd);
      const fullyAdded = JSON.parse(
        await readFile(path.join(cwd, fullyAddedBaseline), "utf8"),
      ) as { fingerprint: { indexSha256: string } };

      expect(await readFile(emptyPath)).toEqual(beforeContent);
      expect((await git("rev-parse", "HEAD")).trim()).toBe(beforeHead);
      expect(fullyAdded.fingerprint.indexSha256).not.toBe(
        retained.fingerprint.indexSha256,
      );
      await expectChanged(cwd, baseline);
    }),
  );
});
