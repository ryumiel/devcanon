import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = process.cwd();
const runtimeSkill = path.join(repoRoot, "skills/devcanon-runtime");
const adapterSkills = [
  "issue-priming-workflow",
  "play-agent-dispatch",
  "play-planning",
  "play-review",
  "play-skill-authoring",
  "play-subagent-execution",
  "pr-merge",
] as const;
const tempDirs: string[] = [];
const bashResolver = path.join(runtimeSkill, "scripts/resolve-bash.mjs");
const { stdout: resolvedBash } = await execFileAsync(process.execPath, [
  bashResolver,
]);
const bashExecutable = resolvedBash.trim();

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(cwd: string, ...args: string[]) {
  await execFileAsync("git", args, { cwd });
}

async function workspace(): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-adapter-guard-"));
  tempDirs.push(cwd);
  await git(cwd, "init", "--initial-branch=main");
  await git(cwd, "config", "user.name", "Test User");
  await git(cwd, "config", "user.email", "test@example.com");
  await writeFile(path.join(cwd, ".gitignore"), ".ephemeral/\n");
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await git(cwd, "add", ".gitignore", "README.md");
  await git(cwd, "commit", "-m", "chore: baseline");
  await mkdir(path.join(cwd, ".ephemeral"));
  return cwd;
}

function sourceAdapter(skill: string): string {
  return path.join(
    repoRoot,
    "skills",
    skill,
    "scripts",
    "source-immutability.sh",
  );
}

describe("source-immutability workflow adapters", () => {
  it("dispatches one real capture, verify, and cleanup through the sibling runtime", async () => {
    const cwd = await workspace();
    const adapter = sourceAdapter("play-review");
    const handoff = ".ephemeral/review.json";
    const captured = await execFileAsync(
      bashExecutable,
      [adapter, "capture", "--handoff", handoff],
      {
        cwd,
      },
    );
    expect(captured.stderr).toBe("");
    expect(captured.stdout).toMatch(
      /^\.ephemeral\/\.devcanon-source-immutability-[0-9a-f]{32}\.json\n$/u,
    );
    const baseline = captured.stdout.trim();
    await writeFile(path.join(cwd, handoff), "payload\n");

    await expect(
      execFileAsync(
        bashExecutable,
        [adapter, "verify", "--baseline", baseline, "--handoff", handoff],
        { cwd },
      ),
    ).resolves.toMatchObject({ stdout: "unchanged\n", stderr: "" });
    await expect(
      execFileAsync(
        bashExecutable,
        [adapter, "cleanup", "--baseline", baseline, "--handoff", handoff],
        { cwd },
      ),
    ).resolves.toMatchObject({ stdout: "cleaned\n", stderr: "" });
  });

  it.each(adapterSkills)(
    "%s forwards exact runtime arguments, stderr, and exit status without Git",
    async (skill) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-adapter-"));
      tempDirs.push(cwd);
      const runtime = path.join(cwd, "override runtime");
      const scripts = path.join(runtime, "scripts");
      const resolver = path.join(scripts, "devcanon-runtime.sh");
      if (skill === "issue-priming-workflow") {
        const typedRuntime = path.join(scripts, "runtime");
        await mkdir(typedRuntime, { recursive: true });
        await writeFile(
          path.join(typedRuntime, "devcanon-runtime.mjs"),
          'console.log(process.argv.slice(2).join("\\n")); console.error("runtime rejected fixture"); process.exitCode = 23;\n',
        );
      } else {
        await mkdir(scripts, { recursive: true });
        await writeFile(
          resolver,
          [
            "#!/usr/bin/env bash",
            'if [[ "$1" == resolve-entrypoint && "$2" == --from && "$4" == --entrypoint && "$5" == scripts/devcanon-runtime.sh ]]; then',
            '  printf "%s\n" "$0"',
            "  exit 0",
            "fi",
            'printf "%s\n" "$@"',
            'printf "runtime rejected fixture\n" >&2',
            "exit 23",
            "",
          ].join("\n"),
        );
        await chmod(resolver, 0o755);
      }
      const args = ["verify", "--baseline", ".ephemeral/a baseline.json"];
      await expect(
        execFileAsync(bashExecutable, [sourceAdapter(skill), ...args], {
          cwd,
          env: { ...process.env, DEVCANON_RUNTIME_DIR: runtime },
        }),
      ).rejects.toMatchObject({
        code: 23,
        stdout: ["runtime", "source-immutability", ...args, ""].join("\n"),
        stderr: "runtime rejected fixture\n",
      });
    },
  );
});
