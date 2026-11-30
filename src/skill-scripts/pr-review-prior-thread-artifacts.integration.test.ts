import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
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
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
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
import { runPrReviewLeasesCommand } from "../runtime/pr-review-leases.js";
import {
  encodeReviewFileIdentity,
  runPrReviewProviderScopeEvidenceCommand,
  runReviewArtifactsCommand,
} from "../runtime/review-artifacts.js";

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
  const dispatch = Object.assign(fixture.execFile, {
    [promisifyFixture.custom]: async (
      file: string,
      args: string[],
      options?: { cwd?: string; env?: NodeJS.ProcessEnv },
    ) => {
      if (
        recoveringInProcess &&
        file === "bash" &&
        args.length === 2 &&
        args[0] &&
        path.resolve(args[0]) === helperScript &&
        args[1] === "validate-scope-decision"
      ) {
        return validateRecoveryScope(options);
      }
      return execFixture(file, args, options);
    },
  });
  return { ...actual, ...fixture, execFile: dispatch };
});

const execFileAsync = promisify(execFile);
const helperScript = path.join(
  process.cwd(),
  "skills/pr-review/scripts/prior-thread-artifacts.sh",
);
let recoveringInProcess = false;
const jqAvailable = await commandAvailable("jq");
const PROVIDER_EVIDENCE_SCHEMA = "pr-review/provider-scope-evidence/v2";
const DIGEST_PROVENANCE_SCHEMA = "pr-review/digest-provenance/v1";
const CANONICAL_GIT_DIFF_DIALECT = "canonical-git-diff/v1";
const CAPTURE_CLEANUP_SEQUENCE = String.raw`
capture_tmp="$1"
finish_capture_materialization() {
  trap 'bash "$PR_REVIEW_ARTIFACT_HELPER" remove-provider-scope-scratch "$capture_tmp"' RETURN
  bash "$PR_REVIEW_ARTIFACT_HELPER" remove-provider-scope-scratch "$capture_tmp" || return 1
  trap - RETURN
  : > "$PRODUCER_DISPATCH_MARKER"
}
status=0
finish_capture_materialization || status=$?
exit "$status"
`;

async function commandAvailable(command: string): Promise<boolean> {
  try {
    await execFileAsync("bash", ["-c", `command -v ${command}`]);
    return true;
  } catch {
    return false;
  }
}

const appDiff = (
  await readFile(
    new URL(
      "../__test-helpers__/fixtures/pr-review-capture.diff",
      import.meta.url,
    ),
    "utf8",
  )
).replaceAll("\r\n", "\n");

async function writeRawGithubCaptureInputs(
  scratch: string,
  baseSha: string,
  headSha: string,
) {
  const prPath = path.join(scratch, "pr.json");
  const filesPath = path.join(scratch, "files.json");
  const diffPath = path.join(scratch, "full.diff");
  await writeFile(
    prPath,
    JSON.stringify({ number: 390, baseRefOid: baseSha, headRefOid: headSha }),
  );
  await writeFile(
    filesPath,
    JSON.stringify([
      [
        {
          filename: "src/app.ts",
          status: "added",
          additions: 1,
          deletions: 0,
          changes: 1,
        },
      ],
    ]),
  );
  await writeFile(diffPath, "diff --git a/src/app.ts b/src/app.ts\n");
  return { prPath, filesPath, diffPath };
}

async function materializeRawGithubCapture(
  cwd: string,
  capturePath: string,
  scratch: string,
  baseSha: string,
  headSha: string,
  interrupted = false,
) {
  const { prPath, filesPath, diffPath } = await writeRawGithubCaptureInputs(
    scratch,
    baseSha,
    headSha,
  );
  return runHelper(cwd, helperScript, "materialize-provider-scope-capture", {
    HEAD_SHA: headSha,
    PROVIDER_SCOPE_CAPTURE_FILE: path
      .relative(cwd, capturePath)
      .split(path.sep)
      .join("/"),
    PROVIDER_SCOPE_CAPTURE_TMP_FILE: path.join(scratch, "capture.json"),
    PROVIDER_SCOPE_CAPTURE_PR_FILE: prPath,
    PROVIDER_SCOPE_CAPTURE_FILES_FILE: filesPath,
    PROVIDER_SCOPE_CAPTURE_DIFF_FILE: diffPath,
    PR_REPOSITORY: "owner/repo",
    ...(interrupted ? { CAPTURE_MATERIALIZER_STOP_BEFORE_PUBLISH: "1" } : {}),
  });
}

async function runRawGithubCaptureMaterializer(
  cwd: string,
  capturePath: string,
  captureTmpPath: string,
  inputs: { prPath: string; filesPath: string; diffPath: string },
  headSha: string,
) {
  return runHelper(cwd, helperScript, "materialize-provider-scope-capture", {
    HEAD_SHA: headSha,
    PROVIDER_SCOPE_CAPTURE_FILE: path
      .relative(cwd, capturePath)
      .split(path.sep)
      .join("/"),
    PROVIDER_SCOPE_CAPTURE_TMP_FILE: captureTmpPath,
    PROVIDER_SCOPE_CAPTURE_PR_FILE: inputs.prPath,
    PROVIDER_SCOPE_CAPTURE_FILES_FILE: inputs.filesPath,
    PROVIDER_SCOPE_CAPTURE_DIFF_FILE: inputs.diffPath,
    PR_REPOSITORY: "owner/repo",
  });
}

async function runCaptureMaterializer(
  cwd: string,
  capturePath: string,
  captureTmpPath: string,
  inputs: { prPath: string; filesPath: string; diffPath: string },
  headSha: string,
) {
  return withCaptureGit(cwd, {}, async () => {
    const { exitCode, stdout, stderr } =
      await runPrReviewProviderScopeEvidenceCommand([
        "materialize-capture",
        "--head-sha",
        headSha,
        "--capture-file",
        path.relative(cwd, capturePath).split(path.sep).join("/"),
        "--capture-tmp-file",
        captureTmpPath,
        "--pr-file",
        inputs.prPath,
        "--files-file",
        inputs.filesPath,
        "--diff-file",
        inputs.diffPath,
        "--repository",
        "owner/repo",
      ]);
    if (exitCode !== 0)
      throw Object.assign(new Error(stderr.trim()), {
        code: exitCode,
        stdout,
        stderr,
      });
    return { stdout, stderr };
  });
}

function scopePath(headSha: string) {
  return `.ephemeral/topic-${headSha}-scope-decision.json`;
}

function providerScopePath(headSha: string) {
  return `.ephemeral/topic-${headSha}-provider-scope-evidence.json`;
}

function priorThreadsPath(headSha: string) {
  return `.ephemeral/topic-${headSha}-prior-threads.json`;
}

function initialScope(baseSha: string, headSha: string, overrides = {}) {
  return {
    schema: "pr-review/scope-decision/v1",
    surface: "pr-review",
    mode: "initial",
    head_sha: headSha,
    full_range: `${baseSha}..${headSha}`,
    selected_range: `${baseSha}..${headSha}`,
    candidate_narrow_range: `${baseSha}..${headSha}`,
    last_reviewed_sha: null,
    is_followup_narrow: false,
    selection_reason: "Initial review uses the full review range.",
    changed_files: ["src/app.ts"],
    language_hints: ["ts"],
    escalation_reasons: ["not-followup"],
    prior_context: { kind: "none", path: null },
    mechanical_facts: {
      changed_file_count: 1,
      followup_sha_usable: false,
      mechanical_escalate_full: true,
      mechanical_escalation_reason: "not-followup",
    },
    semantic_decision: { checked: true, ambiguous: false, notes: "" },
    ...overrides,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function providerScopeEvidence(baseSha: string, headSha: string) {
  const entry = {
    path: "src/app.ts",
    status: "added",
    previous_path: null,
    additions: 1,
    deletions: 0,
    changes: 1,
    patch_sha256: sha256(appDiff),
    patch_available: true,
  };
  return {
    schema: PROVIDER_EVIDENCE_SCHEMA,
    provider: "github",
    repository: "owner/repo",
    pr_number: 390,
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
    provider_files: [entry],
    local_files: [entry],
    provider_diff_sha256: sha256(appDiff),
    local_diff_sha256: sha256(appDiff),
  };
}

function providerScopeCapture(baseSha: string, headSha: string) {
  return {
    schema: "pr-review/provider-scope-capture/v1",
    provider: "github",
    repository: "owner/repo",
    pr_number: 390,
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
        patch_base64: Buffer.from(appDiff).toString("base64"),
      },
    ],
    provider_diff: {
      dialect: CANONICAL_GIT_DIFF_DIALECT,
      content_base64: Buffer.from(appDiff).toString("base64"),
    },
  };
}

async function writeInitialScope(
  cwd: string,
  baseSha: string,
  headSha: string,
  overrides = {},
) {
  const evidencePath = providerScopePath(headSha);
  const evidenceText = JSON.stringify(
    providerScopeEvidence(baseSha, headSha),
    null,
    2,
  );
  await writeFile(path.join(cwd, evidencePath), evidenceText);
  await writeJson(cwd, scopePath(headSha), {
    ...initialScope(baseSha, headSha, overrides),
    artifacts: {
      provider_scope_evidence_file: evidencePath,
      provider_scope_evidence_sha256: sha256(evidenceText),
    },
  });
}

function priorThreadsEnvelope(headSha: string, overrides = {}) {
  return {
    schema: "pr-review/prior-threads/v1",
    provider: "github",
    pr_number: 390,
    head_sha: headSha,
    threads: [
      {
        thread_id: "PRRT_kwDOExample",
        is_resolved: false,
        is_outdated: false,
        path: "src/app.ts",
        line: 1,
        original_line: 1,
        start_line: null,
        original_start_line: null,
        classification: "actionable",
        model_context: "include",
        staleness_reason: "",
        comments: [
          {
            author: "reviewer",
            author_association: "MEMBER",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:01Z",
            body: "Please check this.",
            is_bot: false,
            minimized_reason: null,
          },
        ],
        summary: "",
      },
    ],
    dropped: [
      {
        thread_id: "PRRT_kwDODropped",
        classification: "resolved",
        reason: "Thread is resolved.",
      },
    ],
    ...overrides,
  };
}

async function writeJson(cwd: string, relPath: string, value: unknown) {
  await mkdir(path.dirname(path.join(cwd, relPath)), { recursive: true });
  await writeFile(path.join(cwd, relPath), JSON.stringify(value, null, 2));
}

async function runHelper(
  cwd: string,
  script: string,
  command: string,
  env: Record<string, string> = {},
  args: string[] = [],
) {
  return execFileAsync("bash", [script, command, ...args], {
    cwd,
    env: { ...process.env, ...captureGitEnv(cwd), ...env },
    maxBuffer: 1024 * 1024,
  });
}

// The public-adapter cases cover forwarding to the validator. The recovery
// permutations exercise the typed validator without starting a new shell.
async function validateRecoveryScope(options?: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}) {
  const env = options?.env;
  expect(options?.cwd).toBe(process.cwd());
  expect(env?.PRIOR_THREADS_FILE).toBeUndefined();
  const { exitCode, stdout, stderr } = await runReviewArtifactsCommand([
    "validate-scope-decision",
    "--surface",
    "pr-review",
    "--head-sha",
    env?.HEAD_SHA ?? "",
    "--base-ref",
    env?.BASE_REF ?? "",
    "--scope-decision-file",
    env?.SCOPE_DECISION_FILE ?? "",
    "--provider-scope-evidence-file",
    env?.PROVIDER_SCOPE_EVIDENCE_FILE ?? "",
    "--expected-schema",
    "pr-review/scope-decision/v1",
    "--expected-prior-context-kind",
    "none",
    "--expected-prior-context-path",
    "null",
    "--governed-path-pattern",
    "^(docs/(adr|arch|product-requirements|specs|guidelines)/|MAP\\.md$|AGENTS\\.md$|CONTRIBUTING\\.md$)",
    "--max-narrow-changed-files",
    "5",
  ]);
  if (exitCode !== 0) {
    throw Object.assign(new Error(stderr.trim()), {
      code: exitCode,
      stdout,
      stderr,
    });
  }
  return { stdout, stderr };
}

async function withCaptureGit<T>(
  cwd: string,
  env: Record<string, string>,
  run: () => Promise<T>,
) {
  const formerCwd = process.cwd();
  const overrides = {
    ...captureGitEnv(cwd),
    ...env,
  };
  const previous = new Map(
    Object.keys(overrides).map((key) => [key, process.env[key]]),
  );
  process.chdir(cwd);
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    process.chdir(formerCwd);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function runRecovery(
  cwd: string,
  leaseHelper: string,
  command: string,
  env: Record<string, string>,
  args: string[] = [],
) {
  return withCaptureGit(
    cwd,
    { ...env, PR_REVIEW_LEASE_HELPER_SCRIPT: leaseHelper },
    async () => {
      recoveringInProcess = true;
      try {
        const { exitCode, stdout, stderr } = await runPrReviewLeasesCommand([
          command,
          ...args,
        ]);
        if (exitCode !== 0)
          throw Object.assign(new Error(stderr.trim()), {
            code: exitCode,
            stdout,
            stderr,
          });
        return { stdout, stderr };
      } finally {
        recoveringInProcess = false;
      }
    },
  );
}

async function writeMarkerValidator(root: string, marker: string) {
  const script = path.join(
    root,
    "play-validate-review-artifacts/scripts/review-artifacts.sh",
  );
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      '[ -z "${MARKER_ARGS_FILE:-}" ] || printf "%s\\n" "$@" > "$MARKER_ARGS_FILE"',
      `printf '%s\\n' ${JSON.stringify(marker)}`,
      "",
    ].join("\n"),
  );
  await chmod(script, 0o755);
  return script;
}

async function writeMarkerRuntime(root: string) {
  const script = path.join(root, "scripts/devcanon-runtime.sh");
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(
    script,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'if [ "${3:-}" = "contract" ]; then',
      '  printf "%b" "${RUNTIME_CONTRACT_OUTPUT:-}"',
      '  exit "${RUNTIME_CONTRACT_EXIT:-0}"',
      "fi",
      '[ -z "${RUNTIME_DISPATCH_MARKER:-}" ] || : > "$RUNTIME_DISPATCH_MARKER"',
      'printf "%s\\n" ".ephemeral/runtime-provider-scope-evidence.json"',
      "",
    ].join("\n"),
  );
  await chmod(script, 0o755);
  return root;
}

async function documentedBindScopeDecisionArtifact(): Promise<string> {
  const skill = await readFile(
    path.join(process.cwd(), "skills/pr-review/SKILL.md"),
    "utf8",
  );
  const documented = skill.match(
    /^[ \t]*bind_scope_decision_artifact[ \t]*\([ \t]*\)[ \t]*\{[\s\S]*?^[ \t]*\}[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*SCOPE_DECISION_STATUS=/mu,
  )?.[0];
  if (documented === undefined) {
    throw new Error("documented bind_scope_decision_artifact block missing");
  }
  return documented
    .slice(0, documented.lastIndexOf("SCOPE_DECISION_STATUS"))
    .trimEnd();
}

async function writeProviderFetchHarness(root: string) {
  const bin = path.join(root, "bin");
  const gh = path.join(bin, "gh");
  const helper = path.join(root, "artifact-helper");
  const runner = path.join(root, "run-documented-bind");
  await mkdir(bin, { recursive: true });
  await writeFile(
    gh,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'case " $* " in',
      '  *" --jq "*)',
      '    count=0; [ ! -f "$GH_BINDING_COUNT" ] || count="$(cat "$GH_BINDING_COUNT")"',
      '    count="$((count + 1))"; printf "%s\\n" "$count" > "$GH_BINDING_COUNT"',
      '    sed -n "${count}p" "$GH_BINDINGS_FILE"',
      "    ;;",
      '  *" --paginate "*)',
      '    printf \'[[{"filename":"src/app.ts","status":"added","additions":1,"deletions":0,"changes":1}]]\\n\'',
      "    ;;",
      "  *)",
      "    printf 'diff --git a/src/app.ts b/src/app.ts\\n'",
      "    ;;",
      "esac",
      "",
    ].join("\n"),
  );
  await writeFile(
    helper,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'printf "%s\\n" "$1" >> "$HELPER_CALLS"',
      'case "$1" in',
      "  allocate-original)",
      '    [ "${REPOSITORY:-}" = "$PR_REPOSITORY" ] && [ "${PR_NUMBER:-}" = "390" ] || exit 92',
      "    printf '{}\\n' > \"$3\"",
      '    exec bash "$REAL_ARTIFACT_HELPER" create-provider-scope-scratch',
      "    ;;",
      "  materialize-provider-scope-capture)",
      '    printf "%s\\n" "$PROVIDER_SCOPE_CAPTURE_TMP_FILE" >> "$MATERIALIZE_CALLS"',
      '    [ "${MATERIALIZE_MODE:-real}" = "real" ] || exit 91',
      '    exec bash "$REAL_ARTIFACT_HELPER" "$@"',
      "    ;;",
      "  create-provider-scope-scratch | remove-provider-scope-scratch | reconcile-provider-scope-fetch | read-provider-scope-evidence-field)",
      '    exec bash "$REAL_ARTIFACT_HELPER" "$@"',
      "    ;;",
      "  classify-provider-scope-capture)",
      '    [ -z "${CLASSIFIER_EXIT:-}" ] || exit "$CLASSIFIER_EXIT"',
      '    exec bash "$REAL_ARTIFACT_HELPER" "$@"',
      "    ;;",
      "  write-provider-scope-evidence)",
      '    printf "%s\\n" "$PROVIDER_SCOPE_CAPTURE_FILE" > "$CAPTURE_USED"',

      '    evidence="${PROVIDER_SCOPE_CAPTURE_FILE%-capture.json}-evidence.json"',
      '    printf \'{"provider_pr_diff_base_sha":"%s","full_pr_diff_range":"%s..%s"}\\n\' "$EXPECTED_PROVIDER_BASE" "$EXPECTED_PROVIDER_BASE" "$HEAD_SHA" > "$evidence"',
      '    printf "%s\\n" "$evidence"',
      "    ;;",
      "  prepare-scope-decision-write)",
      "    printf '.ephemeral/stub-scope-decision.json\\n'",
      "    ;;",
      "  validate-scope-decision)",
      '    capture="$(cat "$CAPTURE_USED")"',
      '    [ "$BASE_REF" = "$EXPECTED_PROVIDER_BASE" ] || exit 93',
      '    [ "$PROVIDER_SCOPE_EVIDENCE_FILE" = "${capture%-capture.json}-evidence.json" ] || exit 94',
      '    [ -f "$PROVIDER_SCOPE_EVIDENCE_FILE" ] || exit 95',
      "    ;;",
      "  *)",
      '    printf "unexpected helper command: %s\\n" "$1" >&2',
      "    exit 1",
      "    ;;",
      "esac",
      "",
    ].join("\n"),
  );
  await writeFile(
    runner,
    [
      "#!/usr/bin/env bash",
      "set -uo pipefail",
      await documentedBindScopeDecisionArtifact(),
      'bind_scope_decision_artifact || exit "$?"',
      'printf "%s\\n" "$REVIEW_SCOPE_BASE_REF" "$FULL_PR_DIFF_RANGE" > "$SCOPE_SELECTION"',
      "",
    ].join("\n"),
  );
  await Promise.all([
    chmod(gh, 0o755),
    chmod(helper, 0o755),
    chmod(runner, 0o755),
  ]);
  return { bin, runner };
}

async function runDocumentedProviderFetch(
  cwd: string,
  baseSha: string,
  root: string,
  bindings: readonly string[],
  options: {
    materializer?: "real" | "fail";
    failClassifierRead?: boolean;
    diffBaseSha?: string;
  } = {},
) {
  const { bin, runner } = await writeProviderFetchHarness(root);
  const bindingFile = path.join(root, "bindings.jsonl");
  const bindingCount = path.join(root, "binding-count");
  const materializeCalls = path.join(root, "materialize-calls");
  const helperCalls = path.join(root, "helper-calls");
  const captureUsed = path.join(root, "capture-used");
  const scopeSelection = path.join(root, "scope-selection");
  await writeFile(bindingFile, `${bindings.join("\n")}\n`);
  await mkdir(path.join(root, ".ephemeral"), { recursive: true });
  return {
    result: execFileAsync("bash", [runner], {
      cwd,
      env: {
        ...process.env,
        ...captureGitEnv(cwd),
        PATH: [bin, captureGitEnv(cwd).PATH ?? process.env.PATH].join(
          path.delimiter,
        ),
        WORKING_DIRECTORY: cwd,
        REVIEW_CALLER_DIR: await realpath(root),
        PR_REVIEW_ARTIFACT_HELPER: path.join(root, "artifact-helper"),
        REAL_ARTIFACT_HELPER: helperScript,
        PR_REPOSITORY: "owner/repo",
        PR_NUMBER: "390",
        PR_BASE_OID: baseSha,
        GH_BINDINGS_FILE: bindingFile,
        GH_BINDING_COUNT: bindingCount,
        MATERIALIZE_CALLS: materializeCalls,
        HELPER_CALLS: helperCalls,
        CAPTURE_USED: captureUsed,
        SCOPE_SELECTION: scopeSelection,
        EXPECTED_PROVIDER_BASE: options.diffBaseSha ?? baseSha,
        MATERIALIZE_MODE: options.materializer ?? "real",
        ...(options.failClassifierRead ? { CLASSIFIER_EXIT: "3" } : {}),
      },
      maxBuffer: 1024 * 1024,
    }),
    bindingCount,
    materializeCalls,
    helperCalls,
    captureUsed,
    scopeSelection,
  };
}

describe("documented provider-scope capture materialization", () => {
  it("refuses a historical reviewed HEAD before materialization", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    await mkdir(scratch);
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${baseSha}-provider-scope-capture.json`,
    );
    try {
      await expect(
        materializeRawGithubCapture(
          cwd,
          capturePath,
          scratch,
          baseSha,
          baseSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("current repository HEAD"),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("publishes a complete closed canonical capture without direct target writes", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    await mkdir(scratch);
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await materializeRawGithubCapture(
        cwd,
        capturePath,
        scratch,
        baseSha,
        headSha,
      );

      const captureText = await readFile(capturePath, "utf8");
      await expect(
        readFile(path.join(scratch, "capture.json"), "utf8"),
      ).resolves.toBe(captureText);
      expect(captureText).toMatch(/\n$/);
      expect(captureText).not.toContain("\\\\n");
      const capture = JSON.parse(captureText);
      expect(Object.keys(capture).sort()).toEqual([
        "baseRefOid",
        "evidence_complete",
        "headRefOid",
        "pr_number",
        "provider",
        "provider_diff",
        "provider_files",
        "repository",
        "schema",
      ]);
      expect(Object.keys(capture.provider_files[0]).sort()).toEqual([
        "additions",
        "changes",
        "deletions",
        "patch_base64",
        "path",
        "previous_path",
        "status",
      ]);
      expect(Object.keys(capture.provider_diff).sort()).toEqual([
        "content_base64",
        "dialect",
      ]);
      expect(capture.provider_files[0].patch_base64).toBeNull();
      expect(capture.provider_diff.content_base64).toBe(
        Buffer.from("diff --git a/src/app.ts b/src/app.ts\n").toString(
          "base64",
        ),
      );
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("rejects copied GitHub files with a precise unsupported-status diagnostic", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    await mkdir(scratch);
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      const pages = JSON.parse(await readFile(inputs.filesPath, "utf8"));
      pages[0][0] = {
        ...pages[0][0],
        status: "copied",
        previous_filename: "src/original.ts",
      };
      await writeFile(inputs.filesPath, JSON.stringify(pages));

      await expect(
        runRawGithubCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          inputs,
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "GitHub copied file status is unsupported",
        ),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("leaves no canonical capture when materialization stops before publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    await mkdir(scratch);
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await expect(
        materializeRawGithubCapture(
          cwd,
          capturePath,
          scratch,
          baseSha,
          headSha,
          true,
        ),
      ).rejects.toMatchObject({ code: 1 });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        readFile(path.join(scratch, "capture.json"), "utf8"),
      ).resolves.toContain("provider-scope-capture/v1");
    } finally {
      await cleanupTempDir(cwd);
    }
  });
});

describe.skipIf(!jqAvailable)("documented provider capture retries", () => {
  it("discards an unstable private attempt and publishes only the second stable capture", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const diffBaseSha = "e".repeat(40);
    const binding = (baseRefOid: string, headRefOid: string) =>
      JSON.stringify({ number: 390, baseRefOid, headRefOid });
    try {
      const run = await runDocumentedProviderFetch(
        cwd,
        baseSha,
        root,
        [
          binding(baseSha, headSha),
          binding(baseSha, "a".repeat(40)),
          binding(baseSha, headSha),
          binding(baseSha, headSha),
        ],
        { diffBaseSha },
      );

      await expect(run.result).resolves.toMatchObject({ stderr: "" });
      await expect(readFile(run.scopeSelection, "utf8")).resolves.toBe(
        `${diffBaseSha}\n${diffBaseSha}..${headSha}\n`,
      );
      await expect(readFile(run.bindingCount, "utf8")).resolves.toBe("4\n");
      const helperCalls = (await readFile(run.helperCalls, "utf8"))
        .trim()
        .split("\n");
      expect(helperCalls).toEqual(
        expect.arrayContaining([
          "create-provider-scope-scratch",
          "remove-provider-scope-scratch",
          "reconcile-provider-scope-fetch",
          "read-provider-scope-evidence-field",
        ]),
      );
      const materialized = await readFile(run.materializeCalls, "utf8");
      expect(materialized.trim().split("\n")).toHaveLength(1);
      await expect(
        readFile(
          path.join(
            cwd,
            `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
          ),
          "utf8",
        ),
      ).resolves.toContain(`"headRefOid":"${headSha}"`);
      expect(
        (await readdir(path.join(cwd, ".ephemeral"))).filter((entry) =>
          entry.startsWith("provider-scope-capture."),
        ),
      ).toEqual([]);
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("cleans private capture scratch when the documented materializer fails", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const binding = JSON.stringify({
      number: 390,
      baseRefOid: baseSha,
      headRefOid: headSha,
    });
    try {
      const run = await runDocumentedProviderFetch(
        cwd,
        baseSha,
        root,
        [binding, binding],
        { materializer: "fail" },
      );

      await expect(run.result).rejects.toMatchObject({ code: 1 });
      const temporaryCapture = (
        await readFile(run.materializeCalls, "utf8")
      ).trim();
      expect(temporaryCapture).toMatch(/capture\.json$/u);
      await expect(
        lstat(path.resolve(cwd, path.dirname(temporaryCapture))),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readdir(path.join(cwd, ".ephemeral"))).resolves.toEqual([]);
      await expect(readFile(run.captureUsed, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(run.scopeSelection, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("refuses when both provider snapshots are unstable without canonical publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const binding = (headRefOid: string) =>
      JSON.stringify({ number: 390, baseRefOid: baseSha, headRefOid });
    try {
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, [
        binding(headSha),
        binding("a".repeat(40)),
        binding(headSha),
        binding("b".repeat(40)),
      ]);

      await expect(run.result).rejects.toMatchObject({ code: 1 });
      await expect(readFile(run.bindingCount, "utf8")).resolves.toBe("4\n");
      await expect(
        readFile(run.materializeCalls, "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        readFile(
          path.join(
            cwd,
            `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
          ),
          "utf8",
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(path.join(cwd, ".ephemeral"))).toEqual([]);
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("replaces only the stale canonical capture after a stable refetch", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const unrelatedPath = ".ephemeral/keep.txt";
    const expectedBinding = {
      provider: "github",
      repository: "owner/repo",
      pr_number: 390,
      baseRefOid: baseSha,
      headRefOid: headSha,
    };
    try {
      // The runtime classification suite exercises each binding field independently.
      await writeJson(cwd, capturePath, {
        ...expectedBinding,
        baseRefOid: "a".repeat(40),
      });
      await writeFile(path.join(cwd, unrelatedPath), "preserve\n");
      const stable = JSON.stringify({
        number: 390,
        baseRefOid: baseSha,
        headRefOid: headSha,
      });
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, [
        stable,
        stable,
      ]);

      await expect(run.result).resolves.toMatchObject({ stderr: "" });
      await expect(readFile(run.bindingCount, "utf8")).resolves.toBe("2\n");
      const materialized = await readFile(run.materializeCalls, "utf8");
      expect(materialized.trim().split("\n")).toHaveLength(1);
      await expect(
        readFile(path.join(cwd, unrelatedPath), "utf8"),
      ).resolves.toBe("preserve\n");
      expect(
        JSON.parse(await readFile(path.join(cwd, capturePath), "utf8")),
      ).toMatchObject(expectedBinding);
      expect(await readdir(path.join(cwd, ".ephemeral"))).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^provider-scope-capture\./u),
        ]),
      );
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("preserves malformed canonical JSON without refetching or deleting it", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    const malformed = "{ not JSON\n";
    try {
      await writeFile(path.join(cwd, capturePath), malformed);
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, []);

      await expect(run.result).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining(
          `preserved provider scope capture ${capturePath}`,
        ),
      });
      await expect(run.result).rejects.toMatchObject({
        stderr: expect.stringContaining(
          `remove only ${capturePath} and rerun Phase 1/binding.`,
        ),
      });
      await expect(readFile(path.join(cwd, capturePath), "utf8")).resolves.toBe(
        malformed,
      );
      await expect(readFile(run.bindingCount, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        readFile(run.materializeCalls, "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("preserves a canonical capture when its classifier read fails without refetching", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    try {
      await writeJson(cwd, capturePath, {
        provider: "github",
        repository: "owner/repo",
        pr_number: 390,
        baseRefOid: baseSha,
        headRefOid: headSha,
      });
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, [], {
        failClassifierRead: true,
      });

      await expect(run.result).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining(
          `preserved provider scope capture ${capturePath}`,
        ),
      });
      await expect(run.result).rejects.toMatchObject({
        stderr: expect.stringContaining(
          `remove only ${capturePath} and rerun Phase 1/binding.`,
        ),
      });
      await expect(readFile(path.join(cwd, capturePath), "utf8")).resolves.toBe(
        JSON.stringify(
          {
            provider: "github",
            repository: "owner/repo",
            pr_number: 390,
            baseRefOid: baseSha,
            headRefOid: headSha,
          },
          null,
          2,
        ),
      );
      await expect(readFile(run.bindingCount, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        readFile(run.materializeCalls, "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("reuses a valid canonical capture without invoking the materializer", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    try {
      await writeJson(cwd, capturePath, {
        provider: "github",
        repository: "owner/repo",
        pr_number: 390,
        baseRefOid: baseSha,
        headRefOid: headSha,
      });
      const original = await readFile(path.join(cwd, capturePath), "utf8");
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, [], {
        materializer: "fail",
      });

      await expect(run.result).resolves.toMatchObject({ stderr: "" });
      await expect(readFile(path.join(cwd, capturePath), "utf8")).resolves.toBe(
        original,
      );
      await expect(
        readFile(run.materializeCalls, "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });
});

describe("provider-scope capture materializer guards", () => {
  it.each([
    { name: "wrong scratch leaf", temp: "wrong.json", mutate: async () => {} },
    {
      name: "pre-existing temp",
      temp: "capture.json",
      mutate: async (scratch: string) =>
        writeFile(path.join(scratch, "capture.json"), "old\n"),
    },
  ])("refuses $name before canonical publication", async ({ temp, mutate }) => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await mkdir(scratch);
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      await mutate(scratch);
      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, temp),
          inputs,
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "provider capture temp file is invalid",
        ),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it.each([
    {
      name: "an outside scratch directory",
      scratchPath: (cwd: string, root: string) =>
        path.join(root, "provider-scope-capture.outside"),
      createScratch: async (cwd: string, root: string) =>
        mkdir(path.join(root, "provider-scope-capture.outside")),
    },
    {
      name: "a traversal scratch directory",
      scratchPath: () => ".ephemeral/../outside",
      createScratch: async (cwd: string) => mkdir(path.join(cwd, "outside")),
    },
  ])(
    "refuses $name without publishing or writing outside .ephemeral",
    async ({ scratchPath, createScratch }) => {
      const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-pr-provider-"),
      );
      const scratch = scratchPath(cwd, root);
      const capturePath = path.join(
        cwd,
        `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
      );
      try {
        await createScratch(cwd, root);
        const physicalScratch = path.resolve(cwd, scratch);
        const inputs = await writeRawGithubCaptureInputs(
          physicalScratch,
          baseSha,
          headSha,
        );
        const originalPr = await readFile(inputs.prPath, "utf8");

        await expect(
          runCaptureMaterializer(
            cwd,
            capturePath,
            `${scratch}/capture.json`,
            scratch.startsWith(".")
              ? {
                  prPath: `${scratch}/pr.json`,
                  filesPath: `${scratch}/files.json`,
                  diffPath: `${scratch}/full.diff`,
                }
              : inputs,
            headSha,
          ),
        ).rejects.toMatchObject({
          stderr: expect.stringContaining(
            "provider capture scratch directory is invalid",
          ),
        });
        await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(readFile(inputs.prPath, "utf8")).resolves.toBe(originalPr);
        await expect(
          readFile(path.join(physicalScratch, "capture.json"), "utf8"),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await cleanupTempDir(cwd);
        await cleanupTempDir(root);
      }
    },
  );

  it("refuses a symlinked provider scratch parent without publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(cwd, ".ephemeral", "provider-scope-capture.link");
    const realScratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.real",
    );
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await mkdir(realScratch);
      await symlink(realScratch, scratch);
      const inputs = await writeRawGithubCaptureInputs(
        realScratch,
        baseSha,
        headSha,
      );
      const originalFiles = await readFile(inputs.filesPath, "utf8");

      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          {
            prPath: path.join(scratch, "pr.json"),
            filesPath: path.join(scratch, "files.json"),
            diffPath: path.join(scratch, "full.diff"),
          },
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "provider capture scratch directory is invalid",
        ),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(inputs.filesPath, "utf8")).resolves.toBe(
        originalFiles,
      );
      await expect(
        readFile(path.join(realScratch, "capture.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("refuses a symlinked raw PR input before canonical publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await mkdir(scratch);
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      const target = path.join(scratch, "pr-target.json");
      const originalPr = await readFile(inputs.prPath, "utf8");
      await writeFile(target, originalPr);
      await rm(inputs.prPath);
      await symlink(target, inputs.prPath);

      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          inputs,
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("provider capture PR file is invalid"),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(target, "utf8")).resolves.toBe(originalPr);
      await expect(
        readFile(path.join(scratch, "capture.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("refuses a noncanonical raw PR leaf before canonical publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await mkdir(scratch);
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      const wrongPr = path.join(scratch, "wrong-pr.json");
      const originalPr = await readFile(inputs.prPath, "utf8");
      await writeFile(wrongPr, originalPr);

      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          { ...inputs, prPath: wrongPr },
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("provider capture PR file is invalid"),
      });
      await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(wrongPr, "utf8")).resolves.toBe(originalPr);
      await expect(
        readFile(path.join(scratch, "capture.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("refuses a symlinked .ephemeral directory without publication", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const scratch = path.join(root, "scratch");
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    try {
      await rm(path.join(cwd, ".ephemeral"), { recursive: true });
      await symlink(root, path.join(cwd, ".ephemeral"));
      await mkdir(scratch);
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          inputs,
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          ".ephemeral must be a directory, not a symlink",
        ),
      });
      await expect(
        readFile(path.join(root, path.basename(capturePath)), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("refuses an existing canonical capture target without overwriting it", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const scratch = path.join(
      cwd,
      ".ephemeral",
      "provider-scope-capture.fixture",
    );
    const capturePath = path.join(
      cwd,
      `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
    );
    const original = "retain this exact capture\n";
    try {
      await mkdir(scratch);
      await writeFile(capturePath, original);
      const inputs = await writeRawGithubCaptureInputs(
        scratch,
        baseSha,
        headSha,
      );
      await expect(
        runCaptureMaterializer(
          cwd,
          capturePath,
          path.join(scratch, "capture.json"),
          inputs,
          headSha,
        ),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "provider scope capture target already exists",
        ),
      });
      await expect(readFile(capturePath, "utf8")).resolves.toBe(original);
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it.each([
    {
      name: "PR JSON",
      corrupt: async ({ prPath }: { prPath: string }) =>
        writeFile(prPath, "not JSON\n"),
      stderr: "provider capture PR JSON validation failed",
    },
    {
      name: "files JSON",
      corrupt: async ({ filesPath }: { filesPath: string }) =>
        writeFile(filesPath, '{"not":"pages"}\n'),
      stderr: "provider capture files JSON validation failed",
    },
    {
      name: "diff input",
      corrupt: async ({ diffPath }: { diffPath: string }) => {
        await rm(diffPath);
        await mkdir(diffPath);
      },
      stderr: "provider capture diff file is invalid",
    },
  ])(
    "rejects malformed raw $name before canonical publication",
    async ({ corrupt, stderr }) => {
      const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
      const scratch = path.join(
        cwd,
        ".ephemeral",
        "provider-scope-capture.fixture",
      );
      const capturePath = path.join(
        cwd,
        `.ephemeral/topic-${headSha}-provider-scope-capture.json`,
      );
      try {
        await mkdir(scratch);
        const inputs = await writeRawGithubCaptureInputs(
          scratch,
          baseSha,
          headSha,
        );
        await corrupt(inputs);
        await expect(
          runCaptureMaterializer(
            cwd,
            capturePath,
            path.join(scratch, "capture.json"),
            inputs,
            headSha,
          ),
        ).rejects.toMatchObject({ stderr: expect.stringContaining(stderr) });
        await expect(readFile(capturePath, "utf8")).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        await cleanupTempDir(cwd);
      }
    },
  );
});

describe("documented provider-scope capture cleanup", () => {
  it("fails closed and retains its RETURN cleanup trap when exact cleanup fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-cleanup-"));
    const stubBin = path.join(root, "bin");
    const captureTmp = path.join(root, "provider-scope-capture.fixture");
    const cleanupCount = path.join(root, "cleanup-count");
    const cleanupCalls = path.join(root, "cleanup-calls");
    const dispatchMarker = path.join(root, "producer-dispatched");
    try {
      await mkdir(stubBin);
      await mkdir(captureTmp);
      await writeFile(path.join(captureTmp, "capture.json"), "complete");
      const stubHelper = path.join(stubBin, "artifact-helper");
      await writeFile(
        stubHelper,
        [
          "#!/usr/bin/env bash",
          "set -eu",
          'count=0; [ ! -f "$CLEANUP_COUNT" ] || count="$(cat "$CLEANUP_COUNT")"',
          'count="$((count + 1))"; printf "%s\\n" "$count" > "$CLEANUP_COUNT"',
          'printf "%s\\n" "$*" >> "$CLEANUP_CALLS"',
          '[ "$count" -eq 1 ] && exit 1',
          'exec /bin/rm -rf "$2"',
          "",
        ].join("\n"),
      );
      await chmod(stubHelper, 0o755);

      await expect(
        execFileAsync(
          "bash",
          ["-c", CAPTURE_CLEANUP_SEQUENCE, "bash", captureTmp],
          {
            env: {
              ...process.env,
              PR_REVIEW_ARTIFACT_HELPER: stubHelper,
              CAPTURE_TMP: captureTmp,
              CLEANUP_COUNT: cleanupCount,
              CLEANUP_CALLS: cleanupCalls,
              PRODUCER_DISPATCH_MARKER: dispatchMarker,
            },
          },
        ),
      ).rejects.toMatchObject({ code: 1 });
      await expect(readFile(cleanupCount, "utf8")).resolves.toBe("2\n");
      await expect(readFile(cleanupCalls, "utf8")).resolves.toBe(
        `remove-provider-scope-scratch ${captureTmp}\nremove-provider-scope-scratch ${captureTmp}\n`,
      );
      await expect(readFile(captureTmp, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(readFile(dispatchMarker, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(root);
    }
  });
});

async function copyInstalledPrAdapter(root: string) {
  const script = path.join(root, "pr-review/scripts/prior-thread-artifacts.sh");
  await mkdir(path.dirname(script), { recursive: true });
  await copyFile(helperScript, script);
  await chmod(script, 0o755);
  return script;
}

describe.skipIf(!jqAvailable)("pr-review prior-thread adapter", () => {
  it.each([
    { name: "empty output", output: "" },
    {
      name: "missing required newline",
      output:
        '{"command_group":"pr-review-provider-scope-evidence","major_version":1}',
    },
    {
      name: "extra blank output",
      output:
        '{"command_group":"pr-review-provider-scope-evidence","major_version":1}\\n\\n',
    },
    {
      name: "extra text output",
      output:
        '{"command_group":"pr-review-provider-scope-evidence","major_version":1}\\nextra\\n',
    },
    {
      name: "wrong descriptor",
      output: '{"command_group":"wrong","major_version":1}\\n',
    },
    { name: "malformed output", output: "not JSON\\n" },
    {
      name: "unknown major",
      output:
        '{"command_group":"pr-review-provider-scope-evidence","major_version":2}\\n',
    },
    {
      name: "nonzero output",
      output: "",
      exit: "7",
      stderr: "runtime contract check failed",
    },
  ])(
    "rejects runtime compatibility $name before producer dispatch",
    async ({ output, exit, stderr }) => {
      const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-pr-runtime-"),
      );
      const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
      const marker = path.join(root, "dispatch");
      try {
        await writeJson(
          cwd,
          capturePath,
          providerScopeCapture(baseSha, headSha),
        );
        await writeMarkerRuntime(root);
        await expect(
          runHelper(cwd, helperScript, "write-provider-scope-evidence", {
            HEAD_SHA: headSha,
            PROVIDER_SCOPE_CAPTURE_FILE: capturePath,
            DEVCANON_RUNTIME_DIR: root,
            RUNTIME_CONTRACT_OUTPUT: output,
            RUNTIME_CONTRACT_EXIT: exit ?? "0",
            RUNTIME_DISPATCH_MARKER: marker,
          }),
        ).rejects.toMatchObject({
          stderr: expect.stringContaining(
            stderr ?? "runtime contract is incompatible",
          ),
        });
        await expect(readFile(marker, "utf8")).rejects.toMatchObject({
          code: "ENOENT",
        });
        await expect(
          readFile(path.join(cwd, capturePath), "utf8"),
        ).resolves.toContain("provider-scope-capture/v1");
      } finally {
        await cleanupTempDir(cwd);
        await cleanupTempDir(root);
      }
    },
  );

  it("produces provider scope evidence through the compatible distinct runtime route", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
    try {
      await writeJson(cwd, capturePath, providerScopeCapture(baseSha, headSha));
      await expect(
        runHelper(cwd, helperScript, "write-provider-scope-evidence", {
          HEAD_SHA: headSha,
          PROVIDER_SCOPE_CAPTURE_FILE: capturePath,
        }),
      ).resolves.toMatchObject({
        stdout: `${providerScopePath(headSha)}\n`,
        stderr: "",
      });
      await expect(
        readFile(path.join(cwd, capturePath), "utf8"),
      ).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("uses the runtime ASCII branch slug for a Unicode provider capture path", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-provider-"));
    const capturePath = `.ephemeral/feat--${headSha}-provider-scope-capture.json`;
    const evidencePath = `.ephemeral/feat--${headSha}-provider-scope-evidence.json`;
    try {
      captureGitFixtures.set(cwd, { root: cwd, branch: "feat/한글" });
      await writeJson(cwd, capturePath, providerScopeCapture(baseSha, headSha));
      const run = await runDocumentedProviderFetch(cwd, baseSha, root, []);
      await expect(run.result).resolves.toMatchObject({ stderr: "" });
      await expect(readFile(run.captureUsed, "utf8")).resolves.toBe(
        `${capturePath}\n`,
      );
      await expect(readFile(run.bindingCount, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        runHelper(cwd, helperScript, "prepare-provider-scope-evidence-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({ stdout: `${evidencePath}\n` });
      await expect(
        runHelper(cwd, helperScript, "write-provider-scope-evidence", {
          HEAD_SHA: headSha,
          PROVIDER_SCOPE_CAPTURE_FILE: capturePath,
        }),
      ).resolves.toMatchObject({ stdout: `${evidencePath}\n`, stderr: "" });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it.each([{ name: "copied" }, { name: "symlinked" }])(
    "resolves a $name installed sibling runtime for provider production",
    async ({ name }) => {
      const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
      const root = await mkdtemp(
        path.join(os.tmpdir(), "devcanon-pr-installed-"),
      );
      const capturePath = `.ephemeral/topic-${headSha}-provider-scope-capture.json`;
      const marker = path.join(root, "dispatch");
      try {
        const script = await copyInstalledPrAdapter(root);
        const runtimeSource = await mkdtemp(
          path.join(os.tmpdir(), "devcanon-runtime-source-"),
        );
        await writeMarkerRuntime(runtimeSource);
        if (name === "symlinked") {
          await symlink(runtimeSource, path.join(root, "devcanon-runtime"));
        } else {
          await writeMarkerRuntime(path.join(root, "devcanon-runtime"));
        }
        await writeJson(
          cwd,
          capturePath,
          providerScopeCapture(baseSha, headSha),
        );
        await expect(
          runHelper(cwd, script, "write-provider-scope-evidence", {
            HEAD_SHA: headSha,
            PROVIDER_SCOPE_CAPTURE_FILE: capturePath,
            RUNTIME_CONTRACT_OUTPUT:
              '{"command_group":"pr-review-provider-scope-evidence","major_version":1}\\n',
            RUNTIME_DISPATCH_MARKER: marker,
          }),
        ).resolves.toMatchObject({
          stdout: ".ephemeral/runtime-provider-scope-evidence.json\n",
        });
        await expect(readFile(marker, "utf8")).resolves.toBe("");
        await cleanupTempDir(runtimeSource);
      } finally {
        await cleanupTempDir(cwd);
        await cleanupTempDir(root);
      }
    },
  );

  it("preserves prepare and validate commands in the source skill layout", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    try {
      const decisionPath = scopePath(headSha);
      const threadsPath = priorThreadsPath(headSha);
      await writeInitialScope(cwd, baseSha, headSha);

      await expect(
        runHelper(cwd, helperScript, "prepare-prior-threads-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({ stdout: `${threadsPath}\n` });
      await expect(
        runHelper(cwd, helperScript, "prepare-scope-decision-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({ stdout: `${decisionPath}\n` });
      await expect(
        runHelper(cwd, helperScript, "prepare-provider-scope-evidence-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({
        stdout: `${providerScopePath(headSha)}\n`,
      });
      await expect(
        runHelper(cwd, helperScript, "validate-scope-decision", {
          HEAD_SHA: headSha,
          BASE_REF: baseSha,
          SCOPE_DECISION_FILE: decisionPath,
          PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
        }),
      ).resolves.toMatchObject({ stdout: "" });
      await writeJson(cwd, threadsPath, priorThreadsEnvelope(headSha));
      await expect(
        runHelper(cwd, helperScript, "validate-prior-threads", {
          HEAD_SHA: headSha,
          PRIOR_THREADS_FILE: threadsPath,
        }),
      ).resolves.toMatchObject({ stdout: "" });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("runs the documented body-only prior-review example through the adapter", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    try {
      const usage = await readFile(
        path.join(
          process.cwd(),
          "skills/pr-review/references/prior-thread-artifacts-usage.md",
        ),
        "utf8",
      );
      const example = usage.match(
        /## Prior-thread construction[\s\S]*?```sh\n(node --input-type=module[\s\S]*?\n)```/,
      )?.[1];
      expect(example).toBeDefined();
      const { stdout } = await runHelper(
        cwd,
        helperScript,
        "prepare-prior-threads-write",
        { HEAD_SHA: headSha },
      );
      const threadsPath = stdout.trim();
      expect(threadsPath).toBe(priorThreadsPath(headSha));
      await execFileAsync("sh", ["-c", example as string], {
        cwd,
        env: {
          ...process.env,
          HEAD_SHA: headSha,
          PR_NUMBER: "390",
          PRIOR_THREADS_FILE: threadsPath,
        },
      });
      expect(
        JSON.parse(await readFile(path.join(cwd, threadsPath), "utf8")),
      ).toEqual({
        schema: "pr-review/prior-threads/v1",
        provider: "github",
        pr_number: 390,
        head_sha: headSha,
        threads: [],
        dropped: [],
      });
      await expect(
        runHelper(cwd, helperScript, "validate-prior-threads", {
          HEAD_SHA: headSha,
          PRIOR_THREADS_FILE: threadsPath,
        }),
      ).resolves.toMatchObject({ stdout: "" });
      await writeJson(cwd, threadsPath, []);
      await expect(
        runHelper(cwd, helperScript, "validate-prior-threads", {
          HEAD_SHA: headSha,
          PRIOR_THREADS_FILE: threadsPath,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("prior-thread shape validation failed"),
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("runs the installed scope construction example through the real PR validator", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    try {
      await writeInitialScope(cwd, baseSha, headSha);
      const decisionPath = scopePath(headSha);
      const valid = JSON.parse(
        await readFile(path.join(cwd, decisionPath), "utf8"),
      );
      const { schema: _schema, surface: _surface, ...initialFacts } = valid;
      const usage = await readFile(
        path.join(
          process.cwd(),
          "skills/pr-review/references/prior-thread-artifacts-usage.md",
        ),
        "utf8",
      );
      const example = usage.match(
        /## Scope-decision construction[\s\S]*?```sh\n(node --input-type=module[\s\S]*?\n)```/,
      )?.[1];
      expect(example).toBeDefined();
      const factsPath = ".ephemeral/verified-scope-facts.json";
      const prepare = await runHelper(
        cwd,
        helperScript,
        "prepare-scope-decision-write",
        { HEAD_SHA: headSha },
      );
      expect(prepare.stdout).toBe(`${decisionPath}\n`);
      const validate = () =>
        runHelper(cwd, helperScript, "validate-scope-decision", {
          HEAD_SHA: headSha,
          BASE_REF: baseSha,
          SCOPE_DECISION_FILE: decisionPath,
          PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
        });
      const construct = async (facts: Record<string, unknown>) => {
        await writeJson(cwd, factsPath, facts);
        await execFileAsync("sh", ["-c", example as string], {
          cwd,
          env: {
            ...process.env,
            SCOPE_VERIFIED_FACTS_FILE: factsPath,
            SCOPE_DECISION_FILE: decisionPath,
          },
        });
      };

      await construct(initialFacts);
      await expect(validate()).resolves.toMatchObject({ stdout: "" });
      const followupFacts = {
        ...initialFacts,
        mode: "follow-up",
        last_reviewed_sha: baseSha,
        selected_range: `${baseSha}..HEAD`,
        candidate_narrow_range: `${baseSha}..HEAD`,
        is_followup_narrow: true,
        escalation_reasons: [],
        mechanical_facts: {
          changed_file_count: 1,
          followup_sha_usable: true,
          mechanical_escalate_full: false,
          mechanical_escalation_reason: "",
        },
      };
      await construct(followupFacts);
      await expect(validate()).resolves.toMatchObject({ stdout: "" });

      // An unusable historical comparison preserves the full relevant range;
      // the wrapper never turns missing coverage into a narrow follow-up.
      const unusableFacts = {
        ...followupFacts,
        last_reviewed_sha: "f".repeat(40),
        selected_range: initialFacts.full_range,
        candidate_narrow_range: initialFacts.full_range,
        is_followup_narrow: false,
        escalation_reasons: ["last-reviewed-unusable"],
        mechanical_facts: {
          changed_file_count: 1,
          followup_sha_usable: false,
          mechanical_escalate_full: true,
          mechanical_escalation_reason: "last-reviewed-unusable",
        },
      };
      await construct(unusableFacts);
      await expect(validate()).resolves.toMatchObject({ stdout: "" });
      await construct({ ...unusableFacts, is_followup_narrow: true });
      await expect(validate()).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "narrow scope requires usable follow-up sha",
        ),
      });
      for (const [changes, diagnostic] of [
        [
          { scope_reason_codes: ["private"], candidate_narrow_range: null },
          "scope_reason_codes is not allowed for pr-review",
        ],
        [
          {
            artifacts: {
              ...initialFacts.artifacts,
              provider_scope_evidence_sha256: "0".repeat(64),
            },
          },
          "provider scope evidence digest mismatch",
        ],
      ] as const) {
        await writeJson(cwd, decisionPath, { ...valid, ...changes });
        await expect(validate()).rejects.toMatchObject({
          stderr: expect.stringContaining(diagnostic),
        });
      }
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("guards provider evidence write targets before producer output", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    try {
      const evidencePath = providerScopePath(headSha);

      await expect(
        runHelper(cwd, helperScript, "prepare-provider-scope-evidence-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({ stdout: `${evidencePath}\n` });

      await writeFile(path.join(cwd, evidencePath), "existing\n");
      await expect(
        runHelper(cwd, helperScript, "prepare-provider-scope-evidence-write", {
          HEAD_SHA: headSha,
        }),
      ).resolves.toMatchObject({ stdout: `${evidencePath}\n` });

      await rm(path.join(cwd, evidencePath));
      await mkdir(path.join(cwd, evidencePath), { recursive: true });
      await expect(
        runHelper(cwd, helperScript, "prepare-provider-scope-evidence-write", {
          HEAD_SHA: headSha,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "provider scope evidence path is a directory",
        ),
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("uses an explicit support-validator override and forwards PR scope policy flags", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    const temp = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-marker-"));
    try {
      const markerArgs = path.join(temp, "args.txt");
      const validator = await writeMarkerValidator(temp, "override-validator");

      await expect(
        runHelper(cwd, helperScript, "validate-scope-decision", {
          HEAD_SHA: headSha,
          BASE_REF: baseSha,
          SCOPE_DECISION_FILE: scopePath(headSha),
          PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
          PLAY_VALIDATE_REVIEW_ARTIFACTS_SCRIPT: validator,
          MARKER_ARGS_FILE: markerArgs,
        }),
      ).resolves.toMatchObject({ stdout: "override-validator\n" });
      const args = await readFile(markerArgs, "utf8");
      expect(args).toContain("validate-scope-decision");
      expect(args).toContain("pr-review/scope-decision/v1");
      expect(args).toContain("--base-ref");
      expect(args).toContain(baseSha);
      expect(args).toContain("--provider-scope-evidence-file");
      expect(args).toContain(providerScopePath(headSha));
      expect(args).toContain("--governed-path-pattern");
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(temp);
    }
  });

  it("resolves an installed-style sibling support validator", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(
      path.join(os.tmpdir(), "devcanon-pr-installed-"),
    );
    try {
      const script = await copyInstalledPrAdapter(root);
      await writeMarkerValidator(root, "installed-validator");

      await expect(
        runHelper(cwd, script, "validate-prior-threads", {
          HEAD_SHA: headSha,
          PRIOR_THREADS_FILE: priorThreadsPath(headSha),
        }),
      ).resolves.toMatchObject({ stdout: "installed-validator\n" });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("fails before invoking an override validator when BASE_REF is missing", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    const temp = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-marker-"));
    try {
      const markerArgs = path.join(temp, "args.txt");
      const validator = await writeMarkerValidator(temp, "override-validator");

      await expect(
        runHelper(cwd, helperScript, "validate-scope-decision", {
          HEAD_SHA: headSha,
          SCOPE_DECISION_FILE: scopePath(headSha),
          PLAY_VALIDATE_REVIEW_ARTIFACTS_SCRIPT: validator,
          MARKER_ARGS_FILE: markerArgs,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining("BASE_REF is required"),
      });
      await expect(readFile(markerArgs, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(temp);
    }
  });

  it("rejects a self-consistent scope artifact with the wrong full-range base", async () => {
    const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
    try {
      const wrongBaseSha = "3".repeat(40);
      const decisionPath = scopePath(headSha);
      await writeInitialScope(cwd, baseSha, headSha, {
        full_range: `${wrongBaseSha}..${headSha}`,
        selected_range: `${wrongBaseSha}..${headSha}`,
        candidate_narrow_range: `${wrongBaseSha}..${headSha}`,
      });

      await expect(
        runHelper(cwd, helperScript, "validate-scope-decision", {
          HEAD_SHA: headSha,
          BASE_REF: baseSha,
          SCOPE_DECISION_FILE: decisionPath,
          PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "full range must use provider PR diff base",
        ),
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });

  it("fails loud when the support validator is unavailable", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    const root = await mkdtemp(path.join(os.tmpdir(), "devcanon-pr-missing-"));
    try {
      const script = await copyInstalledPrAdapter(root);
      await expect(
        runHelper(cwd, script, "validate-scope-decision", {
          HEAD_SHA: headSha,
          BASE_REF: "HEAD^",
          SCOPE_DECISION_FILE: scopePath(headSha),
          PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "play-validate-review-artifacts validator missing",
        ),
      });
    } finally {
      await cleanupTempDir(cwd);
      await cleanupTempDir(root);
    }
  });

  it("surfaces delegated support-validator failures", async () => {
    const { cwd, headSha } = await makeCaptureWorkspace();
    try {
      const threadsPath = priorThreadsPath(headSha);
      await writeJson(
        cwd,
        threadsPath,
        priorThreadsEnvelope(headSha, {
          threads: [
            {
              ...priorThreadsEnvelope(headSha).threads[0],
              comments: [
                {
                  author: "reviewer",
                  created_at: "2026-13-01T00:00:00Z",
                  updated_at: "2026-01-01T00:00:01Z",
                  body: "Bad timestamp.",
                  is_bot: false,
                  minimized_reason: null,
                },
              ],
            },
          ],
        }),
      );

      await expect(
        runHelper(cwd, helperScript, "validate-prior-threads", {
          HEAD_SHA: headSha,
          PRIOR_THREADS_FILE: threadsPath,
        }),
      ).rejects.toMatchObject({
        stderr: expect.stringContaining(
          "prior-thread timestamp validation failed",
        ),
      });
    } finally {
      await cleanupTempDir(cwd);
    }
  });
});

async function makePreparationRecoveryFixture(
  fourFileFamily = false,
  originalProduction = false,
) {
  const { cwd, baseSha, headSha } = await makeCaptureWorkspace();
  try {
    const worktree = path.join(cwd, ".worktrees", "pr-390-review");
    captureGitFixtures.set(cwd, { root: cwd, worktree });
    captureGitFixtures.set(worktree, { root: cwd, worktree });
    await mkdir(path.join(worktree, ".ephemeral"), { recursive: true });
    await mkdir(path.join(cwd, ".git/worktrees/pr-390-review"), {
      recursive: true,
    });
    await writeFile(path.join(worktree, "README.md"), "baseline\n");
    await writeInitialScope(worktree, baseSha, headSha);
    const scopeFile = scopePath(headSha);
    const validScope = JSON.parse(
      await readFile(path.join(worktree, scopeFile), "utf8"),
    );
    if (fourFileFamily)
      validScope.semantic_decision.notes =
        "Verified full selection covers the provider-bound changes.";
    const dirs: string[] = [
      ".ephemeral/provider-scope-capture.checked",
      ".ephemeral/provider-scope-capture.hints",
    ];
    const originalRecords: { file: string; sha256: string }[] = [];
    if (originalProduction) {
      for (const index of [0, 1]) {
        const record = path.join(
          await realpath(cwd),
          `.ephemeral/producer-${index}.json`,
        );
        const allocated = await runHelper(
          worktree,
          helperScript,
          "allocate-original",
          { REPOSITORY: "owner/repo", PR_NUMBER: "390" },
          ["--record-file", record],
        );
        dirs[index] = allocated.stdout.trim();
        originalRecords.push({ file: record, sha256: "" });
      }
    }
    const failures = [
      {
        ...validScope,
        semantic_decision: {
          ...validScope.semantic_decision,
          checked: false,
          notes: fourFileFamily
            ? "Initial review makes narrow follow-up selection inapplicable."
            : validScope.semantic_decision.notes,
        },
        language_hints: ["typescript"],
      },
      { ...validScope, language_hints: ["typescript"] },
    ];
    const diagnostics: string[] = [];
    for (const [index, candidate] of failures.entries()) {
      const diagnostic =
        index === 0
          ? "semantic decision must be checked"
          : "language hints do not match selected range";
      let stderr = `${diagnostic}\n`;
      if (originalProduction) {
        await writeJson(worktree, scopeFile, candidate);
        try {
          await runHelper(worktree, helperScript, "validate-scope-decision", {
            PR_NUMBER: "390",
            REPOSITORY: "owner/repo",
            HEAD_SHA: headSha,
            BASE_REF: baseSha,
            SCOPE_DECISION_FILE: scopeFile,
            PROVIDER_SCOPE_EVIDENCE_FILE: providerScopePath(headSha),
          });
          throw new Error("Expected producer scope validation to fail");
        } catch (error) {
          stderr = (error as { stderr?: string }).stderr ?? "";
        }
        expect(stderr).toContain(diagnostic);
      }
      diagnostics.push(stderr);
      const directory = fourFileFamily ? dirs[0] : (dirs[index] as string);
      const candidateFile =
        fourFileFamily && index === 1
          ? "second-failed-scope.json"
          : "failed-scope.json";
      const diagnosticsFile =
        fourFileFamily && index === 1
          ? "second-validator.stderr"
          : "validator.stderr";
      await mkdir(path.join(worktree, directory), { recursive: true });
      await writeFile(
        path.join(worktree, directory, candidateFile),
        JSON.stringify(candidate, null, 2),
      );
      await writeFile(path.join(worktree, directory, diagnosticsFile), stderr);
    }
    if (originalProduction) {
      for (const reference of originalRecords) {
        await runHelper(
          worktree,
          helperScript,
          "seal-original",
          { REPOSITORY: "owner/repo", PR_NUMBER: "390" },
          ["--record-file", reference.file],
        );
        reference.sha256 = createHash("sha256")
          .update(await readFile(reference.file))
          .digest("hex");
      }
    }
    await writeJson(worktree, scopeFile, validScope);
    const handoffFile = `.ephemeral/pr-390-${headSha}-handoff.json`;
    await writeJson(worktree, handoffFile, {
      schema: "pr-review/handoff/v1",
      repository: "owner/repo",
      pr_number: 390,
      execution: { kind: "review-worktree", working_directory: worktree },
      base_ref: "main",
      head_ref: "topic",
      review_scope_base_ref: baseSha,
      active_diff_range: validScope.selected_range,
      full_pr_diff_range: validScope.full_range,
      review_head_sha: headSha,
      mode: "github-post",
      language_hints: ["ts"],
      follow_up: {
        state: "initial",
        last_reviewed_sha: null,
        is_followup_narrow: false,
      },
      artifacts: {
        scope_decision_file: scopeFile,
        prior_threads_file: null,
        ...validScope.artifacts,
      },
    });
    const leaseHelper = path.join(
      path.dirname(helperScript),
      "review-leases.sh",
    );
    const env = {
      REPOSITORY: "owner/repo",
      PR_NUMBER: "390",
      PRIMARY_REPOSITORY_ROOT: cwd,
      WORKTREE_PATH: worktree,
      BASE_REF: "main",
      HEAD_REF: "topic",
      HEAD_SHA: headSha,
      PR_REVIEW_DIR: path.dirname(path.dirname(helperScript)),
    };
    const { stdout } = await runRecovery(cwd, leaseHelper, "derive-path", env);
    const leaseFile = stdout.trim();
    const bound = { ...env, LEASE_FILE: leaseFile };
    await runRecovery(cwd, leaseHelper, "write", {
      ...bound,
      STATE: "created",
      UPDATED_AT: "2026-06-11T00:00:00Z",
    });
    await runRecovery(cwd, leaseHelper, "write", {
      ...bound,
      STATE: "failed",
      EXPECTED_STATE: "created",
      UPDATED_AT: "2026-06-11T00:01:00Z",
      FINISHED_AT: "2026-06-11T00:01:00Z",
      FAILURE_PHASE: "handoff-validation",
      FAILURE_REASON: "candidate validation refused",
      FAILURE_RECOVERABILITY: "recoverable",
    });
    const firstFailedBytes = await readFile(path.join(cwd, leaseFile), "utf8");
    await runRecovery(cwd, leaseHelper, "write", {
      ...bound,
      STATE: "failed",
      EXPECTED_STATE: "failed",
      UPDATED_AT: "2026-06-11T00:01:30Z",
      FINISHED_AT: "2026-06-11T00:01:30Z",
      FAILURE_PHASE: "handoff-validation",
      FAILURE_REASON: "second distinct candidate validation refused",
      FAILURE_RECOVERABILITY: "recoverable",
      ...(fourFileFamily
        ? {}
        : {
            HANDOFF_FILE: handoffFile,
            PREPARATION_FAILURE_DIRS: JSON.stringify([dirs[0]]),
          }),
    });
    const failedBytes = await readFile(path.join(cwd, leaseFile), "utf8");
    const recovery = {
      ...bound,
      STATE: "created",
      EXPECTED_STATE: "failed",
      HANDOFF_FILE: handoffFile,
      PREPARATION_FAILURE_DIRS: JSON.stringify([
        fourFileFamily ? dirs[0] : dirs[1],
      ]),
      UPDATED_AT: "2026-06-11T00:02:00Z",
    };
    return {
      cwd,
      baseSha,
      headSha,
      worktree,
      scopeFile,
      validScope,
      dirs,
      failures,
      diagnostics,
      handoffFile,
      leaseHelper,
      leaseFile,
      bound,
      firstFailedBytes,
      failedBytes,
      recovery,
      originalRecords,
    };
  } catch (error) {
    await cleanupTempDir(cwd);
    throw error;
  }
}

// These refusal families are serial: only setup is shared. Each command under
// test still invokes the real adapter, validator and runtime against a restored
// failed-preparation baseline, including exact retained diagnostics and leases.
function serialPreparationRecoveryFixture(fourFileFamily = false) {
  let fixture: Awaited<ReturnType<typeof makePreparationRecoveryFixture>>;
  let primaryArtifacts: Awaited<ReturnType<typeof artifactSnapshot>>;
  let worktreeArtifacts: Awaited<ReturnType<typeof artifactSnapshot>>;
  let readme: Buffer;

  async function artifactSnapshot(directory: string) {
    const files: Record<string, Buffer> = {};
    const directories: string[] = [];
    async function visit(relative: string) {
      const entries = await readdir(path.join(directory, relative), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) {
          directories.push(name);
          await visit(name);
        } else {
          expect(entry.isFile(), name).toBe(true);
          files[name] = await readFile(path.join(directory, name));
        }
      }
    }
    await visit("");
    return { directories: directories.sort(), files };
  }

  async function restoreArtifacts(
    directory: string,
    snapshot: Awaited<ReturnType<typeof artifactSnapshot>>,
  ) {
    // Removing the whole tree also removes extra entries and symlinks without
    // following them, and recreates any missing candidate/diagnostic files.
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory);
    for (const name of snapshot.directories)
      await mkdir(path.join(directory, name), { recursive: true });
    for (const [name, bytes] of Object.entries(snapshot.files))
      await writeFile(path.join(directory, name), bytes);
  }

  beforeAll(async () => {
    fixture = await makePreparationRecoveryFixture(fourFileFamily);
    primaryArtifacts = await artifactSnapshot(
      path.join(fixture.cwd, ".ephemeral"),
    );
    worktreeArtifacts = await artifactSnapshot(
      path.join(fixture.worktree, ".ephemeral"),
    );
    readme = await readFile(path.join(fixture.worktree, "README.md"));
  });
  afterEach(async () => {
    await restoreArtifacts(
      path.join(fixture.cwd, ".ephemeral"),
      primaryArtifacts,
    );
    await restoreArtifacts(
      path.join(fixture.worktree, ".ephemeral"),
      worktreeArtifacts,
    );
    await writeFile(path.join(fixture.worktree, "README.md"), readme);
  });
  afterAll(async () => {
    if (fixture) await cleanupTempDir(fixture.cwd);
  });
  return () => fixture;
}

describe("pre-handoff preparation recovery", () => {
  // These scenarios start several Bash, Git, and Node subprocesses per case.
  const custodyTimeout = process.platform === "win32" ? 120_000 : 60_000;
  const recoveryTimeout = process.platform === "win32" ? 90_000 : 30_000;
  describe.sequential("two-directory refusals", () => {
    const getFixture = serialPreparationRecoveryFixture();
    it.each([
      "stale-head",
      "missing-head",
      "identity",
      "phase",
      "accepted-handoff",
      "duplicate",
      "duplicate-candidate",
      "no-progress",
      "substantive",
      "extra-entry",
      "symlink",
      "dirty",
    ])(
      "preserves state and refuses %s recovery",
      async (fault) => {
        const fixture = getFixture();
        const {
          cwd,
          baseSha,
          headSha,
          worktree,
          scopeFile,
          validScope,
          dirs,
          failures,
          handoffFile,
          leaseHelper,
          leaseFile,
          failedBytes,
          recovery,
        } = fixture;
        const scratchFile = path.join(worktree, dirs[0], "failed-scope.json");
        const scratchBytes = await readFile(scratchFile, "utf8");
        let invocation = recovery;
        if (fault === "stale-head")
          invocation = { ...recovery, HEAD_SHA: baseSha };
        if (fault === "missing-head")
          invocation = { ...recovery, HEAD_SHA: "" };
        if (fault === "identity")
          invocation = { ...recovery, REPOSITORY: "other/repo" };
        if (fault === "phase" || fault === "accepted-handoff") {
          const lease = JSON.parse(failedBytes);
          if (fault === "phase") lease.failure.phase = "review";
          else lease.artifacts.handoff_file = handoffFile;
          await writeFile(path.join(cwd, leaseFile), JSON.stringify(lease));
        }
        if (fault === "duplicate")
          invocation = {
            ...recovery,
            PREPARATION_FAILURE_DIRS: JSON.stringify([dirs[0], dirs[0]]),
          };
        if (fault === "duplicate-candidate")
          await writeFile(
            path.join(worktree, dirs[1], "failed-scope.json"),
            scratchBytes,
          );
        if (fault === "no-progress")
          await writeFile(scratchFile, JSON.stringify(validScope));
        if (fault === "substantive")
          await writeFile(
            scratchFile,
            JSON.stringify({
              ...failures[0],
              selected_range: `${headSha}..${headSha}`,
            }),
          );
        if (fault === "extra-entry")
          await writeFile(path.join(worktree, dirs[0], "extra"), "unmanaged");
        if (fault === "symlink") {
          await rm(scratchFile);
          await symlink(path.join(worktree, scopeFile), scratchFile);
        }
        if (fault === "dirty")
          await writeFile(path.join(worktree, "README.md"), "dirty source\n");
        const before = await readFile(path.join(cwd, leaseFile), "utf8");
        await expect(
          runRecovery(cwd, leaseHelper, "write", invocation),
          fault,
        ).rejects.toMatchObject({ code: 1 });
        expect(await readFile(path.join(cwd, leaseFile), "utf8"), fault).toBe(
          before,
        );
        if (fault === "dirty") {
          const invalidDiscovery = JSON.parse(
            (await runRecovery(cwd, leaseHelper, "discover", invocation))
              .stdout,
          );
          expect(invalidDiscovery.resume, fault).toBeNull();
        }
      },
      30_000,
    );
  });
  it(
    "recovers two distinct scope failures with exact history and retained custody",
    async () => {
      const fixture = await makePreparationRecoveryFixture();
      const {
        cwd,
        worktree,
        dirs,
        failures,
        diagnostics,
        handoffFile,
        leaseHelper,
        leaseFile,
        bound,
        firstFailedBytes,
        failedBytes,
        recovery,
      } = fixture;
      try {
        const discovery = await runRecovery(
          cwd,
          leaseHelper,
          "discover",
          recovery,
        );
        expect(JSON.parse(discovery.stdout).disposition).toBe("resume");
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          failedBytes,
        );
        await runRecovery(cwd, leaseHelper, "write", recovery);
        const lease = JSON.parse(
          await readFile(path.join(cwd, leaseFile), "utf8"),
        );
        expect(lease).toMatchObject({
          state: "created",
          created_at: "2026-06-11T00:00:00Z",
          artifacts: { handoff_file: handoffFile, result_file: null },
          preparation_failures: dirs.map((directory) => ({ directory })),
        });
        const archives = (await readdir(path.join(cwd, ".ephemeral"))).filter(
          (name) => name.endsWith("-failed-archived-lease.json"),
        );
        expect(archives).toHaveLength(2);
        const archivedBytes = await Promise.all(
          archives.map((name) =>
            readFile(path.join(cwd, ".ephemeral", name), "utf8"),
          ),
        );
        expect(archivedBytes).toEqual(
          expect.arrayContaining([firstFailedBytes, failedBytes]),
        );
        for (const [index, directory] of dirs.entries()) {
          expect(
            await readFile(
              path.join(worktree, directory, "failed-scope.json"),
              "utf8",
            ),
          ).toBe(JSON.stringify(failures[index], null, 2));
          expect(
            await readFile(
              path.join(worktree, directory, "validator.stderr"),
              "utf8",
            ),
          ).toBe(diagnostics[index]);
        }
      } finally {
        await cleanupTempDir(cwd);
      }
    },
    custodyTimeout,
  );
  it.each(["current-receipt", "guarded-snapshot"] as const)(
    "releases the enrolled failure family through the existing %s adapter",
    async (mode) => {
      const fixture = await makePreparationRecoveryFixture(
        false,
        mode === "current-receipt",
      );
      const {
        cwd,
        worktree,
        leaseHelper,
        leaseFile,
        bound,
        recovery,
        originalRecords,
        headSha,
        dirs,
      } = fixture;
      try {
        await runRecovery(cwd, leaseHelper, "write", recovery);
        await runRecovery(cwd, leaseHelper, "write", {
          ...bound,
          STATE: "failed",
          EXPECTED_STATE: "created",
          UPDATED_AT: "2026-06-11T00:03:00Z",
          FINISHED_AT: "2026-06-11T00:03:00Z",
          FAILURE_PHASE: "review",
          FAILURE_REASON: "incomplete route",
          FAILURE_RECOVERABILITY: "recoverable",
        });
        await runRecovery(cwd, leaseHelper, "write", {
          ...bound,
          STATE: "aborted",
          EXPECTED_STATE: "failed",
          UPDATED_AT: "2026-06-11T00:04:00Z",
          FINISHED_AT: "2026-06-11T00:04:00Z",
          TERMINAL_REASON: "abandoned incomplete review",
        });
        expect(
          (await runRecovery(cwd, leaseHelper, "inspect-worktree", bound))
            .stdout,
        ).toContain("preparation-failure-history");
        const requestFile = path.join(
          await realpath(cwd),
          ".ephemeral/retirement-request.json",
        );
        await writeFile(
          requestFile,
          JSON.stringify({
            schema: "pr-review/attempt-retirement/v1",
            repository: "owner/repo",
            pr_number: 390,
            worktree_path: worktree,
            old_head: headSha,
            lease_file: leaseFile,
            original_records: originalRecords,
            authority_ref: "original-owner/current-cleanup",
            active_consumers: [],
            pending_effects: [],
            publication: { status: "not-required", references: [] },
          }),
        );
        if (mode === "guarded-snapshot") {
          const request = JSON.parse(await readFile(requestFile, "utf8"));
          Reflect.deleteProperty(request, "original_records");
          request.schema = "pr-review/provider-scope-cleanup/v1";
          request.expected_scratch = [];
          for (const resource of dirs) {
            const directory = path.join(worktree, resource);
            const stat = await lstat(directory, { bigint: true });
            const entries = [];
            for (const name of (await readdir(directory)).sort()) {
              const leaf = await lstat(path.join(directory, name), {
                bigint: true,
              });
              entries.push({
                name,
                ...encodeReviewFileIdentity(leaf),
                sha256: createHash("sha256")
                  .update(await readFile(path.join(directory, name)))
                  .digest("hex"),
              });
            }
            request.expected_scratch.push({
              resource,
              ...encodeReviewFileIdentity(stat),
              entries,
            });
          }
          await writeFile(requestFile, JSON.stringify(request));
        }
        const retired =
          mode === "current-receipt"
            ? await runHelper(cwd, leaseHelper, "retire-attempt", bound, [
                "--request-file",
                requestFile,
              ])
            : await runHelper(
                cwd,
                helperScript,
                "remove-provider-scope-scratch",
                bound,
                [dirs[0], "--expected-snapshot-file", requestFile],
              );
        expect(JSON.parse(retired.stdout)).toMatchObject({
          outcome: "retired",
        });
        const released = JSON.parse(
          await readFile(path.join(cwd, leaseFile), "utf8"),
        );
        expect(released.preparation_failures).toBeUndefined();
        expect(released.state).toBe("aborted");
        expect(released.artifacts.handoff_file).not.toBeNull();
        for (const directory of dirs)
          await expect(
            readdir(path.join(worktree, directory)),
          ).rejects.toMatchObject({ code: "ENOENT" });
        expect(
          (await runRecovery(cwd, leaseHelper, "inspect-worktree", bound))
            .stdout,
        ).toContain("CAN_REMOVE=yes");
      } finally {
        await cleanupTempDir(cwd);
      }
    },
    custodyTimeout,
  );
  it(
    "retains custody through incomplete review, terminal state and cleanup",
    async () => {
      const {
        cwd,
        worktree,
        dirs,
        diagnostics,
        leaseHelper,
        leaseFile,
        bound,
        recovery,
      } = await makePreparationRecoveryFixture();
      try {
        await runRecovery(cwd, leaseHelper, "write", recovery);
        const lease = JSON.parse(
          await readFile(path.join(cwd, leaseFile), "utf8"),
        );
        const recoveredBytes = await readFile(
          path.join(cwd, leaseFile),
          "utf8",
        );
        await writeFile(
          path.join(worktree, dirs[0], "validator.stderr"),
          "digest drift",
        );
        await expect(
          runRecovery(cwd, leaseHelper, "validate", bound),
        ).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining("digest mismatch"),
        });
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          recoveredBytes,
        );
        await writeFile(
          path.join(worktree, dirs[0], "validator.stderr"),
          diagnostics[0] as string,
        );
        await runRecovery(cwd, leaseHelper, "write", {
          ...bound,
          STATE: "failed",
          EXPECTED_STATE: "created",
          UPDATED_AT: "2026-06-11T00:03:00Z",
          FINISHED_AT: "2026-06-11T00:03:00Z",
          FAILURE_PHASE: "review",
          FAILURE_REASON: "semantic review not complete",
          FAILURE_RECOVERABILITY: "recoverable",
        });
        await expect(
          runRecovery(cwd, leaseHelper, "write", {
            ...bound,
            STATE: "reviewed",
            EXPECTED_STATE: "failed",
            UPDATED_AT: "2026-06-11T00:04:00Z",
          }),
        ).rejects.toMatchObject({ code: 1 });
        await runRecovery(cwd, leaseHelper, "write", {
          ...bound,
          STATE: "aborted",
          EXPECTED_STATE: "failed",
          UPDATED_AT: "2026-06-11T00:04:00Z",
          FINISHED_AT: "2026-06-11T00:04:00Z",
          TERMINAL_REASON: "user abandoned incomplete review",
        });
        const terminal = JSON.parse(
          await readFile(path.join(cwd, leaseFile), "utf8"),
        );
        await expect(
          runRecovery(cwd, leaseHelper, "write", {
            ...bound,
            STATE: "created",
            EXPECTED_STATE: "aborted",
            UPDATED_AT: "2026-06-11T00:05:00Z",
          }),
        ).rejects.toMatchObject({ code: 1 });
        const { HEAD_SHA: _head, ...withoutHead } = bound;
        const terminalDiscovery = JSON.parse(
          (await runRecovery(cwd, leaseHelper, "discover", withoutHead)).stdout,
        );
        expect(terminalDiscovery.active[0].classification).toBe("terminal");
        expect(terminal.preparation_failures).toEqual(
          lease.preparation_failures,
        );
        const cleanup = await runRecovery(
          cwd,
          leaseHelper,
          "cleanup-worktree",
          {
            ...bound,
            ALLOW_POLICY_OVERRIDE: "yes",
          },
        );
        expect(cleanup.stdout).toContain(
          "REFUSAL_REASON=preparation-failure-history",
        );
      } finally {
        await cleanupTempDir(cwd);
      }
    },
    custodyTimeout,
  );
  it.each(["absolute", "primary-root-relative"])(
    "binds the public lease adapter without optional directory or manifest exports (%s)",
    async (identity) => {
      const {
        cwd: fixtureRoot,
        leaseHelper,
        leaseFile,
        failedBytes,
        recovery,
      } = await makePreparationRecoveryFixture(true);
      const cwd = await realpath(fixtureRoot);
      try {
        const initiatingHelper =
          identity === "absolute"
            ? leaseHelper
            : path.relative(cwd, leaseHelper);
        const runPublicLease = (command: string) =>
          execFileAsync(
            "bash",
            [
              "-c",
              'unset PR_REVIEW_DIR PR_REVIEW_MANIFEST_HELPER_SCRIPT; exec bash "$1" "$2"',
              "public-lease",
              initiatingHelper,
              command,
            ],
            {
              cwd,
              env: { ...process.env, ...captureGitEnv(cwd), ...recovery },
              maxBuffer: 1024 * 1024,
            },
          );
        const discovery = JSON.parse((await runPublicLease("discover")).stdout);
        expect(discovery).toMatchObject({
          disposition: "resume",
          resume: {
            lease_file: leaseFile,
            worktree_path: recovery.WORKTREE_PATH,
          },
        });
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          failedBytes,
        );
        // The absolute case also covers the public mutation and validation
        // routes. The relative case proves launch-path resolution on discovery.
        if (identity === "absolute") {
          await runPublicLease("write");
          await runPublicLease("validate");
        } else {
          await runRecovery(cwd, leaseHelper, "write", recovery);
          await runRecovery(cwd, leaseHelper, "validate", recovery);
        }
        const lease = JSON.parse(
          await readFile(path.join(cwd, leaseFile), "utf8"),
        );
        expect(lease).toMatchObject({
          state: "created",
          artifacts: { handoff_file: recovery.HANDOFF_FILE, result_file: null },
        });
      } finally {
        await cleanupTempDir(cwd);
      }
    },
    recoveryTimeout,
  );

  it(
    "recovers the exact four-file legacy family with explanatory note evolution",
    async () => {
      const {
        cwd,
        worktree,
        dirs,
        leaseHelper,
        leaseFile,
        failedBytes,
        recovery,
        bound,
      } = await makePreparationRecoveryFixture(true);
      try {
        const files = [
          "failed-scope.json",
          "validator.stderr",
          "second-failed-scope.json",
          "second-validator.stderr",
        ];
        const bytes = await Promise.all(
          files.map((name) =>
            readFile(path.join(worktree, dirs[0], name), "utf8"),
          ),
        );
        const discovery = JSON.parse(
          (await runRecovery(cwd, leaseHelper, "discover", recovery)).stdout,
        );
        expect(discovery).toMatchObject({
          disposition: "resume",
          resume: { lease_file: leaseFile, worktree_path: worktree },
        });
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          failedBytes,
        );
        await runRecovery(cwd, leaseHelper, "write", recovery);
        const recoveredBytes = await readFile(
          path.join(cwd, leaseFile),
          "utf8",
        );
        const lease = JSON.parse(recoveredBytes);
        expect(lease).toMatchObject({
          state: "created",
          artifacts: { handoff_file: recovery.HANDOFF_FILE, result_file: null },
          preparation_failures: [
            {
              directory: dirs[0],
              scope_sha256: sha256(bytes[0] as string),
              diagnostics_sha256: sha256(bytes[1] as string),
              second_pair: {
                scope_sha256: sha256(bytes[2] as string),
                diagnostics_sha256: sha256(bytes[3] as string),
              },
            },
          ],
        });
        expect(
          await Promise.all(
            files.map((name) =>
              readFile(path.join(worktree, dirs[0], name), "utf8"),
            ),
          ),
        ).toEqual(bytes);
        const archives = (await readdir(path.join(cwd, ".ephemeral"))).filter(
          (name) => name.endsWith("-failed-archived-lease.json"),
        );
        expect(
          await Promise.all(
            archives.map((name) =>
              readFile(path.join(cwd, ".ephemeral", name), "utf8"),
            ),
          ),
        ).toContain(failedBytes);
        await writeFile(
          path.join(worktree, dirs[0], "second-validator.stderr"),
          "second diagnostics drift",
        );
        await expect(
          runRecovery(cwd, leaseHelper, "validate", bound),
        ).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining("digest mismatch"),
        });
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          recoveredBytes,
        );
      } finally {
        await cleanupTempDir(cwd);
      }
    },
    recoveryTimeout,
  );

  describe.sequential("four-file refusals", () => {
    const getFixture = serialPreparationRecoveryFixture(true);
    it.each([
      "fifth-file",
      "missing-second-diagnostics",
      "duplicate-pair",
      "changed-ambiguity",
      "notes-only",
      "nonstring-notes",
    ])(
      "refuses %s in the fixed four-file family",
      async (fault) => {
        const {
          cwd,
          worktree,
          dirs,
          leaseHelper,
          leaseFile,
          recovery,
          validScope,
          failedBytes,
        } = getFixture();
        const first = path.join(worktree, dirs[0], "failed-scope.json");
        const second = path.join(worktree, dirs[0], "second-failed-scope.json");
        const candidate = JSON.parse(await readFile(first, "utf8"));
        if (fault === "fifth-file")
          await writeFile(
            path.join(worktree, dirs[0], "third-failed-scope.json"),
            "extra",
          );
        if (fault === "missing-second-diagnostics")
          await rm(path.join(worktree, dirs[0], "second-validator.stderr"));
        if (fault === "duplicate-pair")
          await writeFile(second, await readFile(first));
        if (fault === "changed-ambiguity")
          candidate.semantic_decision.ambiguous = true;
        if (fault === "notes-only")
          Object.assign(candidate, validScope, {
            semantic_decision: {
              ...validScope.semantic_decision,
              notes: "Earlier explanation of this same selection.",
            },
          });
        if (fault === "nonstring-notes")
          candidate.semantic_decision.notes = null;
        if (
          ["changed-ambiguity", "notes-only", "nonstring-notes"].includes(fault)
        )
          await writeFile(first, JSON.stringify(candidate));
        await expect(
          runRecovery(cwd, leaseHelper, "write", recovery),
        ).rejects.toMatchObject({ code: 1 });
        expect(await readFile(path.join(cwd, leaseFile), "utf8")).toBe(
          failedBytes,
        );
        if (fault === "missing-second-diagnostics") {
          expect(
            JSON.parse(
              (await runRecovery(cwd, leaseHelper, "discover", recovery))
                .stdout,
            ).resume,
          ).toBeNull();
        }
      },
      20_000,
    );
  });
});
