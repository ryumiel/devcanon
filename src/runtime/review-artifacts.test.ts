import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanupTempDir } from "../__test-helpers__/fixtures.js";
import {
  captureGitEnv,
  captureGitFixtures,
  makeCaptureWorkspace,
} from "../__test-helpers__/pr-review-capture-fixture.js";
import {
  createReviewEnvelope,
  currentReviewEnvelope,
  targetedEnvelope,
  targetedFinding,
} from "../__test-helpers__/review-evidence.js";
import { parseGitNumstatZ } from "./git-diff-parser.js";
import {
  type ReviewFileIdentity,
  buildApprovedReviewPayload,
  diffHunkForLine,
  encodeReviewFileIdentity,
  extractPreFindingsMarkdown,
  gateResultForApprovalTerminalState,
  matchesReviewFileIdentity,
  readOriginalReviewRecord,
  runPrReviewProviderScopeEvidenceCommand,
  runReviewArtifactsCommand,
  validateProviderScopeSnapshot,
  validateTargetedReviewEvidence,
} from "./review-artifacts.js";

type AnalysisHelperOptions = { cwd?: string; env?: NodeJS.ProcessEnv };
let runAnalysisHelper:
  | ((
      args: string[],
      options?: AnalysisHelperOptions,
    ) => Promise<{ stdout: string; stderr: string }>)
  | undefined;

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const fixtureModule = new URL(
    "../__test-helpers__/pr-review-capture-git.mjs",
    import.meta.url,
  ).href;
  const { createGitFixtureProcesses } = await import(fixtureModule);
  const fixture = createGitFixtureProcesses(actual);
  const { promisify: promisifyFixture } = await import("node:util");
  const execFixture = promisifyFixture(fixture.execFile);
  const exec = Object.assign(fixture.execFile, {
    [promisifyFixture.custom]: async (
      file: string,
      args: string[],
      options?: AnalysisHelperOptions,
    ) =>
      runAnalysisHelper && file === "bash"
        ? runAnalysisHelper(args, options)
        : execFixture(file, args, options),
  });
  return { ...actual, ...fixture, execFile: exec };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: vi.fn(actual.writeFile),
    rmdir: vi.fn(actual.rmdir),
  };
});
import * as fsPromises from "node:fs/promises";

const execFileAsync = promisify(execFile);
const originalCwd = process.cwd();
const isWindows = process.platform === "win32";

type JsonObject = Record<string, unknown>;

const PROVIDER_EVIDENCE_SCHEMA = "pr-review/provider-scope-evidence/v2";
const DIGEST_PROVENANCE_SCHEMA = "pr-review/digest-provenance/v1";
const CANONICAL_GIT_DIFF_DIALECT = "canonical-git-diff/v1";
const GITHUB_PROVIDER_DIFF_DIALECT = "github-provider-diff/v1";
const workspaceTemplates = new Map<string, Promise<unknown>>();
const workspaceTemplateRoots = new Set<string>();

async function materializeWorkspaceTemplate<T extends { cwd: string }>(
  key: string,
  build: () => Promise<T>,
): Promise<T> {
  let templatePromise = workspaceTemplates.get(key) as Promise<T> | undefined;
  if (templatePromise === undefined) {
    templatePromise = build().then((workspace) => {
      process.chdir(originalCwd);
      workspaceTemplateRoots.add(workspace.cwd);
      return workspace;
    });
    workspaceTemplates.set(key, templatePromise);
  }

  const template = await templatePromise;
  const cwd = await mkdtemp(path.join(os.tmpdir(), `devcanon-${key}-copy-`));
  await cp(template.cwd, cwd, { recursive: true });
  process.chdir(cwd);
  return { ...template, cwd };
}

afterEach(() => {
  process.chdir(originalCwd);
});

afterAll(async () => {
  process.chdir(originalCwd);
  await Promise.all(
    [...workspaceTemplateRoots].map((cwd) => cleanupTempDir(cwd)),
  );
});

async function cleanupRiskSignalsWorkspace(cwd: string): Promise<void> {
  process.chdir(originalCwd);
  await cleanupTempDir(cwd);
}

async function buildRiskSignalsWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-risk-signals-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await writeFile(path.join(cwd, "src/app.ts"), "export const value = 1;\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: add app"], { cwd });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  return { cwd, baseSha, headSha };
}

async function makeRiskSignalsWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "risk-signals",
    buildRiskSignalsWorkspace,
  );
}

async function makeProviderScopeWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const workspace = await makeRiskSignalsWorkspace();
  process.chdir(workspace.cwd);
  return workspace;
}

async function makeControlledProviderScopeWorkspace() {
  const workspace = await makeCaptureWorkspace();
  process.chdir(workspace.cwd);
  vi.stubEnv("DEVCANON_TEST_GIT_ROOT", workspace.cwd);
  return workspace;
}

async function cleanupControlledProviderScopeWorkspace(cwd: string) {
  vi.unstubAllEnvs();
  captureGitFixtures.delete(cwd);
  await cleanupRiskSignalsWorkspace(cwd);
}

async function buildProviderMultiFileWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-provider-files-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await writeFile(path.join(cwd, "src/app.ts"), "export const value = 1;\n");
  await writeFile(path.join(cwd, "src/other.ts"), "export const other = 2;\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: add app files"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderMultiFileWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-multi-file",
    buildProviderMultiFileWorkspace,
  );
}

async function buildProviderEmptyDiffWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-provider-empty-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await execFileAsync(
    "git",
    ["commit", "--allow-empty", "-m", "test: empty topic"],
    { cwd },
  );
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderEmptyDiffWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-empty-diff",
    buildProviderEmptyDiffWorkspace,
  );
}

async function buildProviderMovingBaseWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  advancedBaseSha: string;
  headSha: string;
}> {
  const workspace = await makeProviderScopeWorkspace();
  const { cwd, baseSha, headSha } = workspace;
  await execFileAsync("git", ["switch", "main"], { cwd });
  await mkdir(path.join(cwd, "docs"), { recursive: true });
  await writeFile(path.join(cwd, "docs/base-only.md"), "base-only\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "docs: advance base"], {
    cwd,
  });
  const advancedBaseSha = await git(cwd, "rev-parse", "HEAD");
  await execFileAsync("git", ["switch", "topic"], { cwd });
  process.chdir(cwd);
  return { cwd, baseSha, advancedBaseSha, headSha };
}

async function makeProviderMovingBaseWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  advancedBaseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-moving-base",
    buildProviderMovingBaseWorkspace,
  );
}

async function makeProviderInteriorAncestorWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  interiorSha: string;
  headSha: string;
}> {
  const workspace = await makeProviderScopeWorkspace();
  const { cwd, baseSha } = workspace;
  const interiorSha = workspace.headSha;
  await writeFile(path.join(cwd, "src/app.ts"), "export const value = 2;\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: update app"], { cwd });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  process.chdir(cwd);
  return { cwd, baseSha, interiorSha, headSha };
}

async function makeProviderAmbiguousMergeBaseWorkspace(): Promise<{
  cwd: string;
  firstBaseSha: string;
  secondBaseSha: string;
  providerBaseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-provider-ambiguous-"),
  );
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });

  await execFileAsync("git", ["switch", "-c", "left"], { cwd });
  await writeFile(path.join(cwd, "left.txt"), "left\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: left"], { cwd });
  const firstBaseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "main"], { cwd });
  await execFileAsync("git", ["switch", "-c", "right"], { cwd });
  await writeFile(path.join(cwd, "right.txt"), "right\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: right"], { cwd });
  const secondBaseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "left"], { cwd });
  await execFileAsync(
    "git",
    ["merge", "--no-ff", "right", "-m", "merge right"],
    {
      cwd,
    },
  );
  const providerBaseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "right"], { cwd });
  await execFileAsync(
    "git",
    ["merge", "--no-ff", firstBaseSha, "-m", "merge left"],
    {
      cwd,
    },
  );
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await execFileAsync("git", ["branch", "-m", "topic"], { cwd });
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, firstBaseSha, secondBaseSha, providerBaseSha, headSha };
}

async function buildProviderBinaryWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-provider-binary-"),
  );
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await mkdir(path.join(cwd, "assets"), { recursive: true });
  await writeFile(path.join(cwd, "assets/blob.bin"), Buffer.from([0, 1, 2, 0]));
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "test: add binary asset"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderBinaryWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-binary",
    buildProviderBinaryWorkspace,
  );
}

async function buildProviderDiffDriverWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-provider-diff-driver-"),
  );
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, ".gitattributes"), "*.ts diff=poison\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "src/app.ts"), "export const value = 1;\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "feat: add app"], { cwd });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderDiffDriverWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-diff-driver",
    buildProviderDiffDriverWorkspace,
  );
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function gitRaw(
  cwd: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: options.env,
    maxBuffer: options.maxBuffer,
  });
  return stdout;
}

async function gitRawBuffer(
  cwd: string,
  args: readonly string[],
  options: { env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
): Promise<Buffer> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: options.env,
    encoding: "buffer",
    maxBuffer: options.maxBuffer,
  });
  return stdout;
}

async function canonicalGitDiffRaw(
  cwd: string,
  range: string,
  pathspecs: readonly string[] = [],
  options: { literalPathspecs?: boolean; maxBuffer?: number } = {},
): Promise<string> {
  return canonicalGitDiffRawWithArgs(
    cwd,
    [range, ...(pathspecs.length > 0 ? ["--", ...pathspecs] : [])],
    options,
  );
}

async function canonicalGitDiffRawWithArgs(
  cwd: string,
  args: readonly string[],
  options: { literalPathspecs?: boolean; maxBuffer?: number } = {},
): Promise<string> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "devcanon-test-diff-"));
  const orderFile = path.join(tempDir, "orderfile");
  const attributesFile = path.join(tempDir, "attributes");
  const globalConfigFile = path.join(tempDir, "global-config");
  await writeFile(orderFile, "");
  await writeFile(attributesFile, "");
  await writeFile(globalConfigFile, "");
  try {
    return await gitRaw(
      cwd,
      [
        ...(options.literalPathspecs === true ? ["--literal-pathspecs"] : []),
        "-c",
        "diff.noprefix=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "-c",
        "diff.srcPrefix=a/",
        "-c",
        "diff.dstPrefix=b/",
        "-c",
        "diff.relative=false",
        "-c",
        "core.abbrev=40",
        "-c",
        "diff.abbrev=40",
        "-c",
        "diff.context=3",
        "-c",
        "diff.interHunkContext=0",
        "-c",
        "diff.algorithm=myers",
        "-c",
        "diff.renames=true",
        "-c",
        "diff.renameLimit=0",
        "-c",
        "diff.color=false",
        "-c",
        "color.ui=false",
        "-c",
        "core.quotePath=true",
        "-c",
        "diff.suppressBlankEmpty=false",
        "-c",
        "diff.indentHeuristic=false",
        "-c",
        `diff.orderFile=${orderFile}`,
        "-c",
        `core.attributesFile=${attributesFile}`,
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--find-renames",
        "--diff-algorithm=myers",
        "--unified=3",
        "--inter-hunk-context=0",
        ...args,
      ],
      {
        env: {
          ...canonicalGitTestEnv(),
          GIT_EXTERNAL_DIFF: undefined,
          GIT_DIFF_OPTS: undefined,
          GIT_ATTR_SOURCE: undefined,
          GIT_CONFIG_GLOBAL: globalConfigFile,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_ATTR_NOSYSTEM: "1",
        },
        maxBuffer: options.maxBuffer,
      },
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function canonicalGitTestEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("GIT_CONFIG") && key !== "GIT_CONFIG_PARAMETERS",
    ),
  );
}

async function makeProviderRenameWorkspace(edited: boolean): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-rename-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(
    path.join(cwd, "src/old.ts"),
    [
      "export const value1 = 1;",
      "export const value2 = 2;",
      "export const value3 = 3;",
      "export const value4 = 4;",
      "export const value5 = 5;",
      "export const value6 = 6;",
      "",
    ].join("\n"),
  );
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await execFileAsync("git", ["mv", "src/old.ts", "src/new.ts"], { cwd });
  if (edited) {
    await writeFile(
      path.join(cwd, "src/new.ts"),
      [
        "export const value1 = 1;",
        "export const value2 = 2;",
        "export const value3 = 3;",
        "export const value4 = 4;",
        "export const value5 = 5;",
        "export const value6 = 6;",
        "export const renamed = true;",
        "",
      ].join("\n"),
    );
  }
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "refactor: rename file"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function buildProviderLeadingColonWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-leading-colon-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await writeFile(path.join(cwd, ":(top)README.md"), "literal path\n");
  await execFileAsync(
    "git",
    ["--literal-pathspecs", "add", ":(top)README.md"],
    {
      cwd,
    },
  );
  await execFileAsync("git", ["commit", "-m", "test: add literal path"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderLeadingColonWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-leading-colon",
    buildProviderLeadingColonWorkspace,
  );
}

async function buildProviderLeadingColonRenameWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(
    path.join(os.tmpdir(), "devcanon-leading-colon-rename-"),
  );
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(
    path.join(cwd, ":old.ts"),
    [
      "export const value1 = 1;",
      "export const value2 = 2;",
      "export const value3 = 3;",
      "export const value4 = 4;",
      "export const value5 = 5;",
      "",
    ].join("\n"),
  );
  await execFileAsync("git", ["--literal-pathspecs", "add", ":old.ts"], {
    cwd,
  });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await execFileAsync(
    "git",
    ["--literal-pathspecs", "mv", ":old.ts", ":new.ts"],
    { cwd },
  );
  await writeFile(
    path.join(cwd, ":new.ts"),
    [
      "export const value1 = 1;",
      "export const value2 = 2;",
      "export const value3 = 3;",
      "export const value4 = 4;",
      "export const value5 = 5;",
      "export const renamed = true;",
      "",
    ].join("\n"),
  );
  await execFileAsync("git", ["--literal-pathspecs", "add", ":new.ts"], {
    cwd,
  });
  await execFileAsync("git", ["commit", "-m", "refactor: rename literal"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

async function makeProviderLeadingColonRenameWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  return materializeWorkspaceTemplate(
    "provider-leading-colon-rename",
    buildProviderLeadingColonRenameWorkspace,
  );
}

async function makeProviderLargeDiffWorkspace(): Promise<{
  cwd: string;
  baseSha: string;
  headSha: string;
}> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-large-diff-"));
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd,
  });
  await writeFile(path.join(cwd, "README.md"), "baseline\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync("git", ["commit", "-m", "chore: baseline"], { cwd });
  const baseSha = await git(cwd, "rev-parse", "HEAD");

  await execFileAsync("git", ["switch", "-c", "topic"], { cwd });
  await writeFile(
    path.join(cwd, "large.txt"),
    `${"x".repeat(65 * 1024 * 1024)}\n`,
  );
  await execFileAsync("git", ["add", "large.txt"], { cwd });
  await execFileAsync("git", ["commit", "-m", "test: add large text"], {
    cwd,
  });
  const headSha = await git(cwd, "rev-parse", "HEAD");
  await mkdir(path.join(cwd, ".ephemeral"));
  process.chdir(cwd);
  return { cwd, baseSha, headSha };
}

function riskSignalsArtifact(
  baseSha: string,
  headSha: string,
  overrides: JsonObject = {},
): JsonObject {
  return {
    schema: "branch-review/risk-signals/v1",
    producer: "play-subagent-execution",
    evidence_source: {
      kind: "executor-terminal-handoff",
      path: ".ephemeral/example-plan.md",
      summary: "Derived from executor task routing and terminal review state.",
    },
    reviewed_base_ref: "main",
    reviewed_base_sha: baseSha,
    reviewed_head_sha: headSha,
    reviewed_range: "main...HEAD",
    changed_files: ["src/app.ts"],
    signals: {
      user_facing_behavior: "none",
      documentation_examples: "unknown",
      diagnostics: "none",
      contract: "present",
      generated_output: "none",
      governance_path: "present",
    },
    canonical_docs_may_be_affected: true,
    end_user_diagnostics_may_be_affected: false,
    ...overrides,
  };
}

function contractExampleDisciplineContext(overrides: JsonObject = {}) {
  return {
    present: true,
    source: "extracted-plan-task-execution-context",
    obligations:
      "Contract Example Discipline requires valid examples to pass and invalid families to fail.",
    consumer_rule:
      "Contract Example Discipline Consumer Rule: enforce present obligations only.",
    proof_obligations: {
      valid_examples_pass: true,
      invalid_families_fail: true,
    },
    ...overrides,
  };
}

function riskSignalsArgs(
  headSha: string,
  file = ".ephemeral/topic-risk-signals.json",
  expectedReviewedRange = "main...HEAD",
) {
  return [
    "validate-risk-signals",
    "--surface",
    "branch-review",
    "--head-sha",
    headSha,
    "--risk-signals-file",
    file,
    "--expected-schema",
    "branch-review/risk-signals/v1",
    "--expected-reviewed-range",
    expectedReviewedRange,
  ];
}

async function writeJson(cwd: string, relPath: string, value: unknown) {
  await mkdir(path.dirname(path.join(cwd, relPath)), { recursive: true });
  await writeFile(path.join(cwd, relPath), JSON.stringify(value, null, 2));
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function providerEvidenceFileEntry(
  cwd: string,
  baseSha: string,
  headSha: string,
  filePath = "src/app.ts",
  options: { literalPathspecs?: boolean } = {},
): Promise<JsonObject> {
  const patch = await canonicalGitDiffRaw(
    cwd,
    `${baseSha}..${headSha}`,
    [filePath],
    options,
  );
  return addedProviderFileEntry(filePath, sha256(patch));
}

function addedProviderFileEntry(
  filePath: string,
  patchSha256: string,
): JsonObject {
  return {
    path: filePath,
    status: "added",
    previous_path: null,
    additions: 1,
    deletions: 0,
    changes: 1,
    patch_sha256: patchSha256,
    patch_available: true,
  };
}

function unavailablePatchEntry(entry: JsonObject): JsonObject {
  return {
    ...entry,
    patch_sha256: null,
    patch_available: false,
  };
}

function binaryUnavailablePatchEntry(filePath: string): JsonObject {
  return {
    path: filePath,
    status: "added",
    previous_path: null,
    additions: 0,
    deletions: 0,
    changes: 0,
    patch_sha256: null,
    patch_available: false,
  };
}

function providerNativeDiffProvenance(): JsonObject {
  return {
    schema: DIGEST_PROVENANCE_SCHEMA,
    provider_diff: GITHUB_PROVIDER_DIFF_DIALECT,
    local_diff: CANONICAL_GIT_DIFF_DIALECT,
    provider_patches: CANONICAL_GIT_DIFF_DIALECT,
    local_patches: CANONICAL_GIT_DIFF_DIALECT,
  };
}

async function providerRenameEvidenceFileEntry(
  cwd: string,
  baseSha: string,
  headSha: string,
  paths: { previousPath: string; path: string } = {
    previousPath: "src/old.ts",
    path: "src/new.ts",
  },
  options: { literalPathspecs?: boolean; maxBuffer?: number } = {},
): Promise<JsonObject> {
  const range = `${baseSha}..${headSha}`;
  const numstat = parseGitNumstatZ(
    await gitRawBuffer(
      cwd,
      [
        ...(options.literalPathspecs === true ? ["--literal-pathspecs"] : []),
        "diff",
        "--numstat",
        "-z",
        "--find-renames",
        range,
        "--",
        paths.previousPath,
        paths.path,
      ],
      { maxBuffer: options.maxBuffer },
    ),
  )[0];
  if (numstat === undefined) {
    throw new Error("missing rename numstat fixture");
  }
  const patch = await canonicalGitDiffRaw(
    cwd,
    range,
    [paths.previousPath, paths.path],
    options,
  );
  return {
    path: paths.path,
    status: "renamed",
    previous_path: paths.previousPath,
    additions: numstat.additions,
    deletions: numstat.deletions,
    changes: numstat.additions + numstat.deletions,
    patch_sha256: sha256(patch),
    patch_available: true,
  };
}

function providerScopeEvidencePath(headSha: string): string {
  return `.ephemeral/topic-${headSha}-provider-scope-evidence.json`;
}

async function providerScopeEvidence(
  cwd: string,
  baseSha: string,
  headSha: string,
  overrides: JsonObject = {},
  fullDiffSha256?: string,
): Promise<JsonObject> {
  const diffSha256 =
    fullDiffSha256 ??
    sha256(await canonicalGitDiffRaw(cwd, `${baseSha}..${headSha}`));
  const hasExplicitFileEntries =
    Object.hasOwn(overrides, "provider_files") &&
    Object.hasOwn(overrides, "local_files");
  const fileEntry = hasExplicitFileEntries
    ? null
    : await providerEvidenceFileEntry(cwd, baseSha, headSha);
  return {
    schema: PROVIDER_EVIDENCE_SCHEMA,
    provider: "github",
    repository: "owner/repo",
    pr_number: 480,
    baseRefOid: baseSha,
    headRefOid: headSha,
    provider_pr_diff_base_sha: baseSha,
    local_review_head_sha: headSha,
    full_pr_diff_range: `${baseSha}..${headSha}`,
    evidence_complete: true,
    digest_provenance: {
      schema: DIGEST_PROVENANCE_SCHEMA,
      provider_diff: CANONICAL_GIT_DIFF_DIALECT,
      local_diff: CANONICAL_GIT_DIFF_DIALECT,
      provider_patches: CANONICAL_GIT_DIFF_DIALECT,
      local_patches: CANONICAL_GIT_DIFF_DIALECT,
    },
    provider_files: fileEntry === null ? [] : [fileEntry],
    local_files: fileEntry === null ? [] : [fileEntry],
    provider_diff_sha256: diffSha256,
    local_diff_sha256: diffSha256,
    ...overrides,
  };
}

async function providerScopeCapture(
  cwd: string,
  baseSha: string,
  headSha: string,
): Promise<JsonObject> {
  // The provider capture fixture has exactly one added file, so its full
  // diff and file patch are identical.
  const diff = await canonicalGitDiffRaw(cwd, `${baseSha}..${headSha}`);
  const encodedDiff = Buffer.from(diff).toString("base64");
  return {
    schema: "pr-review/provider-scope-capture/v1",
    provider: "github",
    repository: "owner/repo",
    pr_number: 480,
    baseRefOid: baseSha,
    headRefOid: headSha,
    evidence_complete: true,
    provider_files: [
      {
        path: "src/app.ts",
        status: "added",
        previous_path: null,
        additions: 1,
        deletions: 0,
        changes: 1,
        patch_base64: encodedDiff,
      },
    ],
    provider_diff: {
      dialect: CANONICAL_GIT_DIFF_DIALECT,
      content_base64: encodedDiff,
    },
  };
}

async function providerScopeDecision(
  cwd: string,
  baseSha: string,
  headSha: string,
  evidencePath?: string,
  overrides: JsonObject = {},
): Promise<JsonObject> {
  const providerEvidencePath =
    evidencePath ?? providerScopeEvidencePath(headSha);
  const evidenceContent = await readFile(
    path.join(cwd, providerEvidencePath),
    "utf-8",
  );
  return {
    schema: "pr-review/scope-decision/v1",
    surface: "pr-review",
    mode: "initial",
    selected_range: `${baseSha}..${headSha}`,
    full_range: `${baseSha}..${headSha}`,
    candidate_narrow_range: `${baseSha}..${headSha}`,
    is_followup_narrow: false,
    selection_reason: "Initial PR review uses the provider-proven PR range.",
    escalation_reasons: ["not-followup"],
    last_reviewed_sha: null,
    head_sha: headSha,
    changed_files: ["src/app.ts"],
    language_hints: ["ts"],
    prior_context: { kind: "none", path: null },
    mechanical_facts: {
      changed_file_count: 1,
      followup_sha_usable: false,
      mechanical_escalate_full: true,
      mechanical_escalation_reason: "not-followup",
    },
    semantic_decision: {
      checked: true,
      ambiguous: false,
      notes: "No semantic narrowing for initial PR review.",
    },
    artifacts: {
      provider_scope_evidence_file: providerEvidencePath,
      provider_scope_evidence_sha256: sha256(evidenceContent),
    },
    ...overrides,
  };
}

function providerScopeArgs(
  headSha: string,
  baseRef: string,
  evidencePath = providerScopeEvidencePath(headSha),
  scopePath = ".ephemeral/topic-scope-decision.json",
) {
  return [
    "validate-scope-decision",
    "--surface",
    "pr-review",
    "--head-sha",
    headSha,
    "--base-ref",
    baseRef,
    "--scope-decision-file",
    scopePath,
    "--expected-schema",
    "pr-review/scope-decision/v1",
    "--expected-prior-context-kind",
    "none",
    "--expected-prior-context-path",
    "null",
    "--governed-path-pattern",
    "^(docs/)",
    "--max-narrow-changed-files",
    "5",
    "--provider-scope-evidence-file",
    evidencePath,
  ];
}

function withoutFlagValue(args: string[], flag: string): string[] {
  const next: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === flag) {
      index += 1;
      continue;
    }
    next.push(args[index] ?? "");
  }
  return next;
}

function providerDiffAnchorArgs(
  headSha: string,
  baseRef: string,
  findingsPath = ".ephemeral/topic-findings.json",
): string[] {
  const [, ...scopeArgs] = providerScopeArgs(headSha, baseRef);
  return [
    "validate-diff-anchors",
    ...scopeArgs,
    "--findings-file",
    findingsPath,
  ];
}

function providerApprovedPayloadArgs(
  headSha: string,
  baseRef: string,
  findingsPath = ".ephemeral/topic-findings.json",
  reviewBodyPath = ".ephemeral/topic-review-body.md",
  reviewPayloadPath = ".ephemeral/topic-review-payload.json",
): string[] {
  const [, ...scopeArgs] = providerScopeArgs(headSha, baseRef);
  return [
    "compare-approved-payload",
    ...scopeArgs,
    "--findings-file",
    findingsPath,
    "--review-body-file",
    reviewBodyPath,
    "--review-event",
    "COMMENT",
    "--review-payload-file",
    reviewPayloadPath,
  ];
}

function inlineFinding(
  filePath = "src/app.ts",
  overrides: JsonObject = {},
): JsonObject {
  return {
    path: filePath,
    line: 1,
    start_line: null,
    severity: "Blocking",
    category: "Logic",
    critic: "VALID",
    anchor: "natural",
    why: "why",
    recommendation: "recommendation",
    body: "**Blocking | Logic** — why\n\n**Recommendation:** recommendation",
    ...overrides,
  };
}

async function writeProviderScopeAndFindings(
  cwd: string,
  baseSha: string,
  headSha: string,
  findings: JsonObject,
  scopeOverrides: JsonObject = {},
): Promise<void> {
  const evidencePath = providerScopeEvidencePath(headSha);
  await writeJson(
    cwd,
    evidencePath,
    await providerScopeEvidence(cwd, baseSha, headSha),
  );
  await writeJson(
    cwd,
    ".ephemeral/topic-scope-decision.json",
    await providerScopeDecision(
      cwd,
      baseSha,
      headSha,
      undefined,
      scopeOverrides,
    ),
  );
  await writeJson(
    cwd,
    ".ephemeral/topic-findings.json",
    createReviewEnvelope(findings, headSha),
  );
}

async function writeApprovedPayloadFiles(
  cwd: string,
  headSha: string,
  findings: JsonObject,
): Promise<JsonObject> {
  const reviewBody = "Review body\n";
  const expectedPayload = buildApprovedReviewPayload({
    headSha,
    reviewEvent: "COMMENT",
    reviewBody,
    findings: createReviewEnvelope(findings, headSha) as JsonObject,
  });
  await writeFile(
    path.join(cwd, ".ephemeral/topic-review-body.md"),
    reviewBody,
  );
  await writeJson(cwd, ".ephemeral/topic-review-payload.json", expectedPayload);
  return expectedPayload;
}

describe.skipIf(isWindows)("review artifact runtime reducers", () => {
  it("finds right-side diff hunks for inline review lines", () => {
    const diffText = [
      "diff --git a/src/app.ts b/src/app.ts",
      "@@ -1,3 +1,4 @@",
      " export const a = 1;",
      "+export const b = 2;",
      "@@ -20,3 +21,4 @@",
      " export const y = 25;",
      "+export const z = 26;",
      "",
    ].join("\n");

    expect(diffHunkForLine(diffText, 2)).toBe(1);
    expect(diffHunkForLine(diffText, 22)).toBe(2);
    expect(diffHunkForLine(diffText, 50)).toBeNull();
  });

  it("builds the approved review payload from findings and review body", () => {
    const payload = buildApprovedReviewPayload({
      headSha: "a".repeat(40),
      reviewEvent: "COMMENT",
      reviewBody: "Body\n",
      findings: createReviewEnvelope(
        {
          schema: "play-review/findings/v3",
          findings: [
            {
              path: "src/app.ts",
              line: 2,
              start_line: null,
              severity: "Blocking",
              category: "Logic",
              critic: "VALID",
              anchor: "natural",
              why: "why.",
              recommendation: "recommendation",
              body: "**Blocking | Logic** — why.\n\n**Recommendation:** recommendation",
            },
            {
              path: "src/missing.ts",
              line: 1,
              severity: "Blocking",
              category: "Safety",
              critic: null,
              anchor: "missing-file",
              why: "why.",
              recommendation: "recommendation",
              body: "**Blocking | Safety** — why.\n\n**Recommendation:** recommendation",
            },
          ],
          incomplete_review_routes: [],
          carry_forward: [
            {
              path: "docs/old.md",
              line: 3,
              severity: "Blocking",
              category: "Documentation",
              critic: "VALID",
              anchor: "out-of-diff",
              why: "why.",
              recommendation: "recommendation",
              body: "**Blocking | Documentation** — why.\n\n**Recommendation:** recommendation",
            },
          ],
        },
        "a".repeat(40),
      ) as JsonObject,
    });

    expect(payload).toEqual({
      commit_id: "a".repeat(40),
      event: "COMMENT",
      body: "Body\n\n## Out-of-diff Findings\n\n**Blocking | Documentation** — why.\n\n**Recommendation:** recommendation",
      comments: [
        {
          path: "src/app.ts",
          line: 2,
          side: "RIGHT",
          body: "**Blocking | Logic** — why.\n\n**Recommendation:** recommendation",
        },
        {
          path: "src/missing.ts",
          line: 1,
          side: "RIGHT",
          body: "Missing-file finding (no natural anchor — see body):\n\n**Blocking | Safety** — why.\n\n**Recommendation:** recommendation",
        },
      ],
    });
  });

  it("maps approval terminal states to gate results centrally", () => {
    expect(gateResultForApprovalTerminalState("approved")).toBe("passing");
    expect(gateResultForApprovalTerminalState("approved_with_nits")).toBe(
      "passing",
    );
    expect(gateResultForApprovalTerminalState("blocked")).toBe("blocking");
    expect(gateResultForApprovalTerminalState("invalid")).toBe("blocking");
  });

  it("validates a PR-review scope decision against freshly produced provider evidence", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
      await writeJson(
        cwd,
        capturePath,
        await providerScopeCapture(cwd, baseSha, headSha),
      );
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: `${evidencePath}\n`,
        stderr: "",
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        readFile(path.join(cwd, evidencePath), "utf8"),
      ).resolves.toContain(PROVIDER_EVIDENCE_SCHEMA);
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );
      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("identifies PR scope construction fields without echoing untrusted values", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    try {
      await writeJson(
        cwd,
        providerScopeEvidencePath(headSha),
        await providerScopeEvidence(cwd, baseSha, headSha),
      );
      const valid = await providerScopeDecision(cwd, baseSha, headSha);
      const scopePath = ".ephemeral/topic-scope-decision.json";
      for (const [changes, diagnostic] of [
        [
          {
            scope_reason_codes: ["private-value"],
            candidate_narrow_range: null,
          },
          "scope decision schema mismatch: scope_reason_codes is not allowed for pr-review\n",
        ],
        [
          { scope_explanation: "private-value" },
          "scope decision schema mismatch: scope_explanation is not allowed for pr-review\n",
        ],
        [
          { candidate_narrow_range: null },
          "scope decision schema mismatch: candidate_narrow_range must be a nonempty string\n",
        ],
        [
          { candidate_narrow_range: "" },
          "scope decision schema mismatch: candidate_narrow_range must be a nonempty string\n",
        ],
        [
          { candidate_narrow_range: 42 },
          "scope decision schema mismatch: candidate_narrow_range must be a nonempty string\n",
        ],
      ] as const) {
        await writeJson(cwd, scopePath, { ...valid, ...changes });
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({ exitCode: 1, stdout: "", stderr: diagnostic });
      }
      await writeJson(cwd, scopePath, {
        ...valid,
        private_unknown_key: "private-value",
      });
      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 1,
        stdout: "",
        stderr: "scope decision schema mismatch\n",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("accepts empty provider files with matching GitHub full-diff provenance", async () => {
    const { cwd, baseSha, headSha } = await makeProviderEmptyDiffWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          provider_files: [],
          local_files: [],
          digest_provenance: providerNativeDiffProvenance(),
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha, undefined, {
          changed_files: [],
          language_hints: [],
          mechanical_facts: {
            changed_file_count: 0,
            followup_sha_usable: false,
            mechanical_escalate_full: true,
            mechanical_escalation_reason: "not-followup",
          },
        }),
      );
      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({ exitCode: 0, stderr: "" });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects mixed provider/local patch availability in v2 evidence", async () => {
    const { cwd, baseSha, headSha } = await makeProviderMultiFileWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const availableEntry = await providerEvidenceFileEntry(
        cwd,
        baseSha,
        headSha,
        "src/app.ts",
      );
      const unavailableEntry = unavailablePatchEntry(
        await providerEvidenceFileEntry(cwd, baseSha, headSha, "src/other.ts"),
      );
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          provider_files: [availableEntry, unavailableEntry],
          local_files: [availableEntry, unavailableEntry],
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha, undefined, {
          changed_files: ["src/app.ts", "src/other.ts"],
          mechanical_facts: {
            changed_file_count: 2,
            followup_sha_usable: false,
            mechanical_escalate_full: true,
            mechanical_escalation_reason: "not-followup",
          },
        }),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: "provider/local patch evidence mismatch\n",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("accepts provider-pinned initial review scope when the local base ref has advanced", async () => {
    const { cwd, baseSha, advancedBaseSha, headSha } =
      await makeProviderMovingBaseWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          baseRefOid: advancedBaseSha,
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("requires pr-review base-ref to be the provider diff-base SHA", async () => {
    const { cwd, baseSha, advancedBaseSha, headSha } =
      await makeProviderMovingBaseWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          baseRefOid: advancedBaseSha,
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );

      await expect(
        runReviewArtifactsCommand(
          withoutFlagValue(providerScopeArgs(headSha, baseSha), "--base-ref"),
        ),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining("--base-ref is required for pr-review"),
      });
      for (const wrongBaseRef of ["main", advancedBaseSha]) {
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, wrongBaseRef)),
        ).resolves.toMatchObject({
          exitCode: 1,
          stderr: expect.stringContaining(
            "pr-review base ref must equal provider PR diff base",
          ),
        });
      }
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects provider diff bases that are strict interior ancestors", async () => {
    const { cwd, baseSha, interiorSha, headSha } =
      await makeProviderInteriorAncestorWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    const truncatedRange = `${interiorSha}..${headSha}`;
    try {
      const truncatedDiff = await canonicalGitDiffRaw(cwd, truncatedRange);
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, interiorSha, headSha, {
          baseRefOid: baseSha,
          provider_diff_sha256: sha256(truncatedDiff),
          local_diff_sha256: sha256(truncatedDiff),
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, interiorSha, headSha, undefined, {
          selected_range: truncatedRange,
          full_range: truncatedRange,
          candidate_narrow_range: truncatedRange,
        }),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, interiorSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "provider PR diff base must equal single merge base",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects provider authority when baseRefOid does not resolve", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          baseRefOid: "f".repeat(40),
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining("provider baseRefOid does not resolve"),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects provider authority with ambiguous merge bases", async () => {
    const { cwd, firstBaseSha, providerBaseSha, headSha } =
      await makeProviderAmbiguousMergeBaseWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, firstBaseSha, headSha, {
          baseRefOid: providerBaseSha,
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, firstBaseSha, headSha),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, firstBaseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "provider PR diff base must equal single merge base",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects moving-base evidence that omits base-only file deletions", async () => {
    const { cwd, baseSha, advancedBaseSha, headSha } =
      await makeProviderMovingBaseWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    const movingBaseRange = `${advancedBaseSha}..${headSha}`;
    try {
      const movingBaseDiff = await canonicalGitDiffRaw(cwd, movingBaseRange);
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          baseRefOid: advancedBaseSha,
          provider_pr_diff_base_sha: advancedBaseSha,
          full_pr_diff_range: movingBaseRange,
          provider_diff_sha256: sha256(movingBaseDiff),
          local_diff_sha256: sha256(movingBaseDiff),
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, advancedBaseSha, headSha, undefined, {
          selection_reason:
            "Incorrectly treats the moving local base as the full PR range.",
        }),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, advancedBaseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "provider PR diff base must equal single merge base",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.skipIf(isWindows)(
    "accepts unavailable text evidence with provider-native full-diff provenance",
    async () => {
      const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
      const evidencePath = providerScopeEvidencePath(headSha);
      try {
        const fileEntry = unavailablePatchEntry(
          await providerEvidenceFileEntry(cwd, baseSha, headSha),
        );
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [fileEntry],
            local_files: [fileEntry],
            provider_diff_sha256: "b".repeat(64),
            digest_provenance: providerNativeDiffProvenance(),
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha),
        );

        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({
          exitCode: 0,
          stdout: "",
          stderr: "",
        });
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  it("accepts binary provider evidence with unavailable patches", async () => {
    const { cwd, baseSha, headSha } = await makeProviderBinaryWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const fileEntry = binaryUnavailablePatchEntry("assets/blob.bin");
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          provider_files: [fileEntry],
          local_files: [fileEntry],
          provider_diff_sha256: "b".repeat(64),
          digest_provenance: providerNativeDiffProvenance(),
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha, undefined, {
          changed_files: ["assets/blob.bin"],
          language_hints: ["bin"],
        }),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.skipIf(isWindows)(
    "accepts all-unavailable provider-native provenance when full diff digests match",
    async () => {
      const { cwd, baseSha, headSha } = await makeProviderBinaryWorkspace();
      const evidencePath = providerScopeEvidencePath(headSha);
      try {
        const fileEntry = binaryUnavailablePatchEntry("assets/blob.bin");
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [fileEntry],
            local_files: [fileEntry],
            digest_provenance: providerNativeDiffProvenance(),
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: ["assets/blob.bin"],
            language_hints: ["bin"],
          }),
        );

        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({
          exitCode: 0,
          stdout: "",
          stderr: "",
        });
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  it("rejects linked-worktree common info attributes before canonical diff hashing", async () => {
    const source = await makeRiskSignalsWorkspace();
    const linkedCwd = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-linked-provider-"),
    );
    try {
      await execFileAsync("git", ["switch", "main"], { cwd: source.cwd });
      await execFileAsync("git", ["worktree", "add", linkedCwd, "topic"], {
        cwd: source.cwd,
      });
      await mkdir(path.join(linkedCwd, ".ephemeral"));
      process.chdir(linkedCwd);
      const evidencePath = providerScopeEvidencePath(source.headSha);
      await writeJson(
        linkedCwd,
        evidencePath,
        await providerScopeEvidence(linkedCwd, source.baseSha, source.headSha),
      );
      await writeJson(
        linkedCwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(linkedCwd, source.baseSha, source.headSha),
      );
      const commonGitDir = await git(
        linkedCwd,
        "rev-parse",
        "--git-common-dir",
      );
      await writeFile(
        path.join(
          path.isAbsolute(commonGitDir)
            ? commonGitDir
            : path.resolve(linkedCwd, commonGitDir),
          "info",
          "attributes",
        ),
        "*.ts diff=ambient\n",
      );

      await expect(
        runReviewArtifactsCommand(
          providerScopeArgs(source.headSha, source.baseSha),
        ),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "canonical diff driver discovery failed",
        ),
      });
    } finally {
      process.chdir(originalCwd);
      await execFileAsync("git", ["worktree", "remove", "--force", linkedCwd], {
        cwd: source.cwd,
      }).catch(() => undefined);
      await cleanupTempDir(linkedCwd);
      await cleanupTempDir(source.cwd);
    }
  });

  it.each([
    {
      name: "repo-local binary diff driver",
      poison: async (cwd: string) => {
        await execFileAsync("git", ["config", "diff.poison.binary", "true"], {
          cwd,
        });
      },
    },
  ])("rejects $name for provider-bound validation", async ({ poison }) => {
    const { cwd, baseSha, headSha } = await makeProviderDiffDriverWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );
      await poison(cwd);

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "canonical Git local interpretation hardening failed",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.each([
    {
      name: "loose replacement refs",
      poison: async (cwd: string, baseSha: string, headSha: string) => {
        await execFileAsync("git", ["replace", baseSha, headSha], { cwd });
      },
    },
    {
      name: "graft files",
      poison: async (cwd: string, baseSha: string, headSha: string) => {
        await writeFile(
          path.join(cwd, ".git", "info", "grafts"),
          `${headSha} ${baseSha}\n`,
        );
      },
    },
  ])("rejects $name for provider-bound validation", async ({ poison }) => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );
      await poison(cwd, baseSha, headSha);

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "canonical Git object graph hardening failed",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("ignores ambient GIT_CONFIG_COUNT diff-driver injection for canonical hashing", async () => {
    const { cwd, baseSha, headSha } = await makeProviderDiffDriverWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    const previousConfigCount = process.env.GIT_CONFIG_COUNT;
    const previousConfigKey = process.env.GIT_CONFIG_KEY_0;
    const previousConfigValue = process.env.GIT_CONFIG_VALUE_0;
    try {
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha),
      );
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "diff.poison.binary";
      process.env.GIT_CONFIG_VALUE_0 = "true";

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      if (previousConfigCount === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_COUNT");
      } else {
        process.env.GIT_CONFIG_COUNT = previousConfigCount;
      }
      if (previousConfigKey === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_KEY_0");
      } else {
        process.env.GIT_CONFIG_KEY_0 = previousConfigKey;
      }
      if (previousConfigValue === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_VALUE_0");
      } else {
        process.env.GIT_CONFIG_VALUE_0 = previousConfigValue;
      }
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.each([{ name: "pure rename", edited: false }])(
    "validates pr-review provider evidence for a local $name",
    async ({ edited }) => {
      const { cwd, baseSha, headSha } =
        await makeProviderRenameWorkspace(edited);
      const evidencePath = providerScopeEvidencePath(headSha);
      try {
        const renameEntry = await providerRenameEvidenceFileEntry(
          cwd,
          baseSha,
          headSha,
        );
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [renameEntry],
            local_files: [renameEntry],
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: ["src/new.ts"],
          }),
        );

        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({
          exitCode: 0,
          stdout: "",
          stderr: "",
        });
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  it("rejects mixed provider patch availability before publication", async () => {
    const { cwd, baseSha, headSha } = await makeProviderMultiFileWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const app = await providerEvidenceFileEntry(
        cwd,
        baseSha,
        headSha,
        "src/app.ts",
      );
      const other = await providerEvidenceFileEntry(
        cwd,
        baseSha,
        headSha,
        "src/other.ts",
      );
      const fullDiff = await canonicalGitDiffRaw(cwd, `${baseSha}..${headSha}`);
      await writeJson(cwd, capturePath, {
        schema: "pr-review/provider-scope-capture/v1",
        provider: "github",
        repository: "owner/repo",
        pr_number: 480,
        baseRefOid: baseSha,
        headRefOid: headSha,
        evidence_complete: true,
        provider_files: [
          {
            ...app,
            patch_base64: Buffer.from(
              await canonicalGitDiffRaw(cwd, `${baseSha}..${headSha}`, [
                "src/app.ts",
              ]),
            ).toString("base64"),
          },
          { ...other, patch_base64: null },
        ].map((entry) => {
          const {
            patch_sha256: _digest,
            patch_available: _available,
            ...captureEntry
          } = entry as JsonObject;
          return captureEntry;
        }),
        provider_diff: {
          dialect: CANONICAL_GIT_DIFF_DIALECT,
          content_base64: Buffer.from(fullDiff).toString("base64"),
        },
      });
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining("mixed patch availability"),
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).resolves.toContain("provider-scope-capture/v1");
      await expect(
        readFile(path.join(cwd, evidencePath), "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("validates usable PR follow-up changed counts through provider-bound Git", async () => {
    const { cwd, baseSha, headSha } = await makeProviderRenameWorkspace(true);
    const evidencePath = providerScopeEvidencePath(headSha);
    const previousConfigCount = process.env.GIT_CONFIG_COUNT;
    const previousConfigKey = process.env.GIT_CONFIG_KEY_0;
    const previousConfigValue = process.env.GIT_CONFIG_VALUE_0;
    try {
      const renameEntry = await providerRenameEvidenceFileEntry(
        cwd,
        baseSha,
        headSha,
      );
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(cwd, baseSha, headSha, {
          provider_files: [renameEntry],
          local_files: [renameEntry],
        }),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha, undefined, {
          mode: "follow-up",
          selected_range: `${baseSha}..HEAD`,
          candidate_narrow_range: `${baseSha}..HEAD`,
          is_followup_narrow: true,
          escalation_reasons: [],
          last_reviewed_sha: baseSha,
          changed_files: ["src/new.ts"],
          mechanical_facts: {
            changed_file_count: 1,
            followup_sha_usable: true,
            mechanical_escalate_full: false,
            mechanical_escalation_reason: "",
          },
        }),
      );
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "diff.renames";
      process.env.GIT_CONFIG_VALUE_0 = "false";

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      if (previousConfigCount === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_COUNT");
      } else {
        process.env.GIT_CONFIG_COUNT = previousConfigCount;
      }
      if (previousConfigKey === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_KEY_0");
      } else {
        process.env.GIT_CONFIG_KEY_0 = previousConfigKey;
      }
      if (previousConfigValue === undefined) {
        Reflect.deleteProperty(process.env, "GIT_CONFIG_VALUE_0");
      } else {
        process.env.GIT_CONFIG_VALUE_0 = previousConfigValue;
      }
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.skipIf(isWindows)(
    "preserves literal leading-colon paths across provider scope, anchors, payloads, and patch digests",
    async () => {
      const { cwd, baseSha, headSha } =
        await makeProviderLeadingColonWorkspace();
      const evidencePath = providerScopeEvidencePath(headSha);
      const findings = {
        schema: "play-review/findings/v3",
        findings: [inlineFinding(":(top)README.md")],
        carry_forward: [],
        incomplete_review_routes: [],
      };
      try {
        const fileEntry = await providerEvidenceFileEntry(
          cwd,
          baseSha,
          headSha,
          ":(top)README.md",
          { literalPathspecs: true },
        );
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [fileEntry],
            local_files: [fileEntry],
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: [":(top)README.md"],
            language_hints: ["md"],
          }),
        );
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });

        await writeJson(
          cwd,
          ".ephemeral/topic-findings.json",
          createReviewEnvelope(findings, headSha),
        );
        await expect(
          runReviewArtifactsCommand(providerDiffAnchorArgs(headSha, baseSha)),
        ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });

        const expectedPayload = await writeApprovedPayloadFiles(
          cwd,
          headSha,
          findings,
        );
        await expect(
          runReviewArtifactsCommand(
            providerApprovedPayloadArgs(headSha, baseSha),
          ),
        ).resolves.toEqual({
          exitCode: 0,
          stdout: `${JSON.stringify(expectedPayload, null, 2)}\n`,
          stderr: "",
        });

        const interpretedPatch = await canonicalGitDiffRaw(
          cwd,
          `${baseSha}..${headSha}`,
          [":(top)README.md"],
        );
        const forgedEntry = {
          ...fileEntry,
          patch_sha256: sha256(interpretedPatch),
        };
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [forgedEntry],
            local_files: [forgedEntry],
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: [":(top)README.md"],
            language_hints: ["md"],
          }),
        );
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toMatchObject({
          exitCode: 1,
          stderr: expect.stringContaining(
            "provider/local patch evidence mismatch",
          ),
        });
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  describe("diff anchor findings input", () => {
    let workspace: Awaited<
      ReturnType<typeof makeControlledProviderScopeWorkspace>
    >;
    const findings = {
      schema: "play-review/findings/v3",
      findings: [inlineFinding()],
      carry_forward: [],
      incomplete_review_routes: [],
    };

    beforeEach(async () => {
      workspace = await makeControlledProviderScopeWorkspace();
      const { cwd, baseSha, headSha } = workspace;
      await writeProviderScopeAndFindings(cwd, baseSha, headSha, findings);
    });

    afterEach(async () => {
      if (workspace !== undefined)
        await cleanupControlledProviderScopeWorkspace(workspace.cwd);
    });

    const validate = () =>
      runReviewArtifactsCommand(
        providerDiffAnchorArgs(workspace.headSha, workspace.baseSha),
      );
    const findingsFile = ".ephemeral/topic-findings.json";

    it.each([
      { name: "a NUL", path: "src/app.ts\0spoof" },
      { name: "parent traversal", path: "../src/app.ts" },
    ])("rejects a findings path with $name", async ({ path: filePath }) => {
      await writeJson(
        workspace.cwd,
        findingsFile,
        createReviewEnvelope(
          { ...findings, findings: [inlineFinding(filePath)] },
          workspace.headSha,
        ),
      );

      await expect(validate()).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining("findings envelope validation failed"),
      });
    });

    it("rejects malformed UTF-8 before validating anchors", async () => {
      const valid = await readFile(findingsFile);
      const pathOffset = valid.indexOf("src/app.ts");
      expect(pathOffset).toBeGreaterThanOrEqual(0);
      valid[pathOffset + "src/".length] = 0xff;
      await writeFile(findingsFile, valid);

      await expect(validate()).resolves.toEqual({
        exitCode: 1,
        stdout: "",
        stderr: "findings envelope JSON validation failed\n",
      });
    });
  });

  it("propagates the shared scope validator's Git configuration refusal from validate-diff-anchors", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const findings = {
      schema: "play-review/findings/v3",
      findings: [inlineFinding()],
      carry_forward: [],
      incomplete_review_routes: [],
    };
    try {
      await writeProviderScopeAndFindings(cwd, baseSha, headSha, findings);
      await execFileAsync("git", ["config", "diff.poison.binary", "true"], {
        cwd,
      });

      await expect(
        runReviewArtifactsCommand(providerDiffAnchorArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining(
          "canonical Git local interpretation hardening failed",
        ),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.skipIf(isWindows)(
    "preserves literal leading-colon rename tuples in complete and incomplete patch evidence",
    async () => {
      const { cwd, baseSha, headSha } =
        await makeProviderLeadingColonRenameWorkspace();
      const evidencePath = providerScopeEvidencePath(headSha);
      try {
        const renameEntry = await providerRenameEvidenceFileEntry(
          cwd,
          baseSha,
          headSha,
          { previousPath: ":old.ts", path: ":new.ts" },
          { literalPathspecs: true },
        );
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [renameEntry],
            local_files: [renameEntry],
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: [":new.ts"],
            language_hints: ["ts"],
          }),
        );
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });

        const currentOnlyPatch = await canonicalGitDiffRaw(
          cwd,
          `${baseSha}..${headSha}`,
          [":new.ts"],
          { literalPathspecs: true },
        );
        const forgedEntry = {
          ...renameEntry,
          patch_sha256: sha256(currentOnlyPatch),
        };
        await writeJson(
          cwd,
          evidencePath,
          await providerScopeEvidence(cwd, baseSha, headSha, {
            provider_files: [forgedEntry],
            local_files: [forgedEntry],
          }),
        );
        await writeJson(
          cwd,
          ".ephemeral/topic-scope-decision.json",
          await providerScopeDecision(cwd, baseSha, headSha, undefined, {
            changed_files: [":new.ts"],
            language_hints: ["ts"],
          }),
        );
        await expect(
          runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
        ).resolves.toMatchObject({
          exitCode: 1,
          stderr: expect.stringContaining(
            "provider/local patch evidence mismatch",
          ),
        });
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  it("validates provider evidence when canonical diff output exceeds the raw stdout cap", async () => {
    const { cwd, baseSha, headSha } = await makeProviderLargeDiffWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    const largeDiffBuffer = 96 * 1024 * 1024;
    try {
      // This commit adds only large.txt, so one Git diff supplies both digests.
      const diff = await canonicalGitDiffRaw(
        cwd,
        `${baseSha}..${headSha}`,
        [],
        {
          maxBuffer: largeDiffBuffer,
        },
      );
      const diffSha256 = sha256(diff);
      const fileEntry = addedProviderFileEntry("large.txt", diffSha256);
      await writeJson(
        cwd,
        evidencePath,
        await providerScopeEvidence(
          cwd,
          baseSha,
          headSha,
          {
            provider_files: [fileEntry],
            local_files: [fileEntry],
          },
          diffSha256,
        ),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await providerScopeDecision(cwd, baseSha, headSha, undefined, {
          changed_files: ["large.txt"],
          language_hints: ["txt"],
        }),
      );

      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  }, 20_000);

  it.each([
    {
      name: "malformed provider evidence",
      scope: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeDecision(cwd, baseSha, headSha),
      evidence: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeEvidence(cwd, baseSha, headSha, {
          schema: "pr-review/provider-scope-evidence/v1",
        }),
      stderr: "provider evidence schema mismatch",
    },
    {
      name: "evidence digest mismatch",
      scope: async (cwd: string, baseSha: string, headSha: string) => {
        const scope = await providerScopeDecision(cwd, baseSha, headSha);
        return {
          ...scope,
          artifacts: {
            ...(scope.artifacts as JsonObject),
            provider_scope_evidence_sha256: "0".repeat(64),
          },
        };
      },
      evidence: providerScopeEvidence,
      stderr: "provider scope evidence digest mismatch",
    },
    {
      name: "moving full range",
      scope: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeDecision(cwd, baseSha, headSha, undefined, {
          selected_range: "main...HEAD",
          full_range: "main...HEAD",
          candidate_narrow_range: "main...HEAD",
        }),
      evidence: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeEvidence(cwd, baseSha, headSha),
      stderr: "full range must use provider PR diff base",
    },
    {
      name: "provider unavailable while local patch is available",
      scope: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeDecision(cwd, baseSha, headSha),
      evidence: async (cwd: string, baseSha: string, headSha: string) => {
        const availableEntry = await providerEvidenceFileEntry(
          cwd,
          baseSha,
          headSha,
        );
        return providerScopeEvidence(cwd, baseSha, headSha, {
          provider_files: [unavailablePatchEntry(availableEntry)],
          local_files: [availableEntry],
        });
      },
      stderr: "provider/local patch evidence mismatch",
    },
    {
      name: "provider/local diff mismatch",
      scope: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeDecision(cwd, baseSha, headSha),
      evidence: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeEvidence(cwd, baseSha, headSha, {
          provider_diff_sha256: "b".repeat(64),
        }),
      stderr: "provider/local diff digest mismatch",
    },
    {
      name: "provider file path contains NUL",
      scope: async (cwd: string, baseSha: string, headSha: string) =>
        providerScopeDecision(cwd, baseSha, headSha),
      evidence: async (cwd: string, baseSha: string, headSha: string) => {
        const evidence = await providerScopeEvidence(cwd, baseSha, headSha);
        const entry = {
          ...(evidence.provider_files as JsonObject[])[0],
          path: "src/app.ts\0spoof",
        };
        return { ...evidence, provider_files: [entry], local_files: [entry] };
      },
      stderr: "provider evidence schema mismatch",
    },
  ])("rejects invalid pr-review provider evidence: $name", async (testCase) => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(
        cwd,
        evidencePath,
        await testCase.evidence(cwd, baseSha, headSha),
      );
      await writeJson(
        cwd,
        ".ephemeral/topic-scope-decision.json",
        await testCase.scope(cwd, baseSha, headSha),
      );
      await expect(
        runReviewArtifactsCommand(providerScopeArgs(headSha, baseSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining(testCase.stderr),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("produces empty provider evidence with matching GitHub full-diff provenance", async () => {
    const { cwd, baseSha, headSha } = await makeProviderEmptyDiffWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(cwd, capturePath, {
        schema: "pr-review/provider-scope-capture/v1",
        provider: "github",
        repository: "owner/repo",
        pr_number: 480,
        baseRefOid: baseSha,
        headRefOid: headSha,
        evidence_complete: true,
        provider_files: [],
        provider_diff: {
          dialect: GITHUB_PROVIDER_DIFF_DIALECT,
          content_base64: "",
        },
      });
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({ exitCode: 0, stdout: `${evidencePath}\n` });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
      const evidence = JSON.parse(
        await readFile(path.join(cwd, evidencePath), "utf8"),
      ) as JsonObject;
      expect(evidence.provider_files).toEqual([]);
      expect(evidence.local_files).toEqual([]);
      expect(evidence.digest_provenance).toMatchObject({
        provider_diff: GITHUB_PROVIDER_DIFF_DIALECT,
        local_diff: CANONICAL_GIT_DIFF_DIALECT,
      });
      expect(evidence.provider_diff_sha256).toBe(sha256(""));
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects empty provider evidence when its GitHub full diff differs", async () => {
    const { cwd, baseSha, headSha } = await makeProviderEmptyDiffWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      await writeJson(cwd, capturePath, {
        schema: "pr-review/provider-scope-capture/v1",
        provider: "github",
        repository: "owner/repo",
        pr_number: 480,
        baseRefOid: baseSha,
        headRefOid: headSha,
        evidence_complete: true,
        provider_files: [],
        provider_diff: {
          dialect: GITHUB_PROVIDER_DIFF_DIALECT,
          content_base64: Buffer.from("not empty\n").toString("base64"),
        },
      });
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: expect.stringContaining("provider/local diff digest mismatch"),
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).resolves.toContain("provider-scope-capture/v1");
      await expect(
        readFile(path.join(cwd, evidencePath), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("accepts all-unavailable provider patches for an ordinary text change", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const capture = await providerScopeCapture(cwd, baseSha, headSha);
      const files = capture.provider_files as JsonObject[];
      files[0] = { ...files[0], patch_base64: null };
      await writeJson(cwd, capturePath, {
        ...capture,
        provider_files: files,
        provider_diff: {
          dialect: GITHUB_PROVIDER_DIFF_DIALECT,
          content_base64: (capture.provider_diff as JsonObject).content_base64,
        },
      });

      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({
        exitCode: 0,
        stdout: `${evidencePath}\n`,
      });
      const evidence = JSON.parse(
        await readFile(path.join(cwd, evidencePath), "utf8"),
      ) as JsonObject;
      expect((evidence.provider_files as JsonObject[])[0]).toMatchObject({
        patch_available: false,
        patch_sha256: null,
      });
      expect((evidence.local_files as JsonObject[])[0]).toMatchObject({
        patch_available: false,
        patch_sha256: null,
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.each([
    {
      name: "extra capture key",
      mutate: (capture: JsonObject) => ({ ...capture, extra: true }),
    },
    {
      name: "GitHub file hunk fragment as available patch",
      mutate: (capture: JsonObject) => ({
        ...capture,
        provider_files: [
          {
            ...(capture.provider_files as JsonObject[])[0],
            patch_base64: Buffer.from(
              "@@ -0,0 +1 @@\n+export const value = 1;\n",
            ).toString("base64"),
          },
        ],
      }),
    },
  ])(
    "rejects provider capture $name without consuming it",
    async ({ mutate }) => {
      const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
      const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
      try {
        await writeJson(
          cwd,
          capturePath,
          mutate(await providerScopeCapture(cwd, baseSha, headSha)),
        );
        await expect(
          runPrReviewProviderScopeEvidenceCommand([
            "write",
            "--head-sha",
            headSha,
            "--capture-file",
            capturePath,
          ]),
        ).resolves.toMatchObject({ exitCode: 1, stdout: "" });
        await expect(
          readFile(path.join(cwd, capturePath), "utf8"),
        ).resolves.toContain("provider-scope-capture/v1");
      } finally {
        await cleanupRiskSignalsWorkspace(cwd);
      }
    },
  );

  it("validates an incomplete capture before hostile Git preflight", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const capture = await providerScopeCapture(cwd, baseSha, headSha);
      await writeJson(cwd, capturePath, {
        ...capture,
        evidence_complete: false,
      });
      await writeFile(path.join(cwd, ".git", "info", "attributes"), "* text\n");
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: "provider scope capture schema mismatch\n",
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).resolves.toContain("provider-scope-capture/v1");
      await expect(
        readFile(path.join(cwd, evidencePath), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects a stale capture head before hostile Git preflight", async () => {
    const { cwd, baseSha, headSha } = await makeProviderScopeWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const evidencePath = providerScopeEvidencePath(headSha);
    try {
      const capture = await providerScopeCapture(cwd, baseSha, headSha);
      await writeJson(cwd, capturePath, {
        ...capture,
        headRefOid: "a".repeat(40),
      });
      await writeFile(path.join(cwd, ".git", "info", "attributes"), "* text\n");
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "write",
          "--head-sha",
          headSha,
          "--capture-file",
          capturePath,
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stdout: "",
        stderr: "provider scope capture head mismatch\n",
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).resolves.toContain("provider-scope-capture/v1");
      await expect(
        readFile(path.join(cwd, evidencePath), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  describe("provider evidence publication and capture custody", () => {
    let cwd: string | undefined;
    let capturePath: string;
    let evidencePath: string;
    let originalCapture: string;
    let writeArgs: string[];

    beforeEach(async () => {
      const workspace = await makeControlledProviderScopeWorkspace();
      const { baseSha, headSha } = workspace;
      cwd = workspace.cwd;
      capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
      evidencePath = providerScopeEvidencePath(headSha);
      writeArgs = [
        "write",
        "--head-sha",
        headSha,
        "--capture-file",
        capturePath,
      ];
      const capture = await providerScopeCapture(cwd, baseSha, headSha);
      originalCapture = JSON.stringify(capture, null, 2);
      await writeFile(capturePath, originalCapture);
    });

    afterEach(async () => {
      if (cwd !== undefined) {
        await cleanupControlledProviderScopeWorkspace(cwd);
        cwd = undefined;
      }
    });

    it("preserves the existing evidence and exact capture when atomic publication is interrupted", async () => {
      const originalEvidence = "existing evidence\n";
      await writeFile(evidencePath, originalEvidence);

      await expect(
        runPrReviewProviderScopeEvidenceCommand(writeArgs, {
          publish: async () => {
            throw new Error("atomic publication interrupted");
          },
        }),
      ).resolves.toEqual({
        exitCode: 1,
        stdout: "",
        stderr: "atomic publication interrupted\n",
      });
      await expect(readFile(evidencePath, "utf8")).resolves.toBe(
        originalEvidence,
      );
      await expect(readFile(capturePath, "utf8")).resolves.toBe(
        originalCapture,
      );
      await expect(readdir(".ephemeral")).resolves.toEqual([
        path.basename(capturePath),
        path.basename(evidencePath),
      ]);
    });

    it("removes only the written candidate and preserves capture when final validation fails", async () => {
      await expect(
        runPrReviewProviderScopeEvidenceCommand(writeArgs, {
          validate: async () => {
            throw new Error("written evidence validation failed");
          },
        }),
      ).resolves.toEqual({
        exitCode: 1,
        stdout: "",
        stderr: "written evidence validation failed\n",
      });
      await expect(readFile(evidencePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(capturePath, "utf8")).resolves.toBe(
        originalCapture,
      );
      await expect(readdir(".ephemeral")).resolves.toEqual([
        path.basename(capturePath),
      ]);
    });

    it("preserves validated evidence and capture when capture deletion fails, then retries", async () => {
      await expect(
        runPrReviewProviderScopeEvidenceCommand(writeArgs, {
          remove: async (file) => {
            if (file === capturePath) {
              throw new Error("capture deletion interrupted");
            }
            await rm(file, { force: true });
          },
        }),
      ).resolves.toEqual({
        exitCode: 1,
        stdout: "",
        stderr:
          "provider scope capture deletion failed after evidence publication\n",
      });
      const publishedEvidence = await readFile(evidencePath, "utf8");
      expect(publishedEvidence).toContain(PROVIDER_EVIDENCE_SCHEMA);
      await expect(readFile(capturePath, "utf8")).resolves.toBe(
        originalCapture,
      );

      await expect(
        runPrReviewProviderScopeEvidenceCommand(writeArgs),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: `${evidencePath}\n`,
        stderr: "",
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(evidencePath, "utf8")).resolves.toBe(
        publishedEvidence,
      );
    });
  });

  it("validates canonical risk-signals artifacts without stdout", async () => {
    const { cwd, baseSha, headSha } = await makeRiskSignalsWorkspace();
    try {
      process.chdir(cwd);
      await writeJson(
        cwd,
        ".ephemeral/topic-risk-signals.json",
        riskSignalsArtifact(baseSha, headSha),
      );

      await expect(
        runReviewArtifactsCommand(riskSignalsArgs(headSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("validates risk-signals artifacts that use the reviewed base SHA as the range left side", async () => {
    const { cwd, baseSha, headSha } = await makeRiskSignalsWorkspace();
    const reviewedRange = `${baseSha}...HEAD`;
    try {
      process.chdir(cwd);
      await writeJson(
        cwd,
        ".ephemeral/topic-risk-signals.json",
        riskSignalsArtifact(baseSha, headSha, {
          reviewed_base_ref: baseSha,
          reviewed_range: reviewedRange,
        }),
      );

      await expect(
        runReviewArtifactsCommand(
          riskSignalsArgs(
            headSha,
            ".ephemeral/topic-risk-signals.json",
            reviewedRange,
          ),
        ),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("validates risk-signals artifacts with contract example discipline context", async () => {
    const { cwd, baseSha, headSha } = await makeRiskSignalsWorkspace();
    try {
      process.chdir(cwd);
      await writeJson(
        cwd,
        ".ephemeral/topic-risk-signals.json",
        riskSignalsArtifact(baseSha, headSha, {
          contract_example_discipline: contractExampleDisciplineContext(),
        }),
      );

      await expect(
        runReviewArtifactsCommand(riskSignalsArgs(headSha)),
      ).resolves.toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it.each([
    {
      name: "unknown top-level key",
      artifact: (baseSha: string, headSha: string) =>
        riskSignalsArtifact(baseSha, headSha, { extra: true }),
      stderr: "risk-signals schema mismatch",
    },
    {
      name: "stale head",
      artifact: (baseSha: string, headSha: string) =>
        riskSignalsArtifact(baseSha, headSha, { reviewed_head_sha: baseSha }),
      stderr: "risk-signals head mismatch",
    },
    {
      name: "range mismatch",
      artifact: (baseSha: string, headSha: string) =>
        riskSignalsArtifact(baseSha, headSha, {
          reviewed_range: `${baseSha}...HEAD`,
        }),
      stderr: "risk-signals reviewed range mismatch",
    },
    {
      name: "unsafe path",
      artifact: (baseSha: string, headSha: string) =>
        riskSignalsArtifact(baseSha, headSha),
      args: (headSha: string) =>
        riskSignalsArgs(headSha, ".ephemeral/nested/topic-risk-signals.json"),
      stderr: "nested --risk-signals-file path rejected",
    },
    {
      name: "changed-file contradiction",
      artifact: (baseSha: string, headSha: string) =>
        riskSignalsArtifact(baseSha, headSha, {
          changed_files: ["src/other.ts"],
        }),
      stderr: "risk-signals changed files do not match expected range",
    },
  ])("rejects invalid risk-signals artifacts: $name", async (testCase) => {
    const { cwd, baseSha, headSha } = await makeRiskSignalsWorkspace();
    try {
      process.chdir(cwd);
      const artifact = testCase.artifact(baseSha, headSha);
      await writeJson(cwd, ".ephemeral/topic-risk-signals.json", artifact);
      await writeJson(cwd, ".ephemeral/topic-risk.json", artifact);
      await writeJson(
        cwd,
        ".ephemeral/nested/topic-risk-signals.json",
        artifact,
      );
      await expect(
        runReviewArtifactsCommand(
          testCase.args === undefined
            ? riskSignalsArgs(headSha)
            : testCase.args(headSha),
        ),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(testCase.stderr),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });

  it("rejects malformed risk-signals JSON", async () => {
    const { cwd, headSha } = await makeRiskSignalsWorkspace();
    try {
      process.chdir(cwd);
      await writeFile(
        path.join(cwd, ".ephemeral/topic-risk-signals.json"),
        "{not-json",
      );

      await expect(
        runReviewArtifactsCommand(riskSignalsArgs(headSha)),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining("risk-signals JSON validation failed"),
      });
    } finally {
      await cleanupRiskSignalsWorkspace(cwd);
    }
  });
});

type CaptureSubcommandVectors = {
  classify: {
    expected: {
      repository: string;
      prNumber: number;
      baseOid: string;
      headSha: string;
    };
    ok: Record<string, unknown>;
    stale: { name: string; capture: Record<string, unknown> }[];
    malformed: { name: string; text: string }[];
  };
  preFindings: {
    present: { name: string; output: string; expected: string }[];
    absent: { name: string; output: string }[];
    headingLead: { name: string; output: string }[];
  };
};

const captureSubcommandFixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../__test-helpers__/fixtures/pr-review-capture-subcommands-v1.json",
);

const captureSubcommandVectors = JSON.parse(
  await readFile(captureSubcommandFixturePath, "utf8"),
) as CaptureSubcommandVectors;

function classifyArgs(captureFile: string): string[] {
  const { expected } = captureSubcommandVectors.classify;
  return [
    "classify-capture",
    "--capture-file",
    captureFile,
    "--base-oid",
    expected.baseOid,
    "--repository",
    expected.repository,
    "--pr-number",
    String(expected.prNumber),
    "--head-sha",
    expected.headSha,
  ];
}

async function writeCaptureText(text: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-classify-"));
  const file = path.join(root, "capture.json");
  await writeFile(file, text);
  return file;
}

describe("targeted review evidence validation", () => {
  const head = "a".repeat(40);

  it("rejects malformed types for every enum field", () => {
    const baseline = currentReviewEnvelope(head, [
      { ...targetedFinding(head), critic: "INVALID" },
    ]);
    baseline.prior_dispositions = [
      {
        id: "old",
        origin_head_sha: head,
        assessed_head_sha: head,
        status: "resolved",
        reason: "Disproved",
      },
    ];
    const cases = [
      ["findings", 0, "assessment", "state"],
      ["findings", 0, "assessment", "selection"],
      ["findings", 0, "assessment", "verification"],
      ["verification", "state"],
      ["findings", 0, "critic"],
      ["findings", 0, "severity"],
      ["findings", 0, "category"],
      ["findings", 0, "anchor"],
      ["prior_dispositions", 0, "status"],
      ["incomplete_review_routes", 0, "route"],
      ["incomplete_review_routes", 0, "disposition"],
    ];
    for (const keys of cases) {
      for (const kind of ["array", "object", "number", "boolean", "null"]) {
        const value =
          keys[0] === "incomplete_review_routes"
            ? (targetedEnvelope(head) as Record<string, unknown>)
            : structuredClone(baseline);
        if (keys[0] === "incomplete_review_routes")
          value.incomplete_review_routes = [
            { route: "independent-review", disposition: "FAILED" },
          ];
        let target = value;
        for (const key of keys.slice(0, -1))
          target = target[key] as Record<string, unknown>;
        const key = keys.at(-1);
        if (key === undefined) throw new Error("Empty enum path");
        const original = target[key];
        target[key] =
          kind === "array"
            ? [original]
            : kind === "object"
              ? { value: original }
              : kind === "number"
                ? 1
                : kind === "boolean"
                  ? true
                  : null;
        expect(
          () => validateTargetedReviewEvidence(value),
          `${keys.join(".")} ${kind}`,
        ).toThrow();
      }
    }
  });

  it("rejects malformed presentation overrides", () => {
    const value = currentReviewEnvelope(head, [targetedFinding(head)]);
    expect(() => validateTargetedReviewEvidence(value)).not.toThrow();
    for (const { name, overrides, critic = "VALID" } of [
      { name: "non-array metadata", overrides: null },
      {
        name: "unknown identity",
        overrides: [{ id: "unknown", action: "drop" }],
      },
      {
        name: "forbidden evidence key",
        overrides: [{ id: "F1", action: "drop", critic: null }],
      },
      {
        name: "duplicate identity",
        overrides: [
          { id: "F1", action: "drop" },
          { id: "F1", action: "drop" },
        ],
      },
      {
        name: "array severity",
        overrides: [
          {
            id: "F1",
            action: "reclassify",
            severity: ["Nit"],
            category: "Logic",
          },
        ],
      },
      {
        name: "unknown action",
        overrides: [{ id: "F1", action: "resolve" }],
      },
      {
        name: "invalidated evidence",
        critic: "INVALID",
        overrides: [{ id: "F1", action: "drop" }],
      },
    ]) {
      value.presentation_overrides = overrides;
      (value.findings as Record<string, unknown>[])[0].critic = critic;
      expect(() => validateTargetedReviewEvidence(value), name).toThrow();
    }
  });
});

describe("PR-review scope notice runtime", () => {
  const fullScope = {
    mode: "follow-up",
    is_followup_narrow: false,
    changed_files: [],
  };

  let cwd: string;
  let file: string;

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-scope-notice-"));
    file = path.join(cwd, "scope.json");
  });

  afterEach(async () => {
    await cleanupTempDir(cwd);
  });

  const renderNotice = () =>
    runPrReviewProviderScopeEvidenceCommand([
      "render-scope-notice",
      "--scope-decision-file",
      file,
    ]);

  it.each([
    {
      mode: "initial",
      narrow: false,
      selection: "full",
      changed: ["src/app.ts", "docs/guide.md"],
    },
    {
      mode: "follow-up",
      narrow: false,
      selection: "full",
      changed: ["src/app.ts"],
    },
    {
      mode: "follow-up",
      narrow: true,
      selection: "narrow",
      changed: ["src/app.ts", "src/other.ts"],
    },
  ])(
    "reports $mode/$selection without exposing changed-file text",
    async ({ mode, narrow, selection, changed }) => {
      const changedFiles = [
        ...changed,
        "src/$() ; untrusted changed-file text.md",
      ];
      await writeFile(
        file,
        JSON.stringify({
          mode,
          is_followup_narrow: narrow,
          changed_files: changedFiles,
        }),
      );
      await expect(renderNotice()).resolves.toEqual({
        exitCode: 0,
        stdout: `PR review scope: mode=${mode}, selection=${selection}, selected files=${changedFiles.length}. Review is continuing.\n`,
        stderr: "",
      });
    },
  );

  it("rejects missing, unreadable and malformed files", async () => {
    const rejected = {
      exitCode: 1,
      stdout: "",
      stderr: "scope decision is unreadable or malformed\n",
    };
    await expect(renderNotice()).resolves.toEqual(rejected);
    await mkdir(file);
    await expect(renderNotice()).resolves.toEqual(rejected);
    await rm(file, { recursive: true });
    await writeFile(file, "{");
    await expect(renderNotice()).resolves.toEqual(rejected);
  });

  it.each([
    { name: "unknown mode", artifact: { ...fullScope, mode: "other" } },
    {
      name: "narrow initial review",
      artifact: { ...fullScope, mode: "initial", is_followup_narrow: true },
    },
    {
      name: "non-boolean selection",
      artifact: { ...fullScope, is_followup_narrow: "false" },
    },
    {
      name: "non-array files",
      artifact: { ...fullScope, changed_files: "src/app.ts" },
    },
    { name: "non-string file", artifact: { ...fullScope, changed_files: [1] } },
    { name: "missing mode", artifact: { ...fullScope, mode: undefined } },
    {
      name: "missing selection",
      artifact: { ...fullScope, is_followup_narrow: undefined },
    },
    {
      name: "missing files",
      artifact: { ...fullScope, changed_files: undefined },
    },
  ])("rejects $name without printing a notice", async ({ artifact }) => {
    await writeFile(file, JSON.stringify(artifact));
    await expect(renderNotice()).resolves.toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "scope decision schema validation failed\n",
    });
  });
});

describe("provider scope capture scratch subcommands", () => {
  it("keeps adjacent large file identities distinct and accepts legacy safe IDs", () => {
    const stat = { dev: 42n, ino: 9_007_199_254_740_993n };
    const identity = encodeReviewFileIdentity(stat);
    expect(identity).toEqual({ dev: 42, ino: "9007199254740993" });
    expect(matchesReviewFileIdentity(stat, identity)).toBe(true);
    expect(
      matchesReviewFileIdentity({ ...stat, ino: stat.ino - 1n }, identity),
    ).toBe(false);

    const snapshot = {
      resource: ".ephemeral/provider-scope-capture.exact",
      ...identity,
      entries: [{ name: "leaf", sha256: "a".repeat(64), dev: 42, ino: 10 }],
    };
    expect(() => validateProviderScopeSnapshot(snapshot)).not.toThrow();
    for (const ino of [
      Number(stat.ino),
      "09007199254740993",
      "42",
      "18446744073709551616",
    ]) {
      expect(() => validateProviderScopeSnapshot({ ...snapshot, ino })).toThrow(
        "invalid provider scratch snapshot",
      );
    }
  });
  it("produces and consumes a complete lease-free analysis with controlled Git and real artifact validation", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const originalEnv = { ...process.env };
    try {
      for (const [key, value] of Object.entries(captureGitEnv(cwd))) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      process.chdir(cwd);
      const range = `${baseSha}..${headSha}`;
      Object.assign(process.env, {
        REPOSITORY: "owner/repo",
        PR_NUMBER: "480",
        HEAD_SHA: headSha,
        DEVCANON_RUNTIME_DIR: path.join(originalCwd, "skills/devcanon-runtime"),
        PR_REVIEW_DIR: path.join(originalCwd, "skills/pr-review"),
        PLAY_REVIEW_HELPER: path.join(
          originalCwd,
          "skills/play-review/scripts/review-artifacts.sh",
        ),
        EXECUTION_WORKING_DIRECTORY: await realpath(cwd),
        BASE_REF: baseSha,
        HEAD_REF: "topic",
        REVIEW_SCOPE_BASE_REF: baseSha,
        ACTIVE_DIFF_RANGE: range,
        FULL_PR_DIFF_RANGE: range,
        LANGUAGE_HINTS_JSON: '["ts"]',
        FOLLOW_UP_STATE: "initial",
        IS_FOLLOWUP_NARROW: "false",
        PRESENTATION_STATUS: "not-presented",
        PROVIDER_BASE_SHA: baseSha,
      });
      const allocated = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      expect(allocated.exitCode, allocated.stderr).toBe(0);
      process.env.REVIEW_ANALYSIS_BINDING = allocated.stdout.trim();
      const root = JSON.parse(allocated.stdout).resource;
      const fetchScratch = await runPrReviewProviderScopeEvidenceCommand([
        "create-scratch",
      ]);
      expect(fetchScratch.exitCode, fetchScratch.stderr).toBe(0);
      const scratch = fetchScratch.stdout.trim();
      expect(scratch.startsWith(`${root}/`)).toBe(false);
      for (const name of ["pr.json", "recheck.json"]) {
        await writeJson(cwd, `${scratch}/${name}`, {
          baseRefOid: baseSha,
          headRefOid: headSha,
        });
      }
      const reconciled = await runPrReviewProviderScopeEvidenceCommand([
        "reconcile-fetch",
        "--scratch-dir",
        scratch,
      ]);
      expect(reconciled.exitCode, reconciled.stderr).toBe(0);
      for (const invalid of [
        root,
        `${scratch}/nested`,
        `${scratch}/../escape`,
      ]) {
        const rejected = await runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          invalid,
        ]);
        expect(rejected.exitCode).not.toBe(0);
      }
      const removed = await runPrReviewProviderScopeEvidenceCommand([
        "remove-scratch",
        "--scratch-dir",
        scratch,
      ]);
      expect(removed.exitCode, removed.stderr).toBe(0);
      await expect(
        fsPromises.lstat(path.join(cwd, scratch)),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(process.env.REVIEW_ANALYSIS_BINDING).toBe(allocated.stdout.trim());
      const capture = `${root}/topic-${headSha}-provider-scope-capture.json`;
      const evidence = `${root}/topic-${headSha}-provider-scope-evidence.json`;
      const scope = `${root}/topic-${headSha}-scope-decision.json`;
      const findings = `${root}/topic-${headSha}-findings.json`;
      await writeJson(
        cwd,
        capture,
        await providerScopeCapture(cwd, baseSha, headSha),
      );
      const produced = await runPrReviewProviderScopeEvidenceCommand([
        "write",
        "--head-sha",
        headSha,
        "--capture-file",
        capture,
      ]);
      expect(produced.exitCode, produced.stderr).toBe(0);
      expect(produced.stdout.trim()).toBe(evidence);
      await writeJson(
        cwd,
        scope,
        await providerScopeDecision(cwd, baseSha, headSha, evidence),
      );
      const originalScope = await readFile(path.join(cwd, scope), "utf8");
      const diagnostic = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      expect(diagnostic.exitCode, diagnostic.stderr).toBe(0);
      const diagnosticRoot = JSON.parse(diagnostic.stdout).resource;
      const candidate = JSON.parse(originalScope);
      candidate.head_sha = "a".repeat(40);
      await writeJson(cwd, scope, candidate);
      const validation = await runReviewArtifactsCommand(
        providerScopeArgs(headSha, baseSha, evidence, scope),
      );
      expect(validation.exitCode).toBe(1);
      expect(validation.stderr).toContain("scope decision head mismatch");
      const retainedScope = path.join(cwd, diagnosticRoot, "failed-scope.json");
      const retainedError = path.join(cwd, diagnosticRoot, "validator.stderr");
      await writeFile(retainedError, validation.stderr);
      await copyFile(path.join(cwd, scope), retainedScope);
      process.env.REVIEW_ANALYSIS_BINDING = diagnostic.stdout.trim();
      const sealedDiagnostic = await runPrReviewProviderScopeEvidenceCommand([
        "seal-analysis",
      ]);
      expect(sealedDiagnostic.exitCode, sealedDiagnostic.stderr).toBe(0);
      expect(await readFile(retainedError, "utf8")).toBe(validation.stderr);
      expect(await readFile(retainedScope, "utf8")).toBe(
        await readFile(path.join(cwd, scope), "utf8"),
      );
      process.env.REVIEW_ANALYSIS_BINDING = sealedDiagnostic.stdout.trim();
      const disposal = await runPrReviewProviderScopeEvidenceCommand([
        "dispose-analysis",
      ]);
      expect(disposal.exitCode, disposal.stderr).toBe(0);
      expect(JSON.parse(disposal.stdout).outcome).toBe("removed");
      process.env.REVIEW_ANALYSIS_BINDING = allocated.stdout.trim();
      await writeFile(path.join(cwd, scope), originalScope);
      await writeJson(
        cwd,
        findings,
        createReviewEnvelope(
          {
            schema: "play-review/findings/v3",
            findings: [],
            carry_forward: [],
            incomplete_review_routes: [],
          },
          headSha,
        ),
      );
      Object.assign(process.env, {
        SCOPE_DECISION_FILE: scope,
        FINDINGS_FILE: findings,
        REVIEW_CONTEXT_INPUT_JSON: JSON.stringify({
          schema: "play-review/shared-context-input/v1",
          header: {
            working_directory: await realpath(cwd),
            base_ref: baseSha,
            head_sha: headSha,
            active_diff_range: range,
            full_pr_diff_range: range,
            mode: "github-post",
            language_hints: ["ts"],
          },
          changed_files: {
            command: `git diff --name-status ${range}`,
            total_count: 1,
            truncated: false,
            records: [{ status: "A", path: "src/app.ts" }],
          },
          doc_impact_summary: {
            arch_files: [],
            new_adrs: [],
            modified_adrs: [],
            architecture_routing_risks: {
              mechanical_path_signals: [],
              semantic_classification_notes: [],
            },
            spec_routing_risks: {
              mechanical_path_signals: [],
              semantic_classification_notes: [],
            },
          },
          adr_references: [],
          discovered_guidelines: { records: [] },
          output_format: { markdown: "Use the review findings envelope." },
        }),
      });
      const { runPlayReviewSharedContextCommand } = await import(
        "./play-review-shared-context.js"
      );
      const input = await runPlayReviewSharedContextCommand([
        "write-review-context-input",
      ]);
      expect(input.exitCode, input.stderr).toBe(0);
      process.env.REVIEW_CONTEXT_INPUT_FILE = input.stdout.trim();
      const context = await runPlayReviewSharedContextCommand([
        "build-review-context",
      ]);
      expect(context.exitCode, context.stderr).toBe(0);
      Object.assign(process.env, {
        REVIEW_CONTEXT_OUTPUT_FILE: context.stdout.trim(),
        CONTEXT_FILE: context.stdout.trim(),
      });
      const family = await runPlayReviewSharedContextCommand([
        "create-family-binding",
      ]);
      expect(family.exitCode, family.stderr).toBe(0);
      process.env.REVIEW_CONTEXT_FAMILY_JSON = family.stdout.trim();
      const familyCheck = await runPlayReviewSharedContextCommand([
        "validate-family-binding",
      ]);
      expect(familyCheck.exitCode, familyCheck.stderr).toBe(0);
      const helperCalls = new Set<string>();
      runAnalysisHelper = async (args, options) => {
        const command = args[1];
        const env = options?.env;
        expect(options?.cwd).toBe(cwd);
        expect(env?.HEAD_SHA).toBe(headSha);
        expect(env?.REVIEW_ANALYSIS_BINDING).toBe(
          process.env.REVIEW_ANALYSIS_BINDING,
        );
        helperCalls.add(command);
        if (command === "validate-scope-decision") {
          expect(args).toEqual([
            path.join(
              originalCwd,
              "skills/pr-review/scripts/prior-thread-artifacts.sh",
            ),
            command,
          ]);
          expect(env).toMatchObject({
            BASE_REF: baseSha,
            SCOPE_DECISION_FILE: scope,
            PROVIDER_SCOPE_EVIDENCE_FILE: evidence,
          });
          expect(env?.PRIOR_THREADS_FILE).toBeUndefined();
          const result = await runReviewArtifactsCommand(
            providerScopeArgs(headSha, baseSha, evidence, scope),
          );
          if (result.exitCode !== 0) {
            throw Object.assign(new Error(result.stderr), {
              stderr: result.stderr,
            });
          }
          return { stdout: result.stdout, stderr: result.stderr };
        }
        expect(command).toBe("validate-findings");
        expect(args).toEqual([process.env.PLAY_REVIEW_HELPER, command]);
        expect(env?.FINDINGS_FILE).toBe(findings);
        const evidenceEnvelope = JSON.parse(
          await readFile(path.join(cwd, findings), "utf8"),
        );
        expect(evidenceEnvelope.review_head_sha).toBe(headSha);
        validateTargetedReviewEvidence(evidenceEnvelope);
        return { stdout: "", stderr: "" };
      };
      const { runPrReviewManifestsCommand } = await import(
        "./pr-review-manifests.js"
      );
      const handoff = await runPrReviewManifestsCommand(["write-handoff"]);
      expect(handoff.exitCode, handoff.stderr).toBe(0);
      const result = await runPrReviewManifestsCommand(["write-result"]);
      expect(result.exitCode, result.stderr).toBe(0);
      const sealed = await runPrReviewProviderScopeEvidenceCommand([
        "seal-analysis",
      ]);
      expect(sealed.exitCode, sealed.stderr).toBe(0);
      Object.assign(process.env, {
        REVIEW_ANALYSIS_BINDING: sealed.stdout.trim(),
        RESULT_FILE: result.stdout.trim(),
      });
      const current = await runPrReviewManifestsCommand([
        "read-result-for-analysis",
      ]);
      expect(current.exitCode, current.stderr).toBe(0);
      expect(helperCalls).toEqual(
        new Set(["validate-scope-decision", "validate-findings"]),
      );
      expect(JSON.parse(current.stdout)).toMatchObject({
        complete: true,
        verdict: "passing",
      });
      const disposed = await runPrReviewProviderScopeEvidenceCommand([
        "dispose-analysis",
      ]);
      expect(disposed.exitCode, disposed.stderr).toBe(0);
      expect(JSON.parse(disposed.stdout).outcome).toBe("removed");
      expect(
        (await readdir(path.join(cwd, ".ephemeral"))).some((name) =>
          name.endsWith("-lease.json"),
        ),
      ).toBe(false);
    } finally {
      runAnalysisHelper = undefined;
      process.chdir(originalCwd);
      process.env = originalEnv;
      captureGitFixtures.delete(cwd);
      await cleanupTempDir(cwd);
    }
  }, 90_000);

  it("disposes an empty original analysis allocation after an early failure", async () => {
    const { cwd, headSha } = await makeProviderMultiFileWorkspace();
    const originalEnv = { ...process.env };
    try {
      Object.assign(process.env, {
        REPOSITORY: "owner/repo",
        PR_NUMBER: "480",
        HEAD_SHA: headSha,
      });
      const allocated = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      expect(allocated.exitCode, allocated.stderr).toBe(0);
      process.env.REVIEW_ANALYSIS_BINDING = allocated.stdout.trim();
      const disposed = await runPrReviewProviderScopeEvidenceCommand([
        "dispose-analysis",
      ]);
      expect(disposed.exitCode, disposed.stderr).toBe(0);
      expect(JSON.parse(disposed.stdout).outcome).toBe("removed");
    } finally {
      process.chdir(originalCwd);
      process.env = originalEnv;
      await cleanupTempDir(cwd);
    }
  });

  it("isolates same-head analysis allocations and disposes only unchanged sealed entries", async () => {
    const { cwd, headSha } = await makeProviderMultiFileWorkspace();
    const originalEnv = { ...process.env };
    try {
      Object.assign(process.env, {
        REPOSITORY: "owner/repo",
        PR_NUMBER: "480",
        HEAD_SHA: headSha,
      });
      const first = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      const second = await runPrReviewProviderScopeEvidenceCommand([
        "allocate-analysis",
      ]);
      expect(first.exitCode, first.stderr).toBe(0);
      expect(second.exitCode, second.stderr).toBe(0);
      const a = JSON.parse(first.stdout);
      const b = JSON.parse(second.stdout);
      expect(a.resource).not.toBe(b.resource);
      await writeFile(path.join(cwd, a.resource, "result.json"), "first");
      await writeFile(path.join(cwd, b.resource, "result.json"), "second");
      process.env.REVIEW_ANALYSIS_BINDING = first.stdout.trim();
      const sealed = await runPrReviewProviderScopeEvidenceCommand([
        "seal-analysis",
      ]);
      expect(sealed.exitCode, sealed.stderr).toBe(0);
      const sealedBinding = JSON.parse(sealed.stdout);
      process.env.REVIEW_ANALYSIS_BINDING = JSON.stringify({
        ...sealedBinding,
        resource: b.resource,
        operation_id: b.operation_id,
      });
      expect(
        (await runPrReviewProviderScopeEvidenceCommand(["analysis-root"]))
          .exitCode,
      ).toBe(1);
      process.env.REVIEW_ANALYSIS_BINDING = sealed.stdout.trim();
      process.env.REPOSITORY = "other/repo";
      expect(
        (await runPrReviewProviderScopeEvidenceCommand(["analysis-root"]))
          .exitCode,
      ).toBe(1);
      process.env.REPOSITORY = "owner/repo";
      await writeFile(path.join(cwd, a.resource, "result.json"), "changed");
      expect(
        (await runPrReviewProviderScopeEvidenceCommand(["dispose-analysis"]))
          .exitCode,
      ).toBe(1);
      await writeFile(path.join(cwd, a.resource, "result.json"), "first");
      await writeFile(path.join(cwd, a.resource, "extra.json"), "extra");
      expect(
        (await runPrReviewProviderScopeEvidenceCommand(["dispose-analysis"]))
          .exitCode,
      ).toBe(1);
      expect(
        await readFile(path.join(cwd, a.resource, "result.json"), "utf8"),
      ).toBe("first");
      await rm(path.join(cwd, a.resource, "extra.json"));
      const disposed = await runPrReviewProviderScopeEvidenceCommand([
        "dispose-analysis",
      ]);
      expect(disposed.exitCode, disposed.stderr).toBe(0);
      expect(JSON.parse(disposed.stdout).outcome).toBe("removed");
      expect(
        await readFile(path.join(cwd, b.resource, "result.json"), "utf8"),
      ).toBe("second");
      const repeated = await runPrReviewProviderScopeEvidenceCommand([
        "dispose-analysis",
      ]);
      expect(JSON.parse(repeated.stdout).outcome).toBe("already-absent");
    } finally {
      process.chdir(originalCwd);
      process.env = originalEnv;
      await cleanupTempDir(cwd);
    }
  });

  it("creates a fresh unique scratch directory under .ephemeral on each call", async () => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    try {
      const first = await runPrReviewProviderScopeEvidenceCommand([
        "create-scratch",
      ]);
      const second = await runPrReviewProviderScopeEvidenceCommand([
        "create-scratch",
      ]);

      expect(first.exitCode).toBe(0);
      expect(second.exitCode).toBe(0);
      const firstPath = first.stdout.trimEnd();
      const secondPath = second.stdout.trimEnd();
      expect(firstPath).toMatch(/^\.ephemeral\/provider-scope-capture\..+$/u);
      expect(secondPath).toMatch(/^\.ephemeral\/provider-scope-capture\..+$/u);
      expect(firstPath).not.toBe(secondPath);
      await expect(readdir(path.join(cwd, firstPath))).resolves.toEqual([]);
      await expect(readdir(path.join(cwd, secondPath))).resolves.toEqual([]);
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
    }
  });

  it.each([
    "empty",
    "foreign-receipt",
    "nonempty",
    "replaced",
    "symlink",
    "removal-failure",
    "removal-after-effect",
  ] as const)(
    "handles original receipt publication failure without losing allocation custody: %s",
    async (failure) => {
      const { cwd } = await makeProviderMultiFileWorkspace();
      const primary = await realpath(cwd);
      const producer = `${primary}-allocation-producer`;
      const previousRepository = process.env.REPOSITORY;
      const previousPrNumber = process.env.PR_NUMBER;
      const actual =
        await vi.importActual<typeof fsPromises>("node:fs/promises");
      const recordFile = path.join(
        primary,
        ".ephemeral/allocation-receipt.json",
      );
      let resource = "";
      let originalIdentity: ReviewFileIdentity | null = null;
      try {
        await execFileAsync(
          "git",
          ["worktree", "add", "--detach", producer, "HEAD"],
          { cwd: primary },
        );
        await mkdir(path.join(producer, ".ephemeral"));
        process.chdir(producer);
        Object.assign(process.env, {
          REPOSITORY: "owner/repo",
          PR_NUMBER: "480",
        });
        vi.mocked(fsPromises.writeFile).mockImplementation(async (...args) => {
          if (args[0] !== recordFile) return actual.writeFile(...args);
          const record = JSON.parse(String(args[1]));
          resource = record.resource;
          const allocation = path.join(producer, resource);
          if (failure === "foreign-receipt")
            await actual.writeFile(
              recordFile,
              "foreign receipt must survive\n",
            );
          if (failure === "nonempty")
            await actual.writeFile(
              path.join(allocation, "producer-bytes.txt"),
              "must survive\n",
            );
          if (failure === "replaced") {
            originalIdentity = { dev: record.dev, ino: record.ino };
            const original = await actual.lstat(allocation, { bigint: true });
            expect(encodeReviewFileIdentity(original)).toEqual(
              originalIdentity,
            );
            // Keep this identity alive so mkdir cannot recycle its inode.
            const parkedOriginal = `${allocation}.parked-original`;
            await actual.rename(allocation, parkedOriginal);
            await actual.mkdir(allocation);
            const replacement = await actual.lstat(allocation, {
              bigint: true,
            });
            expect(encodeReviewFileIdentity(replacement)).not.toEqual(
              originalIdentity,
            );
          }
          if (failure === "symlink") {
            await actual.rmdir(allocation);
            const foreign = path.join(
              producer,
              ".ephemeral/foreign-allocation",
            );
            await actual.mkdir(foreign);
            await actual.writeFile(
              path.join(foreign, "foreign.txt"),
              "foreign bytes\n",
            );
            await actual.symlink(foreign, allocation);
          }
          throw new Error("exclusive receipt publication failed");
        });
        vi.mocked(fsPromises.rmdir).mockImplementation(async (...args) => {
          if (failure === "removal-failure")
            throw new Error("allocation removal failed");
          if (failure === "removal-after-effect") {
            await actual.rmdir(...args);
            throw new Error(
              "allocation removal completed then reported failure",
            );
          }
          return actual.rmdir(...args);
        });
        const result = await runPrReviewProviderScopeEvidenceCommand([
          "allocate-original",
          "--record-file",
          recordFile,
        ]);
        expect(result.exitCode).toBe(1);
        expect(resource).not.toBe("");
        const allocation = path.join(producer, resource);
        if (
          failure === "empty" ||
          failure === "foreign-receipt" ||
          failure === "removal-after-effect"
        ) {
          await expect(actual.lstat(allocation)).rejects.toMatchObject({
            code: "ENOENT",
          });
          expect(result.stdout).toBe("");
        } else {
          expect(result.stdout.trim()).toBe(resource);
          expect(result.stderr).toContain("retained allocation");
          await expect(actual.lstat(allocation)).resolves.toBeDefined();
        }
        if (failure === "foreign-receipt")
          expect(await readFile(recordFile, "utf8")).toBe(
            "foreign receipt must survive\n",
          );
        if (failure === "nonempty")
          expect(
            await readFile(path.join(allocation, "producer-bytes.txt"), "utf8"),
          ).toBe("must survive\n");
        if (failure === "replaced") {
          const parkedOriginal = `${allocation}.parked-original`;
          const original = await actual.lstat(parkedOriginal, { bigint: true });
          const replacement = await actual.lstat(allocation, { bigint: true });
          expect(encodeReviewFileIdentity(original)).toEqual(originalIdentity);
          expect(encodeReviewFileIdentity(replacement)).not.toEqual(
            originalIdentity,
          );
          expect(await actual.readdir(parkedOriginal)).toEqual([]);
          expect(await actual.readdir(allocation)).toEqual([]);
        }
        if (failure === "symlink")
          expect(
            await readFile(path.join(allocation, "foreign.txt"), "utf8"),
          ).toBe("foreign bytes\n");
      } finally {
        vi.mocked(fsPromises.writeFile).mockImplementation(actual.writeFile);
        vi.mocked(fsPromises.rmdir).mockImplementation(actual.rmdir);
        process.chdir(originalCwd);
        if (previousRepository === undefined)
          Reflect.deleteProperty(process.env, "REPOSITORY");
        else process.env.REPOSITORY = previousRepository;
        if (previousPrNumber === undefined)
          Reflect.deleteProperty(process.env, "PR_NUMBER");
        else process.env.PR_NUMBER = previousPrNumber;
        await execFileAsync(
          "git",
          ["worktree", "remove", "--force", producer],
          { cwd: primary },
        );
        await cleanupTempDir(cwd);
      }
    },
  );

  it.each(["allocate-original", "seal-original"])(
    "refuses a sibling linked worktree as the original producer primary for %s",
    async (command) => {
      const { cwd } = await makeProviderMultiFileWorkspace();
      const primary = await realpath(cwd);
      const sibling = `${primary}-sibling`;
      const producer = `${primary}-producer`;
      const previousRepository = process.env.REPOSITORY;
      const previousPrNumber = process.env.PR_NUMBER;
      try {
        for (const worktree of [sibling, producer]) {
          await execFileAsync(
            "git",
            ["worktree", "add", "--detach", worktree, "HEAD"],
            { cwd: primary },
          );
          await mkdir(path.join(worktree, ".ephemeral"));
        }
        process.chdir(producer);
        Object.assign(process.env, {
          REPOSITORY: "owner/repo",
          PR_NUMBER: "480",
        });
        const primaryRecord = path.join(
          primary,
          ".ephemeral/original-primary-record.json",
        );
        const allocated = await runPrReviewProviderScopeEvidenceCommand([
          "allocate-original",
          "--record-file",
          primaryRecord,
        ]);
        expect(allocated.exitCode, allocated.stderr).toBe(0);
        const resource = allocated.stdout.trim();
        await writeFile(
          path.join(producer, resource, "failed-scope.json"),
          "original invalid scope",
        );
        await writeFile(
          path.join(producer, resource, "validator.stderr"),
          "original rejection",
        );
        const recordFile = path.join(sibling, ".ephemeral/sibling-record.json");
        const args = [command, "--record-file", recordFile];
        if (command === "seal-original")
          await writeFile(recordFile, await readFile(primaryRecord));
        const beforeRecord = await readFile(recordFile).catch(() => null);
        const beforeEntries = await readdir(path.join(producer, ".ephemeral"));
        const result = await runPrReviewProviderScopeEvidenceCommand(args);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("physical primary");
        expect(await readFile(recordFile).catch(() => null)).toEqual(
          beforeRecord,
        );
        expect(await readdir(path.join(producer, ".ephemeral"))).toEqual(
          beforeEntries,
        );
      } finally {
        process.chdir(originalCwd);
        if (previousRepository === undefined)
          Reflect.deleteProperty(process.env, "REPOSITORY");
        else process.env.REPOSITORY = previousRepository;
        if (previousPrNumber === undefined)
          Reflect.deleteProperty(process.env, "PR_NUMBER");
        else process.env.PR_NUMBER = previousPrNumber;
        for (const worktree of [sibling, producer])
          await execFileAsync(
            "git",
            ["worktree", "remove", "--force", worktree],
            { cwd: primary },
          );
        await cleanupTempDir(cwd);
      }
    },
  );

  it.each(["validator output.log", "validator.stderr"])(
    "validates constructed sealed receipt before publication for leaf %s",
    async (name) => {
      const fixture = await makeOriginalProducerFixture();
      try {
        const allocatedBytes = await readFile(fixture.recordFile);
        await writeFile(
          path.join(fixture.producer, fixture.resource, name),
          "original validator diagnostic\n",
        );
        const sealed = await runPrReviewProviderScopeEvidenceCommand([
          "seal-original",
          "--record-file",
          fixture.recordFile,
        ]);
        if (name.includes(" ")) {
          expect(sealed.exitCode).toBe(1);
          expect(await readFile(fixture.recordFile)).toEqual(allocatedBytes);
          expect(
            await readFile(
              path.join(fixture.producer, fixture.resource, name),
              "utf8",
            ),
          ).toBe("original validator diagnostic\n");
          await fsPromises.rename(
            path.join(fixture.producer, fixture.resource, name),
            path.join(fixture.producer, fixture.resource, "validator.stderr"),
          );
          const corrected = await runPrReviewProviderScopeEvidenceCommand([
            "seal-original",
            "--record-file",
            fixture.recordFile,
          ]);
          expect(corrected.exitCode, corrected.stderr).toBe(0);
        } else expect(sealed.exitCode, sealed.stderr).toBe(0);
        const sealedBytes = await readFile(fixture.recordFile);
        expect(
          (await readOriginalReviewRecord(fixture.recordFile)).production,
        ).toBe("sealed");
        const repeated = await runPrReviewProviderScopeEvidenceCommand([
          "seal-original",
          "--record-file",
          fixture.recordFile,
        ]);
        expect(repeated.exitCode, repeated.stderr).toBe(0);
        expect(await readFile(fixture.recordFile)).toEqual(sealedBytes);
      } finally {
        await fixture.dispose();
      }
    },
  );

  it("removes general qualification rather than retaining renamed compatibility", async () => {
    const fixture = await makeOriginalProducerFixture();
    try {
      expect(
        (
          await runPrReviewProviderScopeEvidenceCommand([
            "seal-original",
            "--record-file",
            fixture.recordFile,
          ])
        ).exitCode,
      ).toBe(0);
      const record = JSON.parse(await readFile(fixture.recordFile, "utf8"));
      const recovered = {
        ...record,
        resource_kind: "directory",
        production: "recovered",
        source_refs: [{ file: fixture.recordFile, sha256: "" }],
        recovery: {
          original_owner: "fixture-owner",
          operation_locator: record.operation_id,
          custody_locator: fixture.recordFile,
          association_basis: "historical original sealed receipt",
          captured_at_production: false,
          allocation_receipt_present: true,
        },
      };
      recovered.source_refs[0].sha256 = createHash("sha256")
        .update(await readFile(fixture.recordFile))
        .digest("hex");
      const evidence = path.join(
        fixture.primary,
        ".ephemeral/old-qualification.json",
      );
      const output = path.join(
        fixture.primary,
        ".ephemeral/old-qualified.json",
      );
      await writeFile(evidence, JSON.stringify(recovered));
      const result = await runPrReviewProviderScopeEvidenceCommand([
        "qualify-original",
        "--evidence-file",
        evidence,
        "--record-file",
        output,
      ]);
      expect(result.exitCode).toBe(1);
      await expect(readOriginalReviewRecord(evidence)).rejects.toThrow();
      await expect(fsPromises.lstat(output)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await fixture.dispose();
    }
  });

  it("current allocation retains directory custody without generic compatibility fields", async () => {
    const fixture = await makeOriginalProducerFixture();
    try {
      const record = await readOriginalReviewRecord(fixture.recordFile);
      expect(record).not.toHaveProperty("source_refs");
      expect(record).not.toHaveProperty("recovery");
      expect(record).not.toHaveProperty("resource_kind");
    } finally {
      await fixture.dispose();
    }
  });

  it("refuses ordinary scratch removal of a failed scope pair", async () => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    try {
      const created = await runPrReviewProviderScopeEvidenceCommand([
        "create-scratch",
      ]);
      const scratch = created.stdout.trim();
      await writeFile(
        path.join(cwd, scratch, "failed-scope.json"),
        "invalid original candidate",
      );
      await writeFile(
        path.join(cwd, scratch, "validator.stderr"),
        "validation failed",
      );
      const result = await runPrReviewProviderScopeEvidenceCommand([
        "remove-scratch",
        "--scratch-dir",
        scratch,
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("original-proven retirement");
      expect(
        await readFile(path.join(cwd, scratch, "failed-scope.json"), "utf8"),
      ).toBe("invalid original candidate");
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
    }
  });
  it("removes an existing scratch directory and succeeds when it is already absent", async () => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    try {
      const created = await runPrReviewProviderScopeEvidenceCommand([
        "create-scratch",
      ]);
      const scratch = created.stdout.trimEnd();
      await writeFile(path.join(cwd, scratch, "pr.json"), "{}\n");

      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          scratch,
        ]),
      ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
      await expect(
        readdir(path.join(cwd, ".ephemeral")),
      ).resolves.not.toContain(path.basename(scratch));
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          scratch,
        ]),
      ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
    }
  });

  it.each([
    { name: "absolute path", scratch: "/tmp/provider-scope-capture.escape" },
    { name: "parent traversal", scratch: "../provider-scope-capture.escape" },
    {
      name: "ephemeral traversal",
      scratch: ".ephemeral/../provider-scope-capture.escape",
    },
    {
      name: "nested child",
      scratch: ".ephemeral/nested/provider-scope-capture.escape",
    },
    { name: "non-scratch leaf", scratch: ".ephemeral/keep.txt" },
    { name: "outside .ephemeral", scratch: "provider-scope-capture.escape" },
  ])("refuses removing a $name", async ({ scratch }) => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    try {
      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          scratch,
        ]),
      ).resolves.toMatchObject({ exitCode: 1 });
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
    }
  });

  it("refuses removing a scratch path that is not a directory", async () => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    const decoy = ".ephemeral/provider-scope-capture.decoy";
    try {
      await mkdir(path.join(cwd, ".ephemeral"), { recursive: true });
      await writeFile(path.join(cwd, decoy), "not a directory\n");

      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          decoy,
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          "provider capture scratch directory is invalid",
        ),
      });
      await expect(readFile(path.join(cwd, decoy), "utf8")).resolves.toBe(
        "not a directory\n",
      );
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
    }
  });

  it("refuses removal through a symlinked .ephemeral parent", async () => {
    const { cwd } = await makeProviderMultiFileWorkspace();
    const outside = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-scratch-outside-"),
    );
    const victim = path.join(outside, "provider-scope-capture.victim");
    try {
      await mkdir(victim, { recursive: true });
      await writeFile(path.join(victim, "keep.txt"), "survives\n");
      await rm(path.join(cwd, ".ephemeral"), { recursive: true, force: true });
      await symlink(outside, path.join(cwd, ".ephemeral"));

      await expect(
        runPrReviewProviderScopeEvidenceCommand([
          "remove-scratch",
          "--scratch-dir",
          ".ephemeral/provider-scope-capture.victim",
        ]),
      ).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringContaining(
          ".ephemeral must be a directory, not a symlink",
        ),
      });
      await expect(readdir(victim)).resolves.toEqual(["keep.txt"]);
      await expect(
        readFile(path.join(victim, "keep.txt"), "utf8"),
      ).resolves.toBe("survives\n");
    } finally {
      process.chdir(originalCwd);
      await cleanupTempDir(cwd);
      await cleanupTempDir(outside);
    }
  });
});

describe("provider scope capture classification", () => {
  it("accepts a capture that binds this provider, repository, PR, base, and head", async () => {
    const captureFile = await writeCaptureText(
      `${JSON.stringify(captureSubcommandVectors.classify.ok)}\n`,
    );
    try {
      await expect(
        runPrReviewProviderScopeEvidenceCommand(classifyArgs(captureFile)),
      ).resolves.toEqual({ exitCode: 0, stdout: "", stderr: "" });
    } finally {
      await cleanupTempDir(path.dirname(captureFile));
    }
  });

  it.each(captureSubcommandVectors.classify.stale)(
    "reports a stale $name binding with exit 2",
    async ({ capture }) => {
      const captureFile = await writeCaptureText(
        `${JSON.stringify(capture)}\n`,
      );
      try {
        await expect(
          runPrReviewProviderScopeEvidenceCommand(classifyArgs(captureFile)),
        ).resolves.toEqual({ exitCode: 2, stdout: "", stderr: "" });
      } finally {
        await cleanupTempDir(path.dirname(captureFile));
      }
    },
  );

  it.each(captureSubcommandVectors.classify.malformed)(
    "reports $name as unclassifiable with exit 3",
    async ({ text }) => {
      const captureFile = await writeCaptureText(text);
      try {
        await expect(
          runPrReviewProviderScopeEvidenceCommand(classifyArgs(captureFile)),
        ).resolves.toEqual({ exitCode: 3, stdout: "", stderr: "" });
      } finally {
        await cleanupTempDir(path.dirname(captureFile));
      }
    },
  );

  it.each([
    { name: "an absent capture", leaf: "absent.json" },
    { name: "an unreadable directory", leaf: "" },
  ])("reports $name as unclassifiable with exit 3", async ({ leaf }) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-classify-"));
    try {
      await expect(
        runPrReviewProviderScopeEvidenceCommand(
          classifyArgs(path.join(root, leaf)),
        ),
      ).resolves.toEqual({ exitCode: 3, stdout: "", stderr: "" });
    } finally {
      await cleanupTempDir(root);
    }
  });
});

describe("pre-findings markdown extraction", () => {
  it.each(captureSubcommandVectors.preFindings.present)(
    "preserves $name",
    ({ output, expected }) => {
      expect(extractPreFindingsMarkdown(output)).toBe(expected);
    },
  );

  it.each(captureSubcommandVectors.preFindings.absent)(
    "returns empty markdown for $name so the caller uses its fallback",
    ({ output }) => {
      expect(extractPreFindingsMarkdown(output)).toBe("");
    },
  );

  it.each(captureSubcommandVectors.preFindings.headingLead)(
    "rejects $name",
    ({ output }) => {
      expect(() => extractPreFindingsMarkdown(output)).toThrow(
        "pre-findings markdown must start with narrative lead before headings",
      );
    },
  );

  it("recognizes a CRLF findings heading and keeps preceding carriage returns", () => {
    const output = [
      "Narrative lead.",
      "",
      "## Root-Cause Synthesis",
      "",
      "Details.",
      "",
      "## Findings",
      "",
      "- something",
      "",
    ].join("\r\n");

    const markdown = extractPreFindingsMarkdown(output);

    expect(markdown).toBe(
      "Narrative lead.\r\n\r\n## Root-Cause Synthesis\r\n\r\nDetails.\r\n\r\n",
    );
    expect(markdown).not.toContain("## Findings");
    expect(markdown).not.toContain("- something");
  });
});

async function makeOriginalProducerFixture() {
  const { cwd } = await makeProviderMultiFileWorkspace();
  const primary = await realpath(cwd);
  const producer = `${primary}-original-producer`;
  const previousRepository = process.env.REPOSITORY;
  const previousPrNumber = process.env.PR_NUMBER;
  await execFileAsync(
    "git",
    ["worktree", "add", "--detach", producer, "HEAD"],
    { cwd: primary },
  );
  await mkdir(path.join(producer, ".ephemeral"));
  process.chdir(producer);
  Object.assign(process.env, { REPOSITORY: "owner/repo", PR_NUMBER: "480" });
  const recordFile = path.join(
    primary,
    ".ephemeral/original-producer-record.json",
  );
  const allocated = await runPrReviewProviderScopeEvidenceCommand([
    "allocate-original",
    "--record-file",
    recordFile,
  ]);
  expect(allocated.exitCode, allocated.stderr).toBe(0);
  const resource = allocated.stdout.trim();
  await writeFile(
    path.join(producer, resource, "failed-scope.json"),
    "original rejected candidate\n",
  );
  return {
    primary,
    producer,
    recordFile,
    resource,
    async dispose() {
      process.chdir(originalCwd);
      if (previousRepository === undefined)
        Reflect.deleteProperty(process.env, "REPOSITORY");
      else process.env.REPOSITORY = previousRepository;
      if (previousPrNumber === undefined)
        Reflect.deleteProperty(process.env, "PR_NUMBER");
      else process.env.PR_NUMBER = previousPrNumber;
      await execFileAsync("git", ["worktree", "remove", "--force", producer], {
        cwd: primary,
      });
      await cleanupTempDir(cwd);
    },
  };
}
