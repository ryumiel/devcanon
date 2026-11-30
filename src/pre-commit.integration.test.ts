import { execFile } from "node:child_process";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

interface CommandBehavior {
  status: number;
  stdout?: string;
  stderr?: string;
  repeatStdoutChar?: string;
  repeatStdoutCount?: number;
}

interface FixtureOptions {
  stagedFiles: string[];
  trackedMarkdownFiles?: string[];
  pnpmBehaviors?: Record<string, CommandBehavior>;
  env?: Record<string, string>;
}

interface FixtureResult {
  status: number;
  stdout: string;
  stderr: string;
  invocations: string[][];
}

const repoRoot = process.cwd();
const tempDirs: string[] = [];

async function runExecResult(
  command: string,
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(command, args, {
      cwd,
      env,
      maxBuffer: 20 * 1024 * 1024,
    });
    return {
      code: 0,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    const failure = error as Error & {
      code?: number;
      stdout?: string;
      stderr?: string;
    };

    return {
      code: failure.code ?? 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

async function initializeGitRepo(rootDir: string): Promise<void> {
  await execFileAsync("git", ["init", "--initial-branch=main"], {
    cwd: rootDir,
  });
  await execFileAsync("git", ["config", "user.name", "Test User"], {
    cwd: rootDir,
  });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd: rootDir,
  });
}

async function writeMarkdownFiles(
  rootDir: string,
  files: string[],
): Promise<void> {
  for (const file of files) {
    const absolutePath = path.join(rootDir, file);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, `# ${path.basename(file)}\n`, "utf8");
  }
}

async function createPnpmShim(
  rootDir: string,
  invocationLogPath: string,
): Promise<string> {
  const shimDir = path.join(rootDir, "bin");
  const shimScriptPath = path.join(shimDir, "pnpm-shim.cjs");
  const shimPath = path.join(shimDir, "pnpm");
  const shimCmdPath = path.join(shimDir, "pnpm.cmd");

  await mkdir(shimDir, { recursive: true });

  const shimSource = `#!/usr/bin/env node
const fs = require("node:fs");
const writeSync = fs.writeSync;

const logPath = process.env.PNPM_INVOCATION_LOG_PATH;
const behaviors = JSON.parse(process.env.PNPM_BEHAVIORS_JSON ?? "{}");
const argv = process.argv.slice(2);
const key = argv.join(" ");
const current = JSON.parse(fs.readFileSync(logPath, "utf8"));
current.push(argv);
fs.writeFileSync(logPath, JSON.stringify(current, null, 2) + "\\n");
const behavior = behaviors[key] ?? { status: 0, stdout: "", stderr: "" };
if (behavior.stdout) writeSync(process.stdout.fd, behavior.stdout);
if (behavior.stderr) writeSync(process.stderr.fd, behavior.stderr);
if (behavior.repeatStdoutChar && behavior.repeatStdoutCount) {
  writeSync(
    process.stdout.fd,
    behavior.repeatStdoutChar.repeat(behavior.repeatStdoutCount),
  );
}
process.exit(behavior.status);
`;

  await writeFile(shimScriptPath, shimSource, "utf8");
  await writeFile(
    shimPath,
    '#!/bin/sh\nnode "$(dirname "$0")/pnpm-shim.cjs" "$@"\n',
    "utf8",
  );
  await writeFile(
    shimCmdPath,
    '@echo off\r\nnode "%~dp0\\pnpm-shim.cjs" %*\r\n',
    "utf8",
  );
  await chmod(shimPath, 0o755);

  return shimDir;
}

async function stageFixtureFiles(
  rootDir: string,
  trackedMarkdownFiles: string[],
  stagedFiles: string[],
): Promise<void> {
  await writeFile(
    path.join(rootDir, "package.json"),
    '{ "name": "fixture" }\n',
    "utf8",
  );
  await writeMarkdownFiles(rootDir, trackedMarkdownFiles);
  await execFileAsync("git", ["add", "."], { cwd: rootDir });
  await execFileAsync("git", ["commit", "-m", "chore: fixture baseline"], {
    cwd: rootDir,
  });

  for (const file of stagedFiles) {
    await writeFile(
      path.join(rootDir, file),
      `# changed ${path.basename(file)}\n`,
      "utf8",
    );
  }
  if (stagedFiles.length > 0)
    await execFileAsync("git", ["add", "--", ...stagedFiles], { cwd: rootDir });
}

async function runCheckStagedFixture(
  options: FixtureOptions,
): Promise<FixtureResult> {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "am-pre-commit-"));
  const trackedMarkdownFiles =
    options.trackedMarkdownFiles ?? options.stagedFiles;
  const invocationLogPath = path.join(rootDir, "pnpm-invocations.json");
  tempDirs.push(rootDir);

  await initializeGitRepo(rootDir);
  await writeFile(invocationLogPath, "[]\n", "utf8");
  await stageFixtureFiles(rootDir, trackedMarkdownFiles, options.stagedFiles);
  const shimDir = await createPnpmShim(rootDir, invocationLogPath);
  const scriptsDir = path.join(rootDir, "scripts");
  const runner = "run-pre-commit-checks.mjs";
  await mkdir(scriptsDir);
  await cp(
    path.join(repoRoot, "scripts", runner),
    path.join(scriptsDir, runner),
  );
  for (const [file, script] of [
    ["format-tracked-markdown.mjs", "format:markdown:check"],
    ["lint-tracked-markdown.mjs", "lint:markdown"],
  ]) {
    await writeFile(
      path.join(scriptsDir, file),
      `process.argv.splice(2, 0, "run", ${JSON.stringify(script)});\nawait import("../bin/pnpm-shim.cjs");\n`,
    );
  }

  const result = await runExecResult(
    process.execPath,
    [path.join(scriptsDir, runner)],
    rootDir,
    {
      ...process.env,
      ...options.env,
      PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
      PNPM_BEHAVIORS_JSON: JSON.stringify(options.pnpmBehaviors ?? {}),
      PNPM_INVOCATION_LOG_PATH: invocationLogPath,
    },
  );

  const invocations = JSON.parse(
    await readFile(invocationLogPath, "utf8"),
  ) as string[][];

  return {
    status: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    invocations,
  };
}

async function runHelperScriptFixture(input: {
  script:
    | "scripts/format-tracked-markdown.mjs"
    | "scripts/lint-tracked-markdown.mjs";
  args: string[];
  trackedMarkdownFiles: string[];
  unformatted?: string;
  discoverTracked?: boolean;
}) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "am-markdown-helper-"));
  tempDirs.push(rootDir);

  await writeMarkdownFiles(rootDir, input.trackedMarkdownFiles);
  if (input.discoverTracked) {
    await execFileAsync("git", ["init", "--initial-branch=main"], {
      cwd: rootDir,
    });
    await execFileAsync("git", ["add", "--", ...input.trackedMarkdownFiles], {
      cwd: rootDir,
    });
  }
  if (input.unformatted) {
    await writeFile(path.join(rootDir, input.unformatted), "#  Unformatted\n");
  }

  const result = await runExecResult(
    process.execPath,
    [path.join(repoRoot, input.script), ...input.args],
    rootDir,
  );

  const reportedFiles =
    input.script === "scripts/format-tracked-markdown.mjs"
      ? Array.from(
          stripVTControlCharacters(result.stdout).matchAll(
            /^(.+\.md) \d+ms(?: \(unchanged\))?\r?$/gmu,
          ),
          (match) => match[1],
        )
      : (/^Finding: (.+)\r?$/mu.exec(result.stdout)?.[1]?.split(" ") ?? []);

  return {
    status: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    reportedFiles: reportedFiles.map((file) => file.split(path.sep).join("/")),
    unformattedContents: input.unformatted
      ? (
          await readFile(path.join(rootDir, input.unformatted), "utf8")
        ).replaceAll("\r\n", "\n")
      : undefined,
  };
}

describe("pre-commit markdown scripts", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("suppresses successful markdown tool chatter by default", async () => {
    const result = await runCheckStagedFixture({
      stagedFiles: ["docs/guide.md"],
      pnpmBehaviors: {
        "run format:markdown:check -- docs/guide.md": {
          status: 0,
          stdout:
            "Checking formatting...\nAll matched files use Prettier code style!\n",
        },
        "run lint:markdown -- docs/guide.md": {
          status: 0,
          stdout: "markdownlint scanned docs/guide.md\n",
        },
      },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("OK markdown format (1 staged file)");
    expect(result.stdout).toContain("OK markdown lint (1 staged file)");
    expect(result.stdout).not.toContain(
      "All matched files use Prettier code style!",
    );
    expect(result.stdout).not.toContain("markdownlint scanned docs/guide.md");
  });

  it("replays markdown diagnostics on failure", async () => {
    const result = await runCheckStagedFixture({
      stagedFiles: ["docs/guide.md"],
      pnpmBehaviors: {
        "run format:markdown:check -- docs/guide.md": {
          status: 1,
          stdout: "Checking formatting...\n[warn] docs/guide.md\n",
        },
      },
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("FAIL markdown format (1 staged file)");
    expect(result.stdout).toContain("[warn] docs/guide.md");
  });

  it("replays successful tool chatter in verbose mode", async () => {
    const result = await runCheckStagedFixture({
      stagedFiles: ["docs/guide.md"],
      env: { DEVCANON_PRECOMMIT_VERBOSE: "1" },
      pnpmBehaviors: {
        "run format:markdown:check -- docs/guide.md": {
          status: 0,
          stdout:
            "Checking formatting...\nAll matched files use Prettier code style!\n",
        },
      },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "All matched files use Prettier code style!",
    );
  });

  it("replays large verbose markdown output without truncating the child process", async () => {
    const result = await runCheckStagedFixture({
      stagedFiles: ["docs/guide.md"],
      env: { DEVCANON_PRECOMMIT_VERBOSE: "1" },
      pnpmBehaviors: {
        "run format:markdown:check -- docs/guide.md": {
          status: 0,
          repeatStdoutChar: "x",
          repeatStdoutCount: 11_000_000,
        },
      },
    });

    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("ENOBUFS");
    expect(result.stdout).toContain("OK markdown format (1 staged file)");
  });

  it("passes only staged markdown files to markdown helper scripts", async () => {
    const result = await runCheckStagedFixture({
      stagedFiles: ["docs/staged.md"],
      trackedMarkdownFiles: ["docs/staged.md", "docs/unrelated.md"],
    });

    expect(result.invocations).toContainEqual([
      "run",
      "format:markdown:check",
      "--",
      "docs/staged.md",
    ]);
    expect(result.invocations).toContainEqual([
      "run",
      "lint:markdown",
      "--",
      "docs/staged.md",
    ]);
    expect(result.invocations.flat()).not.toContain("docs/unrelated.md");
  });

  it("checks an oversized staged Markdown set in bounded batches", async () => {
    const stagedFiles = Array.from(
      { length: 120 },
      (_, index) =>
        `docs/${String(index).padStart(3, "0")}-${"a".repeat(100)}.md`,
    );
    const result = await runCheckStagedFixture({ stagedFiles });

    expect(result.status, result.stderr).toBe(0);
    for (const script of ["format:markdown:check", "lint:markdown"]) {
      const batches = result.invocations.filter((args) => args[1] === script);
      expect(batches.length).toBeGreaterThan(1);
      expect(batches.flatMap((args) => args.slice(3))).toEqual(stagedFiles);
    }
    expect(result.stdout).toContain("OK markdown format (120 staged files)");
    expect(result.stdout).toContain("OK markdown lint (120 staged files)");
  });

  it("checks a staged Markdown path containing literal percent signs and spaces", async () => {
    const rootDir = await mkdtemp(
      path.join(os.tmpdir(), "am-pre-commit-path-"),
    );
    tempDirs.push(rootDir);
    const file = "docs/%OS% spaced.md";
    await initializeGitRepo(rootDir);
    await stageFixtureFiles(rootDir, [file], []);
    await writeFile(path.join(rootDir, file), "#  Unformatted\n");
    await execFileAsync("git", ["add", "--", file], { cwd: rootDir });

    const result = await runExecResult(
      process.execPath,
      [path.join(repoRoot, "scripts", "run-pre-commit-checks.mjs")],
      rootDir,
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("FAIL markdown format (1 staged file)");
    expect(result.stderr).toContain("%OS% spaced.md");
  });

  it("formatter uses explicit file arguments instead of rediscovering tracked files", async () => {
    const result = await runHelperScriptFixture({
      script: "scripts/format-tracked-markdown.mjs",
      args: ["--check", "--", "docs/staged.md"],
      trackedMarkdownFiles: ["docs/staged.md", "docs/unrelated.md"],
      unformatted: "docs/unrelated.md",
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "All matched files use Prettier code style!",
    );
    expect(result.unformattedContents).toBe("#  Unformatted\n");
  });

  it("linter uses explicit file arguments instead of rediscovering tracked files", async () => {
    const result = await runHelperScriptFixture({
      script: "scripts/lint-tracked-markdown.mjs",
      args: ["--", "docs/staged.md"],
      trackedMarkdownFiles: ["docs/staged.md", "docs/unrelated.md"],
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.reportedFiles).toEqual(["docs/staged.md"]);
  });

  it("helper scripts keep tracked-file fallback when no file arguments are provided", async () => {
    const formatResult = await runHelperScriptFixture({
      script: "scripts/format-tracked-markdown.mjs",
      args: ["--write"],
      discoverTracked: true,
      trackedMarkdownFiles: ["docs/staged.md", "docs/unrelated.md"],
    });

    expect(formatResult.status, formatResult.stderr).toBe(0);
    expect(formatResult.reportedFiles).toEqual([
      "docs/staged.md",
      "docs/unrelated.md",
    ]);

    const lintResult = await runHelperScriptFixture({
      script: "scripts/lint-tracked-markdown.mjs",
      args: [],
      discoverTracked: true,
      trackedMarkdownFiles: ["docs/staged.md", "docs/unrelated.md"],
    });

    expect(lintResult.status, lintResult.stderr).toBe(0);
    expect(lintResult.reportedFiles).toEqual([
      "docs/staged.md",
      "docs/unrelated.md",
    ]);
  });

  it("checks Markdown link locations and fragments against the committed tree", async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "am-doc-links-"));
    tempDirs.push(rootDir);
    await initializeGitRepo(rootDir);
    await writeFile(
      path.join(rootDir, "README.md"),
      [
        "# Quick start",
        "## RED — Observe the Failure",
        "## RED – Observe the Failure",
        "## Follow-up_Notes",
        "",
      ].join("\n"),
    );
    await mkdir(path.join(rootDir, "docs"));
    await writeFile(
      path.join(rootDir, "docs", "guide.md"),
      [
        "# Test guide",
        "[root-relative](/README.md#quick-start)",
        "[document-relative](../README.md?plain=1#quick-start)",
        "[same-document query](?plain=1#test-guide)",
        "[external](https://example.invalid/README.md)",
        "[protocol-relative](//example.invalid/README.md)",
        "[wrong case](../readme.md#quick-start)",
        "[untracked](scratch.md)",
        "[missing rooted target](/missing.md)",
        "[wrong rooted case](/readme.md)",
        "[complete fragment](#test-guide#missing)",
        "[em dash heading](../README.md#red--observe-the-failure)",
        "[en dash heading](../README.md#red--observe-the-failure-1)",
        "[ASCII heading punctuation](../README.md#follow-up_notes)",
        "[incorrect dash fragment](../README.md#red-%E2%80%94-observe-the-failure)",
        "",
      ].join("\n"),
    );
    await execFileAsync("git", ["add", "--", "README.md", "docs/guide.md"], {
      cwd: rootDir,
    });
    await execFileAsync("git", ["commit", "-m", "docs: fixture"], {
      cwd: rootDir,
    });
    await writeFile(path.join(rootDir, "docs", "scratch.md"), "# Local only\n");

    const result = await runExecResult(
      process.execPath,
      [path.join(repoRoot, "scripts/check-doc-links.mjs"), "docs/guide.md"],
      rootDir,
    );

    expect(result.code).toBe(1);
    expect(result.stderr.trim().split(/\r?\n/u)).toEqual([
      "docs/guide.md:7: path is absent from the committed tree or has different casing: ../readme.md#quick-start",
      "docs/guide.md:8: path is absent from the committed tree or has different casing: scratch.md",
      "docs/guide.md:9: path is absent from the committed tree or has different casing: /missing.md",
      "docs/guide.md:10: path is absent from the committed tree or has different casing: /readme.md",
      "docs/guide.md:11: missing heading or anchor: #test-guide#missing",
      "docs/guide.md:15: missing heading or anchor: ../README.md#red-%E2%80%94-observe-the-failure",
    ]);
  });

  it("selects explicit paths or tracked fallback at the shared Markdown selector", async () => {
    const rootDir = await mkdtemp(
      path.join(os.tmpdir(), "am-markdown-selection-"),
    );
    tempDirs.push(rootDir);
    const trackedFiles = ["docs/a.md", "docs/b.md", "docs/c.md"];
    await writeMarkdownFiles(rootDir, trackedFiles);
    await execFileAsync("git", ["init", "--initial-branch=main"], {
      cwd: rootDir,
    });
    await execFileAsync("git", ["add", "--", ...trackedFiles], {
      cwd: rootDir,
    });
    const cases = [
      {
        args: ["--write", "docs/c.md", "missing.md", "docs/a.md"],
        selected: ["docs/c.md", "docs/a.md"],
      },
      {
        args: ["docs/b.md", "--", "docs/c.md", "missing.md", "docs/a.md"],
        selected: ["docs/c.md", "docs/a.md"],
      },
      { args: ["docs/c.md", "--"], selected: trackedFiles },
      { args: ["missing.md"], selected: [] },
      { args: ["--", "missing.md"], selected: [] },
    ];
    // Invoke the shared selector once without starting either formatting tool.
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "const { getRequestedMarkdownFiles } = await import(process.argv[1]); console.log(JSON.stringify(JSON.parse(process.argv[2]).map(getRequestedMarkdownFiles)));",
        pathToFileURL(path.join(repoRoot, "scripts/select-markdown-files.mjs"))
          .href,
        JSON.stringify(cases.map(({ args }) => args)),
      ],
      { cwd: rootDir },
    );
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(cases.map(({ selected }) => selected));
  });

  it.each([
    "scripts/format-tracked-markdown.mjs",
    "scripts/lint-tracked-markdown.mjs",
  ] as const)(
    "%s exits quietly when no explicit paths exist",
    async (script) => {
      const result = await runHelperScriptFixture({
        script,
        args: ["--", "missing.md"],
        trackedMarkdownFiles: ["docs/unrelated.md"],
      });

      expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
    },
  );

  it("formatter still honors write mode", async () => {
    const result = await runHelperScriptFixture({
      script: "scripts/format-tracked-markdown.mjs",
      args: ["--write", "docs/staged.md"],
      trackedMarkdownFiles: ["docs/staged.md"],
      unformatted: "docs/staged.md",
    });

    expect(result.status).toBe(0);
    expect(result.reportedFiles).toEqual(["docs/staged.md"]);
    expect(result.unformattedContents).toBe("# Unformatted\n");
  });

  it("reports a formatting failure from a later batch", async () => {
    const earlierFiles = Array.from(
      { length: 120 },
      (_, index) =>
        `docs/${String(index).padStart(3, "0")}-${"a".repeat(100)}.md`,
    );
    const unformatted = "docs/z-unformatted.md";
    const result = await runHelperScriptFixture({
      script: "scripts/format-tracked-markdown.mjs",
      args: ["--check", "--", ...earlierFiles, unformatted],
      trackedMarkdownFiles: [...earlierFiles, unformatted],
      unformatted,
    });

    expect(result.status).toBe(1);
    expect(result.stdout.match(/Checking formatting\.\.\./gu)).toHaveLength(2);
    expect(result.stderr).toContain(unformatted);
  });
});
