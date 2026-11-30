import { chmod, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface ReviewGitFixture {
  root: string;
  worktree?: string;
  branch?: string;
  head?: string;
  baseTip?: string;
  changedFile?: string;
  previousHead?: string;
  nameOnlyByRange?: Record<string, readonly string[]>;
}

export const captureGitFixtures = new Map<string, ReviewGitFixture>();

export function captureGitEnv(cwd: string): NodeJS.ProcessEnv {
  const fixture = captureGitFixtures.get(path.normalize(cwd));
  if (!fixture) return {};
  const preload = pathToFileURL(
    path.resolve("src/__test-helpers__/pr-review-capture-git.mjs"),
  ).href;
  const bashEnv = path
    .resolve("src/__test-helpers__/pr-review-capture-git.sh")
    .replaceAll("\\", "/");
  return {
    DEVCANON_TEST_GIT_ROOT: fixture.root,
    DEVCANON_TEST_GIT_WORKTREE: fixture.worktree,
    DEVCANON_TEST_GIT_BRANCH: fixture.branch,
    DEVCANON_TEST_GIT_HEAD: fixture.head,
    DEVCANON_TEST_GIT_BASE_TIP: fixture.baseTip,
    DEVCANON_TEST_GIT_CHANGED_FILE: fixture.changedFile,
    DEVCANON_TEST_GIT_PREVIOUS_HEAD: fixture.previousHead,
    DEVCANON_TEST_GIT_NAME_ONLY_BY_RANGE: JSON.stringify(
      fixture.nameOnlyByRange,
    ),
    DEVCANON_TEST_GIT_PRELOAD: preload,
    DEVCANON_TEST_REAL_NODE: process.execPath.replaceAll("\\", "/"),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import="${preload}"`]
      .filter(Boolean)
      .join(" "),
    BASH_ENV: bashEnv,
    PATH: [path.join(fixture.root, ".test-bin"), process.env.PATH].join(
      path.delimiter,
    ),
  };
}

export async function makeCaptureWorkspace(
  options: Omit<ReviewGitFixture, "root" | "worktree"> = {},
  directory?: string,
) {
  const cwd = await realpath(
    directory ?? (await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-prior-"))),
  );
  await mkdir(path.join(cwd, ".git", "info"), { recursive: true });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  const bin = path.join(cwd, ".test-bin");
  await mkdir(bin);
  const node = path.join(bin, "node");
  await writeFile(
    node,
    '#!/usr/bin/env bash\nexec "$DEVCANON_TEST_REAL_NODE" --import "$DEVCANON_TEST_GIT_PRELOAD" "$@"\n',
  );
  await chmod(node, 0o755);
  await mkdir(path.join(cwd, ".ephemeral"));
  captureGitFixtures.set(cwd, { root: cwd, ...options });
  return {
    cwd,
    baseSha: "1".repeat(40),
    headSha: options.head ?? "2".repeat(40),
  };
}
