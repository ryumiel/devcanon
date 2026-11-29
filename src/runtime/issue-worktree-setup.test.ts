import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupTempDir, createTempDir } from "../__test-helpers__/fixtures.js";
import {
  isUnsupportedWindowsGitMetadata,
  runIssueWorktreeSetupCommand,
} from "./issue-worktree-setup.js";

const { git, checkRef } = vi.hoisted(() => ({
  git: vi.fn<
    (
      command: string,
      args: string[],
      options: { cwd: string },
    ) => Promise<{ stdout: string; stderr: string }>
  >(),
  checkRef: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return {
    ...actual,
    execFile: Object.assign(
      () => {
        throw new Error("Expected the promise-based Git runner");
      },
      { [promisify.custom]: git },
    ),
    spawnSync: checkRef,
  };
});

async function runFrom(cwd: string, env: NodeJS.ProcessEnv = setupEnv) {
  const originalCwd = process.cwd();
  try {
    process.chdir(cwd);
    return await runIssueWorktreeSetupCommand([], env);
  } finally {
    process.chdir(originalCwd);
  }
}

function expectNoCheckoutMutation() {
  expect(
    gitCommands().filter(
      ([command, action]) =>
        command === "checkout" || (command === "worktree" && action !== "list"),
    ),
  ).toEqual([]);
}

type GitReply = readonly [
  args: readonly string[],
  stdout?: string,
  code?: number,
  stderr?: string,
];

const baseCommit = "1".repeat(40);
const setupEnv = {
  BRANCH_NAME: "feat/requested",
  WORKTREE_LEAF: "issue-42",
  BASE_REF: "origin/main",
};
const targetRefProbe = [
  "show-ref",
  "--verify",
  "--quiet",
  `refs/heads/${setupEnv.BRANCH_NAME}`,
] as const;
const ancestryProbe = [
  "merge-base",
  "--is-ancestor",
  "HEAD",
  baseCommit,
] as const;
const checkout = ["checkout", "-b", setupEnv.BRANCH_NAME, baseCommit] as const;

function gitResponds(cwd: string, replies: readonly GitReply[]) {
  git.mockImplementation(async (command, args, options) => {
    expect([command, options.cwd]).toEqual(["git", cwd]);
    const reply = replies.find(
      ([expected]) => JSON.stringify(expected) === JSON.stringify(args),
    );
    if (!reply)
      throw new Error(`Unexpected Git command: ${JSON.stringify(args)}`);
    const [, stdout = "", code = 0, stderr = ""] = reply;
    if (code !== 0)
      throw Object.assign(new Error(stderr), { stdout, stderr, code });
    return { stdout, stderr };
  });
}

function gitCommands() {
  return git.mock.calls.map(([, args]) => args);
}

beforeEach(() => {
  git.mockReset().mockRejectedValue(new Error("Unexpected Git command"));
  checkRef.mockReset().mockReturnValue({ status: 0 });
});

describe("issue worktree setup runtime command", () => {
  it("fails before Git mutation when required environment is missing", async () => {
    const result = await runIssueWorktreeSetupCommand([], {});

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "Missing required environment variable: BRANCH_NAME",
    );
    expect(result.stderr).not.toContain('"ok":false');
    expect(git).not.toHaveBeenCalled();
    expect(checkRef).not.toHaveBeenCalled();
  });

  it.each(["../escape", "leaf\nMODE=stop"])(
    "rejects unsafe worktree leaf %j",
    async (leaf) => {
      const result = await runIssueWorktreeSetupCommand([], {
        ...setupEnv,
        WORKTREE_LEAF: leaf,
      });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`Unsafe WORKTREE_LEAF: ${leaf}`);
      expect(result.stderr).not.toContain('"ok":false');
      expect(git).not.toHaveBeenCalled();
    },
  );

  it("refuses option-like branch names before passing them to Git", async () => {
    await expect(
      runIssueWorktreeSetupCommand([], {
        ...setupEnv,
        BRANCH_NAME: "--not-a-branch",
      }),
    ).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("Unsafe BRANCH_NAME"),
    });
    expect(checkRef).not.toHaveBeenCalled();
    expect(git).not.toHaveBeenCalled();
  });

  it("propagates Git refusing a malformed branch name before checkout inspection", async () => {
    checkRef.mockReturnValue({ status: 1 });
    await expect(
      runIssueWorktreeSetupCommand([], {
        ...setupEnv,
        BRANCH_NAME: "bad branch name",
      }),
    ).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("Invalid BRANCH_NAME"),
    });
    expect(checkRef).toHaveBeenCalledWith(
      "git",
      ["check-ref-format", "--branch", "bad branch name"],
      expect.objectContaining({ shell: false }),
    );
    expect(git).not.toHaveBeenCalled();
  });

  it("rejects unexpected command arguments", async () => {
    const result = await runIssueWorktreeSetupCommand(["--help"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "issue-worktree-setup does not accept arguments",
    );
  });
});

describe("issue worktree setup Git decisions", () => {
  let root: string;
  let managed: string;

  beforeEach(async () => {
    root = await realpath(await createTempDir());
    managed = path.join(root, ".worktrees", "existing");
    await mkdir(managed, { recursive: true });
  });

  afterEach(async () => {
    await cleanupTempDir(root);
  });

  function checkoutStatus(status = ""): GitReply[] {
    return [
      [["rev-parse", "--show-toplevel"], `${managed}\n`],
      [["rev-parse", "--git-common-dir"], `${path.join(root, ".git")}\n`],
      [["status", "--short"], status],
    ];
  }

  function managedReplies(status = ""): GitReply[] {
    return [
      ...checkoutStatus(status),
      [["rev-parse", "--show-superproject-working-tree"]],
      [
        ["worktree", "list", "--porcelain", "-z"],
        `worktree ${root}\0\0worktree ${managed}\0\0`,
      ],
      [["fetch", "origin"]],
      [
        ["rev-parse", "--verify", "--quiet", `${setupEnv.BASE_REF}^{commit}`],
        `${baseCommit}\n`,
      ],
    ];
  }

  it("rejects an option-like base ref before fetching or resolving it", async () => {
    gitResponds(managed, checkoutStatus());
    await expect(
      runFrom(managed, { ...setupEnv, BASE_REF: "--help" }),
    ).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("Unsafe BASE_REF"),
    });
    expect(gitCommands().map(([command]) => command)).not.toContain("fetch");
    expectNoCheckoutMutation();
  });

  it.each(["?? untracked.txt\n", " M README.md\n"])(
    "stops before ancestry or checkout when Git returns status %j",
    async (status) => {
      gitResponds(managed, [
        ...managedReplies(status),
        [targetRefProbe, "", 1],
      ]);
      const result = await runFrom(managed);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("MODE=stop\n");
      expect(result.stdout).toContain(
        "MESSAGE=Managed worktree has uncommitted changes",
      );
      expect(gitCommands()).not.toContainEqual(ancestryProbe);
      expectNoCheckoutMutation();
    },
  );

  it("stops when Git reports HEAD is outside the selected base", async () => {
    gitResponds(managed, [
      ...managedReplies(),
      [targetRefProbe, "", 1],
      [ancestryProbe, "", 1],
    ]);
    const result = await runFrom(managed);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("MODE=stop\n");
    expect(result.stdout).toContain(
      "Managed worktree has commits not in BASE_REF",
    );
    expect(gitCommands()).toContainEqual(ancestryProbe);
    expectNoCheckoutMutation();
  });

  it("refuses an existing target branch before requesting a checkout", async () => {
    gitResponds(managed, [...managedReplies(), [targetRefProbe]]);
    await expect(runFrom(managed)).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining(
        `Branch already exists: ${setupEnv.BRANCH_NAME}`,
      ),
    });
    expect(gitCommands()).toContainEqual(targetRefProbe);
    expectNoCheckoutMutation();
  });

  it("reports a ref namespace collision from Git without retrying checkout", async () => {
    const collision =
      "fatal: cannot lock ref 'refs/heads/feat/requested': a child ref exists";
    gitResponds(managed, [
      ...managedReplies(),
      [targetRefProbe, "", 1],
      [ancestryProbe],
      [checkout, "", 128, collision],
    ]);
    await expect(runFrom(managed)).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: `${collision}\n`,
    });
    expect(gitCommands().filter(([command]) => command === "checkout")).toEqual(
      [checkout],
    );
  });

  it("requires an advertised symbolic origin HEAD when no base was supplied", async () => {
    const probe = ["ls-remote", "--symref", "--exit-code", "origin", "HEAD"];
    gitResponds(managed, [
      ...checkoutStatus(),
      [["rev-parse", "--show-superproject-working-tree"]],
      [probe, "", 2],
    ]);
    await expect(
      runFrom(managed, { ...setupEnv, BASE_REF: undefined }),
    ).resolves.toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining(
        "origin did not advertise a symbolic HEAD target",
      ),
    });
    expect(gitCommands()).toContainEqual(probe);
    expect(gitCommands().map(([command]) => command)).not.toContain("fetch");
    expectNoCheckoutMutation();
  });
});

describe("Windows Git metadata detection", () => {
  it("rejects Windows drive metadata from POSIX hosts", () => {
    expect(isUnsupportedWindowsGitMetadata("C:/repo/.git", "linux")).toBe(true);
    expect(isUnsupportedWindowsGitMetadata("D:\\repo\\.git", "darwin")).toBe(
      true,
    );
  });

  it("allows Windows drive metadata from native Windows hosts", () => {
    expect(isUnsupportedWindowsGitMetadata("C:/repo/.git", "win32")).toBe(
      false,
    );
    expect(isUnsupportedWindowsGitMetadata("D:\\repo\\.git", "win32")).toBe(
      false,
    );
  });

  it("allows POSIX and WSL-mounted metadata paths from POSIX hosts", () => {
    expect(isUnsupportedWindowsGitMetadata("/repo/.git", "linux")).toBe(false);
    expect(
      isUnsupportedWindowsGitMetadata("/mnt/c/Users/me/repo/.git", "linux"),
    ).toBe(false);
  });
});
